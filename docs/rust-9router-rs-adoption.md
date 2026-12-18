# Adopsi implementasi 9router-rs (izin teman)

- Sumber: `zakirkun/9router-rs` @ `84b0671` (commit referensi yang
  dicatat 18 Des 2026; clone-nya TIDAK ada di workspace ini, jadi
  batch fondasi RTK tidak mengklaim adopsi modul apa pun darinya).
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

## Registry modul teradopsi

Registry ini adalah tabel pencatatan adopsi di bawah — bukan modul
kode bernama "registry". Tabelnya kosong berarti belum ada satu pun
modul 9router-rs yang diadopsi ke YurRouter per 18 Des 2026; baris
baru wajib ditambah bersamaan dengan adopsi modul pertama (sumber +
commit + tanggal + golden), bukan sesudahnya.

| Modul YurRouter | Sumber 9router-rs | Commit | Tanggal | Golden |
|---|---|---|---|---|
| _(kosong — belum ada modul yang diadopsi)_ | | | | |

## Catatan batch fondasi RTK (18 Des 2026)
- Filter regex RTK TIDAK diport ke Rust batch ini: pola berasal dari
  data 55 filter (dialek RE2 Go) dan risiko ReDoS/paritas regex JS
  vs Rust regex belum dibuktikan golden per filter. Fondasi dulu:
  cap keamanan mesin JS + golden dedup/normalize native existing
  dikunci tes (native-r2), total golden-api dikunci persis 1488.
