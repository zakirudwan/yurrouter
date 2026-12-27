# Batch #58: GET `/api/providers/client` Rust sidecar

Status: opt-in `YUR_API_RUST`, default off. Read-only GET only; mutasi dan
semua jalur yang tidak bisa dicerminkan persis tetap Node lewat fallback utuh.
Batch ini menambah satu route API read-only ke sidecar Rust.

## Konteks + pilihan batch

Route `GET /api/providers/client` hanya membaca SQLite lokal, tidak
membutuhkan jaringan, tidak menulis file/direktori, dan tidak memutasi
database (kecuali jalur `backfillCodexEmails` yang justru di-fallback).
Endpoint ini mengembalikan daftar koneksi provider untuk dashboard dengan
sanitasi field, filter eligible-usage, sort, filter provider/status, dan
pagination.

Dipilih dari `docs/rust-parity-ledger.md` sebagai route GET read-only
berikutnya yang belum di-port ke sidecar Rust.

### `GET /api/providers/client`

Mencerminkan `src/app/api/providers/client/route.js` (GET) +
`src/lib/db/repos/connectionsRepo.js` (`rowToConn`, `getProviderConnections`)
+ `src/lib/oauth/providers/index.js` (`backfillCodexEmails`) +
`src/lib/yur/connCrypto.js` (dekripsi lewat `api::row_to_conn` /
`yur-db::conn_crypto`) +
`src/shared/constants/providers.js` (`USAGE_SUPPORTED_PROVIDERS`,
`USAGE_APIKEY_PROVIDERS`) +
`open-sse/services/minimaxCodeLease.js` (`isLeaseConnection`).

- `backfillCodexEmails()` dijalankan sebelum baca pada route JS. Bila ada
  koneksi `codex`/`oauth` dengan `idToken` truthy yang `email` atau
  `providerSpecificData.chatgptAccountId`-nya kosong, route JS memutasi DB →
  Rust **fallback Node utuh**.
- `getProviderConnections()`: `SELECT * FROM providerConnections` →
  `rowToConn` → sort stabil `(a.priority || 999) - (b.priority || 999)`.
- Filter eligible (`isUsageEligible`): `provider` ada di
  `USAGE_SUPPORTED_PROVIDERS` (34 id dari registry `features.usage`) dan
  (`authType === "oauth"` || `authType === "mcode-lease"` ||
  `provider` ada di `USAGE_APIKEY_PROVIDERS` (22 id dari
  `features.usageApikey`)).
- Parameter query (`searchParams.get(...)` nilai pertama, `||` default):
  `provider` default `"all"`, `accountStatus` default `"all"`,
  `sort` default `"priority"`, `page` default `1`, `pageSize` default `20`
  maks `500` (`parsePositiveInt`: `Number.parseInt(value, 10)` finite && > 0
  selain itu fallback).
- `providerOptions`: daftar unik provider eligible lalu `.sort()`.
- Filter provider → hitung `totals.providerFilteredConnections`; lalu filter
  `accountStatus` (`active` = `isActive ?? true`, `inactive` = `!(isActive ??
  true)`, lain = semua).
- Sort: `sort === "provider"` → urutan indeks `USAGE_SUPPORTED_PROVIDERS`
  lalu `localeCompare`; selain itu `priority ?? Number.MAX_SAFE_INTEGER` naik
  lalu `provider.localeCompare`.
- Pagination: `totalPages = Math.max(1, Math.ceil(total / pageSize))`,
  `currentPage = Math.min(page, totalPages)`, slice `(currentPage - 1) *
  pageSize` sepanjang `pageSize`.
- `sanitize(c)`: salin `SAFE_FIELDS` (19, urutan persis) yang `!==
  undefined`; bila `safe.name` truthy → `maskName(safe.name)`; bila
  `c.providerSpecificData` truthy → `providerSpecificData` berisi `SAFE_PSD_FIELDS`
  (22, urutan persis) yang `!== undefined` (objek kosong tetap disertakan);
  `encryptionState`/`encryptionError` tidak pernah keluar.
- `maskName(name)`: non-string atau panjang UTF-16 `<= 16` dikembalikan apa
  adanya; string > 16 yang memuat run `[a-zA-Z0-9_-]{32,}` → `name.slice(0,
  8) + "***"`.
- Respons berurutan kunci JS: `{connections, providerOptions, pagination:
  {page, pageSize, total, totalPages}, totals: {eligibleConnections,
  providerFilteredConnections}}`.

### Yang TIDAK di-port (tetap Node)

- Non-GET (`POST`, `PUT`, `DELETE`, `PATCH`, `OPTIONS`, `HEAD`) dan semua
  varian path (kapital, trailing slash, subpath, percent-encode nama route).
- Koneksi `codex`/`oauth` yang memicu `backfillCodexEmails` (mutasi DB).
- Data `providerConnections` yang tidak bisa dicerminkan persis: BLOB, teks
  non-UTF8, JSON yang sah di JS tetapi tidak di serde (surrogate tunggal,
  nesting dalam, overflow eksponen), angka di luar safe JS, REAL dengan format
  `JSON.stringify` berbeda dari serde, decrypt envelope yang fallback.
- `maskName` yang memotong pasangan surrogate di batas 8 unit UTF-16 (JS
  menghasilkan lone surrogate).
- Katalog registry ter-embed rusak.
- Header sensitif ganda (`cookie`, `x-9r-cli-token`, `x-yur-public`, dll.) atau
  non-UTF8.
- Traversal `%2e%2e`/`..%5c` ditolak `404` `sidecar only proxies /v1/*` oleh
  guard `is_proxy_path` tanpa proxy.

## Implementasi

- `rust/yur-sidecar/src/batch58.rs` (baru):
  - `SAFE_FIELDS` (19 field), `SAFE_PSD_FIELDS` (22 field), konstanta
    `DEFAULT_PAGE_SIZE = 20`, `MAX_PAGE_SIZE = 500`.
  - `mask_name`: regex `/[a-zA-Z0-9_-]{32,}/` atas byte ASCII, hitung panjang
    UTF-16; `None` bila slice 8 unit memotong pasangan surrogate.
  - `sanitize`, `is_usage_eligible`, `needs_codex_backfill`, `parse_positive_int`
    (semantik `parseInt` basis 10 JS + `trimStart` JS), `locale_safe`,
    `client_response`.
  - `client_response` membangun `rowToConn` semua baris (menolak bila
    `numbers_js_safe` gagal, `row_to_conn` None, atau butuh backfill), sort
    stabil, filter, sort, pagination, sanitasi, lalu `js_ordered_mut` +
    `json_js_stringify_safe` (None → fallback).
  - 6 unit test: `mask_name_cases`, `parse_positive_int_js`,
    `eligibility_and_sanitize`, `codex_backfill_guard`,
    `client_response_sort_filter_paginate`,
    `catalog_usage_lists_match_registry_counts`.
- `rust/yur-sidecar/src/api.rs`:
  - `parse_conn_data` dijadikan `pub(crate)` dan memakai
    `pricing::parse_js_json` (JSON JS-valid/serde-invalid → `None` = fallback,
    bukan diam-diam `{}`).
  - `row_to_conn` baru (`pub(crate)`): spread data terdekripsi + overlay kolom
    (`id`, `provider`, `authType`, `name`, `email`, `priority`, `isActive`
    `=== 1 || === true`, `createdAt`, `updatedAt`), `encryptionState`, dan
    `encryptionError` saat state error; refactor `provider_connection_response`
    memakai helper ini.
- `rust/yur-sidecar/src/catalog.rs`: `feature_provider_ids(flag)`,
  `usage_provider_ids()` (34 id), `usage_apikey_provider_ids()` (22 id),
  memakai `js_truthy` atas field codegen `usage`/`usageApikey`.
- `rust/yur-sidecar/scripts/gen-provider-catalog.mjs`: menambah field `usage` dan
  `usageApikey` dari `r.features`; `provider_catalog.json` diregenerasi (430
  entri, 122628 byte, 34 usage, 22 usageApikey).
- `rust/yur-db/src/lib.rs`: `list_provider_connections` kini membaca
  `ValueRef` (bukan `Row::get::<Value>` yang panic pada TEXT non-UTF8), memeriksa
  UTF-8 dan nilai `priority` non-finite, dan mengembalikan `Ok(None)` agar route
  fallback Node tanpa panic.
- `rust/yur-sidecar/src/main.rs`:
  - `mod batch58;` dan `.route("/api/providers/client", any(api_route))`.
  - Path masuk `API_BATCH_PATHS`, `API_BATCH2_PATHS`, daftar header-guard
    `api_route` (`main.rs:6450`).
  - Cabang `api_batch2` (`main.rs:2292`): `db.list_provider_connections()`
    lalu `batch58::client_response(&rows, &master_source, query.as_deref())`;
    error/`None` → `Batch2::Fallback`.

### Auth + security

- Guard middleware sidecar berlaku sebelum handler (sama seperti route
  dashboard lain): tanpa kredensial → `401` `{"error":"Unauthorized"}` +
  `Vary: Origin`; CLI token `x-9r-cli-token` valid atau cookie sesi
  `auth_token` MFA-aware (cookie plain ditolak saat MFA aktif) → lanjut;
  `requireLogin=false` hanya mengizinkan request lokal murni (termasuk anon
  lokal saat MFA aktif, sesuai perilaku JS `isAuthenticated`); mode publik
  `YUR_PUBLIC_MODE=1` + `x-yur-public: 1` → `404` `{"error":"Not found"}`
  sebelum auth. Route berada di bawah `PROTECTED_API_PATHS` `/api/providers`
  (`src/dashboardGuard.js:170`).
- **Auth / token storage**: route tidak menulis, tidak me-refresh, dan tidak
  mengembalikan token. Verifikasi token memakai mekanisme guard existing
  (`jwt-secret`, `auth/cli-secret` di `DATA_DIR`). Data koneksi didekripsi
  untuk `rowToConn`, tetapi `sanitize` hanya mengeluarkan `SAFE_FIELDS` +
  `SAFE_PSD_FIELDS`; `apiKey`, `accessToken`, `refreshToken`, `idToken`,
  `_yurEnc`, `encryptionState`/`encryptionError` tidak pernah keluar.
- **Credential/token leaks**: `name` panjang ber-token 32+ di-mask; tidak ada
  logging body/kredensial; query hanya string filter/sort/halaman; tidak ada
  nilai secret dalam pesan error. Respons tidak memuat `providerSpecificData`
  mentah (hanya 22 field allowlist).
- **Header manipulation**: `Vary: Origin` dipasang pada respons Rust; header
  sensitif ganda atau non-UTF8 → fallback Node; `Host`/`Origin` hanya dipakai
  helper auth existing untuk penentuan lokal; `X-Forwarded-For` tidak
  dipercaya (warisan `custom-server.js`/guard sidecar).
- **SSRF**: handler tidak melakukan request keluar sama sekali; hanya membaca
  SQLite lokal. `baseUrl`/`azureEndpoint`/`resourceUrl`/`connectionProxyUrl`
  hanya dikembalikan sebagai string data dari allowlist `SAFE_PSD_FIELDS`
  seperti route JS asli, tidak pernah di-fetch.
- **Read-only**: SQLite dibuka read-only, query hanya `SELECT`; tidak ada
  `mkdir`, tulis file, atau mutasi DB. (Seperti route sidecar read-only lain,
  SQLite WAL dapat membuat file side-car `-shm`/`-wal` bila belum ada di
  direktori writable; isi DB tidak berubah.)

## Golden diferensial

- File: `rust/yur-sidecar/scripts/golden-api.mjs`, total terkunci
  `EXPECTED_GOLDEN_TOTAL = 4558` (naik 113 dari 4445).
- Hasil: **4558/4558 pass** (0 fail), tanpa panic di log sidecar.
- Referensi JS: child process `jiti` mengimpor
  `src/app/api/providers/client/route.js` asli dengan `DATA_DIR` khusus;
  `fetch` diganti error offline.
- Cakupan baru: guard auth anon/CLI salah/cookie expired/garbage/wrongSv/MFA
  pending, CLI valid, cookie plain MFA off/on, TOTP, `requireLogin=false`
  lokal anon/plain MFA on/off + remote anon 401; method non-GET
  (`POST`/`PUT`/`DELETE`/`PATCH`/`OPTIONS`/`HEAD`); varian path kapital,
  trailing slash, subpath, percent-encode; header ganda `x-yur-public`/`cookie`
  dan header non-UTF8; traversal `%2e%2e`/`%5c` 404; flag off; mode publik
  404 + varian `x-yur-public` ganda fallback + respons normal; filter
  `provider` (`all`, codex, ollama, antigravity, deepseek, kiro, tidak ada,
  kosong, ganda, encoded key/value, plus→spasi, uppercase, traversal, dengan
  param lain, tanpa nilai); `accountStatus` active/inactive/all/kosong/tak
  dikenal/encoded/kombinasi; `sort` priority/provider/kosong/tak dikenal;
  pagination page/pageSize clamp, angka besar, negatif, nol, non-numerik,
  `1e2`, `+2`, `2abc`, encoded; koneksi dinamis tambah/hapus live; guard
  backfill codex (email+account kosong, email kosong, account kosong) →
  fallback dan `idToken` kosong → Rust; data BLOB, surrogate JS-only, priority
  di luar safe integer/string → fallback; variasi `maskName` (emoji batas aman
  8 unit, potong surrogate → fallback, 16/17 unit), PSD string/false, data
  array, priority negatif, data TEXT non-UTF8 → fallback, pemulihan setelah
  fallback; 14 koneksi fixture beragam (eligible oauth/mcode-lease/apikey,
  non-eligible, PSD penuh/kosong/null, envelope error/terenkripsi,
  `SAFE_PSD_FIELDS` + extra dibuang, `displayName`/`globalPriority`/field
  lain, priority 0/null/duplikat/negatif, `isActive` 0/1).
- Setiap respons `match58` (Rust dan referensi JS) dipindai eksplisit terhadap
  seluruh nilai secret fixture (`gsk-secret`, `sk-deepseek-secret`,
  `codex-id-token`, `codex-refresh`, `ag-secret`, `psd-secret`,
  `cursor-secret`, `kiro-secret`, `claude-secret`) dan ditutup dengan check
  `batch58 tidak ada secret bocor di respons`.
- Data TEXT non-UTF8 kini di-fallback tanpa panic: `yur-db::YurDb::
  list_provider_connections` membaca `ValueRef` dan memeriksa UTF-8 sendiri
  (BLOB/TEXT non-UTF8/priority non-finite → `Ok(None)` → fallback Node).

## Bench Node vs Rust real

Script:
- `rust/yur-sidecar/scripts/bench-batch58-fixture.mjs`
- `rust/yur-sidecar/scripts/bench-batch58.mjs`
- Hasil mentah: `rust/yur-sidecar/scripts/bench-batch58-results-20261227.json`.

Pengukuran: 5 round interleaved (urutan Node/Rust berganti tiap round),
warmup 50 per skenario, N=1000 untuk c=1 dan N=1500 untuk c=8, HTTP hop penuh
(klien → Next production server `custom-server.js` atau `yur-sidecar` →
SQLite), fixture SQLite sama (44 koneksi; 41 eligible). PID nyata dari
`ss -ltnp`: Node `2585710` port `20400`, Rust `2585726` port `20401`.
Fixture: `bench-batch58-fixture.mjs /home/boxd/bench58/data` (guard menolak
DATA_DIR non-bench kecuali `--force`; menghapus isi settings/kv/connections
lalu mengisi 44 koneksi deterministik: 12 codex oauth, 8 groq, 6 ollama,
4 antigravity, 3 deepseek, 3 kiro, 1 cursor mcode-lease eligible, 3 tidak
eligible, 4 codex oauth idToken kosong).

- Parity respons diverifikasi sebelum timing dan setiap run diverifikasi ulang
  terhadap hash Node; target Rust juga dicek bukan fallback Node (header
  `vary` persis `Origin`, tanpa header keamanan Next). Semua 80 run byte-identik:
  - `client-default` (`/api/providers/client`, 5898 B):
    sha256 `7146a159ec6f8b163614c484931d1970971570ea8e24f6d9193df62730659b42`
  - `client-provider` (`/api/providers/client?provider=codex`, 4953 B):
    sha256 `a4b3100fc76ea1e9bbd43b7f59d96dac96b573d13c921ddd524e112e1b5b4a79`
  - `client-sort-all`
    (`/api/providers/client?sort=provider&pageSize=500`, 12074 B):
    sha256 `9d813aa00db21aa7f521dbf6156cd1062ec9a4bfe16803c821343600840ca091`
  - `client-inactive`
    (`/api/providers/client?accountStatus=inactive&sort=provider`, 3320 B):
    sha256 `5beb17f364eed074654f57453759e141503902bddc4b96777bbe7c649527108f`

Median 5 run (rps, p50/p95/p99 ms, CPU/req ms, RSS MB):

| Skenario | c | Target | rps | p50 | p95 | p99 | CPU/req | RSS |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| client-default | 1 | Node | 363.7 | 2.53 | 3.15 | 8.22 | 2.880 | 558.7 |
| client-default | 1 | Rust | 575.4 | 1.53 | 2.64 | 2.72 | 1.570 | 29.5 |
| client-default | 8 | Node | 397.1 | 18.83 | 26.28 | 30.16 | 2.840 | 559.1 |
| client-default | 8 | Rust | 2868.1 | 2.53 | 5.41 | 6.98 | 1.040 | 29.4 |
| client-provider | 1 | Node | 371.0 | 2.54 | 3.94 | 7.32 | 2.900 | 559.1 |
| client-provider | 1 | Rust | 675.0 | 1.16 | 2.49 | 2.71 | 1.340 | 29.4 |
| client-provider | 8 | Node | 406.3 | 18.91 | 25.02 | 27.29 | 2.647 | 559.2 |
| client-provider | 8 | Rust | 2890.4 | 2.47 | 5.18 | 7.10 | 0.987 | 29.4 |
| client-sort-all | 1 | Node | 355.3 | 2.66 | 4.30 | 7.95 | 3.170 | 559.0 |
| client-sort-all | 1 | Rust | 503.9 | 1.79 | 2.86 | 3.07 | 1.810 | 29.4 |
| client-sort-all | 8 | Node | 402.0 | 19.33 | 25.48 | 27.55 | 2.713 | 559.1 |
| client-sort-all | 8 | Rust | 2610.2 | 2.65 | 5.93 | 7.62 | 1.073 | 30.4 |
| client-inactive | 1 | Node | 379.7 | 2.52 | 3.08 | 7.08 | 2.640 | 559.0 |
| client-inactive | 1 | Rust | 635.9 | 1.35 | 2.44 | 2.62 | 1.450 | 30.0 |
| client-inactive | 8 | Node | 407.1 | 18.90 | 25.29 | 26.73 | 2.687 | 559.1 |
| client-inactive | 8 | Rust | 3132.3 | 2.30 | 4.92 | 6.68 | 0.927 | 30.3 |

Ringkasan rasio (Rust/Node):
- client-default: rps 1.58x (c=1) / 7.22x (c=8); p95 1.19x / 4.86x;
  CPU/req 1.83x / 2.73x.
- client-provider: rps 1.82x / 7.11x; p95 1.59x / 4.83x; CPU/req 2.16x /
  2.68x.
- client-sort-all: rps 1.42x / 6.49x; p95 1.50x / 4.30x; CPU/req 1.75x /
  2.53x.
- client-inactive: rps 1.67x / 7.70x; p95 1.26x / 5.14x; CPU/req 1.82x /
  2.90x.
- RSS median ~29.4–30.4 MB Rust vs ~558.7–559.2 MB Node.
- `finalStats`: Node RSS 629280 KB / HWM 677532 KB; Rust RSS 31960 KB / HWM
  143420 KB (HWM Rust ~140.1 MB dari pemuatan katalog registry saat start).

## Reviewer gate independen

Reviewer read-only (subagent general) menemukan **0 P0/P1/P2, 6 P3**; semuanya
diperbaiki:
1. Bench hanya cek panjang body saat timing dan hash sesudah loop tanpa
   pembanding → `measure()` kini memverifikasi sha256 setiap run terhadap hash
   Node dan `assertRustHandled` memastikan target Rust bukan fallback Node
   (pre-parity, semua warmup, dan sampel pasca-run).
2. Guard mati `if page_size_i < 1 { return None; }` di `batch58.rs` dihapus
   (page_size selalu integer >= 1 dari `parse_positive_int` + clamp).
3. Komentar fixture salah ("36 koneksi", "4 tidak eligible") → diperbaiki
   menjadi 44 koneksi / 41 eligible / 3 tidak eligible + 1 cursor mcode-lease
   eligible.
4. JSON hasil bench belum masuk git → di-commit bersama script; header script
   memuat perintah regenerasi.
5. Test `is_proxy_path` belum menyebut `/api/providers/client` eksplisit →
   ditambah assertion path statis kapital, backslash, dan percent-decoded
   traversal.
6. Golden belum meng-assert ketiadaan secret secara langsung → pemindaian 9
   nilai secret fixture di respons Rust + referensi JS, ditutup check
   `batch58 tidak ada secret bocor di respons` (total golden 4558).
- Temuan tambahan saat verifikasi golden: `yur-db::list_provider_connections`
  memakai `Row::get::<rusqlite::types::Value>` yang panic pada TEXT non-UTF8
  (ditangkap `spawn_blocking` → fallback, tapi mencetak panic). Kini memakai
  `ValueRef` + validasi UTF-8 → `Ok(None)` → fallback Node tanpa panic.

## Bukti verifikasi
- `cargo fmt --check` (yur-core, yur-db, yur-executor, yur-sidecar): exit 0.
- `cargo clippy --offline --locked --all-targets -- -D warnings`: exit 0.
- `cargo test --offline --locked`: `yur-core` 6, `yur-db` 48+5, `yur-executor`
  8+1, `yur-sidecar` 299 — semua pass, exit 0.
- `cargo build --manifest-path rust/yur-sidecar/Cargo.toml --offline --locked
  --release`: exit 0.
- `node rust/yur-sidecar/scripts/golden-api.mjs
  rust/yur-sidecar/target/release/yur-sidecar`: `golden-api: 4558/4558 pass`,
  exit 0 (`EXPECTED_GOLDEN_TOTAL = 4558`, tanpa panic).
- `npx eslint` untuk script JS baru/berubah (`golden-api.mjs`,
  `bench-batch58.mjs`, `bench-batch58-fixture.mjs`,
  `gen-provider-catalog.mjs`): exit 0.
- `git diff --check`: exit 0.
