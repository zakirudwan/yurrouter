package main

import (
	"fmt"
	"io"
	"sync"
	"time"
)

// metrics hitungan request per kelas status + histogram latensi
// kasar, format teks Prometheus. Sengaja tanpa label path/model:
// kardinalitas tak terbatas di label adalah cara klasik membuat
// Prometheus tumbang; rincian per model sudah ada di dashboard.
type metrics struct {
	mu      sync.Mutex
	byClass map[string]uint64 // "2xx".."5xx", "other"
	buckets []uint64          // kumulatif per batas latensi
	sumMs   float64
	count   uint64
	started time.Time
}

var latencyBoundsMs = []float64{10, 50, 100, 250, 500, 1000, 2500, 5000, 15000, 60000}

func newMetrics() *metrics {
	return &metrics{
		byClass: make(map[string]uint64),
		buckets: make([]uint64, len(latencyBoundsMs)),
		started: time.Now(),
	}
}

func statusClass(status int) string {
	switch {
	case status >= 200 && status < 300:
		return "2xx"
	case status >= 300 && status < 400:
		return "3xx"
	case status >= 400 && status < 500:
		return "4xx"
	case status >= 500 && status < 600:
		return "5xx"
	default:
		return "other"
	}
}

func (m *metrics) observe(status int, elapsed time.Duration) {
	ms := float64(elapsed) / float64(time.Millisecond)
	m.mu.Lock()
	defer m.mu.Unlock()
	m.byClass[statusClass(status)]++
	m.count++
	m.sumMs += ms
	for i, bound := range latencyBoundsMs {
		if ms <= bound {
			m.buckets[i]++
		}
	}
}

// snapshot salinan hitungan untuk /statusz (JSON), tanpa
// mengunci pemanggil ke struktur internal.
func (m *metrics) snapshot() (uint64, map[string]uint64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	byClass := make(map[string]uint64, len(m.byClass))
	for class, n := range m.byClass {
		byClass[class] = n
	}
	return m.count, byClass
}

func (m *metrics) writePrometheus(w io.Writer) {
	m.mu.Lock()
	defer m.mu.Unlock()
	fmt.Fprintln(w, "# HELP yur_edge_requests_total Request lewat yur-edge per kelas status.")
	fmt.Fprintln(w, "# TYPE yur_edge_requests_total counter")
	for _, class := range []string{"2xx", "3xx", "4xx", "5xx", "other"} {
		fmt.Fprintf(w, "yur_edge_requests_total{class=%q} %d\n", class, m.byClass[class])
	}
	fmt.Fprintln(w, "# HELP yur_edge_request_duration_ms Latensi request yur-edge (ms).")
	fmt.Fprintln(w, "# TYPE yur_edge_request_duration_ms histogram")
	for i, bound := range latencyBoundsMs {
		fmt.Fprintf(w, "yur_edge_request_duration_ms_bucket{le=%q} %d\n",
			fmt.Sprintf("%g", bound), m.buckets[i])
	}
	fmt.Fprintf(w, "yur_edge_request_duration_ms_bucket{le=\"+Inf\"} %d\n", m.count)
	fmt.Fprintf(w, "yur_edge_request_duration_ms_sum %g\n", m.sumMs)
	fmt.Fprintf(w, "yur_edge_request_duration_ms_count %d\n", m.count)
	fmt.Fprintln(w, "# HELP yur_edge_uptime_seconds Umur proses yur-edge.")
	fmt.Fprintln(w, "# TYPE yur_edge_uptime_seconds gauge")
	fmt.Fprintf(w, "yur_edge_uptime_seconds %g\n", time.Since(m.started).Seconds())
}
