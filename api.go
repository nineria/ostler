package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"strings"
	"sync"
	"time"
)

type ButtonView struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Confirm string `json:"confirm,omitempty"`
}

// BuildView is the result of the last build.
type BuildView struct {
	OK bool  `json:"ok"`
	At int64 `json:"at"` // unix seconds
	Ms int64 `json:"ms"`
}

// View is what the page sees of one service.
type View struct {
	ID       string       `json:"id"`
	Name     string       `json:"name"`
	Group    string       `json:"group"`
	Kind     string       `json:"kind"`
	Desc     string       `json:"desc"`
	State    string       `json:"state"`
	Ready    bool         `json:"ready"`
	Detail   string       `json:"detail,omitempty"`
	Note     string       `json:"note,omitempty"`
	Busy     string       `json:"busy,omitempty"`
	Since    int64        `json:"since"`
	Restarts int          `json:"restarts"`
	Want     bool         `json:"want"`
	Pid      int          `json:"pid,omitempty"`
	Disabled bool         `json:"disabled"`
	Errors   int          `json:"errors"`
	Warnings int          `json:"warnings"`
	Build    *BuildView   `json:"build,omitempty"`
	Blocker  *Blocker     `json:"blocker,omitempty"` // what holds the service's port
	Buttons  []ButtonView `json:"buttons"`
	Links    []Link       `json:"links"`
	Docker   bool         `json:"docker,omitempty"` // runs in a container, so Use can't be measured
	Use      *Sample      `json:"use,omitempty"`
}

type item struct {
	runner  *Runner
	checker *Checker
}

func (i item) logs() *LogBuf {
	if i.runner != nil {
		return i.runner.Logs()
	}
	return i.checker.Logs()
}

func (i item) disable() {
	if i.runner != nil {
		i.runner.Disable()
	} else {
		i.checker.Disable()
	}
}

func (i item) enable() {
	if i.runner != nil {
		i.runner.Enable()
	} else {
		i.checker.Enable()
	}
}

func (i item) view() View {
	if i.runner != nil {
		return i.runner.View()
	}
	return i.checker.View()
}

type Hub struct {
	mu    sync.RWMutex // guards order and items, which the page can change
	order []string
	items map[string]item
	// editMu serialises add, change and delete, which wait for the old process to stop.
	editMu sync.Mutex
	// edit is nil when editing from the page is turned off.
	edit *editor
	// onChange is called after a service is disabled or enabled, so the choice survives a restart.
	onChange func()
	// strictHosts, when set, is the list of Host names every route accepts. It is set when the hub is
	// reachable from this machine alone (or OSTLER_HOSTS is given), where a foreign Host can only be DNS rebinding.
	strictHosts map[string]bool
	// urls are the addresses the page can be opened at, shown in the page and at startup.
	urls []string
	// usage is nil in tests that don't measure.
	usage *Usage
	// auth is nil when there is no login.
	auth *Auth
	// store is nil when the history is kept in memory only.
	store *Store
}

// streamLogs sends a log's lines as server-sent events until the reader goes away.
func streamLogs(w http.ResponseWriter, r *http.Request, buf *LogBuf) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", 500)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	backlog, ch, cancel := buf.Subscribe()
	defer cancel()
	send := func(line Line) {
		b, _ := json.Marshal(line)
		fmt.Fprintf(w, "data: %s\n\n", b)
	}
	for _, l := range backlog {
		send(l)
	}
	fl.Flush()
	keepalive := time.NewTicker(20 * time.Second)
	defer keepalive.Stop()
	for {
		select {
		case l := <-ch:
			send(l)
			fl.Flush()
		case <-keepalive.C:
			fmt.Fprint(w, ": keepalive\n\n")
			fl.Flush()
		case <-r.Context().Done():
			return
		}
	}
}

func jsonOut(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

// hostGuard refuses a request for a Host the hub does not know when strictHosts is set (DNS rebinding).
func (h *Hub) hostGuard(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if h.strictHosts != nil && !hostOK(h.strictHosts, r) {
			jsonOut(w, http.StatusForbidden, map[string]any{"ok": false, "error": "forbidden"})
			return
		}
		next(w, r)
	}
}

// needsHeader keeps a web page open on the phone from pressing buttons here: a request from another
// origin cannot add this header without a preflight, which the hub never answers. It also applies hostGuard.
func (h *Hub) needsHeader(next http.HandlerFunc) http.HandlerFunc {
	return h.hostGuard(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Ostler") != "1" {
			jsonOut(w, http.StatusForbidden, map[string]any{"ok": false, "error": "forbidden"})
			return
		}
		next(w, r)
	})
}

// buttonLabel names a button in the task log.
func (h *Hub) buttonLabel(id, button string) string {
	if it, ok := h.get(id); ok {
		for _, b := range it.svc().Buttons {
			if b.ID == button {
				return b.Label
			}
		}
	}
	return "Unknown action"
}

func (h *Hub) routes(ui fs.FS) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/services", h.hostGuard(func(w http.ResponseWriter, r *http.Request) {
		out := map[string]any{"services": h.views(), "now": time.Now().Unix()}
		if h.usage != nil {
			out["host"] = h.usage.Host()
		}
		jsonOut(w, 200, out)
	}))
	mux.HandleFunc("GET /api/tasks", h.hostGuard(func(w http.ResponseWriter, r *http.Request) {
		jsonOut(w, 200, map[string]any{"tasks": allTasks.List()})
	}))
	usage := func(view func(r *http.Request, day bool) any) http.HandlerFunc {
		return h.hostGuard(func(w http.ResponseWriter, r *http.Request) {
			if h.usage == nil {
				http.NotFound(w, r)
				return
			}
			jsonOut(w, 200, view(r, r.URL.Query().Get("range") == "day"))
		})
	}
	mux.HandleFunc("GET /api/usage", usage(func(_ *http.Request, day bool) any { return h.usage.Together(day) }))
	mux.HandleFunc("GET /api/services/{id}/usage", usage(func(r *http.Request, day bool) any {
		return map[string]any{"samples": h.usage.History(r.PathValue("id"), day)}
	}))

	mux.HandleFunc("GET /api/services/{id}/logs", h.hostGuard(func(w http.ResponseWriter, r *http.Request) {
		it, ok := h.get(r.PathValue("id"))
		if !ok {
			http.NotFound(w, r)
			return
		}
		streamLogs(w, r, it.logs())
	}))
	mux.HandleFunc("GET /api/logs", h.hostGuard(func(w http.ResponseWriter, r *http.Request) { streamLogs(w, r, allLogs) }))

	// act runs fn on the service in the path. A named action goes into the task log.
	act := func(w http.ResponseWriter, r *http.Request, what string, fn func(item) (string, error)) {
		it, ok := h.get(r.PathValue("id"))
		if !ok {
			jsonOut(w, 404, map[string]any{"ok": false, "error": "unknown service"})
			return
		}
		done := func(error) {}
		if what != "" {
			done = allTasks.Start(r.PathValue("id"), what, "you")
		}
		out, err := fn(it)
		done(err)
		switch {
		case errors.Is(err, errBusy):
			jsonOut(w, 409, map[string]any{"ok": false, "error": err.Error()})
		case err != nil:
			jsonOut(w, 200, map[string]any{"ok": false, "error": err.Error(), "output": out})
		default:
			jsonOut(w, 200, map[string]any{"ok": true, "output": out})
		}
	}
	processOnly := func(it item) error {
		if it.runner == nil {
			return errors.New("this service can't be started or stopped")
		}
		return nil
	}
	mux.HandleFunc("POST /api/services/{id}/start", h.needsHeader(func(w http.ResponseWriter, r *http.Request) {
		act(w, r, "Start", func(it item) (string, error) {
			if err := processOnly(it); err != nil {
				return "", err
			}
			if it.runner.View().Disabled {
				return "", errors.New("this service is disabled; enable it first")
			}
			it.runner.Start()
			return "", nil
		})
	}))
	mux.HandleFunc("POST /api/services/{id}/stop", h.needsHeader(func(w http.ResponseWriter, r *http.Request) {
		act(w, r, "Stop", func(it item) (string, error) {
			if err := processOnly(it); err != nil {
				return "", err
			}
			it.runner.Stop()
			return "", nil
		})
	}))
	mux.HandleFunc("POST /api/services/{id}/restart", h.needsHeader(func(w http.ResponseWriter, r *http.Request) {
		act(w, r, "Restart", func(it item) (string, error) {
			if err := processOnly(it); err != nil {
				return "", err
			}
			if it.runner.View().Disabled {
				return "", errors.New("this service is disabled; enable it first")
			}
			it.runner.Restart()
			return "", nil
		})
	}))
	mux.HandleFunc("POST /api/services/{id}/free-port", h.needsHeader(func(w http.ResponseWriter, r *http.Request) {
		act(w, r, "Free port", func(it item) (string, error) {
			if err := processOnly(it); err != nil {
				return "", err
			}
			return "", it.runner.FreePort()
		})
	}))
	mux.HandleFunc("POST /api/services/{id}/disable", h.needsHeader(func(w http.ResponseWriter, r *http.Request) {
		act(w, r, "Disable", func(it item) (string, error) {
			it.disable()
			if h.onChange != nil {
				h.onChange()
			}
			return "", nil
		})
	}))
	mux.HandleFunc("POST /api/services/{id}/enable", h.needsHeader(func(w http.ResponseWriter, r *http.Request) {
		act(w, r, "Enable", func(it item) (string, error) {
			it.enable()
			if h.onChange != nil {
				h.onChange()
			}
			return "", nil
		})
	}))
	mux.HandleFunc("POST /api/services/{id}/clear", h.needsHeader(func(w http.ResponseWriter, r *http.Request) {
		act(w, r, "", func(it item) (string, error) {
			it.logs().Clear()
			return "", nil
		})
	}))
	mux.HandleFunc("POST /api/logs/clear", h.needsHeader(func(w http.ResponseWriter, r *http.Request) {
		allLogs.Clear()
		jsonOut(w, 200, map[string]any{"ok": true})
	}))
	mux.HandleFunc("POST /api/services/{id}/buttons/{button}", h.needsHeader(func(w http.ResponseWriter, r *http.Request) {
		act(w, r, h.buttonLabel(r.PathValue("id"), r.PathValue("button")), func(it item) (string, error) {
			if it.runner != nil {
				return it.runner.RunButton(r.PathValue("button"))
			}
			if it.checker == nil {
				return "", errors.New("this service has no buttons")
			}
			return it.checker.RunButton(r.PathValue("button"))
		})
	}))

	h.manageRoutes(mux)
	h.authRoutes(mux)

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })

	files := http.FileServer(http.FS(ui))
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/")
		if path == "" {
			path = "index.html"
		}
		if _, err := fs.Stat(ui, path); err != nil {
			// A client-side route: serve the page.
			r.URL.Path = "/"
			path = "index.html"
		}
		if path == "index.html" {
			w.Header().Set("Cache-Control", "no-cache")
		} else {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		files.ServeHTTP(w, r)
	})
	return h.auth.guard(mux)
}
