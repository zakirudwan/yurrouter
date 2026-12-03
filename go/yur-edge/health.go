package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sync"
	"time"
)

// Kesehatan upstream + circuit breaker.
//
// Dua mekanisme yang saling mengisi, keduanya opt-in secara
// perilaku proxy:
//
//   - Prober berkala (default 15 dtk, 0 = mati) menembak
//     GET /api/health upstream dan menyimpan hasil terakhir
//     (up/down, latensi, status, kegagalan beruntun). Hasilnya
//     dibaca /statusz dan gauge /metrics TANPA menembak upstream
//     lagi — beda dengan /readyz yang selalu cek segar. Prober
//     sendiri tidak mengubah jalur proxy sama sekali.
//   - Circuit breaker (default MATI, nyalakan dengan
//     YUR_EDGE_BREAKER_THRESHOLD > 0): setelah N kegagalan
//     beruntun (probe gagal atau transport proxy gagal), request
//     proxy ditolak cepat 503 + Retry-After selama cooldown,
//     alih-alih menunggu timeout dial/header upstream yang mati.
//     Sesudah cooldown, satu request half-open diteruskan sebagai
//     uji: upstream menjawab (status berapa pun = proses hidup)
//     menutup breaker; transport gagal membukanya lagi. Probe
//     sukses juga menutup breaker, probe gagal saat terbuka
//     memperpanjang cooldown dari kegagalan terakhir.
//
// Yang TIDAK dihitung kegagalan: respons 5xx dari upstream itu
// sendiri (mis. provider LLM error di balik YurRouter) — proses
// YurRouter-nya hidup, dan memutus semua request karena satu
// provider error justru memperparah. Breaker ini soal upstream
// mati, bukan soal kualitas respons.

// --- Circuit breaker ---

type breakerState int

const (
	breakerClosed breakerState = iota
	breakerOpen
	breakerHalfOpen
)

func (s breakerState) String() string {
	switch s {
	case breakerOpen:
		return "open"
	case breakerHalfOpen:
		return "half-open"
	default:
		return "closed"
	}
}

type circuitBreaker struct {
	mu        sync.Mutex
	threshold int
	cooldown  time.Duration
	now       func() time.Time

	state               breakerState
	consecutiveFailures int
	openedAt            time.Time
	halfOpenInFlight    bool
	trips               uint64
	rejected            uint64
}

func newCircuitBreaker(threshold int, cooldown time.Duration, now func() time.Time) *circuitBreaker {
	if threshold <= 0 {
		return nil
	}
	if cooldown <= 0 {
		cooldown = 30 * time.Second
	}
	return &circuitBreaker{threshold: threshold, cooldown: cooldown, now: now}
}

// allow memutuskan request proxy boleh diteruskan. Saat terbuka
// dan cooldown belum lewat, retryAfter = sisa cooldown. Saat
// half-open hanya SATU request uji yang lolos; sisanya ditolak
// sampai hasil uji diketahui (recordSuccess/recordFailure).
func (b *circuitBreaker) allow() (bool, time.Duration) {
	b.mu.Lock()
	defer b.mu.Unlock()
	switch b.state {
	case breakerClosed:
		return true, 0
	case breakerOpen:
		elapsed := b.now().Sub(b.openedAt)
		if elapsed >= b.cooldown {
			b.state = breakerHalfOpen
			b.halfOpenInFlight = true
			return true, 0
		}
		b.rejected++
		return false, b.cooldown - elapsed
	default: // half-open
		if b.halfOpenInFlight {
			b.rejected++
			return false, time.Second
		}
		b.halfOpenInFlight = true
		return true, 0
	}
}

func (b *circuitBreaker) recordSuccess() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.state = breakerClosed
	b.consecutiveFailures = 0
	b.halfOpenInFlight = false
}

func (b *circuitBreaker) recordFailure() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.consecutiveFailures++
	b.halfOpenInFlight = false
	if b.state == breakerHalfOpen || b.consecutiveFailures >= b.threshold {
		if b.state != breakerOpen {
			b.trips++
		}
		b.state = breakerOpen
		b.openedAt = b.now()
	}
}

type breakerSnapshot struct {
	Enabled             bool    `json:"enabled"`
	State               string  `json:"state"`
	Threshold           int     `json:"threshold,omitempty"`
	CooldownSeconds     float64 `json:"cooldownSeconds,omitempty"`
	ConsecutiveFailures int     `json:"consecutiveFailures"`
	Trips               uint64  `json:"trips"`
	Rejected            uint64  `json:"rejected"`
}

func (b *circuitBreaker) snapshot() breakerSnapshot {
	if b == nil {
		return breakerSnapshot{Enabled: false, State: "disabled"}
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	return breakerSnapshot{
		Enabled:             true,
		State:               b.state.String(),
		Threshold:           b.threshold,
		CooldownSeconds:     b.cooldown.Seconds(),
		ConsecutiveFailures: b.consecutiveFailures,
		Trips:               b.trips,
		Rejected:            b.rejected,
	}
}

func (b *circuitBreaker) isOpen() bool {
	if b == nil {
		return false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.state == breakerOpen
}

// --- Prober kesehatan upstream ---

const (
	healthUnknown = "unknown"
	healthUp      = "up"
	healthDown    = "down"
)

type upstreamHealth struct {
	mu                  sync.Mutex
	state               string
	lastProbeAt         time.Time
	lastLatency         time.Duration
	lastStatus          int
	consecutiveFailures int
	probesTotal         uint64
	probesFailed        uint64
	lastError           string
}

func newUpstreamHealth() *upstreamHealth {
	return &upstreamHealth{state: healthUnknown}
}

func (h *upstreamHealth) record(ok bool, status int, latency time.Duration, errKind string, at time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.lastProbeAt = at
	h.lastLatency = latency
	h.lastStatus = status
	h.probesTotal++
	if ok {
		h.state = healthUp
		h.consecutiveFailures = 0
		h.lastError = ""
	} else {
		h.state = healthDown
		h.consecutiveFailures++
		h.probesFailed++
		h.lastError = errKind
	}
}

type healthSnapshot struct {
	Host                string   `json:"host"`
	State               string   `json:"state"`
	LastProbeAt         *string  `json:"lastProbeAt"`
	LastLatencyMs       *float64 `json:"lastLatencyMs"`
	LastStatus          int      `json:"lastStatus,omitempty"`
	ConsecutiveFailures int      `json:"consecutiveFailures"`
	ProbesTotal         uint64   `json:"probesTotal"`
	ProbesFailed        uint64   `json:"probesFailed"`
	LastError           string   `json:"lastError,omitempty"`
}

func (h *upstreamHealth) snapshot(host string) healthSnapshot {
	h.mu.Lock()
	defer h.mu.Unlock()
	snap := healthSnapshot{
		Host:                host,
		State:               h.state,
		LastStatus:          h.lastStatus,
		ConsecutiveFailures: h.consecutiveFailures,
		ProbesTotal:         h.probesTotal,
		ProbesFailed:        h.probesFailed,
		LastError:           h.lastError,
	}
	if !h.lastProbeAt.IsZero() {
		at := h.lastProbeAt.UTC().Format(time.RFC3339)
		snap.LastProbeAt = &at
		ms := float64(h.lastLatency) / float64(time.Millisecond)
		snap.LastLatencyMs = &ms
	}
	return snap
}

type prober struct {
	client    *http.Client
	healthURL string
	interval  time.Duration
	health    *upstreamHealth
	breaker   *circuitBreaker
}

// probeOnce menembak /api/health sekali dan mencatat hasilnya.
// Jenis galat disimpan sebagai kategori kasar ("timeout" /
// "tidak terjangkau" / "status NNN"), bukan err.Error() mentah —
// pesan transport Go memuat URL upstream utuh, yang bisa membawa
// userinfo bila operator menaruh kredensial di YUR_EDGE_UPSTREAM.
func (p *prober) probeOnce(ctx context.Context) bool {
	start := time.Now()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.healthURL, nil)
	if err != nil {
		p.health.record(false, 0, time.Since(start), "URL health tidak valid", start)
		if p.breaker != nil {
			p.breaker.recordFailure()
		}
		return false
	}
	resp, err := p.client.Do(req)
	latency := time.Since(start)
	if err != nil {
		kind := "tidak terjangkau"
		var netErr net.Error
		if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
			kind = "timeout"
		}
		p.health.record(false, 0, latency, kind, start)
		if p.breaker != nil {
			p.breaker.recordFailure()
		}
		return false
	}
	// Buang body secukupnya supaya koneksi bisa dipakai ulang.
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	resp.Body.Close()
	ok := resp.StatusCode >= 200 && resp.StatusCode < 300
	kind := ""
	if !ok {
		kind = fmt.Sprintf("status %d", resp.StatusCode)
	}
	p.health.record(ok, resp.StatusCode, latency, kind, start)
	if p.breaker != nil {
		if ok {
			p.breaker.recordSuccess()
		} else {
			p.breaker.recordFailure()
		}
	}
	return ok
}

// run memprobe segera, lalu tiap interval, sampai ctx selesai.
// Dipanggil run() dengan ctx sinyal; tidak dimulai newEdge supaya
// test deterministik (probeOnce dipanggil manual di sana).
func (p *prober) run(ctx context.Context) {
	p.probeOnce(ctx)
	ticker := time.NewTicker(p.interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			p.probeOnce(ctx)
		}
	}
}

// --- /statusz ---

type statuszResponse struct {
	Status         string           `json:"status"` // ok | degraded | unknown
	Service        string           `json:"service"`
	UptimeSeconds  float64          `json:"uptimeSeconds"`
	Upstream       healthSnapshot   `json:"upstream"`
	CircuitBreaker breakerSnapshot  `json:"circuitBreaker"`
	Requests       requestsSnapshot `json:"requests"`
	// Omitempty: hanya muncul bila fiturnya aktif, supaya
	// konsumen statusz lama tidak melihat field kosong baru.
	AssetCache *cacheSnapshot   `json:"assetCache,omitempty"`
	LogRing    *logRingSnapshot `json:"logRing,omitempty"`
}

type requestsSnapshot struct {
	Total   uint64            `json:"total"`
	ByClass map[string]uint64 `json:"byClass"`
}

// handleStatusz melaporkan keadaan dari cache prober + hitungan
// request, selalu 200: ini laporan, bukan gerbang kesiapan
// (/readyz yang jadi gerbang, dan ia cek segar). Host upstream
// saja yang ditampilkan — skema/userinfo/path tidak ikut.
func (e *edge) handleStatusz(w http.ResponseWriter, r *http.Request) {
	up := e.health.snapshot(e.cfg.upstream.Host)
	status := "unknown"
	switch up.State {
	case healthUp:
		status = "ok"
	case healthDown:
		status = "degraded"
	}
	total, byClass := e.metrics.snapshot()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(statuszResponse{
		Status:         status,
		Service:        "yur-edge",
		UptimeSeconds:  time.Since(e.started).Seconds(),
		Upstream:       up,
		CircuitBreaker: e.breaker.snapshot(),
		Requests:       requestsSnapshot{Total: total, ByClass: byClass},
		AssetCache:     e.cache.snapshot(),
		LogRing:        e.logRing.snapshot(),
	})
}

// healthURLFor membangun URL /api/health dari upstream, sama
// seperti handleReady.
func healthURLFor(upstream *url.URL) string {
	return upstream.ResolveReference(&url.URL{Path: "/api/health"}).String()
}
