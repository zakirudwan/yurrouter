package main

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Ring buffer log request opt-in (YUR_EDGE_LOG_RING = entri,
// default 0 = mati) + GET /logz?q=&status=&method=&limit=. N
// request terakhir di memori saja (log stderr susah digali di
// Termux/HP; hilang saat restart). /logz membuka IP + path ke
// penjangkau port: nyalakan hanya di listen tepercaya (startup
// memperingatkan listen non-loopback). Query tidak disimpan.

type logEntry struct {
	At     string `json:"at"`
	ID     string `json:"id"`
	Method string `json:"method"`
	Path   string `json:"path"`
	Status int    `json:"status"`
	Bytes  int64  `json:"bytes"`
	Ms     int64  `json:"ms"`
	IP     string `json:"ip"`
	Cache  string `json:"cache,omitempty"` // hit | miss | ""
}

type requestLogRing struct {
	mu      sync.Mutex
	buf     []logEntry
	next    int // posisi tulis berikutnya
	filled  bool
	dropped uint64 // entri tertimpa karena ring penuh
}

func newRequestLogRing(capacity int) *requestLogRing {
	if capacity <= 0 {
		return nil
	}
	return &requestLogRing{buf: make([]logEntry, capacity)}
}

func (r *requestLogRing) add(e logEntry) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.filled {
		r.dropped++
	}
	r.buf[r.next] = e
	r.next++
	if r.next == len(r.buf) {
		r.next = 0
		r.filled = true
	}
}

// entries salinan terbaru-dulu.
func (r *requestLogRing) entries() []logEntry {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := r.next
	if r.filled {
		n = len(r.buf)
	}
	out := make([]logEntry, 0, n)
	for i := 0; i < n; i++ {
		idx := r.next - 1 - i
		if idx < 0 {
			idx += len(r.buf)
		}
		out = append(out, r.buf[idx])
	}
	return out
}

type logRingSnapshot struct {
	Enabled  bool   `json:"enabled"`
	Capacity int    `json:"capacity"`
	Entries  int    `json:"entries"`
	Dropped  uint64 `json:"dropped"`
}

func (r *requestLogRing) snapshot() *logRingSnapshot {
	if r == nil {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	n := r.next
	if r.filled {
		n = len(r.buf)
	}
	return &logRingSnapshot{
		Enabled: true, Capacity: len(r.buf), Entries: n, Dropped: r.dropped,
	}
}

func matchStatus(filter string, status int) bool {
	if strings.HasSuffix(filter, "xx") {
		return statusClass(status) == filter
	}
	n, err := strconv.Atoi(filter)
	return err == nil && n == status
}

func validStatusFilter(filter string) bool {
	switch filter {
	case "2xx", "3xx", "4xx", "5xx", "other":
		return true
	}
	n, err := strconv.Atoi(filter)
	return err == nil && n >= 100 && n <= 599
}

// handleLogz hanya terdaftar bila ring aktif; bila mati /logz
// diteruskan ke upstream seperti path lain.
func (e *edge) handleLogz(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit := 100
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 1000 {
			badQuery(w, "limit tidak valid (1..1000)")
			return
		}
		limit = n
	}
	statusFilter := q.Get("status")
	if statusFilter != "" && !validStatusFilter(statusFilter) {
		badQuery(w, "status tidak valid (mis. 502 atau 5xx)")
		return
	}
	needle := strings.ToLower(q.Get("q"))
	method := strings.ToUpper(q.Get("method"))

	matched := make([]logEntry, 0, limit)
	total := 0
	for _, entry := range e.logRing.entries() {
		if method != "" && entry.Method != method {
			continue
		}
		if statusFilter != "" && !matchStatus(statusFilter, entry.Status) {
			continue
		}
		if needle != "" {
			hay := strings.ToLower(entry.Path + " " + entry.Method + " " +
				entry.ID + " " + entry.IP + " " + entry.Cache)
			if !strings.Contains(hay, needle) {
				continue
			}
		}
		total++
		if len(matched) < limit {
			matched = append(matched, entry)
		}
	}
	snap := e.logRing.snapshot()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"entries":  matched,
		"matched":  total,
		"returned": len(matched),
		"capacity": snap.Capacity,
		"dropped":  snap.Dropped,
	})
}

// recordLog: satu request selesai ke ring (no-op bila mati),
// termasuk penolakan breaker/rate-limit — itu yang dicari saat debug.
func (e *edge) recordLog(reqID string, r *http.Request, status int, bytes int64, elapsed time.Duration, cache string) {
	if e.logRing == nil {
		return
	}
	e.logRing.add(logEntry{
		At:     time.Now().UTC().Format(time.RFC3339),
		ID:     reqID,
		Method: r.Method,
		Path:   r.URL.Path, // tanpa query: bisa memuat token
		Status: status,
		Bytes:  bytes,
		Ms:     elapsed.Milliseconds(),
		IP:     clientIP(r),
		Cache:  cache,
	})
}

func badQuery(w http.ResponseWriter, message string) {
	writeJSON(w, http.StatusBadRequest, map[string]any{
		"error": map[string]any{"message": message, "type": "yur_edge_bad_query"},
	})
}
