package main

import (
	"bufio"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	cookieName  = "ostler_session"
	sessionLife = 30 * 24 * time.Hour
	minPassword = 10
	maxPassword = 1024
	freeTries   = 5 // wrong passwords from one address before it has to wait
	maxLockout  = 15 * time.Minute
)

var hashRounds = 600_000 // PBKDF2-SHA256, as OWASP advises; tests use fewer

// secret is the password file. Key signs the sessions and is new with every password, so changing the
// password signs every device out.
type secret struct {
	Salt   []byte `json:"salt"`
	Hash   []byte `json:"hash"`
	Rounds int    `json:"rounds"`
	Key    []byte `json:"key"`
}

func (s *secret) matches(password string) bool {
	if len(password) > maxPassword {
		return false
	}
	h, err := pbkdf2.Key(sha256.New, password, s.Salt, s.Rounds, sha256.Size)
	return err == nil && hmac.Equal(h, s.Hash)
}

func (s *secret) sign(msg string) string {
	m := hmac.New(sha256.New, s.Key)
	m.Write([]byte(msg))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// session makes a token that is valid until the given time.
// shortcut: nothing is stored per device, so signing out only clears that browser's cookie; to end one
// that was stolen, set the password again. Keep a list of sessions if single devices must be revoked.
func (s *secret) session(until time.Time) string {
	msg := strconv.FormatInt(until.Unix(), 10) + "." + rand.Text()
	return msg + "." + s.sign(msg)
}

// valid returns when a session token ends, and false when it is forged or over.
func (s *secret) valid(token string, now time.Time) (time.Time, bool) {
	i := strings.LastIndexByte(token, '.')
	if i < 0 || !hmac.Equal([]byte(s.sign(token[:i])), []byte(token[i+1:])) {
		return time.Time{}, false
	}
	secs, _, _ := strings.Cut(token, ".")
	n, err := strconv.ParseInt(secs, 10, 64)
	until := time.Unix(n, 0)
	return until, err == nil && now.Before(until)
}

func writePassword(path, password string) error {
	if len(password) < minPassword || len(password) > maxPassword {
		return fmt.Errorf("use a password of at least %d characters", minPassword)
	}
	s := secret{Salt: make([]byte, 16), Key: make([]byte, 32), Rounds: hashRounds}
	rand.Read(s.Salt)
	rand.Read(s.Key)
	var err error
	if s.Hash, err = pbkdf2.Key(sha256.New, password, s.Salt, s.Rounds, sha256.Size); err != nil {
		return err
	}
	raw, err := json.Marshal(s)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return writeFileAtomic(path, raw, 0o600)
}

func passwordPath() string { return filepath.Join(configDir(), "password.json") }

// passwordCommand is "ostler password": it asks twice on a terminal, or reads one line from a pipe.
func passwordCommand(path string) error {
	in := bufio.NewReader(os.Stdin)
	read := func(prompt string) (string, error) {
		fmt.Fprint(os.Stderr, prompt)
		line, err := in.ReadString('\n')
		fmt.Fprintln(os.Stderr)
		if err == io.EOF && line != "" {
			err = nil
		}
		return strings.TrimRight(line, "\r\n"), err
	}
	stty := func(arg string) error {
		c := exec.Command("stty", arg)
		c.Stdin = os.Stdin
		return c.Run()
	}
	tty := stty("-echo") == nil
	if tty {
		defer stty("echo")
	}
	first, err := read("New password for the Ostler page: ")
	if err != nil {
		return err
	}
	if tty {
		again, err := read("Again: ")
		if err != nil {
			return err
		}
		if again != first {
			return errors.New("the two passwords differ; nothing was changed")
		}
	}
	return writePassword(path, first)
}

type tries struct {
	wrong int
	until time.Time // no more tries before this
}

// Auth is the login. A nil Auth lets everyone in.
type Auth struct {
	path   string
	strict bool   // others can reach the page, so without a password nobody gets in
	page   string // where the first password is set, on this machine; empty when it doesn't listen there

	mu     sync.Mutex
	stamp  time.Time
	loaded *secret

	hashing sync.Mutex // one password check at a time, which also slows down guessing from many addresses
	failMu  sync.Mutex
	fails   map[string]*tries
}

func newAuth(path string, strict bool) *Auth {
	return &Auth{path: path, strict: strict, fails: map[string]*tries{}}
}

// secret reads the password file again when it changed, so "ostler password" needs no restart. It returns
// nil and no error when no password is set. A file that can't be read is an error, never an open door.
func (a *Auth) secret() (*secret, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	info, err := os.Stat(a.path)
	if errors.Is(err, os.ErrNotExist) {
		a.loaded = nil
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if a.loaded != nil && info.ModTime().Equal(a.stamp) {
		return a.loaded, nil
	}
	raw, err := os.ReadFile(a.path)
	if err != nil {
		return nil, err
	}
	var s secret
	if err := json.Unmarshal(raw, &s); err != nil {
		return nil, err
	}
	if len(s.Salt) < 16 || len(s.Hash) != sha256.Size || len(s.Key) < 32 || s.Rounds < 1 {
		return nil, errors.New("the password file is damaged; run: ostler password")
	}
	a.loaded, a.stamp = &s, info.ModTime()
	return a.loaded, nil
}

func clientAddr(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// check tries a password for an address. wait is above zero when the address has to wait first.
func (a *Auth) check(s *secret, addr, password string) (ok bool, wait time.Duration) {
	a.hashing.Lock()
	defer a.hashing.Unlock()
	a.failMu.Lock()
	t := a.fails[addr]
	if t != nil {
		wait = time.Until(t.until)
	}
	a.failMu.Unlock()
	if wait > 0 {
		return false, wait
	}
	ok = s.matches(password)
	a.failMu.Lock()
	defer a.failMu.Unlock()
	if ok {
		delete(a.fails, addr)
		return true, 0
	}
	if t == nil {
		if len(a.fails) >= 1000 { // an attacker with many addresses must not fill the memory
			for k, v := range a.fails {
				if time.Now().After(v.until) {
					delete(a.fails, k)
				}
			}
		}
		t = &tries{}
		a.fails[addr] = t
	}
	t.wrong++
	if over := t.wrong - freeTries; over >= 0 {
		t.until = time.Now().Add(min(maxLockout, 30*time.Second<<min(over, 10)))
	}
	return false, 0
}

func setCookie(w http.ResponseWriter, r *http.Request, value string, until time.Time) {
	c := &http.Cookie{
		Name: cookieName, Value: value, Path: "/", Expires: until, HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		// Behind a proxy that adds TLS only its header says so. Lying about it just hides the liar's own cookie.
		Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https",
	}
	if value == "" {
		c.MaxAge = -1
	}
	http.SetCookie(w, c)
}

// forwarded reports whether a proxy passed the request on, so it may come from anywhere.
func forwarded(r *http.Request) bool {
	for _, k := range []string{"X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Real-Ip", "Forwarded", "Via"} {
		if r.Header.Get(k) != "" {
			return true
		}
	}
	return false
}

func loopbackHost(hostport string) bool {
	host, _, err := net.SplitHostPort(hostport)
	if err != nil {
		host = hostport
	}
	return loopbackOnly([]string{host})
}

// onThisMachine reports whether someone at this computer opened the page as localhost. Only they may choose
// the first password. The Host and Origin checks keep a website open in their browser from doing it.
func onThisMachine(r *http.Request) bool {
	if forwarded(r) || !loopbackHost(r.RemoteAddr) || !loopbackHost(r.Host) {
		return false
	}
	origin := r.Header.Get("Origin")
	return origin == "" || strings.EqualFold(origin, "http://"+r.Host)
}

// refuseSetup says that there is no password yet, and whether this browser may choose it.
func (a *Auth) refuseSetup(w http.ResponseWriter, r *http.Request) {
	jsonOut(w, http.StatusUnauthorized, map[string]any{
		"ok": false, "login": "setup", "here": onThisMachine(r), "page": a.page, "error": "no password is set",
	})
}

// set stores a new password. Without one yet, only this machine may; otherwise the current one is needed.
func (a *Auth) set(r *http.Request, current, password string) (code int, err error) {
	s, err := a.secret()
	if err != nil {
		return 500, err
	}
	if s == nil && !onThisMachine(r) {
		return 403, errors.New("the first password can only be set on the computer that runs Ostler")
	}
	if s != nil {
		ok, wait := a.check(s, clientAddr(r), current)
		if wait > 0 {
			return 429, waitError(wait)
		}
		if !ok {
			return 403, errors.New("the current password is not right")
		}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if s == nil { // two first passwords at once: the second one must not win
		if _, err := os.Stat(a.path); !errors.Is(err, os.ErrNotExist) {
			return 409, errors.New("a password was just set; sign in with it")
		}
	}
	if err := writePassword(a.path, password); err != nil {
		return 400, err
	}
	a.loaded = nil
	return 200, nil
}

func refuse(w http.ResponseWriter, code int, login, msg string) {
	jsonOut(w, code, map[string]any{"ok": false, "login": login, "error": msg})
}

// open lists the routes that need no login: the page itself, which holds no data, the login, and setting
// the password, which checks for itself who may.
// Anything not listed, including a route added later, needs it.
var open = map[string]bool{"GET /": true, "GET /healthz": true, "POST /api/login": true, "POST /api/password": true}

// guard asks for a session or the password on every route that isn't open.
func (a *Auth) guard(mux *http.ServeMux) http.Handler {
	if a == nil {
		return mux
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, pattern := mux.Handler(r); open[pattern] {
			mux.ServeHTTP(w, r)
			return
		}
		s, err := a.secret()
		switch {
		case err != nil:
			refuse(w, http.StatusUnauthorized, "setup", "can't read the password: "+err.Error())
			return
		case s == nil && (a.strict || forwarded(r)):
			a.refuseSetup(w, r)
			return
		case s == nil:
			mux.ServeHTTP(w, r)
			return
		}
		if given, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok {
			ok, wait := a.check(s, clientAddr(r), given)
			if wait > 0 {
				tooMany(w, wait)
				return
			}
			if ok {
				mux.ServeHTTP(w, r)
				return
			}
		} else if c, err := r.Cookie(cookieName); err == nil {
			now := time.Now()
			if until, ok := s.valid(c.Value, now); ok {
				if until.Sub(now) < sessionLife/2 { // a device in use stays signed in
					until = now.Add(sessionLife)
					setCookie(w, r, s.session(until), until)
				}
				mux.ServeHTTP(w, r)
				return
			}
		}
		refuse(w, http.StatusUnauthorized, "needed", "sign in first")
	})
}

func waitError(wait time.Duration) error {
	return fmt.Errorf("too many wrong passwords; try again in %d seconds", int(wait.Seconds())+1)
}

func tooMany(w http.ResponseWriter, wait time.Duration) {
	w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
	refuse(w, http.StatusTooManyRequests, "needed", waitError(wait).Error())
}

// required reports whether a password is set.
func (a *Auth) required() bool {
	s, err := a.secret()
	return s != nil || err != nil
}

// mode tells the page which password actions to offer: "on" to change it and sign out, "off" to set one,
// and nothing when Ostler's login isn't used.
func (a *Auth) mode() string {
	switch {
	case a == nil:
		return ""
	case a.required():
		return "on"
	}
	return "off"
}

func signIn(w http.ResponseWriter, r *http.Request, s *secret) {
	until := time.Now().Add(sessionLife)
	setCookie(w, r, s.session(until), until)
	jsonOut(w, 200, map[string]any{"ok": true})
}

func (h *Hub) authRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/login", h.needsHeader(func(w http.ResponseWriter, r *http.Request) {
		if h.auth == nil {
			jsonOut(w, 200, map[string]any{"ok": true})
			return
		}
		s, err := h.auth.secret()
		if s == nil || err != nil {
			refuse(w, http.StatusUnauthorized, "setup", "no password is set")
			return
		}
		var body struct {
			Password string `json:"password"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(&body); err != nil {
			refuse(w, http.StatusBadRequest, "needed", "invalid request")
			return
		}
		ok, wait := h.auth.check(s, clientAddr(r), body.Password)
		if wait > 0 {
			tooMany(w, wait)
			return
		}
		if !ok {
			refuse(w, http.StatusUnauthorized, "needed", "That password is not right.")
			return
		}
		signIn(w, r, s)
	}))
	mux.HandleFunc("POST /api/password", h.needsHeader(func(w http.ResponseWriter, r *http.Request) {
		if h.auth == nil {
			refuse(w, http.StatusForbidden, "", "the login is turned off")
			return
		}
		var body struct {
			Current  string `json:"current"`
			Password string `json:"password"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(&body); err != nil {
			refuse(w, http.StatusBadRequest, "", "invalid request")
			return
		}
		if code, err := h.auth.set(r, body.Current, body.Password); err != nil {
			refuse(w, code, "", err.Error())
			return
		}
		s, err := h.auth.secret()
		if s == nil || err != nil {
			refuse(w, http.StatusInternalServerError, "", "the password was saved but can't be read back")
			return
		}
		signIn(w, r, s)
	}))
	mux.HandleFunc("POST /api/logout", h.needsHeader(func(w http.ResponseWriter, r *http.Request) {
		setCookie(w, r, "", time.Unix(1, 0))
		jsonOut(w, 200, map[string]any{"ok": true})
	}))
}
