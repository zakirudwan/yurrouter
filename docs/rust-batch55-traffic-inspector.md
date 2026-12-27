# Batch #55: GET /api/yur/traffic + GET /api/yur/traffic/[id] (Traffic Inspector, Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; every other
method stays on Node through the existing fallback. Batch ini menambah dua
route API read-only ke sidecar Rust.

## Konteks + pilihan batch

Traffic Inspector hanya membaca data lokal (SQLite `settings`, `kv`,
`usageHistory`, `requestDetails`, `yurRoutingLog`), tanpa fetch eksternal dari
Rust, dan tanpa menulis file atau direktori. Route yang di-port hanya jalur
deterministik yang tidak memanggil jaringan dan tidak menulis:

- **List** (`GET /api/yur/traffic`): gate route `authorizeTrafficInspector`
  (sesi cookie penuh MFA-aware) setelah guard middleware dashboardGuard, lalu
  `usageHistory` (halaman terbaru dulu) + `yurRoutingLog` (100 keputusan
  terbaru, difilter provider/model/status di JS) dan paginasi.
- **Detail** (`GET /api/yur/traffic/[id]`): satu baris `usage-<n>` (+ kandidat
  routing heuristik ±2 menit), `details-<id>` (payload selalu diredaksi), atau
  `routing-<n>`.
- **`GET /api/yur/traffic/stream`** (SSE, polling DB tiap 3 detik) TIDAK
  di-port: tetap Node. Di sidecar path ini tidak pernah didaftarkan dan selalu
  diproxy ke Node.

Mode publik (`YUR_PUBLIC_MODE=1` + `x-yur-public: 1`) hanya mengizinkan
`/api/health` dan `/api/version`; kedua route dijawab 404
`{"error":"Not found"}` oleh gate yang sama dengan batch #54 (`api_batch2`
`rust/yur-sidecar/src/main.rs` dan `traffic_id_route` baru).

Di sidecar keduanya terdaftar di:

- route axum `GET /api/yur/traffic` (`any(api_route)`) dan
  `/api/yur/traffic/{id}` (`any(traffic_id_route)`) di `rust/yur-sidecar/src/main.rs`,
- `API_BATCH_PATHS` (`"/api/yur/traffic"`),
- subpath `is_api_batch_path` (`/api/yur/traffic/`): trailing slash, subpath,
  dan varian kapital di-proxy utuh ke Node,
- `API_BATCH2_PATHS` (`"/api/yur/traffic"`),
- daftar cek header ganda / non-UTF8 di `api_route` (`cookie`,
  `x-9r-cli-token`, `x-yur-public`, `host`, `origin`),
- dispatch `api_batch2` untuk list,
- handler `traffic_id_route` untuk dynamic detail.

Karena route lain (kapital, trailing slash, subpath, method selain GET, HEAD,
header ganda) tidak cocok path persis, request tersebut diproxy ke Node apa
asuhnya. Rincian `%xx` pada path: encoding di segmen statis (mis.
`/api/yur/%74raffic`) tidak cocok route sehingga di-proxy ke Node; encoding di
segmen `id` dinamis (mis. `/%75sage-1`, `/details-a%20b`, `/details-a%252Bb`)
di-decode satu kali lalu dilayani Rust bila masuk subset (sama dengan Next),
escape `%` rusak/terpotong (mis. `usage-%ZZ`, `usage-%a`) atau `%FF`/UTF-8
overlong di-proxy ke Node. Backslash di path ditolak 404 oleh sidecar tanpa
proxy (kebijakan `is_proxy_path`), dan path traversal `/%2e%2e/settings`
ditolak 404.

Modul murni: `rust/yur-sidecar/src/batch55.rs`. Query DB baru:
`YurDb::usage_history_page`, `YurDb::usage_history_by_id`,
`YurDb::request_detail_data_by_id` di `rust/yur-db/src/lib.rs`.

## 1. `GET /api/yur/traffic`

Referensi: `src/app/api/yur/traffic/route.js`,
`src/lib/yur/trafficInspector.js`, `src/lib/db/repos/usageRepo.js`
(`getUsageHistoryPage`), `src/lib/db/repos/yurRepo.js`
(`listRoutingDecisions`).

1. **Auth**: guard middleware dashboardGuard berjalan dulu (`guard_allows`),
   lalu gate `route_session_full` yang mencerminkan
   `authorizeTrafficInspector`:
   - tanpa cookie `auth_token` valid → 401 `{"error":"Unauthorized"}`;
   - token valid tetapi bukan sesi penuh saat MFA aktif → 403
     `{"error":"MFA diperlukan: selesaikan verifikasi TOTP dulu"}`;
   - token valid + `totpVerified: true`, atau MFA tidak aktif → 200.
   - CLI token dan `requireLogin=false` lokal lolos middleware tetapi tetap
     ditolak gate route (401 bila tanpa cookie; 403 bila cookie plain + MFA
     aktif), persis perilaku Node.
   - error DB/secret/shape tak dikenal → fallback Node utuh.
2. **Validasi query** (`parseTrafficParams`, urutan persis JS):
   - `page`: `parseInt(raw, 10)`; NaN/absen → 1. `< 1` → 400
     `{"error":"Page must be >= 1"}`.
   - `pageSize`: `parseInt(raw, 10)`; NaN/absen → 20. `< 1 || > 100` → 400
     `{"error":"PageSize must be between 1 and 100"}`.
   - `page > 1_000_000` → fallback Node (batas offset aman).
   - filter `provider`, `model`, `connectionId`, `status`: string truthy
     diterapkan; kosong dilewati. Nilai > 4000 unit UTF-16 atau mengandung
     U+FFFD (`%FF`) → fallback Node.
   - `startDate`, `endDate`: hanya bentuk tanggal ISO kanonik yang didukung
     pasti; teks invalid (`bukan-tanggal`), bentuk ambigu
     (`12/20/2026`, `2026-02-30`, datetime tanpa zona) → fallback Node
     (Node lalu mengembalikan 400 `${k} bukan tanggal valid` atau
     menginterpretasikan tanggal sesuai timezone server).
   - Nilai parameter yang mengandung U+FFFD → fallback Node.
3. **Data usage**: `usage_history_page` (`rust/yur-db/src/lib.rs`), SQL
   identik `getUsageHistoryPage`:
   - WHERE urutan: `provider = ?`, `model = ?`, `connectionId = ?`,
     `status = ?`, `timestamp >= ?`, `timestamp <= ?` (tanggal sudah ISO
     kanonis hasil `toISOString()`, string filter sudah di-strip NUL seperti
     `withNullByteSafeParams` driver JS).
   - `SELECT COUNT(*) AS c FROM usageHistory ...` → total (None bila bukan
     integer ≥ 0 yang aman di JS).
   - `SELECT id, timestamp, provider, model, connectionId, apiKey, endpoint,
     cost, status, tokens, requestId, attemptSeq FROM usageHistory ...
     ORDER BY id DESC LIMIT ? OFFSET ?`, `offset = (page - 1) * pageSize`.
   - `tokens` di-parse `parseJson(tokens, {})`; `apiKey` mentah tidak pernah
     keluar, hanya `maskApiKey(apiKey)`.
4. **Bentuk `toTrafficRequest(row)`** (urutan kunci persis):
   `id: "usage-" + row.id`, `source: "usage"`, `timestamp ?? null`,
   `provider ?? null`, `model ?? null`, `connectionId ?? null`,
   `apiKeyMasked ?? null`, `endpoint ?? null`, `status ?? "ok"`,
   `latencyMs: null`, `promptTokens` =
   `tokens.prompt_tokens ?? tokens.input_tokens ?? row.promptTokens ?? 0`,
   `completionTokens` =
   `tokens.completion_tokens ?? tokens.output_tokens ?? row.completionTokens ?? 0`,
   `cost ?? 0`, `request: {redacted:true}`, `response: {redacted:true}`.
   `row.promptTokens`/`row.completionTokens` tidak ada di SELECT
   `getUsageHistoryPage`/`getUsageHistoryById`, jadi di runtime fallback itu
   inert dan hasilnya sama dengan 0; Rust memakai `tokens.* ?? 0`.
   Operator `??` berarti `0`/`""`/`false` dipertahankan, bukan diganti default.
   `tokens` yang bukan objek (array/string/angka) menghasilkan 0.
   `maskApiKey` (`usageRepo.js:7`): falsy/non-string → null; trim; panjang
   UTF-16 ≤ 12 → huruf pertama + `"***"` (setelah trim kosong → `"***"`); else
   8 huruf pertama + `"***"` + 4 huruf terakhir.
5. **Data routing**: `listRoutingDecisions({ limit: 100, since:
   startDate ? new Date(startDate).toISOString() : null, until: endDate ?
   new Date(endDate).toISOString() : null })` lewat
   `routing_log_export_page(None, since_iso, until_iso, None, None, None, 100,
   0)` (tanpa filter provider/model/status di SQL). Lalu filter JS:
   - `provider`: `chosenModel?.startsWith(provider + "/") ||
     actualModel?.startsWith(provider + "/")`;
   - `model`: `chosenModel === model || actualModel === model`;
   - `status`: `outcome === status`.
6. **Bentuk `toTrafficRouting(decision)`** (urutan kunci persis):
   `id: "routing-" + decision.id`, `source: "routing"`,
   `timestamp: createdAt ?? null`, `mode ?? null`, `sessionId ?? null`,
   `strategy ?? null`, `tier ?? null`, `score ?? null`,
   `reasons: Array.isArray(decision.reasons) ? decision.reasons : []`,
   `steps: Array.isArray(decision.steps) ? decision.steps : []`,
   `chosenModel ?? null`, `actualModel ?? null`, `outcome ?? null`,
   `latencyMs ?? null`, `costMicroUsd ?? null`,
   `shadowDiffers: !!decision.shadowDiffers` (boolean JSON).
   `reasons`/`steps` memakai `parseJson(kolom, [])` lalu cek array; JSON rusak
   atau non-array → `[]`.
7. **Respons 200** urutan kunci `requests`, `routing`, `pagination` dengan
   `pagination: { page, pageSize, totalItems, totalPages }`,
   `totalPages = Math.max(1, Math.ceil(total / pageSize))`. Header `Vary:
   Origin` (`Batch2::Allow(v, false)`), tanpa cache-control.
8. **Error**: DB query error → 500 `{"error":"Failed to fetch traffic"}`,
   persis `catch` route JS. Bentuk baris yang tidak bisa dicerminkan persis
   (BLOB, integer di luar safe JS, REAL non-finite, teks non-UTF8, JSON yang
   mungkin sah di JS tapi tidak di serde, angka dengan format JSON.stringify
   berbeda, string mask yang membelah surrogate) → fallback Node utuh.
9. **Fallback Node**: flag mati, method selain GET (POST/PUT/DELETE/PATCH/HEAD/
   OPTIONS), varian kapital/trailing slash/subpath pada segmen statis, escape
   `%` rusak atau `%FF`/UTF-8 overlong, header auth ganda/non-UTF8, parameter
   di luar subset di atas, DB tidak bisa dibuka.

## 2. `GET /api/yur/traffic/[id]`

Referensi: `src/app/api/yur/traffic/[id]/route.js`.

1. **Auth**: sama persis dengan list (guard middleware lalu gate
   `route_session_full`, 401/403/200). Mode publik 404.
2. **Validasi id** (`parseTrafficId`): regex `/^(usage|details|routing)-(.+)$/`
   atas `params.id` yang sudah di-percent-decode. Selain itu 400
   `{"error":"Format id tidak dikenal (usage-<n> | details-<id> | routing-<n>)"}`.
   - id `stream` → selalu Node (SSE).
   - id kosong, mengandung slash/U+FFFD, atau karakter kontrol (Unicode Cc)
     → fallback Node. Newline/`\r`/`U+2028`/`U+2029` di dalam id dilayani
     Rust dan menghasilkan 400 format id yang sama dengan JS (regex `.` tidak
     cocok line terminator); `U+2028`/`U+2029` bukan Cc sehingga lolos
     `id_mirrorable`. Escape `%` rusak/terpotong atau `%FF`/UTF-8 overlong →
     fallback Node. Backslash di path ditolak 404 oleh sidecar tanpa proxy
     (kebijakan `is_proxy_path`), bukan fallback.
3. **`routing-<raw>`**:
   - `Number(raw)` subset `js_number`; non-subset → fallback Node.
     Nilai finite aman → `usage_history`/`yurRoutingLog` by id
     (`SELECT * FROM yurRoutingLog WHERE id = ?`, ikatan angka JS seperti
     batch #32 `routing_decision_row`).
   - Baris tidak ada → 404 `{"error":"keputusan tidak ditemukan"}`.
   - Ada → 200 `{"routing": toTrafficRouting(row)}` (tanpa `candidates`/
     `escalations`/`judge`).
   - Non-safe finite / di luar subset angka → fallback Node.
4. **`details-<raw>`**:
   - `SELECT data FROM requestDetails WHERE id = ?`.
   - Baris tidak ada, `data` NULL, JSON rusak, atau nilai JSON falsy → 404
     `{"error":"detail tidak ditemukan"}`.
   - Truthy → 200 `{"detail": redactRequestDetail(parseJson(data))}`; kunci
     `request`, `providerRequest`, `providerResponse`, `response` selalu
     diganti `{"redacted":true}` (reuse `request_details::redacted_detail`).
   - Data > 1 MiB, nesting > 100, overflow eksponen, surrogate tunggal, atau
     angka tidak aman → fallback Node. Data non-TEXT → fallback Node.
5. **`usage-<raw>`**:
   - `Number(raw)`: subset `js_number`; non-finite/pecahan → 400
     `{"error":"id usage harus angka"}`; non-subset → fallback Node;
     finite integer di luar safe JS → fallback Node.
   - `usage_history_by_id(id)` (`SELECT id, timestamp, provider, model,
     connectionId, apiKey, endpoint, cost, status, tokens FROM usageHistory
     WHERE id = ?`). Tidak ada → 404 `{"error":"request tidak ditemukan"}`.
   - Ada → `request: toTrafficRequest(row)` + `listRoutingDecisions({limit:
     100})` lewat `routing_log_export_page(None,None,None,None,None,None,100,0)`
     lalu `matchRoutingForRequest(row, decisions)`:
     - `ts = row.timestamp ? Date.parse(row.timestamp) : NaN`; timestamp
       kosong/null → `[]`; timestamp di luar subset `usage::parse_iso_ms` →
       fallback Node.
     - Filter keputusan: `createdAt` falsy dilewati; bila `row.model` truthy,
       `chosenModel === model || actualModel === model`; `dt =
       |Date.parse(createdAt) - ts|` (di luar subset → fallback Node),
       `dt <= 120000`. Urut stabil naik `dt`. Tiap kandidat dipetakan
       `toTrafficRouting`.
   - Respons 200 `{"request": ..., "routingCandidates": [...]}` urutan kunci
     tersebut.
6. **Error**: DB query error → 500 `{"error":"Failed to fetch traffic detail"}`
   persis `catch` route JS. Bentuk tak tercerminkan → fallback Node utuh.

## 3. Yang tetap Node

- `GET /api/yur/traffic/stream` (SSE, polling DB tiap 3 detik).
- Semua method selain GET (POST/PUT/DELETE/PATCH/HEAD/OPTIONS).
- Varian path kapital, trailing slash, subpath, encoding segmen statis,
  escape `%` rusak/`%FF`/UTF-8 overlong, traversal (backslash ditolak 404 oleh
  sidecar tanpa proxy, bukan fallback).
- Header auth ganda / non-UTF8.
- Semua parameter/bentuk data di luar subset yang didokumentasikan di atas.

## Verifikasi

- Golden differential: `rust/yur-sidecar/scripts/golden-api.mjs`, blok
  `// ===== Batch API #55` memakai route asli lewat jiti di child process
  dengan `DATA_DIR` khusus `data55` (skema SQLite manual `settings`, `kv`,
  `usageHistory`, `requestDetails`, `yurRoutingLog`), cookie helper, shim
  `Request`/`nextUrl`/`cookies`, dan `globalThis.fetch` yang melempar
  (offline). Status, body byte, dan `Vary` dibandingkan persis. Keluaran:
  `golden-api: 4155/4155 pass` (`EXPECTED_GOLDEN_TOTAL = 4155`).
- Unit test Rust: `rust/yur-sidecar/src/batch55.rs`, `rust/yur-db/src/lib.rs`
  (termasuk `b64url_decode_setara_atob`), `rust/yur-sidecar/src/api.rs`
  (`cookie_parse`):
  - `rust/yur-core`: 6 passed, 0 failed
  - `rust/yur-db`: 47 passed + 5 passed, 0 failed
  - `rust/yur-executor`: 8 passed + 1 passed, 0 failed
  - `rust/yur-sidecar`: 281 passed, 0 failed
- Perintah verifikasi yang dijalankan dari root repo
  (`export PATH="$HOME/.cargo/bin:$PATH"`, `TMPDIR=/home/boxd/tmp`):
  - `cargo fmt --manifest-path rust/<crate>/Cargo.toml -- --check` untuk
    `yur-core`, `yur-db`, `yur-executor`, `yur-sidecar` → exit 0
  - `cargo clippy --offline --locked --manifest-path
    rust/<crate>/Cargo.toml --all-targets -- -D warnings` untuk keempat crate
    → exit 0
  - `cargo test --offline --locked --manifest-path
    rust/<crate>/Cargo.toml` untuk keempat crate → semua passed (6 / 47+5 /
    8+1 / 281)
  - `cargo build --offline --locked --release --manifest-path
    rust/yur-sidecar/Cargo.toml` → exit 0
  - `node rust/yur-sidecar/scripts/golden-api.mjs
    rust/yur-sidecar/target/release/yur-sidecar` → `golden-api: 4155/4155
    pass`, exit 0
  - `npx eslint rust/yur-sidecar/scripts/bench-batch55.mjs
    rust/yur-sidecar/scripts/bench-batch55-fixture.mjs` → exit 0
  - `git diff --check` → exit 0
- Bench A/B: `rust/yur-sidecar/scripts/bench-batch55.mjs` + fixture
  `bench-batch55-fixture.mjs`, hasil JSON
  `rust/yur-sidecar/scripts/bench-batch55-results-20261227.json`. 27 Des
  2026, 5 run interleaved, N=1000 (c=1) / 1500 (c=8), warmup 50, HTTP hop
  penuh Node `custom-server.js` vs sidecar `YUR_API_RUST=1`, body
  byte-identik sha256 diverifikasi sebelum pengukuran:
  - `traffic-list` 46.330 B
    `2c0cbd1022b7ffa3db52a5c974a39252a1122bb241c4aee40e5a54cf1ccc89ec`
    c=1 0,82x rps, c=8 3,34x rps
  - `traffic-list-filter` 8.324 B
    `da5c52e6c5db687c37353097f4068a470d6d2365933d8f64dbdf25807173c610`
    c=1 1,30x rps, c=8 5,53x rps
  - `traffic-list-page5` 46.287 B
    `e0d139c408d724c1e54adb0959f3fb99d08411c6cdbeebb89231d47c626b3c24`
    c=1 0,85x rps, c=8 3,38x rps
  - `traffic-detail-usage` 1.948 B
    `f7e74e1ea43ea553a432103f84a82688af79a7a1330ad77257d6f9892739c0c6`
    c=1 1,64x rps, c=8 7,41x rps
  - `traffic-detail-details` 416 B
    `2d912c37cf158becacb279be96fb6fd4ced6239e9a2d4e3c75c1790811269ffc`
    c=1 4,64x rps, c=8 10,55x rps
  - `traffic-detail-routing` 398 B
    `a5225a6972c19653d38b739e30b5d02f369efc12331fb7469f3d2ba4896344a5`
    c=1 4,37x rps, c=8 11,27x rps
  - Rasio p95 Node/Rust 0,68–9,06x; CPU/req Node/Rust 0,90–6,61x; RSS
    median ~46,0–48,5 MB vs ~683,6–687,1 MB; `finalStats` Node RSS 706.040 KB
    / HWM 706.040 KB vs Rust RSS 48.652 KB / HWM 52.192 KB. Catatan jujur:
    list c=1 sedikit lebih lambat dari Node (0,82–0,85x) karena biaya hop HTTP
    + paging 100 keputusan routing; c=8 menang 3,34–3,38x. Tetap opt-in
    `YUR_API_RUST`.

## Temuan reviewer gate + perbaikan

1. **LOW (non-blocking): `auth_token_cookie` tidak mencerminkan Next
   `RequestCookies`.** Sebelumnya pasangan `auth_token` pertama menang dan
   nilai di-trim / kutip `"..."` dibuang, sedangkan `parseCookie` di
   `@edge-runtime/cookies` (`cookie.split(/; */)`, `decodeURIComponent`,
   pasangan terakhir menang) tidak men-trim dan tidak membuang kutip.
   Diperbaiki di `rust/yur-sidecar/src/api.rs`: decode `%XX` seperti
   `decodeURIComponent`, pasangan terakhir menang, escape rusak/non-UTF8
   melewati pasangan itu, nilai kosong = tidak ada. Shim referensi di
   `rust/yur-sidecar/scripts/golden-api.mjs` (batch #54 dan #55) ikut
   mencerminkan `RequestCookies`; golden menambah kasus duplicate
   `auth_token`, nilai ter-encode, kutip, trailing space, dan `%ZZ`.
2. **Terkait: jose `jwtVerify` menerima whitespace ASCII di segmen signature
   JWT.** `b64url_decode` di `rust/yur-db/src/lib.rs` disesuaikan dengan
   `forgiving-base64` WHATWG (`atob`) yang dipakai jose: whitespace ASCII
   diabaikan, padding `=` hanya sah di ekor saat panjang kelipatan 4, panjang
   sisa 1 ditolak. Unit test `b64url_decode_setara_atob` ditambah.
3. **Paritas path: escape `%` rusak.** Sebelumnya `GET
   /api/yur/traffic/usage-%ZZ` dijawab Rust 400 JSON, sedangkan Next melempar
   `DecodeError` sebelum route handler. Diperbaiki: `percent_decode_strict` di
   `rust/yur-sidecar/src/main.rs` membuat `traffic_id_route` fallback ke Node
   bila escape `%` rusak/terpotong atau byte hasil bukan UTF-8 valid (termasuk
   `%FF`/overlong). Golden menambah kasus fallback `usage-%ZZ`, `%ZZ`,
   `usage-%a`.
4. **Dokumentasi menyamakan varian `%xx`, backslash, dan
   `U+2028`/`U+2029` dengan fallback Node.** Dikoreksi di dokumen ini:
   encoding di segmen `id` dinamis dilayani Rust (sama dengan Next); backslash
   ditolak 404 oleh sidecar tanpa proxy (kebijakan `is_proxy_path`); karakter
   kontrol Cc fallback Node; `U+2028`/`U+2029` dilayani Rust dan menghasilkan
   400 format id yang sama dengan JS. Golden menambah kasus
   `details-a%E2%80%A8b` dan `details-a%E2%80%A9b`.
5. **Nama/typo dan detail `tokens`.** `traffic_detail_route` dikoreksi menjadi
   `traffic_id_route`, typo "trailng slash" diperbaiki, dan fallback
   `row.promptTokens`/`row.completionTokens` di dokumentasi dilengkapi
   (inert karena tidak ada di SELECT).
6. **Cakupan golden tambahan.** Kasus duplikat parameter invalid
   (`?page=0&page=1`, `?page=&page=2`), `?provider=%ZZ`/`%`, filter overlong
   `%E0%80%80`, `usage-0b1`, `usage-+1`, `routing-0b1`,
   `usage-9007199254740992`, serta baris list abnormal (tokens BLOB, apiKey
   non-UTF8, tokens unsafe int) ditambahkan. Total golden menjadi
   `4155/4155`.
