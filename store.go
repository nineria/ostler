package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	saveEvery      = 2 * time.Second
	saveUsageEvery = 5 * time.Minute
	maxSavedLine   = 16 << 10 // a longer log line is cut in the file, so one service can't fill the disk
)

// Store keeps the logs, the activity and the usage on disk, so they outlive a restart. New log lines are
// appended; the rest is small and written whole. A nil Store keeps everything in memory only.
type Store struct {
	dir string

	mu     sync.Mutex // one save at a time, and none while a service is being removed
	failed bool       // the last save failed, which is logged once
}

func newStore(dir string) (*Store, error) {
	s := &Store{dir: dir}
	return s, os.MkdirAll(filepath.Join(dir, "logs"), 0o700)
}

// logPath adds a hash, because "API" and "api" are two services but one file name on a Mac.
func (s *Store) logPath(id string) string {
	sum := sha256.Sum256([]byte(id))
	return filepath.Join(s.dir, "logs", fmt.Sprintf("%s-%x.jsonl", id, sum[:4]))
}

func (s *Store) allPath() string   { return filepath.Join(s.dir, "all.jsonl") }
func (s *Store) tasksPath() string { return filepath.Join(s.dir, "activity.json") }
func (s *Store) usagePath() string { return filepath.Join(s.dir, "usage.json") }

// loadLog fills a new log with the lines saved before.
func (s *Store) loadLog(l *LogBuf, path string) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			log.Printf("history: %v", err)
		}
		return
	}
	var lines []Line
	damaged := len(raw) > 0 && raw[len(raw)-1] != '\n' // cut off while it was written
	count := 0
	for _, row := range bytes.Split(raw, []byte("\n")) {
		if len(row) == 0 {
			continue
		}
		var line Line
		if json.Unmarshal(row, &line) != nil {
			damaged = true
			continue
		}
		count++
		lines = append(lines, line)
	}
	l.restore(lines, count, damaged)
}

// readJSON reports whether it filled v. A missing or damaged file just means no history.
func readJSON(path string, v any) bool {
	raw, err := os.ReadFile(path)
	if err == nil {
		err = json.Unmarshal(raw, v)
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Printf("history: %s: %v", path, err)
	}
	return err == nil
}

// saveLog writes what is new in a log: appended, or the whole log when the file has grown to twice its size
// or no longer matches.
func (s *Store) saveLog(l *LogBuf, path string) error {
	lines, whole := l.unsaved()
	if len(lines) == 0 && !whole {
		return nil
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	for _, line := range lines {
		line.M = trim(line.M, maxSavedLine)
		if err := enc.Encode(line); err != nil {
			l.saveFailed()
			return err
		}
	}
	var err error
	if whole {
		err = writeFileAtomic(path, b.Bytes(), 0o600)
	} else {
		err = appendFile(path, b.Bytes())
	}
	if err != nil {
		l.saveFailed()
	}
	return err
}

func appendFile(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	return errors.Join(err, f.Close())
}

// save writes everything that changed. Usage changes all the time, so it is only written when asked.
func (s *Store) save(h *Hub, usage bool) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	h.mu.RLock()
	logs := map[string]*LogBuf{}
	for id, it := range h.items {
		logs[id] = it.logs()
	}
	h.mu.RUnlock()
	errs := []error{s.saveLog(allLogs, s.allPath())}
	for id, l := range logs {
		errs = append(errs, s.saveLog(l, s.logPath(id)))
	}
	if tasks, changed := allTasks.unsaved(); changed {
		err := writeJSON(s.tasksPath(), tasks)
		if err != nil {
			allTasks.saveFailed()
		}
		errs = append(errs, err)
	}
	if usage && h.usage != nil {
		errs = append(errs, writeJSON(s.usagePath(), h.usage.snapshot()))
	}
	err := errors.Join(errs...)
	if err != nil && !s.failed {
		log.Printf("history: can't save: %v", err)
	}
	s.failed = err != nil
}

func writeJSON(path string, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return writeFileAtomic(path, raw, 0o600)
}

// forget deletes the log of a service that is no longer in the hub.
// shortcut: the log of a service taken out of ostler.json by hand stays on disk; sweep them if they pile up.
func (s *Store) forget(id string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.Remove(s.logPath(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Printf("history: %v", err)
	}
}

// loop saves for as long as Ostler runs.
func (s *Store) loop(h *Hub) {
	lastUsage := time.Now()
	for {
		time.Sleep(saveEvery)
		usage := time.Since(lastUsage) >= saveUsageEvery
		if usage {
			lastUsage = time.Now()
		}
		s.save(h, usage)
	}
}
