package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const testPassword = "correct horse battery"

func init() { hashRounds = 1000 }

// loginHub is a hub behind a login. call sends a request with the page's header and an optional cookie.
func loginHub(t *testing.T, strict bool) (*Hub, func(method, path, body, cookie string, head ...string) *httptest.ResponseRecorder) {
	t.Helper()
	h, _ := testHub(t, Service{ID: "a", Name: "a", Kind: "check", Check: "true"})
	h.auth = newAuth(filepath.Join(t.TempDir(), "password.json"), strict)
	h.usage = newUsage()
	srv := h.routes(os.DirFS(t.TempDir()))
	return h, func(method, path, body, cookie string, head ...string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Host = "localhost"
		r.Header.Set("X-Ostler", "1")
		if cookie != "" {
			r.AddCookie(&http.Cookie{Name: cookieName, Value: cookie})
		}
		for i := 0; i+1 < len(head); i += 2 {
			r.Header.Set(head[i], head[i+1])
		}
		w := httptest.NewRecorder()
		srv.ServeHTTP(w, r)
		return w
	}
}

func signInAs(t *testing.T, call func(method, path, body, cookie string, head ...string) *httptest.ResponseRecorder, head ...string) *http.Cookie {
	t.Helper()
	w := call("POST", "/api/login", `{"password":"`+testPassword+`"}`, "", head...)
	if w.Code != 200 || len(w.Result().Cookies()) != 1 {
		t.Fatalf("login: %d %s", w.Code, w.Body)
	}
	return w.Result().Cookies()[0]
}

func TestEveryRouteNeedsTheLogin(t *testing.T) {
	h, call := loginHub(t, true)
	routes := []string{
		"GET /api/services", "GET /api/services/a/logs", "GET /api/logs", "GET /api/tasks", "GET /api/usage",
		"GET /api/services/a/usage", "GET /api/meta", "GET /api/services/a/config", "POST /api/services",
		"PUT /api/services/a", "DELETE /api/services/a", "POST /api/services/a/start", "POST /api/services/a/disable",
		"POST /api/services/a/buttons/x", "POST /api/logs/clear", "POST /api/logout", "GET /%61pi/services",
	}
	refused := func(when string) {
		t.Helper()
		for _, route := range routes {
			m, p, _ := strings.Cut(route, " ")
			if w := call(m, p, "{}", ""); w.Code != http.StatusUnauthorized {
				t.Errorf("%s: %s gave %d", when, route, w.Code)
			}
		}
	}
	refused("no password set")
	if err := writePassword(h.auth.path, testPassword); err != nil {
		t.Fatal(err)
	}
	refused("password set")
	if c := call("GET", "/healthz", "", "").Code; c != 200 {
		t.Errorf("healthz %d", c)
	}
	if err := os.WriteFile(h.auth.path, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	refused("damaged file")
}

func TestLoopbackWithoutAPasswordStaysOpen(t *testing.T) {
	h, call := loginHub(t, false)
	if c := call("GET", "/api/services", "", "").Code; c != 200 {
		t.Fatalf("got %d", c)
	}
	if err := writePassword(h.auth.path, testPassword); err != nil {
		t.Fatal(err)
	}
	if c := call("GET", "/api/services", "", "").Code; c != 401 {
		t.Fatalf("a new password must count at once, got %d", c)
	}
}

func TestSessions(t *testing.T) {
	h, call := loginHub(t, true)
	if err := writePassword(h.auth.path, testPassword); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(h.auth.path); info.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", info.Mode())
	}
	c := signInAs(t, call)
	if !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Secure {
		t.Fatalf("cookie %+v", c)
	}
	if !signInAs(t, call, "X-Forwarded-Proto", "https").Secure {
		t.Fatal("over https the cookie must be Secure")
	}
	get := func(token string) *httptest.ResponseRecorder { return call("GET", "/api/services", "", token) }
	if w := get(c.Value); w.Code != 200 || len(w.Result().Cookies()) != 0 {
		t.Fatalf("session: %d", w.Code)
	}
	s, _ := h.auth.secret()
	// The same signature on a later end date must not pass.
	_, rest, _ := strings.Cut(c.Value, ".")
	for name, bad := range map[string]string{
		"later end": "99999999999." + rest, "expired": s.session(time.Now().Add(-time.Second)),
		"no signature": "99999999999.x.", "junk": "x", "dot": ".",
	} {
		if get(bad).Code != 401 {
			t.Errorf("%s passed", name)
		}
	}
	if w := get(s.session(time.Now().Add(time.Hour))); w.Code != 200 || len(w.Result().Cookies()) != 1 {
		t.Error("a session near its end should be renewed")
	}
	if w := call("POST", "/api/logout", "", c.Value); w.Code != 200 || w.Result().Cookies()[0].MaxAge >= 0 {
		t.Error("logout should clear the cookie")
	}
	time.Sleep(10 * time.Millisecond) // a new modification time
	if err := writePassword(h.auth.path, "another long password"); err != nil {
		t.Fatal(err)
	}
	if get(c.Value).Code != 401 {
		t.Error("changing the password must sign every device out")
	}
}

func TestLoginNeedsTheHeaderAndAKnownHost(t *testing.T) {
	h, call := loginHub(t, true)
	h.strictHosts = h.edit.hosts
	if err := writePassword(h.auth.path, testPassword); err != nil {
		t.Fatal(err)
	}
	body := `{"password":"` + testPassword + `"}`
	if c := call("POST", "/api/login", body, "", "X-Ostler", "").Code; c != 403 {
		t.Errorf("without the header: %d", c)
	}
	if c := call("POST", "/api/login", body, "", "Origin", "http://evil.example").Code; c != 403 {
		t.Errorf("foreign origin: %d", c)
	}
}

func TestScriptsCanSendThePasswordAndGuessingIsSlowedDown(t *testing.T) {
	h, call := loginHub(t, true)
	if err := writePassword(h.auth.path, testPassword); err != nil {
		t.Fatal(err)
	}
	if c := call("GET", "/api/services", "", "", "Authorization", "Bearer "+testPassword).Code; c != 200 {
		t.Fatalf("bearer: %d", c)
	}
	for i := 0; i < freeTries; i++ {
		if c := call("POST", "/api/login", `{"password":"wrong"}`, "").Code; c != 401 {
			t.Fatalf("try %d: %d", i, c)
		}
	}
	w := call("POST", "/api/login", `{"password":"`+testPassword+`"}`, "")
	if w.Code != 429 || w.Header().Get("Retry-After") == "" {
		t.Fatalf("after %d wrong tries even the right password must wait, got %d", freeTries, w.Code)
	}
	if c := call("GET", "/api/services", "", "", "Authorization", "Bearer "+testPassword).Code; c != 429 {
		t.Fatalf("the header must not go around the wait, got %d", c)
	}
	s, _ := h.auth.secret()
	if ok, wait := h.auth.check(s, "another address", testPassword); !ok || wait != 0 {
		t.Fatal("other addresses are not affected")
	}
}

func TestPasswordLength(t *testing.T) {
	p := filepath.Join(t.TempDir(), "p")
	if writePassword(p, "short") == nil || writePassword(p, strings.Repeat("x", maxPassword+1)) == nil {
		t.Fatal("accepted a bad length")
	}
}

// fromHere makes a request look like a browser on this machine that opened the page as localhost.
func fromHere(t *testing.T, h *Hub, body string, change func(*http.Request)) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest("POST", "/api/password", strings.NewReader(body))
	r.Host, r.RemoteAddr = "localhost:8090", "127.0.0.1:5555"
	r.Header.Set("X-Ostler", "1")
	r.Header.Set("Origin", "http://localhost:8090")
	if change != nil {
		change(r)
	}
	w := httptest.NewRecorder()
	h.routes(os.DirFS(t.TempDir())).ServeHTTP(w, r)
	return w
}

func TestOnlyThisMachineSetsTheFirstPassword(t *testing.T) {
	h, call := loginHub(t, true)
	body := `{"password":"` + testPassword + `"}`
	for name, change := range map[string]func(*http.Request){
		"another device":  func(r *http.Request) { r.RemoteAddr = "192.168.1.9:5555" },
		"through a proxy": func(r *http.Request) { r.Header.Set("X-Forwarded-For", "192.168.1.9") },
		"a rebound name":  func(r *http.Request) { r.Host = "evil.example"; r.Header.Set("Origin", "http://evil.example") },
		"another site":    func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") },
		"no header":       func(r *http.Request) { r.Header.Del("X-Ostler") },
	} {
		if c := fromHere(t, h, body, change).Code; c != 403 {
			t.Errorf("%s: %d", name, c)
		}
	}
	if c := fromHere(t, h, `{"password":"short"}`, nil).Code; c != 400 {
		t.Errorf("short password: %d", c)
	}
	if h.auth.required() {
		t.Fatal("a refused request set a password")
	}
	w := fromHere(t, h, body, nil)
	if w.Code != 200 || call("GET", "/api/services", "", w.Result().Cookies()[0].Value).Code != 200 {
		t.Fatalf("setting it here should sign in, got %d %s", w.Code, w.Body)
	}
	if c := fromHere(t, h, `{"password":"someone else's"}`, nil).Code; c != 403 {
		t.Fatalf("once set, the current password is needed, got %d", c)
	}
}

func TestChangingThePassword(t *testing.T) {
	h, call := loginHub(t, true)
	if err := writePassword(h.auth.path, testPassword); err != nil {
		t.Fatal(err)
	}
	old := signInAs(t, call).Value
	if c := call("POST", "/api/password", `{"current":"nope","password":"a brand new one"}`, old).Code; c != 403 {
		t.Fatalf("wrong current password: %d", c)
	}
	w := call("POST", "/api/password", `{"current":"`+testPassword+`","password":"a brand new one"}`, old)
	if w.Code != 200 {
		t.Fatalf("change: %d %s", w.Code, w.Body)
	}
	if call("GET", "/api/services", "", old).Code != 401 || call("GET", "/api/services", "", w.Result().Cookies()[0].Value).Code != 200 {
		t.Fatal("other devices must be signed out and this one stay signed in")
	}
}

func TestAProxyClosesAPageWithoutAPassword(t *testing.T) {
	_, call := loginHub(t, false)
	if c := call("GET", "/api/services", "", "", "X-Forwarded-For", "203.0.113.5").Code; c != 401 {
		t.Fatalf("got %d", c)
	}
}
