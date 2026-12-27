# Batch #56: GET `/api/providers/[id]/overrides` + GET `/api/metrics` (disabled path), Rust sidecar

Status: opt-in `YUR_API_RUST`, default off. Read-only GET only; every other
method stays on Node through the existing fallback. Batch ini menambah dua
route API read-only ke sidecar Rust.

## Konteks + pilihan batch

Kedua route membaca state lokal (`settings` SQLite / snapshot registry
provider ter-embed) dan tidak butuh jaringan, tidak menulis file/direktori,
dan tidak memutasi SQLite.

1. **`GET /api/providers/[id]/overrides`** — dicerminkan persis dari
   `src/app/api/providers/[id]/overrides/route.js` (GET):
   - `id` dinamis di-resolve via alias registry seperti
     `resolveProviderAlias(id)` di `open-sse/services/model.js`
     (`ALIAS_TO_PROVIDER_ID[id] || id`).
   - `headers` = `settings.providerOverrides?.[canonical]?.headers || {}`.
   - `builtinHeaders` = `PROVIDERS[canonical]?.headers || {}` dari transport
     registry (snapshot ter-embed).
   - Respons selalu `{"headers": …, "builtinHeaders": …}` dengan urutan kunci
     JS (`js_ordered_mut`).
   - **PUT** dan semua method non-GET tetap Node (validasi mutasi
     `normalizeOverride`, `BLOCKED_HEADERS`, `MAX_HEADERS=20`,
     `MAX_HEADER_VALUE_LENGTH=8192` tidak di-port).
2. **`GET /api/metrics`** — hanya jalur flag `"prometheus"` **mati** yang
   dicerminkan dari `src/app/api/metrics/route.js` + `src/lib/yur/featureFlags.js`:
   - flag mati (default OFF, `featureFlags.prometheus` bukan `true`, atau env
     off) → `503`, body `metrics disabled\n`, header
     `content-type: text/plain; charset=utf-8`, `cache-control: no-store`,
     `vary: Origin`.
   - flag **menyala** → fallback Node (render metrik live `renderMetrics()`,
     uptime/latensi dinamis).
   - env override mengikuti `flagEnvOverride`: `NEXT_PUBLIC_YUR_FEATURE_PROMETHEUS`
     lalu `YUR_FEATURE_PROMETHEUS`, parsing `parseFlagValue`
     (`1/true/on/yes` → true, `0/false/off/no` → false, trim/lowercase,
     nilai tak dikenal diabaikan), menang atas `settings.featureFlags`
     (hanya boolean) yang dinormalisasi; default OFF.

### Yang TIDAK di-port (tetap Node)

- `GET /api/models/catalog-sync` (state sinkronisasi in-memory, timer
  `startModelCatalogSync()`, `restoreEtag()`), sudah dikecualikan oleh test
  sebelumnya.
- `PUT /api/providers/[id]/overrides` — mutasi.
- `GET /api/metrics` saat flag menyala — output live.

## Implementasi

- `rust/yur-sidecar/src/batch56.rs` (baru):
  - `MEDIA_ONLY_ALIASES` persis `open-sse/services/model.js`; alias map dibangun
    dengan urutan registry: seed media-only → `id → id` → `alias → id` →
    `aliases[] → id` (alias yang kalah tabrakan tidak pernah menang, contoh
    `mmf => mmf`, `tr => tokenrouter`, `qwen-cloud => qwen-cloud`,
    `muse-code => muse-code`).
  - Nama properti warisan `Object.prototype`
    (`constructor`, `__proto__`, `toString`, `valueOf`, …) → `None` → fallback
    Node (di JS `ALIAS_TO_PROVIDER_ID[name]` mengembalikan nilai truthy
    warisan sehingga `resolveProviderAlias` tidak mengembalikan string id asli
    dan hasilnya ambigu).
  - `builtin_headers(canonical)`: `transportHeaders` dari snapshot
    `provider_catalog.json`; provider tanpa transport/headers → `{}`.
  - `provider_overrides(merged, id)`: `providerOverrides` bukan objek, override
    truthy non-objek, atau nilai yang tidak aman untuk `JSON.stringify` JS
    (`json_js_stringify_safe`) → `None` (fallback Node). Override
    `null`/`false`/`""` → `headers: {}`; `override.headers || {}` mencerminkan
    falsy default. `js_ordered_mut` menjaga urutan enumerasi kunci JS termasuk
    kunci integer-like.
  - `metrics_disabled(merged, env)`: `!api::flag_enabled("prometheus", merged, env)`.
  - Unit test: `alias_resolution_matches_registry_order`,
    `builtin_headers_from_registry_transport`,
    `overrides_lookup_and_defaults`, `metrics_disabled_flag_behavior`.
- `rust/yur-sidecar/src/provider_catalog.json` + `scripts/gen-provider-catalog.mjs`:
  snapshot registry kini juga memuat `aliases` dan `transportHeaders`
  (`r.transport ? r.transport.headers : undefined`), 430 entri; 31 provider
  punya header transport non-kosong; `anthropic.transportHeaders =
  {"anthropic-version":"2023-06-01","Anthropic-Beta":"claude-code-20250219,interleaved-thinking-2025-05-14"}`.
- `rust/yur-sidecar/src/main.rs`:
  - Route `.route("/api/providers/{id}/overrides", any(provider_overrides_route))`
    dan `.route("/api/metrics", any(api_route))`.
  - `provider_overrides_route`: hanya GET; path harus
    `/api/providers/<seg>/overrides`; `percent_decode_strict` (escape `%`
    rusak/non-UTF8 → fallback Node); `id_mirrorable` (tidak kosong, bukan
    `.`/`..`, tanpa `/`, `\`, `U+FFFD`, karakter kontrol);
    header harus UTF-8 valid dan tidak duplikat untuk `cookie`,
    `x-9r-cli-token`, `x-yur-public`, `host`, `origin`; mode publik
    `YUR_PUBLIC_MODE=1` + `x-yur-public: 1` → `404 {"error":"Not found"}`;
    auth lewat `guard_allows` (CLI token `x-9r-cli-token`, cookie sesi
    `auth_token` MFA-aware, `requireLogin=false` hanya lokal) → deny
    `401 {"error":"Unauthorized"}`; `cached_readonly_db` + `api::merge_settings`;
    sukses `json_response` + `vary: Origin`. Sukses tidak pernah memanggil
    Node.
  - `api_batch2`: branch `"/api/metrics"` mengembalikan `Batch2::Raw(503,
    "metrics disabled\n", [content-type, cache-control])` saat
    `metrics_disabled`, selain itu `Batch2::Fallback` (Node).
  - `API_BATCH_PATHS` / `API_BATCH2_PATHS` + `is_api_batch_path` mencakup
    `/api/metrics` dan `/api/metrics/*`; `api_route` menambahkan
    `/api/metrics` ke daftar pengecekan header sensitif.
  - Test `is_proxy_path` untuk `/api/metrics`, `/API/METRICS`, trailing slash,
    subpath, provider overrides, varian case, dan penolakan backslash
    traversal.

### Fallback matrix (Node proxy utuh)

- Non-GET (PUT/POST/PATCH/DELETE/HEAD/OPTIONS).
- Varian path (case beda, trailing slash, segmen tambahan) — axum
  case-sensitive, jatuh ke `fallback_route` → proxy Node.
- Escape `%` rusak/terpotong atau hasil non-UTF8 (`%FF`, overlong), id non-UTF8.
- Header non-UTF8 atau duplikat untuk `cookie`, `x-9r-cli-token`,
  `x-yur-public`, `host`, `origin`.
- Settings/`providerOverrides` bentuk ambigu, override non-objek, nilai
  unsafe untuk `JSON.stringify` (integer tak aman, lone surrogate, dsb).
- `GET /api/metrics` saat flag `"prometheus"` menyala (env atau settings).

Traversal `..`/`\` yang ter-decode (`%2e%2e`, `%5c`) ditolak `404` oleh guard
`is_proxy_path` tanpa diteruskan ke Node (konvensi sidecar yang sama dengan
route lain).

## Auth + security

- Guard auth/default-deny mengikuti middleware `/api/*` (`dashboardGuard`):
  anon → `401 {"error":"Unauthorized"}` + `Vary: Origin`; CLI token valid →
  lolos; cookie sesi valid (TOTP saat MFA aktif); `requireLogin=false` hanya
  untuk request lokal; mode publik `YUR_PUBLIC_MODE=1` + `x-yur-public: 1`
  → `404 {"error":"Not found"}` sebelum auth.
- Route read-only: hanya `cached_readonly_db` + baca settings; tidak ada
  `mkdir`, tulis file, tulis SQLite, `fetch`, atau panggil upstream.
  Catatan jujur: `YurDb::open_readonly` (dipakai semua route read-only
  sidecar, bukan khusus batch ini) memakai `SQLITE_OPEN_READ_ONLY` +
  `PRAGMA query_only = ON`; pada database mode WAL, SQLite masih bisa membuat
  file side-car `-shm`/`-wal` bila belum ada di direktori yang writable. Isi
  database tidak berubah dan tidak ada perintah tulis. `immutable=1` sengaja
  tidak dipakai karena bisa menyembunyikan data WAL yang sudah di-commit.
- `provider_overrides_route` tidak pernah membocorkan secret; hanya
  `headers`/`builtinHeaders` provider yang diminta dan settings sudah di-merge
  oleh `merge_settings`.
- Tidak ada perubahan pada `custom-server.js`/penanganan `X-Forwarded-For`;
  `is_local_request` membaca peer TCP + header host/origin seperti route batch
  sebelumnya.
- Tidak ada dependency Rust baru; snapshot registry di-embed via `include_str!`
  dan di-parse sekali (`OnceLock`).

## Verifikasi

- Unit test: `cargo test --offline --locked --manifest-path
  rust/yur-sidecar/Cargo.toml` → 286 passed (termasuk 4 test baru batch #56
  dan 1 test `settings_json_for_route_fallback_only_when_js_may_accept`),
  0 failed.
- Golden API diferensial: `node rust/yur-sidecar/scripts/golden-api.mjs
  rust/yur-sidecar/target/release/yur-sidecar` → `golden-api: 4286/4286 pass`
  (naik 131 check dari 4155).
  Blok Batch #56 di akhir `golden-api.mjs` mencakup: referensi JS hidup,
  auth anon/CLI/sesi/MFA/TOTP, `requireLogin=false` lokal vs remote, mode
  publik 404 + header normal, alias (`cc`, `gcli`, `el`, `jina`, `polly`,
  `mmf`, `tr`, `qwen-cloud`, `muse-code`), override kustom + urutan kunci,
  header bawaan `anthropic`, default falsy, `providerOverrides` hilang/ambigu
  fallback, integer tak aman fallback, nama `Object.prototype` fallback,
  traversal `%2e%2e` 404 tanpa fallback, `%2f`/`%FF`/escape rusak fallback,
  id unicode, metrics default OFF/settings false/non-boolean 503, flag true
  fallback, env precedence, method/HEAD/path varian/duplikat cookie &
  `x-yur-public`/header non-UTF8 fallback, settings JSON JS-valid/serde-invalid
  (surrogate tunggal, overflow exponent, nesting 130) fallback Node, dan JSON
  rusak di kedua sisi tetap dijawab Rust sebagai default `{}`.
- Lint/format: `cargo fmt --check`, `cargo clippy --all-targets -- -D
  warnings` untuk `yur-core`, `yur-db`, `yur-executor`, `yur-sidecar` → exit
  0; `npx eslint` untuk script bench baru → exit 0; `git diff --check` → exit 0.
- Release build: `cargo build --offline --locked --release --manifest-path
  rust/yur-sidecar/Cargo.toml` → exit 0.

### Bench A/B (Node `custom-server.js` vs Rust sidecar)

Script: `rust/yur-sidecar/scripts/bench-batch56.mjs`; fixture:
`bench-batch56-fixture.mjs` (settings `requireLogin=true`,
`featureFlags.prometheus=false`, `providerOverrides` untuk `openai`,
`anthropic`, `claude`; kv `sessionVersion=3`, `revokedSessions={}`, JWT
secret tetap; cookie `bench56-cookie.txt`); hasil JSON:
`rust/yur-sidecar/scripts/bench-batch56-results-20261227.json`.
27 Des 2026, 5 run interleaved berurutan (bukan beban bersamaan), N=1000
(c=1) / 1500 (c=8), warmup 50, HTTP hop penuh, body byte-identik sha256
diverifikasi sebelum pengukuran (saat timing, status dan panjang body dicek
per request; sha256 dihitung dari respons probe setelah tiap run), RSS/HWM
disampling setelah tiap run.
PID proses nyata yang diukur: `2437064` (`next-server`, child dari wrapper
bash `2437062`) dan `2437119` (`yur-sidecar`, child dari wrapper bash
`2437118`), keduanya terkonfirmasi `ss -ltnp` pada port 20396/20397 dan
`ps -o pid,ppid,rss,comm,args`; file `node.pid`/`rust.pid` berisi PID wrapper
bash karena `$!` ditangkap sebelum child, bukan PID server. File
`bench2.log` adalah log run yang menghasilkan JSON ini; `bench.log` adalah run
awal yang salah target PID wrapper (CPU 0, RSS ~2 MB) dan dibuang, tidak
dipakai di laporan.

| Skenario | c | Node rps | Rust rps | Rasio | Node p95 ms | Rust p95 ms | Rasio p95 Node/Rust | Node CPU ms/req | Rust CPU ms/req | Rasio CPU | RSS Node MB | RSS Rust MB | Bytes | SHA-256 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| overrides-openai | 1 | 878.7 | 4002.9 | 4.56x | 1.48 | 0.30 | 4.85x | 1.120 | 0.180 | 6.22x | 626.1 | 18.4 | 74 | 9b9079e2a3237ce0994c8ddbaa623b84ce6a44b5852399000ad1788c7a72a837 |
| overrides-openai | 8 | 925.7 | 14129.9 | 15.26x | 12.36 | 1.05 | 11.74x | 1.167 | 0.133 | 8.75x | 626.7 | 18.4 | 74 | 9b9079e2a3237ce0994c8ddbaa623b84ce6a44b5852399000ad1788c7a72a837 |
| overrides-anthropic | 1 | 879.5 | 3655.4 | 4.16x | 1.34 | 0.42 | 3.21x | 1.140 | 0.200 | 5.70x | 626.7 | 18.4 | 193 | 7cbd1478ee9b0339e61c2c29270b0ca59d365df6336dd7d78aae969bc329e694 |
| overrides-anthropic | 8 | 1067.5 | 12023.8 | 11.26x | 11.77 | 1.21 | 9.77x | 1.047 | 0.167 | 6.28x | 638.5 | 18.4 | 193 | 7cbd1478ee9b0339e61c2c29270b0ca59d365df6336dd7d78aae969bc329e694 |
| overrides-alias-cc | 1 | 860.5 | 3838.4 | 4.46x | 1.53 | 0.32 | 4.81x | 1.130 | 0.170 | 6.65x | 638.7 | 18.4 | 795 | 00b3d7c5a0d217c1174c176ce50cb85dcdcc2a2525894d3ec16f11479e65fec8 |
| overrides-alias-cc | 8 | 1026.7 | 13333.3 | 12.99x | 11.73 | 1.17 | 9.99x | 1.087 | 0.140 | 7.76x | 638.9 | 18.4 | 795 | 00b3d7c5a0d217c1174c176ce50cb85dcdcc2a2525894d3ec16f11479e65fec8 |
| overrides-unknown | 1 | 859.5 | 3918.7 | 4.56x | 1.48 | 0.31 | 4.70x | 1.170 | 0.170 | 6.88x | 638.9 | 18.4 | 34 | d6792f84e644fe1bb76acb25752b4cae74caf685fffa9d244d6458791fb7aeaf |
| overrides-unknown | 8 | 1002.0 | 14603.2 | 14.57x | 12.29 | 1.05 | 11.71x | 1.173 | 0.133 | 8.80x | 639.4 | 18.4 | 34 | d6792f84e644fe1bb76acb25752b4cae74caf685fffa9d244d6458791fb7aeaf |
| metrics-disabled | 1 | 947.1 | 4052.8 | 4.28x | 1.36 | 0.30 | 4.52x | 1.070 | 0.170 | 6.29x | 639.4 | 18.4 | 17 | 181fc9b6f7291c7f070d0093d33c573d3f45f892b6de538e3d7f06d9f5ff6bbc |
| metrics-disabled | 8 | 1125.5 | 11607.7 | 10.31x | 11.20 | 1.47 | 7.60x | 0.980 | 0.153 | 6.39x | 638.8 | 18.4 | 17 | 181fc9b6f7291c7f070d0093d33c573d3f45f892b6de538e3d7f06d9f5ff6bbc |

- Rasio rps Rust/Node: 4.16x–15.26x; rasio p95 Node/Rust: 3.21x–11.74x;
  CPU/req Node/Rust: 5.70x–8.80x.
- RSS median Node ~626.1–639.4 MB vs Rust 18.4 MB. `finalStats`: Node RSS
  654.100 KB / HWM 686.932 KB vs Rust RSS 18.868 KB / HWM 18.868 KB.
- Semua skenario Rust lebih cepat, latensi lebih rendah, CPU lebih murah.
  Tetap opt-in `YUR_API_RUST` (default mati).

## Temuan reviewer gate + perbaikan

Dua reviewer independen read-only (fokus paritas/security dan fokus
tests/bench/read-only) memeriksa commit `5c1719ee`.

1. **MEDIUM (diperbaiki): settings JSON yang sah di JS tetapi ditolak serde
   dibaca sebagai `{}` diam-diam.** `YurDb::settings_raw`/`settings_json`
   mengubah semua error `serde_json` menjadi `{}`; padahal `JSON.parse` JS
   menerima escape surrogate tunggal (`"\ud800"`), nesting dalam (sidecar
   konservatif fallback pada depth > 100; serde sendiri menolak > 128), dan
   overflow exponent (`9e308`). Akibatnya `GET /api/providers/openai/overrides`
   mengembalikan `headers: {}` (override hilang) dan `GET /api/metrics`
   mengembalikan 503 walau `featureFlags.prometheus = true` — tanpa fallback.
   Perbaikan: `YurDb::settings_raw_text` di `rust/yur-db/src/lib.rs`;
   `pricing::settings_json_for_route` (`rust/yur-sidecar/src/pricing.rs`)
   memakai `parse_js_json` untuk membedakan "rusak di JS juga → `{}`" dari
   "mungkin sah di JS → fallback Node"; helper
   `settings_raw_for_route`/`settings_obj_for_route` di
   `rust/yur-sidecar/src/main.rs` dipakai semua handler settings read-only
   (termasuk `/api/metrics`, provider overrides, `/api/settings`,
   `/api/require-login`, `/api/auth/status`, dan route batch sebelumnya).
   Unit test `settings_json_for_route_fallback_only_when_js_may_accept` dan
   golden baru (surrogate tunggal, overflow exponent, nesting 130 → fallback;
   JSON rusak → default `{}` 200/503) ditambahkan. Golden total 4286/4286.
2. **LOW (didokumentasikan): `open_readonly` SQLite WAL bisa membuat file
   side-car `-shm`/`-wal`** bila belum ada di direktori writable (isi database
   tidak berubah; tidak ada perintah tulis). Ini perilaku `open_readonly`
   bersama yang sudah ada di semua route read-only sidecar, bukan kode batch
   #56; `immutable=1` tidak aman dipakai saat writer bisa aktif.
   Didokumentasikan di bagian Auth + security.
3. **LOW (dijelaskan): bukti PID bench.** PID di JSON/docs adalah PID proses
   nyata hasil `ss -ltnp`/`ps` (`2437064` next-server, `2437119`
   yur-sidecar); file `node.pid`/`rust.pid` dan `bench.log` berasal dari
   wrapper bash yang salah ditangkap `$!`. Run yang dikomit berasal dari
   `bench2.log`, dijelaskan di bagian Bench.
4. **NIT (diterima): guard 401 golden meng-hardcode perilaku middleware.**
   `makeRef56` memanggil handler `route.js` langsung sehingga tidak melewati
   `dashboardGuard`; guard 401 diverifikasi terhadap semantik
   `dashboardGuard.js` + `custom-server.js` dan ditambah cakupan test Rust
   terhadap helper murni. Perubahan masa depan `dashboardGuard.js` tetap
   perlu menjaga test golden ini.
5. **LOW (diperbaiki/diuji):** `settings_json` ikut memakai jalur checked
   (`settings_obj_for_route`), dan `provider_catalog.json` diverifikasi
   ulang 430 entri / 0 mismatch melawan registry live (622 alias key, 31
   provider ber-header transport).
