package main

import (
	"sync"
	"time"
)

const maxTasks = 500

// Task is one thing that was done to a service: by you from the page, or by Ostler itself.
type Task struct {
	ID      int    `json:"id"`
	Service string `json:"service"`
	What    string `json:"what"`
	By      string `json:"by"`    // you, ostler
	Start   int64  `json:"start"` // unix milliseconds
	End     int64  `json:"end"`   // 0 while it runs
	Error   string `json:"error,omitempty"`
	Count   int    `json:"count"` // how often the same failure came in a row
}

// TaskLog keeps the last maxTasks tasks, oldest first.
// shortcut: memory only, so the history starts over with Ostler; write it to a file if that is missed.
type TaskLog struct {
	mu    sync.Mutex
	next  int
	tasks []Task
}

var allTasks = &TaskLog{}

// Start records a task that is running and returns the func that ends it.
func (l *TaskLog) Start(service, what, by string) func(error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.next++
	id := l.next
	l.tasks = append(l.tasks, Task{ID: id, Service: service, What: what, By: by, Start: time.Now().UnixMilli(), Count: 1})
	if len(l.tasks) > maxTasks {
		l.tasks = append([]Task(nil), l.tasks[len(l.tasks)-maxTasks:]...)
	}
	return func(err error) { l.finish(id, err) }
}

// Add records something that is already over.
func (l *TaskLog) Add(service, what, by string, err error) { l.Start(service, what, by)(err) }

func (l *TaskLog) finish(id int, err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	at := -1
	for i := len(l.tasks) - 1; i >= 0; i-- {
		if l.tasks[i].ID == id {
			at = i
			break
		}
	}
	if at < 0 {
		return
	}
	t := &l.tasks[at]
	t.End = time.Now().UnixMilli()
	if err == nil {
		return
	}
	t.Error = trim(err.Error(), 300)
	// A crash loop is one row with a count, so it can't push everything else out.
	for i := at - 1; i >= 0; i-- {
		p := &l.tasks[i]
		if p.Service != t.Service {
			continue
		}
		if p.What == t.What && p.By == t.By && p.Error == t.Error {
			t.Count += p.Count
			l.tasks = append(l.tasks[:i], l.tasks[i+1:]...)
		}
		return
	}
}

// List returns the tasks, newest first.
func (l *TaskLog) List() []Task {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := make([]Task, 0, len(l.tasks))
	for i := len(l.tasks) - 1; i >= 0; i-- {
		out = append(out, l.tasks[i])
	}
	return out
}
