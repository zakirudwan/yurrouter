# Adopsi implementasi 9router-rs (izin teman)

- Sumber: `zakirkun/9router-rs` @ `84b0671` (clone referensi 18 Des 2026).
- Izin: pemilik (teman user) mengizinkan copy via Telegram (dinyatakan user
  18 Des 2026; repo pribadi yang di-share, tanpa file LICENSE). Atribusi
  wajib dicatat di modul yang diadopsi + file ini. Bukti izin tertulis
  sebaiknya disimpan user.
- Skala sumber: ±101.604 baris Rust, klaim MISSING.md: 176/176 API route,
  25/25 translator, 38/41 executor (3 deferred Playwright/TLS/subprocess),
  schema decolua v2 — BUKAN schema YurRouter v9.
- YurRouter Rust saat ini: ±62.522 baris (yur-core/db/executor/native/sidecar),
  golden terekam 1488/1488, fallback Node belum nol, flag default mati.

## Aturan adopsi (minim bug, fitur tidak hilang)
1. Adopsi per modul/cluster kecil, sesuaikan ke logic/schema YurRouter —
   jangan tempel mentah yang mengasumsikan schema decolua v2.
2. Tiap modul: spec + golden differential lawan JS YurRouter 100% sebelum
   wiring; fallback JS hanya boleh turun; reviewer independen ketat.
3. Atribusi header di file hasil adopsi: sumber + commit + izin.
4. Prioritas: translator concerns (RTK/Caveman/Ponytail/custom prompt —
   nyambung Token Saver), stream SSE transform, executor provider yang
   belum ada, routing combo/fusion, media adapters, OAuth refresh lock.
5. Jangan adopsi: dashboard Svelte mereka (kita punya v2 sendiri),
   budget-per-key, secret OAuth tertanam, Playwright/TLS impersonation.
6. Aktivasi produksi hanya sesudah fallback nol + CI hijau + tes
   HP/pale-tide/hermes-orkut. Belum final sampai itu terbukti.
