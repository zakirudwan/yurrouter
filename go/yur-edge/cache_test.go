package main

import (
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// edgeDenganFitur: edge nyata dengan cache + log ring menyala.
func edgeDenganFitur(t *testing.T, upstreamURL string) *httptest.Server {
	t.Helper()
	u, err := url.Parse(upstreamURL)
	if err != nil {
		t.Fatal(err)
	}
	e := newEdge(config{
		listen: "127.0.0.1:0", upstream: u, readyTimeout: time.Second,
		assetCacheMB: 1, assetCacheTTL: time.Hour, assetCacheMaxEntryKB: 64,
		logRing: 16,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	srv := httptest.NewServer(e.handler())
	t.Cleanup(srv.Close)
	return srv
}

func get(t *testing.T, url string) (int, http.Header, string) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, resp.Header, string(body)
}

func TestAssetCacheHitETag304(t *testing.T) {
	var hits atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "text/javascript")
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		fmt.Fprint(w, "console.log(1)")
	}))
	defer up.Close()
	asset := edgeDenganFitur(t, up.URL).URL + "/_next/static/chunks/app-abc123.js"

	_, header, body := get(t, asset)
	etag := header.Get("ETag")
	if body != "console.log(1)" || etag == "" || header.Get("X-Yur-Edge-Cache") != "miss" {
		t.Fatalf("miss pertama: body %q etag %q cache %q", body, etag, header.Get("X-Yur-Edge-Cache"))
	}
	_, header, _ = get(t, asset)
	if hits.Load() != 1 || header.Get("X-Yur-Edge-Cache") != "hit" {
		t.Fatalf("kedua harus hit cache: upstream %d cache %q", hits.Load(), header.Get("X-Yur-Edge-Cache"))
	}
	req, _ := http.NewRequest(http.MethodGet, asset, nil)
	req.Header.Set("If-None-Match", etag)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	bodyBytes, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotModified || len(bodyBytes) != 0 {
		t.Fatalf("304: status %d body %q", resp.StatusCode, bodyBytes)
	}
	resp, err = http.Head(asset)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.ContentLength != int64(len("console.log(1)")) {
		t.Fatalf("HEAD: status %d len %d", resp.StatusCode, resp.ContentLength)
	}
	if hits.Load() != 1 {
		t.Fatalf("upstream kena %d sesudah 304/HEAD, mau tetap 1", hits.Load())
	}
}

func TestAssetCacheTidakMenyimpanYangBerbahaya(t *testing.T) {
	var hits atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch {
		case strings.HasSuffix(r.URL.Path, "cookie.js"):
			w.Header().Set("Set-Cookie", "sesi=rahasia")
		case strings.HasSuffix(r.URL.Path, "private.js"):
			w.Header().Set("Cache-Control", "private")
		}
		fmt.Fprint(w, "x")
	}))
	defer up.Close()
	edge := edgeDenganFitur(t, up.URL)
	for _, path := range []string{
		"/_next/static/cookie.js", "/_next/static/private.js",
		"/api/data.js", "/halaman",
	} {
		for i := 0; i < 2; i++ {
			if _, header, _ := get(t, edge.URL+path); header.Get("X-Yur-Edge-Cache") == "hit" {
				t.Fatalf("%s tidak boleh hit cache", path)
			}
		}
	}
	if hits.Load() != 8 {
		t.Fatalf("upstream kena %d, mau 8 (tidak ada tersimpan)", hits.Load())
	}
	asset := edge.URL + "/_next/static/aman.js"
	get(t, asset)
	get(t, asset) // tersimpan + hit
	before := hits.Load()
	req, _ := http.NewRequest(http.MethodGet, asset, nil)
	req.Header.Set("Authorization", "Bearer x")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if hits.Load() != before+1 {
		t.Fatal("request ber-Authorization harus bypass cache")
	}
}

func TestAssetCacheLRUDanTTL(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	c := newAssetCache(1, time.Minute, 64, func() time.Time { return now })
	c.maxBytes = 10
	put := func(key string) { c.put(&cacheEntry{key: key, body: []byte("12345"), storedAt: now}) }
	put("a")
	put("b")
	if c.get("a") == nil { // a jadi paling baru
		t.Fatal("a harus ada")
	}
	put("c") // >10 byte: b (paling lama) tereviksi
	if c.get("b") != nil || c.get("a") == nil || c.get("c") == nil {
		t.Fatal("eviksi LRU salah")
	}
	now = now.Add(2 * time.Minute)
	if c.get("a") != nil {
		t.Fatal("entri lewat TTL harus miss")
	}
	if snap := c.snapshot(); snap.Evictions != 1 || snap.Hits == 0 || snap.Misses == 0 {
		t.Fatalf("snapshot salah: %+v", snap)
	}
}

func TestETagMatches(t *testing.T) {
	for inm, want := range map[string]bool{
		`"abc"`: true, `W/"abc"`: true, `"x", "abc"`: true,
		`*`: true, `"lain"`: false, "": false,
	} {
		if got := etagMatches(inm, `"abc"`); got != want {
			t.Errorf("etagMatches(%q) = %v, mau %v", inm, got, want)
		}
	}
}
