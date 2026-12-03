package main

import (
	"bytes"
	"container/list"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Cache aset statis opt-in (YUR_EDGE_ASSET_CACHE_MB > 0; default
// mati). Chunk Next.js (/_next/static/...) ber-hash konten: URL
// sama = isi sama, aman disimpan, hit tersaji saat breaker
// terbuka. Aturan aman (ragu = tidak disimpan): hanya GET disimpan
// (HEAD dari entri GET), hanya path aset, tidak pernah /api/ /v1/,
// Authorization bypass, hanya 200 tanpa Set-Cookie/private/
// no-store/no-cache/Vary berbahaya, ukuran <= batas entri. Kunci =
// URI utuh. ETag upstream diteruskan / dibuat SHA-256;
// If-None-Match dijawab 304. TTL + eviksi LRU per anggaran byte.

type assetCache struct {
	mu        sync.Mutex
	maxBytes  int64
	maxEntry  int64
	ttl       time.Duration
	now       func() time.Time
	bytes     int64
	entries   map[string]*list.Element
	lru       *list.List // depan = paling baru dipakai
	hits      uint64
	misses    uint64
	stores    uint64
	evictions uint64
	notMod    uint64 // 304 yang dijawab dari cache
}

type cacheEntry struct {
	key          string
	body         []byte
	contentType  string
	etag         string
	cacheControl string
	lastModified string
	storedAt     time.Time
}

func newAssetCache(maxMB int, ttl time.Duration, maxEntryKB int, now func() time.Time) *assetCache {
	if maxMB <= 0 {
		return nil
	}
	if ttl <= 0 {
		ttl = time.Hour
	}
	if maxEntryKB <= 0 {
		maxEntryKB = 1024
	}
	return &assetCache{
		maxBytes: int64(maxMB) << 20,
		maxEntry: int64(maxEntryKB) << 10,
		ttl:      ttl,
		now:      now,
		entries:  make(map[string]*list.Element),
		lru:      list.New(),
	}
}

var assetExtensions = map[string]bool{
	".js": true, ".css": true, ".map": true, ".woff": true,
	".woff2": true, ".ttf": true, ".png": true, ".jpg": true,
	".jpeg": true, ".gif": true, ".svg": true, ".webp": true,
	".ico": true, ".avif": true,
}

func cacheableRequest(r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	if r.Header.Get("Authorization") != "" {
		return false
	}
	p := r.URL.Path
	if strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/v1/") {
		return false
	}
	if strings.HasPrefix(p, "/_next/static/") ||
		strings.HasPrefix(p, "/static/") ||
		strings.HasPrefix(p, "/assets/") {
		return true
	}
	return assetExtensions[strings.ToLower(path.Ext(p))]
}

func cacheKey(r *http.Request) string {
	return r.URL.RequestURI()
}

func (c *assetCache) cacheableResponse(resp *http.Response) bool {
	if resp.StatusCode != http.StatusOK {
		return false
	}
	if resp.Header.Get("Set-Cookie") != "" {
		return false
	}
	cc := strings.ToLower(resp.Header.Get("Cache-Control"))
	for _, bad := range []string{"private", "no-store", "no-cache"} {
		if strings.Contains(cc, bad) {
			return false
		}
	}
	for _, v := range resp.Header.Values("Vary") {
		for _, field := range strings.Split(v, ",") {
			switch strings.ToLower(strings.TrimSpace(field)) {
			case "*", "cookie", "authorization":
				return false
			}
		}
	}
	if resp.ContentLength > c.maxEntry {
		return false
	}
	return true
}

// storeFromResponse (ModifyResponse): body layak dibaca terbatas
// maxEntry+1, diganti salinannya; lebih besar = tidak disimpan,
// diteruskan utuh (disambung).
func (c *assetCache) storeFromResponse(r *http.Request, resp *http.Response) {
	if r.Method != http.MethodGet || !cacheableRequest(r) || !c.cacheableResponse(resp) {
		return
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, c.maxEntry+1))
	if err != nil {
		resp.Body = io.NopCloser(bytes.NewReader(body))
		return
	}
	if int64(len(body)) > c.maxEntry {
		rest := resp.Body
		resp.Body = io.NopCloser(io.MultiReader(bytes.NewReader(body), rest))
		return
	}
	resp.Body.Close()
	resp.Body = io.NopCloser(bytes.NewReader(body))
	resp.ContentLength = int64(len(body))

	etag := resp.Header.Get("ETag")
	if etag == "" {
		sum := sha256.Sum256(body)
		etag = `"` + hex.EncodeToString(sum[:16]) + `"`
		resp.Header.Set("ETag", etag)
	}
	resp.Header.Set("X-Yur-Edge-Cache", "miss")
	c.put(&cacheEntry{
		key:          cacheKey(r),
		body:         body,
		contentType:  resp.Header.Get("Content-Type"),
		etag:         etag,
		cacheControl: resp.Header.Get("Cache-Control"),
		lastModified: resp.Header.Get("Last-Modified"),
		storedAt:     c.now(),
	})
}

func (c *assetCache) put(e *cacheEntry) {
	if int64(len(e.body)) > c.maxBytes {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if old, ok := c.entries[e.key]; ok {
		c.removeLocked(old)
	}
	for c.bytes+int64(len(e.body)) > c.maxBytes {
		back := c.lru.Back()
		if back == nil {
			break
		}
		c.removeLocked(back)
		c.evictions++
	}
	c.entries[e.key] = c.lru.PushFront(e)
	c.bytes += int64(len(e.body))
	c.stores++
}

func (c *assetCache) removeLocked(el *list.Element) {
	e := el.Value.(*cacheEntry)
	delete(c.entries, e.key)
	c.lru.Remove(el)
	c.bytes -= int64(len(e.body))
}

func (c *assetCache) get(key string) *cacheEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	el, ok := c.entries[key]
	if !ok {
		c.misses++
		return nil
	}
	e := el.Value.(*cacheEntry)
	if c.now().Sub(e.storedAt) > c.ttl {
		c.removeLocked(el)
		c.misses++
		return nil
	}
	c.lru.MoveToFront(el)
	c.hits++
	return e
}

// etagMatches: If-None-Match daftar / W/ lemah / "*".
func etagMatches(ifNoneMatch, etag string) bool {
	for _, cand := range strings.Split(ifNoneMatch, ",") {
		cand = strings.TrimSpace(cand)
		if cand == "*" {
			return true
		}
		cand = strings.TrimPrefix(cand, "W/")
		if cand == strings.TrimPrefix(etag, "W/") {
			return true
		}
	}
	return false
}

// serve: jawab dari cache; false = miss, lanjut proxy. Dipanggil
// middleware sebelum breaker (aset tersaji saat upstream mati).
func (c *assetCache) serve(w http.ResponseWriter, r *http.Request) bool {
	if !cacheableRequest(r) {
		return false
	}
	e := c.get(cacheKey(r))
	if e == nil {
		return false
	}
	h := w.Header()
	h.Set("X-Yur-Edge-Cache", "hit")
	h.Set("ETag", e.etag)
	if e.cacheControl != "" {
		h.Set("Cache-Control", e.cacheControl)
	}
	if e.lastModified != "" {
		h.Set("Last-Modified", e.lastModified)
	}
	age := int(c.now().Sub(e.storedAt).Seconds())
	if age < 0 {
		age = 0
	}
	h.Set("Age", strconv.Itoa(age))

	notModified := false
	if inm := r.Header.Get("If-None-Match"); inm != "" {
		notModified = etagMatches(inm, e.etag)
	} else if ims := r.Header.Get("If-Modified-Since"); ims != "" && e.lastModified != "" {
		if since, err := http.ParseTime(ims); err == nil {
			if mod, err := http.ParseTime(e.lastModified); err == nil && !mod.After(since) {
				notModified = true
			}
		}
	}
	if notModified {
		c.mu.Lock()
		c.notMod++
		c.mu.Unlock()
		w.WriteHeader(http.StatusNotModified)
		return true
	}
	if e.contentType != "" {
		h.Set("Content-Type", e.contentType)
	}
	h.Set("Content-Length", strconv.Itoa(len(e.body)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(e.body)
	}
	return true
}

type cacheSnapshot struct {
	Enabled     bool    `json:"enabled"`
	Entries     int     `json:"entries"`
	Bytes       int64   `json:"bytes"`
	MaxBytes    int64   `json:"maxBytes"`
	Hits        uint64  `json:"hits"`
	Misses      uint64  `json:"misses"`
	Stores      uint64  `json:"stores"`
	Evictions   uint64  `json:"evictions"`
	NotModified uint64  `json:"notModified"`
	TTLSeconds  float64 `json:"ttlSeconds"`
}

func (c *assetCache) snapshot() *cacheSnapshot {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return &cacheSnapshot{
		Enabled: true, Entries: len(c.entries), Bytes: c.bytes,
		MaxBytes: c.maxBytes, Hits: c.hits, Misses: c.misses,
		Stores: c.stores, Evictions: c.evictions, NotModified: c.notMod,
		TTLSeconds: c.ttl.Seconds(),
	}
}
