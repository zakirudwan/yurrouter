// yur-edge — sidecar reverse proxy opsional di depan YurRouter.
//
// Kenapa ada: server utama (Next.js, port 20129) tidak punya rate
// limit per IP di lapisan koneksi, metrik Prometheus di lapisan
// HTTP, atau endpoint health yang tetap menjawab saat event loop
// Node sibuk. Sidecar Go ini duduk di depan (mis. di belakang
// tunnel/reverse proxy publik) dan menyediakan ketiganya tanpa
// menyentuh jalur request utama:
//
//   - /healthz  : hidupnya sidecar sendiri (tidak menyentuh upstream)
//   - /readyz   : upstream /api/health menjawab 2xx dalam timeout
//     (cek segar tiap request)
//   - /statusz  : ringkasan JSON dari prober berkala (upstream
//     up/down, latensi probe terakhir, uptime, hitungan request,
//     keadaan circuit breaker) tanpa menembak upstream
//   - /metrics  : Prometheus text (hitungan request per kelas
//     status + histogram latensi kasar), hanya dari sidecar ini
//   - /logz     : pencarian ring buffer log request terakhir
//     (opt-in YUR_EDGE_LOG_RING, default mati — lihat logring.go)
//   - sisanya   : reverse proxy ke upstream, streaming SSE aman
//     (FlushInterval -1, tanpa timeout total — respons LLM bisa
//     mengalir ber menit-menit; yang dibatasi hanya waktu sampai
//     header pertama)
//
// Prober kesehatan berkala + circuit breaker ada di health.go:
// prober default jalan tiap 15 dtk (hanya mengisi /statusz +
// gauge, tidak mengubah jalur proxy); breaker default mati dan
// baru menolak cepat 503 saat upstream terbukti mati beruntun.
//
// Rate limit token-bucket per IP klien (default mati; nyalakan
// dengan YUR_EDGE_RATE_PER_MIN). IP klien diambil dari RemoteAddr,
// BUKAN X-Forwarded-For — header itu bisa dipalsukan klien;
// custom-server.js YurRouter punya aturan trust yang sama.
// Konsekuensinya: di belakang proxy publik, semua klien terlihat
// satu IP (IP proxy) — rate limit jadi global, bukan per klien.
// Itu disengaja dan didokumentasikan, bukan bug diam-diam.
//
// Konfigurasi lewat env:
//
//	YUR_EDGE_LISTEN        alamat dengar (default 127.0.0.1:20130)
//	YUR_EDGE_UPSTREAM      URL upstream (default http://127.0.0.1:20129)
//	YUR_EDGE_RATE_PER_MIN  token/menit per IP, 0 = mati (default 0)
//	YUR_EDGE_RATE_BURST    kapasitas bucket (default = per-menit)
//	YUR_EDGE_PROBE_INTERVAL_SEC  jeda probe /api/health, 0 = mati
//	                       (default 15)
//	YUR_EDGE_BREAKER_THRESHOLD   kegagalan beruntun sebelum breaker
//	                       membuka, 0 = mati (default 0)
//	YUR_EDGE_BREAKER_COOLDOWN_SEC  lama breaker terbuka sebelum
//	                       request half-open (default 30)
//	YUR_EDGE_ASSET_CACHE_MB  cache aset statis ETag/304, 0 = mati
//	                       (TTL/max-entry: ..._TTL_SEC/..._MAX_ENTRY_KB)
//	YUR_EDGE_LOG_RING  entri ring log + /logz, 0 = mati (default 0)

package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type config struct {
	listen               string
	upstream             *url.URL
	ratePerMin           int
	rateBurst            int
	readyTimeout         time.Duration
	probeInterval        time.Duration
	breakerThreshold     int
	breakerCooldown      time.Duration
	assetCacheMB         int
	assetCacheTTL        time.Duration
	assetCacheMaxEntryKB int
	logRing              int
}

// parseEnvInt membaca env bilangan bulat dalam [min, max];
// kosong = tidak diubah. Di luar rentang = error konfigurasi,
// bukan diam-diam dijepit — salah ketik operator harus terlihat.
func parseEnvInt(getenv func(string) string, name string, min, max int, dst *int) error {
	v := getenv(name)
	if v == "" {
		return nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < min || n > max {
		return fmt.Errorf("%s tidak valid: %q (mau %d..%d)", name, v, min, max)
	}
	*dst = n
	return nil
}

func loadConfig(getenv func(string) string) (config, error) {
	cfg := config{
		listen:               "127.0.0.1:20130",
		readyTimeout:         2 * time.Second,
		probeInterval:        15 * time.Second,
		breakerCooldown:      30 * time.Second,
		assetCacheTTL:        time.Hour,
		assetCacheMaxEntryKB: 1024,
	}
	if v := getenv("YUR_EDGE_LISTEN"); v != "" {
		cfg.listen = v
	}
	upstream := getenv("YUR_EDGE_UPSTREAM")
	if upstream == "" {
		upstream = "http://127.0.0.1:20129"
	}
	u, err := url.Parse(upstream)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return cfg, fmt.Errorf("YUR_EDGE_UPSTREAM tidak valid: %q", upstream)
	}
	cfg.upstream = u
	if v := getenv("YUR_EDGE_RATE_PER_MIN"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			return cfg, fmt.Errorf("YUR_EDGE_RATE_PER_MIN tidak valid: %q", v)
		}
		cfg.ratePerMin = n
	}
	cfg.rateBurst = cfg.ratePerMin
	if v := getenv("YUR_EDGE_RATE_BURST"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			return cfg, fmt.Errorf("YUR_EDGE_RATE_BURST tidak valid: %q", v)
		}
		cfg.rateBurst = n
	}
	probeSec := int(cfg.probeInterval / time.Second)
	if err := parseEnvInt(getenv, "YUR_EDGE_PROBE_INTERVAL_SEC", 0, 3600, &probeSec); err != nil {
		return cfg, err
	}
	cfg.probeInterval = time.Duration(probeSec) * time.Second
	if err := parseEnvInt(getenv, "YUR_EDGE_BREAKER_THRESHOLD", 0, 1000, &cfg.breakerThreshold); err != nil {
		return cfg, err
	}
	cooldownSec := int(cfg.breakerCooldown / time.Second)
	if err := parseEnvInt(getenv, "YUR_EDGE_BREAKER_COOLDOWN_SEC", 1, 3600, &cooldownSec); err != nil {
		return cfg, err
	}
	cfg.breakerCooldown = time.Duration(cooldownSec) * time.Second
	cacheTTLSec := int(cfg.assetCacheTTL / time.Second)
	for _, env := range []struct {
		name     string
		min, max int
		dst      *int
	}{
		{"YUR_EDGE_ASSET_CACHE_MB", 0, 256, &cfg.assetCacheMB},
		{"YUR_EDGE_ASSET_CACHE_TTL_SEC", 10, 86400, &cacheTTLSec},
		{"YUR_EDGE_ASSET_CACHE_MAX_ENTRY_KB", 16, 16384, &cfg.assetCacheMaxEntryKB},
		{"YUR_EDGE_LOG_RING", 0, 100000, &cfg.logRing},
	} {
		if err := parseEnvInt(getenv, env.name, env.min, env.max, env.dst); err != nil {
			return cfg, err
		}
	}
	cfg.assetCacheTTL = time.Duration(cacheTTLSec) * time.Second
	return cfg, nil
}

type edge struct {
	cfg     config
	proxy   *httputil.ReverseProxy
	limiter *rateLimiter
	metrics *metrics
	client  *http.Client
	log     *slog.Logger
	started time.Time
	health  *upstreamHealth
	breaker *circuitBreaker // nil = mati (default)
	prober  *prober         // nil = probe berkala mati
	cache   *assetCache     // nil = mati (default)
	logRing *requestLogRing // nil = mati (default)
}

func newEdge(cfg config, log *slog.Logger) *edge {
	e := &edge{
		cfg:     cfg,
		metrics: newMetrics(),
		// Proxy: nil — upstream lokal tidak boleh lewat proxy env
		// (transport proxy di bawah sudah begitu; client health
		// dulu memakai transport bawaan yang menghormati env).
		client: &http.Client{
			Timeout:   cfg.readyTimeout,
			Transport: &http.Transport{Proxy: nil},
		},
		log:     log,
		started: time.Now(),
		health:  newUpstreamHealth(),
		breaker: newCircuitBreaker(cfg.breakerThreshold, cfg.breakerCooldown, time.Now),
		cache:   newAssetCache(cfg.assetCacheMB, cfg.assetCacheTTL, cfg.assetCacheMaxEntryKB, time.Now),
		logRing: newRequestLogRing(cfg.logRing),
	}
	if cfg.ratePerMin > 0 {
		e.limiter = newRateLimiter(cfg.ratePerMin, cfg.rateBurst, time.Now)
	}
	if cfg.probeInterval > 0 {
		e.prober = &prober{
			client:    e.client,
			healthURL: healthURLFor(cfg.upstream),
			interval:  cfg.probeInterval,
			health:    e.health,
			breaker:   e.breaker,
		}
	}
	e.proxy = &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(cfg.upstream)
			// Host asli diteruskan: dashboard/cookie tidak boleh
			// melihat host upstream internal.
			r.Out.Host = r.In.Host
			r.SetXForwarded()
		},
		Transport: &http.Transport{
			Proxy: nil, // upstream lokal: jangan lewat proxy env
			DialContext: (&net.Dialer{
				Timeout: 5 * time.Second,
			}).DialContext,
			MaxIdleConns:        64,
			MaxIdleConnsPerHost: 64,
			IdleConnTimeout:     90 * time.Second,
			// Header pertama boleh lama (model berpikir), tapi
			// tidak tak terbatas. Body streaming tidak dibatasi.
			ResponseHeaderTimeout: 120 * time.Second,
			DisableCompression:    true, // SSE tidak boleh di-buffer kompresor
		},
		// -1 = flush setiap tulis: token SSE sampai ke klien
		// seketika, bukan menunggu buffer penuh.
		FlushInterval: -1,
		// Upstream menjawab (status berapa pun) = proses hidup:
		// tutup breaker. 5xx dari upstream bukan kegagalan
		// breaker — lihat health.go.
		ModifyResponse: func(resp *http.Response) error {
			if e.breaker != nil {
				e.breaker.recordSuccess()
			}
			if e.cache != nil && resp.Request != nil {
				e.cache.storeFromResponse(resp.Request, resp)
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if e.breaker != nil {
				e.breaker.recordFailure()
			}
			e.log.Warn("upstream gagal", "path", r.URL.Path, "err", err)
			writeJSON(w, http.StatusBadGateway, map[string]any{
				"error": map[string]any{
					"message": "upstream YurRouter tidak terjangkau",
					"type":    "yur_edge_upstream_unavailable",
				},
			})
		},
	}
	return e
}

// statusRecorder menangkap status + byte untuk metrik/log tanpa
// menghalangi Flush (SSE) — http.ResponseController membungkusnya.
type statusRecorder struct {
	http.ResponseWriter
	status int
	bytes  int64
}

func (s *statusRecorder) WriteHeader(code int) {
	if s.status == 0 {
		s.status = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(p []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	n, err := s.ResponseWriter.Write(p)
	s.bytes += int64(n)
	return n, err
}

func (s *statusRecorder) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

func writeJSON(w http.ResponseWriter, status int, body map[string]any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func newRequestID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b[:])
}

// clientIP dari RemoteAddr saja (lihat catatan X-Forwarded-For di
// kepala file).
func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func (e *edge) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "service": "yur-edge"})
	})
	mux.HandleFunc("GET /readyz", e.handleReady)
	mux.HandleFunc("GET /statusz", e.handleStatusz)
	if e.logRing != nil {
		mux.HandleFunc("GET /logz", e.handleLogz)
	}
	mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		e.metrics.writePrometheus(w)
		// Gauge kesehatan dari cache prober; upstream_up hanya
		// diterbitkan bila sudah pernah diprobe (unknown bukan 0 —
		// 0 berarti terbukti down).
		snap := e.health.snapshot(e.cfg.upstream.Host)
		if snap.State != healthUnknown {
			up := 0
			if snap.State == healthUp {
				up = 1
			}
			fmt.Fprintln(w, "# HELP yur_edge_upstream_up Upstream sehat menurut probe terakhir (1/0).")
			fmt.Fprintln(w, "# TYPE yur_edge_upstream_up gauge")
			fmt.Fprintf(w, "yur_edge_upstream_up %d\n", up)
			if snap.LastLatencyMs != nil {
				fmt.Fprintln(w, "# HELP yur_edge_upstream_probe_latency_ms Latensi probe /api/health terakhir (ms).")
				fmt.Fprintln(w, "# TYPE yur_edge_upstream_probe_latency_ms gauge")
				fmt.Fprintf(w, "yur_edge_upstream_probe_latency_ms %g\n", *snap.LastLatencyMs)
			}
		}
		if snap := e.cache.snapshot(); snap != nil {
			for _, m := range []struct {
				name, help, typ string
				value           int64
			}{
				{"yur_edge_asset_cache_hits_total", "Aset disajikan dari cache.", "counter", int64(snap.Hits)},
				{"yur_edge_asset_cache_misses_total", "Aset tidak ada di cache.", "counter", int64(snap.Misses)},
				{"yur_edge_asset_cache_bytes", "Byte aset tersimpan di cache.", "gauge", snap.Bytes},
				{"yur_edge_asset_cache_entries", "Entri aset di cache.", "gauge", int64(snap.Entries)},
			} {
				fmt.Fprintf(w, "# HELP %s %s\n# TYPE %s %s\n%s %d\n",
					m.name, m.help, m.name, m.typ, m.name, m.value)
			}
		}
		if e.breaker != nil {
			open := 0
			if e.breaker.isOpen() {
				open = 1
			}
			fmt.Fprintln(w, "# HELP yur_edge_circuit_breaker_open Circuit breaker terbuka (1/0).")
			fmt.Fprintln(w, "# TYPE yur_edge_circuit_breaker_open gauge")
			fmt.Fprintf(w, "yur_edge_circuit_breaker_open %d\n", open)
		}
	})
	mux.Handle("/", e.proxy)
	return e.middleware(mux)
}

func (e *edge) handleReady(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), e.cfg.readyTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, healthURLFor(e.cfg.upstream), nil)
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"status": "unready"})
		return
	}
	resp, err := e.client.Do(req)
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"status": "unready", "upstream": "tidak terjangkau",
		})
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"status": "unready", "upstreamStatus": resp.StatusCode,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ready"})
}

func (e *edge) middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		reqID := r.Header.Get("X-Request-Id")
		if reqID == "" || len(reqID) > 128 || strings.ContainsAny(reqID, "\r\n") {
			reqID = newRequestID()
		}
		w.Header().Set("X-Request-Id", reqID)

		// Rate limit + breaker hanya jalur proxy; health/metrics/
		// statusz tidak boleh ikut tertahan (monitor harus tetap
		// bisa membaca justru saat upstream mati).
		isEdgePath := r.URL.Path == "/healthz" || r.URL.Path == "/readyz" ||
			r.URL.Path == "/metrics" || r.URL.Path == "/statusz" ||
			(e.logRing != nil && r.URL.Path == "/logz")
		// Cache hit tidak menyentuh upstream: sajikan sebelum
		// breaker/rate limit (aset termuat saat upstream mati).
		// Miss tidak menulis apa pun, lanjut jalur normal.
		if e.cache != nil && !isEdgePath {
			rec := &statusRecorder{ResponseWriter: w}
			if e.cache.serve(rec, r) {
				if rec.status == 0 {
					rec.status = http.StatusOK
				}
				elapsed := time.Since(start)
				e.metrics.observe(rec.status, elapsed)
				e.recordLog(reqID, r, rec.status, rec.bytes, elapsed, "hit")
				e.log.Info("request",
					"id", reqID, "method", r.Method, "path", r.URL.Path,
					"status", rec.status, "bytes", rec.bytes,
					"ms", elapsed.Milliseconds(), "ip", clientIP(r), "cache", "hit")
				return
			}
		}
		// Breaker sebelum rate limit: upstream mati ditolak cepat
		// tanpa membakar token bucket klien.
		if e.breaker != nil && !isEdgePath {
			if ok, retryAfter := e.breaker.allow(); !ok {
				elapsed := time.Since(start)
				e.metrics.observe(http.StatusServiceUnavailable, elapsed)
				e.recordLog(reqID, r, http.StatusServiceUnavailable, 0, elapsed, "")
				w.Header().Set("Retry-After", strconv.Itoa(int(retryAfter.Seconds())+1))
				writeJSON(w, http.StatusServiceUnavailable, map[string]any{
					"error": map[string]any{
						"message": "upstream YurRouter sedang tidak terjangkau (circuit breaker yur-edge terbuka), coba lagi sebentar",
						"type":    "yur_edge_circuit_open",
					},
				})
				return
			}
		}
		if e.limiter != nil && !isEdgePath {
			if ok, retryAfter := e.limiter.allow(clientIP(r)); !ok {
				elapsed := time.Since(start)
				e.metrics.observe(http.StatusTooManyRequests, elapsed)
				e.recordLog(reqID, r, http.StatusTooManyRequests, 0, elapsed, "")
				w.Header().Set("Retry-After", strconv.Itoa(int(retryAfter.Seconds())+1))
				writeJSON(w, http.StatusTooManyRequests, map[string]any{
					"error": map[string]any{
						"message": "rate limit yur-edge tercapai, coba lagi sebentar",
						"type":    "yur_edge_rate_limited",
					},
				})
				return
			}
		}

		rec := &statusRecorder{ResponseWriter: w}
		next.ServeHTTP(rec, r)
		if rec.status == 0 {
			rec.status = http.StatusOK
		}
		elapsed := time.Since(start)
		e.metrics.observe(rec.status, elapsed)
		e.recordLog(reqID, r, rec.status, rec.bytes, elapsed, w.Header().Get("X-Yur-Edge-Cache"))
		e.log.Info("request",
			"id", reqID, "method", r.Method, "path", r.URL.Path,
			"status", rec.status, "bytes", rec.bytes,
			"ms", elapsed.Milliseconds(), "ip", clientIP(r))
	})
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback() // kosong = semua antarmuka
}

func run() error {
	log := slog.New(slog.NewTextHandler(os.Stderr, nil))
	cfg, err := loadConfig(os.Getenv)
	if err != nil {
		return err
	}
	// Kombinasi sah per-field tapi berbahaya bersama-sama:
	// peringatkan, jangan blokir (operator mungkin sengaja).
	if host, _, err := net.SplitHostPort(cfg.listen); err != nil {
		return fmt.Errorf("YUR_EDGE_LISTEN tidak valid %q (mau host:port)", cfg.listen)
	} else if !isLoopbackHost(host) {
		if cfg.ratePerMin == 0 {
			log.Warn("listen non-loopback tanpa rate limit: penjangkau port bisa membanjiri upstream")
		}
		if cfg.logRing > 0 {
			log.Warn("/logz aktif di listen non-loopback: IP dan path klien terbaca penjangkau port")
		}
	}
	e := newEdge(cfg, log)
	srv := &http.Server{
		Addr:    cfg.listen,
		Handler: e.handler(),
		// Header lambat = slowloris; body/respons streaming tidak
		// diberi deadline total.
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if e.prober != nil {
		go e.prober.run(ctx)
	}
	errCh := make(chan error, 1)
	go func() {
		log.Info("yur-edge dengar", "addr", cfg.listen, "upstream", cfg.upstream.String(),
			"ratePerMin", cfg.ratePerMin, "probeInterval", cfg.probeInterval.String(),
			"breakerThreshold", cfg.breakerThreshold,
			"assetCacheMB", cfg.assetCacheMB, "logRing", cfg.logRing)
		errCh <- srv.ListenAndServe()
	}()
	select {
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		log.Info("yur-edge berhenti (sinyal), menunggu request selesai")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		return srv.Shutdown(shutdownCtx)
	}
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "yur-edge:", err)
		os.Exit(1)
	}
}
