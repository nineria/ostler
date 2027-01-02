package main

import (
	"log"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	sampleEvery = 5 * time.Second
	fineMax     = 720 // one hour of samples
	coarseOf    = 60  // samples averaged into one coarse point (5 minutes)
	coarseMax   = 288 // one day of coarse points
)

// Sample is the CPU of a service (100 is one core) and memory in bytes.
type Sample struct {
	T   int64   `json:"t"` // unix seconds
	CPU float64 `json:"cpu"`
	Mem int64   `json:"mem"`
}

// series keeps an hour of samples and a day of averages.
type series struct{ fine, coarse, pending []Sample }

func (s *series) add(v Sample) {
	s.fine = keepLast(append(s.fine, v), fineMax, time.Hour)
	s.pending = append(s.pending, v)
	if len(s.pending) < coarseOf {
		return
	}
	avg := Sample{T: v.T}
	for _, p := range s.pending {
		avg.CPU += p.CPU / coarseOf
		avg.Mem += p.Mem / coarseOf
	}
	s.pending = s.pending[:0]
	s.coarse = keepLast(append(s.coarse, avg), coarseMax, 24*time.Hour)
}

// keepLast drops what is more than n samples or the given time behind the newest. Both matter: a service
// that was off for a while has few samples that are old.
func keepLast(s []Sample, n int, span time.Duration) []Sample {
	from := max(0, len(s)-n)
	for oldest := s[len(s)-1].T - int64(span.Seconds()); s[from].T < oldest; {
		from++
	}
	return s[:copy(s, s[from:])]
}

type savedSeries struct {
	Fine   []Sample `json:"fine"`
	Coarse []Sample `json:"coarse"`
}

type savedUsage struct {
	Services map[string]savedSeries `json:"services"`
}

func (u *Usage) snapshot() savedUsage {
	u.mu.Lock()
	defer u.mu.Unlock()
	save := func(s *series) savedSeries {
		return savedSeries{append([]Sample{}, s.fine...), append([]Sample{}, s.coarse...)}
	}
	out := savedUsage{map[string]savedSeries{}}
	for id, s := range u.services {
		out.Services[id] = save(s)
	}
	return out
}

func (u *Usage) restore(saved savedUsage) {
	u.mu.Lock()
	defer u.mu.Unlock()
	for id, s := range saved.Services {
		u.services[id] = &series{fine: s.Fine, coarse: s.Coarse}
	}
}

// HostView is the machine Ostler runs on.
type HostView struct {
	Name      string  `json:"name"`
	CPUs      int     `json:"cpus"`
	CPU       float64 `json:"cpu"`
	Mem       int64   `json:"mem"`
	MemTotal  int64   `json:"memTotal"`
	Disk      int64   `json:"disk"`
	DiskTotal int64   `json:"diskTotal"`
	Started   int64   `json:"started"` // when Ostler started
	Top       []Group `json:"top"`     // what uses the most CPU or memory
}

// Group is an app or a service with everything it runs. CPU 100 is one core, as for a service.
type Group struct {
	Name    string  `json:"name,omitempty"`
	Service string  `json:"service,omitempty"` // the id, when Ostler runs it
	Count   int     `json:"count"`
	CPU     float64 `json:"cpu"`
	Mem     int64   `json:"mem"`
}

// Usage samples what the services use, and what uses the machine.
type Usage struct {
	mu       sync.Mutex
	host     HostView
	services map[string]*series
	last     map[string]Sample // services measured in the newest sample
	ticks    map[int]int64     // CPU time of each process in the newest sample, on Linux
	ticksAt  time.Time
}

func newUsage() *Usage {
	name, _ := os.Hostname()
	return &Usage{
		host:     HostView{Name: strings.TrimSuffix(name, ".local"), CPUs: runtime.NumCPU(), Started: time.Now().Unix(), Top: []Group{}},
		services: map[string]*series{}, last: map[string]Sample{},
	}
}

// proc is one row of ps.
type proc struct {
	pid, ppid, pgid int
	cpu             float64
	mem             int64
	name            string
}

func parsePS(out string) []proc {
	var ps []proc
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		if len(f) < 6 {
			continue
		}
		pid, e1 := strconv.Atoi(f[0])
		ppid, e2 := strconv.Atoi(f[1])
		pgid, e3 := strconv.Atoi(f[2])
		cpu, e4 := strconv.ParseFloat(f[3], 64)
		kb, e5 := strconv.ParseInt(f[4], 10, 64)
		if e1 != nil || e2 != nil || e3 != nil || e4 != nil || e5 != nil {
			continue
		}
		ps = append(ps, proc{pid, ppid, pgid, cpu, kb * 1024, appName(strings.Join(f[5:], " "))})
	}
	return ps
}

var appPath = regexp.MustCompile(`/([^/]+)\.app/`)

// appName is the outermost macOS app a program belongs to, so an app's helpers count as that app, or else
// the name of the program.
func appName(comm string) string {
	if m := appPath.FindStringSubmatch(comm); m != nil {
		return m[1]
	}
	return strings.TrimPrefix(filepath.Base(comm), "-") // a login shell is called -zsh
}

// topUse groups the processes by service or app and keeps those among the n highest in CPU or in memory.
func topUse(ps []proc, owner map[int]string, n int) []Group {
	type key struct{ service, name string }
	sums := map[key]*Group{}
	for _, p := range ps {
		if p.mem == 0 { // ended, or a worker of the Linux kernel
			continue
		}
		k := key{name: p.name}
		if id := owner[p.pid]; id != "" {
			k = key{service: id}
		}
		g := sums[k]
		if g == nil {
			g = &Group{Name: k.name, Service: k.service}
			sums[k] = g
		}
		g.Count++
		g.CPU += p.cpu
		g.Mem += p.mem
	}
	all := make([]Group, 0, len(sums))
	for _, g := range sums {
		g.CPU = tenth(g.CPU)
		all = append(all, *g)
	}
	sort.Slice(all, func(i, j int) bool { return all[i].Mem > all[j].Mem })
	top := append([]Group{}, all[:min(n, len(all))]...)
	rest := all[len(top):]
	// The n highest in CPU are in top already or among the first n of the rest.
	sort.Slice(rest, func(i, j int) bool { return rest[i].CPU > rest[j].CPU })
	return append(top, rest[:min(n, len(rest))]...)
}

// treeUse adds up a process, its group and everything they started, and returns their pids.
func treeUse(ps []proc, root int) (cpu float64, mem int64, seen map[int]bool) {
	children := map[int][]proc{}
	var queue []proc
	for _, p := range ps {
		children[p.ppid] = append(children[p.ppid], p)
		if p.pid == root || p.pgid == root {
			queue = append(queue, p)
		}
	}
	seen = map[int]bool{}
	for len(queue) > 0 {
		p := queue[0]
		queue = queue[1:]
		if seen[p.pid] {
			continue
		}
		seen[p.pid] = true
		cpu += p.cpu
		mem += p.mem
		queue = append(queue, children[p.pid]...)
	}
	return
}

var vmLine = regexp.MustCompile(`(?m)^"?([^":]+)"?:\s+(\d+)\.?$`)

// parseVMStat is the used memory as Activity Monitor counts it: app memory, wired and compressed.
func parseVMStat(out string) int64 {
	page := int64(4096)
	if m := regexp.MustCompile(`page size of (\d+) bytes`).FindStringSubmatch(out); m != nil {
		page, _ = strconv.ParseInt(m[1], 10, 64)
	}
	n := map[string]int64{}
	for _, m := range vmLine.FindAllStringSubmatch(out, -1) {
		n[m[1]], _ = strconv.ParseInt(m[2], 10, 64)
	}
	return page * (n["Anonymous pages"] - n["Pages purgeable"] + n["Pages wired down"] + n["Pages occupied by compressor"])
}

func memory() (used, total int64) {
	if raw, err := os.ReadFile("/proc/meminfo"); err == nil {
		n := map[string]int64{}
		for _, line := range strings.Split(string(raw), "\n") {
			if f := strings.Fields(line); len(f) >= 2 {
				n[f[0]], _ = strconv.ParseInt(f[1], 10, 64)
			}
		}
		return (n["MemTotal:"] - n["MemAvailable:"]) * 1024, n["MemTotal:"] * 1024
	}
	size, _ := exec.Command("sysctl", "-n", "hw.memsize").Output()
	total, _ = strconv.ParseInt(strings.TrimSpace(string(size)), 10, 64)
	stat, err := exec.Command("vm_stat").Output()
	if err != nil {
		return 0, total
	}
	return parseVMStat(string(stat)), total
}

// statTicks is the CPU time in a line of /proc/<pid>/stat, in hundredths of a second. The name before it is
// in brackets and can hold spaces and brackets itself.
func statTicks(stat string) (int64, bool) {
	f := strings.Fields(stat[strings.LastIndex(stat, ")")+1:])
	if len(f) < 13 {
		return 0, false
	}
	user, e1 := strconv.ParseInt(f[11], 10, 64)
	system, e2 := strconv.ParseInt(f[12], 10, 64)
	return user + system, e1 == nil && e2 == nil
}

func readTicks(ps []proc) map[int]int64 {
	ticks := map[int]int64{}
	for _, p := range ps {
		raw, _ := os.ReadFile("/proc/" + strconv.Itoa(p.pid) + "/stat")
		if t, ok := statTicks(string(raw)); ok {
			ticks[p.pid] = t
		}
	}
	return ticks
}

// recentCPU replaces what ps says on Linux, an average over a process's whole life, by what it used since
// the last sample. A process that is new since then keeps its average, which is as recent.
func recentCPU(ps []proc, now, before map[int]int64, seconds float64) {
	for i, p := range ps {
		t, ok := now[p.pid]
		old, had := before[p.pid]
		if ok && had && t >= old && seconds > 0 {
			ps[i].cpu = float64(t-old) / seconds
		}
	}
}

// sample measures once. pids are the running services' processes.
func (u *Usage) sample(pids map[string]int, known map[string]bool) error {
	cmd := exec.Command("ps", "-axo", "pid=,ppid=,pgid=,%cpu=,rss=,comm=") // comm, not args: arguments can hold secrets
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, err := cmd.Output()
	if err != nil {
		return err
	}
	ps := parsePS(string(out))
	used, total := memory()
	var fs syscall.Statfs_t
	_ = syscall.Statfs("/", &fs)

	now := time.Now().Unix()
	u.mu.Lock()
	defer u.mu.Unlock()
	if runtime.GOOS == "linux" {
		ticks, at := readTicks(ps), time.Now()
		recentCPU(ps, ticks, u.ticks, at.Sub(u.ticksAt).Seconds())
		u.ticks, u.ticksAt = ticks, at
	}
	cpu := 0.0
	for _, p := range ps {
		cpu += p.cpu
	}
	u.host.CPU = min(100, cpu/float64(u.host.CPUs))
	u.host.Mem, u.host.MemTotal = used, total
	u.host.DiskTotal = int64(fs.Blocks) * int64(fs.Bsize)
	u.host.Disk = u.host.DiskTotal - int64(fs.Bavail)*int64(fs.Bsize)

	u.last = map[string]Sample{}
	owner := map[int]string{}
	for id, pid := range pids {
		c, m, tree := treeUse(ps, pid)
		for p := range tree {
			owner[p] = id
		}
		if m == 0 { // it ended between the list and ps
			continue
		}
		s := u.services[id]
		if s == nil {
			s = &series{}
			u.services[id] = s
		}
		u.last[id] = Sample{now, tenth(c), m}
		s.add(u.last[id])
	}
	u.host.Top = topUse(ps, owner, 8)
	for id := range u.services {
		if !known[id] {
			delete(u.services, id)
		}
	}
	return nil
}

func tenth(f float64) float64 { return math.Round(f*10) / 10 }

func (u *Usage) Host() HostView {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.host
}

// fill adds the newest measurement to a view.
func (u *Usage) fill(v *View) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if s, ok := u.last[v.ID]; ok && v.Pid != 0 {
		v.Use = &s
	}
}

// History returns the samples of a service.
func (u *Usage) History(id string, day bool) []Sample {
	u.mu.Lock()
	defer u.mu.Unlock()
	s := u.services[id]
	if s == nil {
		return []Sample{}
	}
	if day {
		return append([]Sample{}, s.coarse...)
	}
	return append([]Sample{}, s.fine...)
}

// inDocker matches a service whose work happens in a container, where the process here is only the client.
var inDocker = regexp.MustCompile(`\bdocker(\s+|-)(run|compose)\b`)

// sampleLoop measures for as long as Ostler runs.
func (h *Hub) sampleLoop() {
	failed := false
	for {
		pids, known := map[string]int{}, map[string]bool{}
		for _, v := range h.views() {
			known[v.ID] = true
			if v.Pid != 0 && !v.Docker {
				pids[v.ID] = v.Pid
			}
		}
		if err := h.usage.sample(pids, known); err != nil && !failed {
			failed = true
			log.Printf("usage: %v", err)
		}
		time.Sleep(sampleEvery)
	}
}
