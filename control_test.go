package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestTaskLogFoldsARepeatedFailureAndStaysBounded(t *testing.T) {
	l := &TaskLog{}
	l.Add("a", "Start", "you", nil)
	for i := 0; i < 3; i++ {
		l.Add("b", "Stopped by itself", "ostler", errors.New("exit status 1"))
		l.Add("a", "Restart", "you", nil)
	}
	got := l.List()
	if len(got) != 5 || got[1].Service != "b" || got[1].Count != 3 {
		t.Fatalf("got %+v", got)
	}
	l.Add("b", "Stopped by itself", "ostler", errors.New("exit status 2"))
	if got := l.List(); got[0].Count != 1 {
		t.Fatal("a different failure must be its own row")
	}
	running := l.Start("c", "Build", "ostler")
	for i := 0; i < maxTasks+5; i++ {
		l.Add("a", "Start", "you", nil)
	}
	running(nil) // its row is gone; this must not touch another
	if n := len(l.List()); n != maxTasks {
		t.Fatalf("kept %d", n)
	}
}

func TestTreeUseCountsGroupAndDescendantsOnce(t *testing.T) {
	ps := parsePS("10 1 10 1.5 100\n11 10 10 2 100\n12 11 12 3 100\n13 1 10 4 100\n99 1 99 50 900\nbad line\n")
	cpu, mem := treeUse(ps, 10)
	if cpu != 10.5 || mem != 400*1024 {
		t.Fatalf("cpu %v mem %v", cpu, mem)
	}
}

func TestParseVMStat(t *testing.T) {
	out := "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages purgeable:      10.\n\"Translation faults\":  5.\nAnonymous pages:      100.\nPages wired down:      20.\nPages occupied by compressor:  30.\n"
	if got := parseVMStat(out); got != 140*16384 {
		t.Fatalf("got %d", got)
	}
}

func TestSeriesKeepsAnHourAndADay(t *testing.T) {
	s := &series{}
	for i := 0; i < coarseOf*(coarseMax+2); i++ {
		s.add(Sample{T: int64(i), CPU: 2, Mem: coarseOf})
	}
	if len(s.fine) != fineMax || len(s.coarse) != coarseMax {
		t.Fatalf("fine %d coarse %d", len(s.fine), len(s.coarse))
	}
	last := s.coarse[coarseMax-1]
	if last.T != s.fine[fineMax-1].T || last.CPU < 1.99 || last.CPU > 2.01 || last.Mem != coarseOf {
		t.Fatalf("average %+v", last)
	}
}

func TestSampleMeasuresThisProcessAndForgetsDeletedServices(t *testing.T) {
	u := newUsage()
	if err := u.sample(map[string]int{"me": os.Getpid()}, map[string]bool{"me": true}); err != nil {
		t.Fatal(err)
	}
	v := View{ID: "me", Pid: os.Getpid()}
	u.fill(&v)
	h := u.Host()
	if v.Use == nil || v.Use.Mem == 0 || h.Mem <= 0 || h.Mem >= h.MemTotal || h.Disk <= 0 || h.Disk > h.DiskTotal {
		t.Fatalf("use %+v host %+v", v.Use, h)
	}
	_ = u.sample(nil, nil)
	if len(u.History("me", false)) != 0 || len(u.History("", false)) != 2 {
		t.Fatal("wrong history")
	}
}

func TestDockerServicesAreMarked(t *testing.T) {
	for run, want := range map[string]bool{
		"docker rm -f x; exec docker run --rm x": true, "exec docker compose up": true,
		"docker-compose up": true, "./dockerize run": false, "go run .": false,
	} {
		if inDocker.MatchString(run) != want {
			t.Errorf("%q: want %v", run, want)
		}
	}
}

func TestActionsReachTheTaskLogAndNewRoutesCheckTheHost(t *testing.T) {
	h, e := testHub(t, Service{ID: "tasklog", Name: "x", Kind: "process", Run: "sleep 30"})
	h.usage = newUsage()
	h.strictHosts = e.hosts
	srv := h.routes(os.DirFS(t.TempDir()))
	do := func(method, path, host string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, nil)
		r.Host = host
		r.Header.Set("X-Ostler", "1")
		w := httptest.NewRecorder()
		srv.ServeHTTP(w, r)
		return w
	}
	do("POST", "/api/services/tasklog/stop", "localhost")
	if b := do("GET", "/api/tasks", "localhost").Body.String(); !strings.Contains(b, `"service":"tasklog","what":"Stop","by":"you"`) {
		t.Fatalf("no task: %s", b)
	}
	for _, p := range []string{"/api/tasks", "/api/usage", "/api/services/tasklog/usage"} {
		if c := do("GET", p, "localhost").Code; c != http.StatusOK {
			t.Errorf("%s: %d", p, c)
		}
		if c := do("GET", p, "evil.example").Code; c != http.StatusForbidden {
			t.Errorf("%s from a foreign host: %d", p, c)
		}
	}
}
