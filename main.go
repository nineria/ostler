// ostler supervises the local services, runs the health checks and serves a phone-friendly page to
// control them. One binary; the page is embedded. Listens only on the addresses in OSTLER_BIND.
package main

import (
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

//go:embed all:web/dist
var uiFiles embed.FS

func getEnv(name string) string { return os.Getenv("OSTLER_" + name) }

func envOr(name, fallback string) string {
	if v := getEnv(name); v != "" {
		return v
	}
	return fallback
}

func configDir() string { return expandHome("~/.config/ostler") }

// version is set when a release is built.
var version = "dev"

// configPath is OSTLER_CONFIG, or the first ostler.json found next to the binary, in this folder or in the
// config folder. With none of them it creates an empty one there, to fill from the page.
func configPath() (string, error) {
	if p := getEnv("CONFIG"); p != "" {
		return p, nil
	}
	if exe, err := os.Executable(); err == nil {
		if p := filepath.Join(filepath.Dir(exe), "ostler.json"); fileExists(p) {
			return p, nil
		}
	}
	if fileExists("ostler.json") {
		return "ostler.json", nil
	}
	p := filepath.Join(configDir(), "ostler.json")
	if fileExists(p) {
		return p, nil
	}
	if err := os.MkdirAll(configDir(), 0o755); err != nil {
		return "", err
	}
	log.Printf("no ostler.json found; created %s", p)
	return p, writeFileAtomic(p, []byte("{\n  \"root\": \"~/\",\n  \"services\": []\n}\n"), 0o644)
}

func fileExists(p string) bool { _, err := os.Stat(p); return err == nil }

// serve listens on every address in binds, retrying if one is not up yet (a VPN address may come up after us).
func serve(name string, binds []string, port int, h http.Handler) {
	for _, host := range binds {
		addr := net.JoinHostPort(strings.TrimSpace(host), strconv.Itoa(port))
		go func() {
			for {
				ln, err := net.Listen("tcp", addr)
				if err != nil {
					log.Printf("%s: cannot listen on %s (%v); trying again in 5s", name, addr, err)
					time.Sleep(5 * time.Second)
					continue
				}
				log.Printf("%s: listening on http://%s", name, addr)
				if err := (&http.Server{Handler: h, ReadHeaderTimeout: 10 * time.Second}).Serve(ln); err != nil {
					log.Printf("%s: %s stopped: %v", name, addr, err)
				}
				time.Sleep(5 * time.Second)
			}
		}()
	}
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "password" {
		if err := passwordCommand(passwordPath()); err != nil {
			fmt.Fprintln(os.Stderr, "ostler:", err)
			os.Exit(1)
		}
		fmt.Fprintln(os.Stderr, "Saved. Every device has to sign in with it, and a running Ostler uses it from now on.")
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "version" {
		fmt.Println("ostler", version)
		return
	}
	cfgPath, err := configPath()
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	cfg, err := loadConfig(cfgPath)
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	// Secrets (tokens, bot keys) live in env files, not in the config: KEY=value lines, one per line.
	env := childEnv()
	for _, f := range strings.Split(envOr("ENV_FILES", filepath.Join(configDir(), "env")), ",") {
		env = append(env, readEnvFile(strings.TrimSpace(f))...)
	}
	autostart := getEnv("AUTOSTART") != "0"

	// Two hubs would start every service twice and fight over their ports, so only one may run.
	lock, err := lockInstance(filepath.Join(configDir(), "ostler.lock"))
	if err != nil {
		log.Fatalf("%v", err)
	}
	defer lock.Close()

	// The services you disabled stay disabled after a restart.
	statePath := expandHome(envOr("STATE", filepath.Join(configDir(), "state.json")))
	disabled := loadDisabled(statePath)
	binds := strings.Split(envOr("BIND", "127.0.0.1"), ",")

	hub := &Hub{items: map[string]item{}, usage: newUsage()}
	hub.onChange = func() { saveDisabled(statePath, hub) }
	// OSTLER_AUTH=0 is for a page that sits behind a proxy with its own login.
	if getEnv("AUTH") == "0" {
		log.Print("the login is off (OSTLER_AUTH=0)")
	} else {
		hub.auth = newAuth(passwordPath(), !loopbackOnly(binds))
		if hub.auth.strict && !hub.auth.required() {
			log.Print("others can reach this page and no password is set, so it stays closed until you set one")
		}
	}
	// Editing from the page lets a request set a command, so it is on by default only when nothing but
	// this machine can reach the hub. OSTLER_EDIT=1 or 0 overrides that.
	canEdit := loopbackOnly(binds)
	switch getEnv("EDIT") {
	case "1":
		canEdit = true
	case "0":
		canEdit = false
	}
	hosts := strings.Split(getEnv("HOSTS"), ",")
	for _, b := range binds {
		hosts = append(hosts, strings.Trim(strings.TrimSpace(b), "[]"))
	}
	hub.edit = newEditor(cfgPath, cfg, env, autostart, hosts)
	// OSTLER_HISTORY=0 keeps logs, activity and usage in memory, for logs that must not reach the disk.
	if dir := envOr("HISTORY", filepath.Join(configDir(), "history")); dir != "0" {
		if hub.store, err = newStore(expandHome(dir)); err != nil {
			log.Printf("history: %v; keeping it in memory", err)
			hub.store = nil
		}
	}
	if hub.store != nil {
		hub.store.loadLog(allLogs, hub.store.allPath())
		var tasks []Task
		if readJSON(hub.store.tasksPath(), &tasks) {
			allTasks.restore(tasks)
		}
		var used savedUsage
		if readJSON(hub.store.usagePath(), &used) {
			hub.usage.restore(used)
		}
	}
	allTasks.Add("", "Ostler started", "ostler", nil)
	for _, s := range cfg.Services {
		buf := newLogBuf(s.ID, allLogs)
		if hub.store != nil {
			hub.store.loadLog(buf, hub.store.logPath(s.ID))
		}
		hub.order = append(hub.order, s.ID)
		hub.items[s.ID] = hub.edit.spawn(s, buf, disabled[s.ID], autostart)
	}
	if hub.store != nil {
		go hub.store.loop(hub)
	}
	if loopbackOnly(binds) || getEnv("HOSTS") != "" {
		hub.strictHosts = hub.edit.hosts // shared on purpose: every route then accepts the same Host names
	}
	if !canEdit { // the editor was needed to start the services; from here on the page may not use it
		hub.edit = nil
	}

	ui, err := fs.Sub(uiFiles, "web/dist")
	if err != nil {
		log.Fatal(err)
	}
	// OSTLER_UI serves the page from a folder instead of the copy inside the binary, so a page change
	// needs only a rebuild of the page, not a restart of the hub and the services it runs.
	if dir := getEnv("UI"); dir != "" {
		ui = os.DirFS(expandHome(dir))
	}
	port, err := strconv.Atoi(envOr("PORT", "8090"))
	if err != nil {
		log.Fatalf("OSTLER_PORT: %v", err)
	}
	hub.urls = accessURLs(binds, port)
	if hub.auth != nil {
		for _, b := range binds {
			if b = strings.Trim(strings.TrimSpace(b), "[]"); loopbackOnly([]string{b}) || b == "0.0.0.0" || b == "::" {
				hub.auth.page = "http://localhost:" + strconv.Itoa(port)
			}
		}
	}
	go hub.sampleLoop()
	serve("hub", binds, port, hub.routes(ui))
	log.Printf("open Ostler in your browser: %s", strings.Join(hub.urls, "  or  "))

	// OSTLER_PROXIES="8082=http://127.0.0.1:8081,..." also exposes other local web pages on the same
	// addresses as the hub, so one VPN address reaches all of them.
	for _, spec := range strings.Split(getEnv("PROXIES"), ",") {
		portText, target, ok := strings.Cut(strings.TrimSpace(spec), "=")
		p, perr := strconv.Atoi(portText)
		u, uerr := url.Parse(target)
		if !ok || perr != nil || uerr != nil {
			if strings.TrimSpace(spec) != "" {
				log.Printf("OSTLER_PROXIES: ignoring %q (expected PORT=URL)", spec)
			}
			continue
		}
		serve("proxy :"+portText, binds, p, httputil.NewSingleHostReverseProxy(u))
	}

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	<-sig
	log.Print("stopping services")
	hub.editMu.Lock() // no edit may start a process while we shut down
	var runners []*Runner
	for _, it := range hub.items {
		if it.runner != nil {
			runners = append(runners, it.runner)
		}
	}
	for _, r := range runners {
		r.Stop()
	}
	hub.store.save(hub, true) // now, in case we are killed while waiting; the last lines follow below
	deadline := time.Now().Add(12 * time.Second)
	for _, r := range runners {
		for time.Now().Before(deadline) && r.View().Pid != 0 {
			time.Sleep(100 * time.Millisecond)
		}
	}
	hub.store.save(hub, true)
}

type savedState struct {
	Disabled []string `json:"disabled"`
}

func loadDisabled(path string) map[string]bool {
	out := map[string]bool{}
	raw, err := os.ReadFile(path)
	if err != nil {
		return out
	}
	var st savedState
	if json.Unmarshal(raw, &st) == nil {
		for _, id := range st.Disabled {
			out[id] = true
		}
	}
	return out
}

var stateMu sync.Mutex // one writer at a time, so the last choice is the one saved

func saveDisabled(path string, hub *Hub) {
	stateMu.Lock()
	defer stateMu.Unlock()
	st := savedState{Disabled: []string{}}
	hub.mu.RLock()
	for _, id := range hub.order {
		if hub.items[id].view().Disabled {
			st.Disabled = append(st.Disabled, id)
		}
	}
	hub.mu.RUnlock()
	raw, _ := json.MarshalIndent(st, "", "  ")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		log.Printf("state: %v", err)
		return
	}
	if err := writeFileAtomic(path, raw, 0o600); err != nil {
		log.Printf("state: %v", err)
	}
}
