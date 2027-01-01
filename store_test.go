package main

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

func testStore(t *testing.T) *Store {
	t.Helper()
	s, err := newStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// reload reads a log back the way a new Ostler does.
func reload(s *Store, path string) *LogBuf {
	l := newLogBuf("x", nil)
	s.loadLog(l, path)
	return l
}

func messages(l *LogBuf) string {
	var out []string
	for _, line := range l.Snapshot() {
		out = append(out, line.M)
	}
	return strings.Join(out, ",")
}

func TestLogsOutliveARestart(t *testing.T) {
	s := testStore(t)
	p := s.logPath("x")
	l := newLogBuf("x", nil)
	save := func(l *LogBuf) {
		t.Helper()
		if err := s.saveLog(l, p); err != nil {
			t.Fatal(err)
		}
	}
	l.Add("run", "one")
	l.Add("run", "two failed")
	save(l)
	l.Add("run", "three")
	save(l)
	save(l) // nothing new
	l = reload(s, p)
	if got := messages(l); got != "one,two failed,three" {
		t.Fatalf("got %s", got)
	}
	if e, _ := l.Counts(); e != 0 {
		t.Fatal("old errors must not count again")
	}
	l.Add("run", "four")
	save(l)
	if got := messages(reload(s, p)); got != "one,two failed,three,four" {
		t.Fatalf("after a second run: %s", got)
	}
	l.Clear()
	l.Add("run", "five")
	save(l)
	if got := messages(reload(s, p)); got != "five" {
		t.Fatalf("a cleared log came back: %s", got)
	}
	if info, _ := os.Stat(p); info.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", info.Mode())
	}
}

func TestADamagedLogKeepsItsGoodLines(t *testing.T) {
	s := testStore(t)
	p := s.logPath("x")
	os.WriteFile(p, []byte(`{"t":1,"m":"good"}`+"\n"+`{"t":2,"m":"cut o`), 0o600)
	l := reload(s, p)
	l.Add("run", "next")
	if err := s.saveLog(l, p); err != nil {
		t.Fatal(err)
	}
	if got := messages(reload(s, p)); got != "good,next" {
		t.Fatalf("got %s", got)
	}
}

func TestTheLogFileStaysBounded(t *testing.T) {
	s := testStore(t)
	p := s.logPath("x")
	l := newLogBuf("x", nil)
	for i := 0; i < 5*maxLogLines; i++ {
		l.Add("run", fmt.Sprint(i))
		if i%700 == 0 {
			if err := s.saveLog(l, p); err != nil {
				t.Fatal(err)
			}
		}
	}
	l.Add("run", strings.Repeat("x", 2*maxSavedLine))
	if err := s.saveLog(l, p); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(p)
	if n := strings.Count(string(raw), "\n"); n > 2*maxLogLines {
		t.Fatalf("%d lines in the file", n)
	}
	got := reload(s, p).Snapshot()
	if len(got) != maxLogLines || got[len(got)-2].M != fmt.Sprint(5*maxLogLines-1) || len(got[len(got)-1].M) != maxSavedLine {
		t.Fatalf("%d lines, last but one %q", len(got), got[len(got)-2].M)
	}
}

func TestAFailedSaveIsMadeUpFor(t *testing.T) {
	s := testStore(t)
	p := s.logPath("x")
	l := newLogBuf("x", nil)
	l.Add("run", "one")
	if s.saveLog(l, p+"/nowhere") == nil {
		t.Fatal("expected an error")
	}
	l.Add("run", "two")
	if err := s.saveLog(l, p); err != nil {
		t.Fatal(err)
	}
	if got := messages(reload(s, p)); got != "one,two" {
		t.Fatalf("got %s", got)
	}
}

func TestIdsThatDifferInCaseHaveTheirOwnFile(t *testing.T) {
	s := testStore(t)
	if strings.EqualFold(s.logPath("API"), s.logPath("api")) {
		t.Fatal("same file")
	}
}

func TestActivityOutlivesARestart(t *testing.T) {
	l := &TaskLog{}
	l.Add("a", "Stopped by itself", "ostler", errors.New("exit status 1"))
	l.Start("a", "Build", "ostler")
	saved, changed := l.unsaved()
	if _, again := l.unsaved(); !changed || again {
		t.Fatal("wrong dirty flag")
	}
	n := &TaskLog{}
	n.restore(saved)
	n.Add("a", "Start", "you", nil)
	got := n.List()
	if len(got) != 3 || got[0].ID != 3 || got[1].End == 0 || got[1].Error == "" {
		t.Fatalf("got %+v", got)
	}
}

func TestUsageOutlivesARestartAndForgetsOldSamples(t *testing.T) {
	now := time.Now().Unix()
	u := newUsage()
	u.machine.add(Sample{T: now - 7200, CPU: 1})
	u.machine.add(Sample{T: now - 60, CPU: 2})
	u.services["a"] = &series{fine: []Sample{{T: now, CPU: 3}}}
	n := newUsage()
	n.restore(u.snapshot())
	if h := n.History("", false); len(h) != 1 || h[0].CPU != 2 {
		t.Fatalf("machine %+v", h)
	}
	if h := n.History("a", false); len(h) != 1 || h[0].CPU != 3 {
		t.Fatalf("service %+v", h)
	}
}

func TestDeletingAServiceDeletesItsLog(t *testing.T) {
	h, _ := testHub(t, Service{ID: "gone", Name: "x", Kind: "check", Check: "true"})
	h.store, h.usage = testStore(t), newUsage()
	h.items["gone"].logs().Add("run", "hello")
	h.store.save(h, true)
	p := h.store.logPath("gone")
	if _, err := os.Stat(p); err != nil {
		t.Fatal(err)
	}
	if err := h.remove("gone"); err != nil {
		t.Fatal(err)
	}
	h.store.save(h, true)
	if _, err := os.Stat(p); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("still there: %v", err)
	}
}
