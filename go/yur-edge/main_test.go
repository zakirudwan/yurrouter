package main

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func testEdge(t *testing.T, upstreamURL string, ratePerMin int) *httptest.Server {
	t.Helper()
	u, err := url.Parse(upstreamURL)
	if err != nil {
		t.Fatal(err)
	}
	cfg := config{
		listen:       "127.0.0.1:0",
		upstream:     u,
		ratePerMin:   ratePerMin,
		rateBurst:    ratePerMin,
		readyTimeout: time.Second,
	}
	e := newEdge(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	srv := httptest.NewServer(e.handler())
	t.Cleanup(srv.Close)
	return srv
}

func upstream(t *testing.T) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("/v1/chat/completions", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"id\":\"1\"}\n\n"))
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
	})
	mux.HandleFunc("/echo", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("host=" + r.Host + " xff=" + r.Header.Get("X-Forwarded-For")))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func TestProxyPassesThroughAndSetsRequestID(t *testing.T) {
	up := upstream(t)
	edge := testEdge(t, up.URL, 0)

	resp, err := http.Post(edge.URL+"/v1/chat/completions", "application/json",
		strings.NewReader(`{"model":"x","stream":true}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status %d", resp.StatusCode)
	}
	if !strings.Contains(string(body), "[DONE]") {
		t.Fatalf("body SSE tidak utuh: %q", body)
	}
	if resp.Header.Get("X-Request-Id") == "" {
		t.Fatal("X-Request-Id tidak diset")
	}
}

func TestHealthReadyMetrics(t *testing.T) {
	up := upstream(t)
	edge := testEdge(t, up.URL, 0)

	for _, path := range []string{"/healthz", "/readyz"} {
		resp, err := http.Get(edge.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s status %d", path, resp.StatusCode)
		}
	}
	// Satu request proxy supaya metrik terisi.
	resp, err := http.Get(edge.URL + "/echo")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	resp, err = http.Get(edge.URL + "/metrics")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	text := string(body)
	if !strings.Contains(text, `yur_edge_requests_total{class="2xx"}`) {
		t.Fatalf("metrik 2xx tidak ada:\n%s", text)
	}
	if !strings.Contains(text, "yur_edge_request_duration_ms_count") {
		t.Fatalf("histogram tidak ada:\n%s", text)
	}
}

func TestReadyFailsWhenUpstreamDown(t *testing.T) {
	up := upstream(t)
	up.Close() // upstream mati sebelum edge dibuat
	edge := testEdge(t, up.URL, 0)

	resp, err := http.Get(edge.URL + "/readyz")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("readyz status %d, mau 503", resp.StatusCode)
	}
	// healthz tetap hidup walau upstream mati.
	resp, err = http.Get(edge.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("healthz status %d, mau 200", resp.StatusCode)
	}
	// Proxy ke upstream mati = 502 JSON, bukan koneksi putus.
	resp, err = http.Get(edge.URL + "/echo")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("proxy status %d, mau 502", resp.StatusCode)
	}
}

func TestRateLimitPerIP(t *testing.T) {
	up := upstream(t)
	edge := testEdge(t, up.URL, 2) // burst 2

	var last int
	for i := 0; i < 3; i++ {
		resp, err := http.Get(edge.URL + "/echo")
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		last = resp.StatusCode
		if i < 2 && last != http.StatusOK {
			t.Fatalf("request %d status %d, mau 200", i, last)
		}
	}
	if last != http.StatusTooManyRequests {
		t.Fatalf("request ketiga status %d, mau 429", last)
	}
	// healthz tidak ikut rate limit.
	resp, err := http.Get(edge.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("healthz status %d saat rate limit habis", resp.StatusCode)
	}
}

func TestRateLimiterRefill(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	lim := newRateLimiter(60, 1, func() time.Time { return now })
	if ok, _ := lim.allow("1.2.3.4"); !ok {
		t.Fatal("token pertama harus lolos")
	}
	if ok, retry := lim.allow("1.2.3.4"); ok || retry <= 0 {
		t.Fatalf("token kedua harus ditolak dengan retryAfter, ok=%v retry=%v", ok, retry)
	}
	if ok, _ := lim.allow("5.6.7.8"); !ok {
		t.Fatal("IP lain tidak boleh ikut tertahan")
	}
	now = now.Add(2 * time.Second) // 60/menit = 1 token/detik
	if ok, _ := lim.allow("1.2.3.4"); !ok {
		t.Fatal("setelah refill harus lolos")
	}
}

func TestLoadConfigValidation(t *testing.T) {
	env := map[string]string{"YUR_EDGE_UPSTREAM": "bukan-url"}
	if _, err := loadConfig(func(k string) string { return env[k] }); err == nil {
		t.Fatal("upstream tidak valid harus error")
	}
	env = map[string]string{"YUR_EDGE_RATE_PER_MIN": "-5"}
	if _, err := loadConfig(func(k string) string { return env[k] }); err == nil {
		t.Fatal("rate negatif harus error")
	}
	cfg, err := loadConfig(func(string) string { return "" })
	if err != nil {
		t.Fatal(err)
	}
	if cfg.listen != "127.0.0.1:20130" || cfg.upstream.String() != "http://127.0.0.1:20129" {
		t.Fatalf("default berubah: %+v", cfg)
	}
}
