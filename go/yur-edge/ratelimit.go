package main

import (
	"sync"
	"time"
)

// rateLimiter token-bucket per kunci (IP klien). Bucket dibuat
// malas saat IP pertama terlihat dan dibersihkan berkala supaya
// peta tidak tumbuh tanpa batas oleh IP sekali lewat.
type rateLimiter struct {
	mu       sync.Mutex
	buckets  map[string]*bucket
	rate     float64 // token per detik
	capacity float64
	now      func() time.Time
	lastGC   time.Time
}

type bucket struct {
	tokens float64
	last   time.Time
}

func newRateLimiter(perMin, burst int, now func() time.Time) *rateLimiter {
	if burst <= 0 {
		burst = perMin
	}
	return &rateLimiter{
		buckets:  make(map[string]*bucket),
		rate:     float64(perMin) / 60.0,
		capacity: float64(burst),
		now:      now,
		lastGC:   now(),
	}
}

// allow mengambil satu token untuk key. Bila habis, retryAfter
// adalah waktu sampai satu token tersedia lagi.
func (l *rateLimiter) allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	l.gcLocked(now)
	b, ok := l.buckets[key]
	if !ok {
		b = &bucket{tokens: l.capacity, last: now}
		l.buckets[key] = b
	}
	elapsed := now.Sub(b.last).Seconds()
	if elapsed > 0 {
		b.tokens += elapsed * l.rate
		if b.tokens > l.capacity {
			b.tokens = l.capacity
		}
		b.last = now
	}
	if b.tokens >= 1 {
		b.tokens--
		return true, 0
	}
	missing := 1 - b.tokens
	return false, time.Duration(missing / l.rate * float64(time.Second))
}

// gcLocked membuang bucket penuh yang lama tidak disentuh (sudah
// kembali ke kapasitas = sama seperti tidak ada). Dijalankan
// paling sering semenit sekali, di jalur request yang memegang
// kunci — biayanya sebanding jumlah IP aktif.
func (l *rateLimiter) gcLocked(now time.Time) {
	if now.Sub(l.lastGC) < time.Minute {
		return
	}
	l.lastGC = now
	for key, b := range l.buckets {
		refilled := b.tokens + now.Sub(b.last).Seconds()*l.rate
		if refilled >= l.capacity {
			delete(l.buckets, key)
		}
	}
}
