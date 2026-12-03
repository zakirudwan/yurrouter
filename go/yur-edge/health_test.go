package main

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// edgeFull seperti testEdge tapi cfg bisa diubah + edge-nya
// dikembalikan supaya test bisa memanggil prober manual.
func edgeFull(t *testing.T, upstreamURL string, mutate func(*config)) (*edge, *httptest.Server) {
	t.Helper()
	u, err := url.Parse(upstreamURL)
	if err != nil {
		t.Fatal(err)
	}
	cfg := config{
		listen:          "127.0.0.1:0",
		upstream:        u,
		readyTimeout:    time.Second,
		breakerCooldown: 30 * time.Second,
	}
	if mutate != nil {
		mutate(&cfg)
	}
	e := newEdge(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	srv := httptest.NewServer(e.handler())
	t.Cleanup(srv.Close)
	return e, srv
}

func TestCircuitBreakerStateMachine(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	b := newCircuitBreaker(3, 30*time.Second, func() time.Time { return now })
	if b == nil {
		t.Fatal("threshold 3 harus membuat breaker")
	}
	if newCircuitBreaker(0, time.Second, time.Now) != nil {
		t.Fatal("threshold 0 = breaker mati (nil)")
	}
	// Dua kegagalan: masih tertutup.
	b.recordFailure()
	b.recordFailure()
	if ok, _ := b.allow(); !ok {
		t.Fatal("di bawah threshold harus lolos")
	}
	// Kegagalan ketiga membuka.
	b.recordFailure()
	if ok, retry := b.allow(); ok || retry <= 0 || retry > 30*time.Second {
		t.Fatalf("terbuka harus menolak dengan retryAfter, ok=%v retry=%v", ok, retry)
	}
	if snap := b.snapshot(); snap.State != "open" || snap.Trips != 1 || snap.Rejected != 1 {
		t.Fatalf("snapshot terbuka salah: %+v", snap)
	}
	// Cooldown lewat: satu half-open lolos, berikutnya ditolak
	// selama uji belum selesai.
	now = now.Add(31 * time.Second)
	if ok, _ := b.allow(); !ok {
		t.Fatal("half-open pertama harus lolos")
	}
	if ok, _ := b.allow(); ok {
		t.Fatal("half-open kedua harus ditolak selagi uji jalan")
	}
	// Uji gagal: terbuka lagi, trip kedua.
	b.recordFailure()
	if snap := b.snapshot(); snap.State != "open" || snap.Trips != 2 {
		t.Fatalf("setelah uji gagal harus terbuka lagi: %+v", snap)
	}
	// Uji berikutnya sukses: tertutup, hitungan kegagalan nol.
	now = now.Add(31 * time.Second)
	if ok, _ := b.allow(); !ok {
		t.Fatal("half-open setelah cooldown kedua harus lolos")
	}
	b.recordSuccess()
	if snap := b.snapshot(); snap.State != "closed" || snap.ConsecutiveFailures != 0 {
		t.Fatalf("setelah sukses harus tertutup bersih: %+v", snap)
	}
	if ok, _ := b.allow(); !ok {
		t.Fatal("tertutup harus lolos")
	}
}

func TestProberRecordsUpAndDown(t *testing.T) {
	up := upstream(t)
	e, _ := edgeFull(t, up.URL, func(cfg *config) { cfg.probeInterval = time.Minute })
	if e.prober == nil {
		t.Fatal("probeInterval > 0 harus membuat prober")
	}
	if !e.prober.probeOnce(context.Background()) {
		t.Fatal("probe ke upstream sehat harus sukses")
	}
	snap := e.health.snapshot("x")
	if snap.State != healthUp || snap.LastStatus != 200 || snap.ProbesTotal != 1 ||
		snap.LastProbeAt == nil || snap.LastLatencyMs == nil {
		t.Fatalf("snapshot up salah: %+v", snap)
	}

	// Upstream mati: down + kategori galat, bukan URL mentah.
	dead := upstream(t)
	dead.Close()
	e2, _ := edgeFull(t, dead.URL, func(cfg *config) { cfg.probeInterval = time.Minute })
	if e2.prober.probeOnce(context.Background()) {
		t.Fatal("probe ke upstream mati harus gagal")
	}
	snap = e2.health.snapshot("x")
	if snap.State != healthDown || snap.ConsecutiveFailures != 1 ||
		snap.LastError != "tidak terjangkau" {
		t.Fatalf("snapshot down salah: %+v", snap)
	}
}

func TestProberNon2xxIsDown(t *testing.T) {
	sick := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	t.Cleanup(sick.Close)
	e, _ := edgeFull(t, sick.URL, func(cfg *config) { cfg.probeInterval = time.Minute })
	if e.prober.probeOnce(context.Background()) {
		t.Fatal("health 503 harus dihitung down")
	}
	snap := e.health.snapshot("x")
	if snap.State != healthDown || snap.LastStatus != 503 || snap.LastError != "status 503" {
		t.Fatalf("snapshot sakit salah: %+v", snap)
	}
}

func TestStatuszShape(t *testing.T) {
	up := upstream(t)
	e, srv := edgeFull(t, up.URL, func(cfg *config) { cfg.probeInterval = time.Minute })

	// Belum diprobe: unknown, lastProbeAt null, tetap 200.
	resp, err := http.Get(srv.URL + "/statusz")
	if err != nil {
		t.Fatal(err)
	}
	var body statuszResponse
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || body.Status != "unknown" ||
		body.Upstream.State != healthUnknown || body.Upstream.LastProbeAt != nil {
		t.Fatalf("statusz awal salah: %d %+v", resp.StatusCode, body)
	}
	if body.CircuitBreaker.Enabled || body.CircuitBreaker.State != "disabled" {
		t.Fatalf("breaker default harus mati: %+v", body.CircuitBreaker)
	}

	// Setelah probe + satu request proxy: ok, hitungan terisi.
	e.prober.probeOnce(context.Background())
	resp, err = http.Get(srv.URL + "/echo")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	resp, err = http.Get(srv.URL + "/statusz")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body.Status != "ok" || body.Upstream.State != healthUp ||
		body.Upstream.ProbesTotal != 1 || body.Requests.Total < 2 ||
		body.Requests.ByClass["2xx"] < 2 || body.UptimeSeconds < 0 {
		t.Fatalf("statusz setelah probe salah: %+v", body)
	}
	// Host saja, tanpa skema.
	if strings.Contains(body.Upstream.Host, "://") {
		t.Fatalf("host upstream bocor skema: %q", body.Upstream.Host)
	}
}

func TestBreakerRejectsFastWhenUpstreamDown(t *testing.T) {
	dead := upstream(t)
	dead.Close()
	_, srv := edgeFull(t, dead.URL, func(cfg *config) { cfg.breakerThreshold = 1 })

	// Request pertama menembus dan gagal transport: 502.
	resp, err := http.Get(srv.URL + "/echo")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("request pertama status %d, mau 502", resp.StatusCode)
	}
	// Breaker terbuka: 503 cepat + Retry-After + tipe jelas.
	resp, err = http.Get(srv.URL + "/echo")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("request kedua status %d, mau 503", resp.StatusCode)
	}
	if resp.Header.Get("Retry-After") == "" ||
		!strings.Contains(string(body), "yur_edge_circuit_open") {
		t.Fatalf("503 breaker tidak lengkap: retry=%q body=%s",
			resp.Header.Get("Retry-After"), body)
	}
	// Jalur edge tetap menjawab saat breaker terbuka.
	for _, path := range []string{"/healthz", "/statusz", "/metrics"} {
		resp, err = http.Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s status %d saat breaker terbuka", path, resp.StatusCode)
		}
	}
}

func TestBreakerOffByDefaultKeeps502(t *testing.T) {
	dead := upstream(t)
	dead.Close()
	_, srv := edgeFull(t, dead.URL, nil)
	for i := 0; i < 2; i++ {
		resp, err := http.Get(srv.URL + "/echo")
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadGateway {
			t.Fatalf("tanpa breaker request %d status %d, mau 502", i, resp.StatusCode)
		}
	}
}

func TestMetricsUpstreamGaugeAfterProbe(t *testing.T) {
	up := upstream(t)
	e, srv := edgeFull(t, up.URL, func(cfg *config) {
		cfg.probeInterval = time.Minute
		cfg.breakerThreshold = 3
	})
	e.prober.probeOnce(context.Background())
	resp, err := http.Get(srv.URL + "/metrics")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	text := string(body)
	for _, want := range []string{
		"yur_edge_upstream_up 1",
		"yur_edge_upstream_probe_latency_ms",
		"yur_edge_circuit_breaker_open 0",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("metrik %q tidak ada:\n%s", want, text)
		}
	}
}

func TestLoadConfigProbeBreaker(t *testing.T) {
	env := map[string]string{
		"YUR_EDGE_PROBE_INTERVAL_SEC":   "5",
		"YUR_EDGE_BREAKER_THRESHOLD":    "3",
		"YUR_EDGE_BREAKER_COOLDOWN_SEC": "45",
	}
	cfg, err := loadConfig(func(k string) string { return env[k] })
	if err != nil {
		t.Fatal(err)
	}
	if cfg.probeInterval != 5*time.Second || cfg.breakerThreshold != 3 ||
		cfg.breakerCooldown != 45*time.Second {
		t.Fatalf("config probe/breaker salah: %+v", cfg)
	}
	// Default: probe 15 dtk, breaker mati, cooldown 30 dtk.
	cfg, err = loadConfig(func(string) string { return "" })
	if err != nil {
		t.Fatal(err)
	}
	if cfg.probeInterval != 15*time.Second || cfg.breakerThreshold != 0 ||
		cfg.breakerCooldown != 30*time.Second {
		t.Fatalf("default probe/breaker berubah: %+v", cfg)
	}
	for _, bad := range []map[string]string{
		{"YUR_EDGE_PROBE_INTERVAL_SEC": "-1"},
		{"YUR_EDGE_PROBE_INTERVAL_SEC": "99999"},
		{"YUR_EDGE_BREAKER_THRESHOLD": "-2"},
		{"YUR_EDGE_BREAKER_COOLDOWN_SEC": "0"},
		{"YUR_EDGE_BREAKER_COOLDOWN_SEC": "abc"},
	} {
		if _, err := loadConfig(func(k string) string { return bad[k] }); err == nil {
			t.Fatalf("config buruk %v harus error", bad)
		}
	}
}
