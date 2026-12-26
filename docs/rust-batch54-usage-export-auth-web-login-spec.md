# Batch #54: GET /api/usage/export + GET /api/auth/saml/metadata + GET /api/providers/web-login + GET /api/yur/fx-rate (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; every other
method stays on Node through the existing fallback. Batch ini menambah empat
route API read-only ke sidecar Rust.

## Konteks + pilihan batch

Keempat route hanya membaca data lokal (SQLite `settings`, `kv`,
`usageHistory`, `yurRoutingLog`, `requestDetails` + direktori
`browser-profiles`), tanpa fetch eksternal dari Rust, dan tanpa menulis file
atau direktori. Route yang di-port hanya jalur deterministik yang tidak
memanggil jaringan dan tidak menulis:

- **Export** (`GET /api/usage/export`): gate route `authorizeTrafficInspector`
  (sesi cookie penuh MFA-aware) setelah guard middleware dashboardGuard,
  lalu streaming CSV/JSON dari 3 sumber.
- **SAML metadata** (`GET /api/auth/saml/metadata`): publik by design
  (`PUBLIC_API_PATHS` prefix `/api/auth/saml`), tetapi Rust hanya melayani
  kasus belum dikonfigurasi (404 XML statis). Bila `samlEntryPoint` dan
  `samlCert` truthy, `generateSamlMetadata` tetap Node.
- **Web login** (`GET /api/providers/web-login`): tanpa `?provider` (atau
  kosong) mengembalikan daftar provider tetap + nama profil browser.
  `?provider=...` (status sesi, bisa menyimpan koneksi) tetap Node.
- **FX rate** (`GET /api/yur/fx-rate`): hanya override manual `fxRateOverride`
  atau cache kv `fxRateUsdIdr` yang masih segar (< 6 jam), sehingga dijamin
  tanpa jaringan. Cache basi/kosong (fetch live `open.er-api.com`) dan `PUT`
  tetap Node.

Mode publik (`YUR_PUBLIC_MODE=1` + `x-yur-public: 1`) hanya mengizinkan
`/api/health` dan `/api/version`; keempat route di atas dijawab 404
`{"error":"Not found"}` oleh gate `rust/yur-sidecar/src/main.rs:6001-6011`
(export/web-login/fx-rate juga punya gate yang sama di
`rust/yur-sidecar/src/main.rs:1529-1531`; SAML sebelum handler-nya).

Di sidecar keempatnya terdaftar di:

- route axum `rust/yur-sidecar/src/main.rs:254-257` (`any(api_route)`),
- `API_BATCH_PATHS` `rust/yur-sidecar/src/main.rs:533-535`,
- subpath `is_api_batch_path`
  `rust/yur-sidecar/src/main.rs:634-638`
  (`/api/usage/export/`, `/api/auth/saml/metadata/`,
  `/api/providers/web-login/`, `/api/yur/fx-rate/`),
- `API_BATCH2_PATHS` `rust/yur-sidecar/src/main.rs:1120,1130-1131`,
- pengecekan header ganda / non-UTF8
  `rust/yur-sidecar/src/main.rs:5990-5996`
  (`cookie`, `x-9r-cli-token`, `x-yur-public`, `host`, `origin`),
- handler SAML langsung `rust/yur-sidecar/src/main.rs:6048-6074`,
- dispatch `api_batch2` `rust/yur-sidecar/src/main.rs:1644-1721`
  (export `:1644-1686`, web-login `:1687-1699`, fx-rate `:1700-1721`),
- `Batch2::Raw(StatusCode, String, Vec<(&'static str, String)>)`
  `rust/yur-sidecar/src/main.rs:1516`, ditangani di outcome
  `api_batch2` `:2921-2932` dan `by_id_read` `:4961-4972` (selalu
  menambahkan `Vary: Origin`).

Karena route lain (kapital, trailing slash, subpath, `%xx`, method selain GET,
HEAD, header ganda) tidak cocok path persis, request tersebut diproxy ke Node
apa adanya. Path traversal `/%2e%2e/settings` ditolak 404 oleh sidecar.

Modul murni: `rust/yur-sidecar/src/batch54.rs` (konstanta `:42-118`,
`parse_export_params` `:227`, `csv_escape` `:390`, `map_usage_row` `:532`,
`map_routing_row` `:571`, `export_row_values` `:617`, `fetch_page` `:715`,
`export_filename` `:796`, `run_export` `:808`, `saml_not_configured` `:888`,
`posix_join` `:899`, `resolve_writable_data_dir` `:1067`, `js_sort` `:1098`,
`list_web_login_profiles` `:1107`, `web_login_list_response` `:1136`,
`finalize_fx` `:1161`). Query DB baru:
`YurDb::rows_as_json_checked` `rust/yur-db/src/lib.rs:848`,
`YurDb::usage_history_export_page` `:1651`,
`YurDb::routing_log_export_page` `:1706`.

## 1. `GET /api/usage/export`

Referensi: `src/app/api/usage/export/route.js`,
`src/lib/yur/logExport.js`, `authorizeTrafficInspector`
`src/lib/yur/trafficInspector.js:72-80`.

1. **Auth**: guard middleware dashboardGuard berjalan dulu
   (`guard_allows`, `rust/yur-sidecar/src/main.rs:1581-1586`), lalu gate
   `route_session_full` (`rust/yur-sidecar/src/main.rs:1419-1449`) yang
   mencerminkan `authorizeTrafficInspector`:
   - tanpa cookie `auth_token` valid → 401 `{"error":"Unauthorized"}`;
   - token valid tetapi bukan sesi penuh saat MFA aktif → 403
     `{"error":"MFA diperlukan: selesaikan verifikasi TOTP dulu"}`;
   - token valid + `totpVerified: true`, atau MFA tidak aktif → 200.
   - CLI token dan `requireLogin=false` lokal lolos middleware tetapi tetap
     ditolak gate route (401 bila tanpa cookie; 403 bila cookie plain + MFA
     aktif), persis perilaku Node (middleware meloloskan, route menolak).
   - error DB/secret/shape tak dikenal → fallback Node utuh.
2. **Validasi query** (`parse_export_params`,
   `rust/yur-sidecar/src/batch54.rs:227`), urutan persis `parseExportParams`:
   - `source`: kosong/absen → `usage`; selain `usage|routing|request-details`
     → 400 `{"error":"source tidak dikenal (usage|routing|request-details)"}`.
   - `format`: kosong/absen → `csv`; selain `csv|json` → 400
     `{"error":"format tidak dikenal (csv|json)"}`.
   - `limit`: kosong/absen → 10.000; `Number(raw)` yang bukan bilangan bulat
     ≥ 1 (0, negatif, pecahan, `Infinity`, `%20`) → 400
     `{"error":"limit harus bilangan bulat >= 1 (maks 10000)"}`; nilai
     > 10.000 dijepit ke 10.000. Bentuk yang tidak tercerminkan `js_number`
     (mis. `abc`, `1_000`) → fallback Node.
   - filter `provider`, `model`, `connectionId`, `status`, `mode`: string
     truthy diterapkan; kosong dilewati. Nilai > 4000 unit UTF-16 atau
     mengandung U+FFFD (`%FF`) → fallback Node.
   - `startDate`, `endDate`: hanya bentuk tanggal ISO kanonik yang
     dukungan pasti; teks invalid (`bukan-tanggal`), bentuk ambigu
     (`12/20/2026`, `2026-02-30`, datetime tanpa zona) → fallback Node
     (Node lalu mengembalikan 400 `${k} bukan tanggal valid` atau
     menginterpretasikan tanggal sesuai timezone server). Rust tidak
     menebak timezone lokal maupun pesan 400 (lihat `batch54.rs:302-315`).
3. **Sumber data** (halaman 500 baris, maksimal 10.000 baris;
   `LOG_EXPORT_PAGE_SIZE = 500`, `LOG_EXPORT_MAX_ROWS = 10_000`):
   - `usage`: `usageHistory` lewat `usage_history_export_page`
     (`rust/yur-db/src/lib.rs:1651`), `ORDER BY id ASC`
     (default `getUsageHistory`), filter provider/model/connectionId/
     status/startDate/endDate. Kolom CSV 10 urutan:
     `timestamp, provider, model, connectionId, apiKeyMasked, endpoint,
     status, promptTokens, completionTokens, cost`.
   - `routing`: `yurRoutingLog` lewat `routing_log_export_page`
     (`rust/yur-db/src/lib.rs:1706`), `ORDER BY id DESC`,
     filter mode/provider/model/status/since/until (`provider` prefix
     `chosenModel LIKE`/`actualModel LIKE`, `status` ke `outcome`;
     `connectionId` diabaikan). Kolom CSV 20 urutan
     `ROUTING_COLUMNS` (`rust/yur-sidecar/src/batch54.rs:62`).
   - `request-details`: `requestDetails` `ORDER BY timestamp DESC`,
     filter provider/model/connectionId/status/since/until, kolom CSV 13
     urutan `REQUEST_DETAILS_COLUMNS` (`:86`); `payload` selalu
     `{"redacted":true}`.
4. **Format**:
   - CSV: `Content-Type: text/csv; charset=utf-8`; header kolom selalu
     ditulis walau 0 baris; escaping CSV standar + formula escape
     `/^[\s\t]*[=+\-@|%]/` → prefiks `'` (`csv_escape`,
     `batch54.rs:390`); angka JS stringified.
   - JSON: `Content-Type: application/json; charset=utf-8`; array objek urut
     `exportRowToObject`; array kosong `[]`; angka dinormalisasi lewat
     `normalize_number` (integer di luar safe JS / non-finite → fallback);
     `usage` memakai `apiKeyMasked` (raw `apiKey` tidak pernah keluar; string non-kosong yang setelah trim kosong seperti `"   "` dimask `"***"` persis `maskApiKey` JS, kosong/null -> `""`),
     `routing` memakai `shadowDiffers ? 1 : 0` + kolom JSON stringified,
     `request-details` payload `{"redacted":true}`.
5. **Header respons** (`main.rs:1677-1682` + `Batch2::Raw`):
   `Content-Type`, `Content-Disposition: attachment;
   filename="yurrouter-logs-${source}-${YYYYMMDD}.${format}"`,
   `Cache-Control: no-store`, `X-Export-Limit: <limit>`, dan
   `Vary: Origin`.
6. **Fallback `None` ke Node**: BLOB/non-TEXT data, integer di luar safe JS,
   REAL non-finite, JSON non-serde, kolom non-UTF8, total `data`
   request-details > 4 MiB, filter > 4000 UTF-16/U+FFFD, limit/dates
   ambigu, DB error/tabel hilang, atau query string tak terbaca.
7. **Implementasi**: `run_export` `batch54.rs:808`, `export_filename` `:796`,
   `fetch_page` `:715`, `export_row_values` `:617`, `map_usage_row` `:532`,
   `map_routing_row` `:571`, handler `main.rs:1644-1686`.
8. `POST`/method lain TIDAK dicerminkan: diproxy ke Node.

## 2. `GET /api/auth/saml/metadata`

Referensi: `src/app/api/auth/saml/metadata/route.js`,
`isSamlConfigured` `src/lib/auth/saml.js:47-48`.

1. Publik: tidak melewati guard auth. Namun mode publik
   `YUR_PUBLIC_MODE=1` + `x-yur-public: 1` → 404 `{"error":"Not found"}`
   sebelum handler (`main.rs:6001-6011`).
2. `saml_not_configured` (`batch54.rs:888`): settings mentah dibaca read-only;
   non-objek → fallback Node. `merge_settings` + `api::saml_configured`
   (`rust/yur-sidecar/src/api.rs:71-80`) mensyaratkan `samlEntryPoint` dan
   `samlCert` truthy.
3. Bila belum dikonfigurasi → 404 dengan body persis
   `<?xml version="1.0"?><Error>saml_not_configured</Error>`,
   `Content-Type: application/xml`, `Cache-Control: no-cache`,
   `Vary: Origin` (`main.rs:6065-6072`).
4. Bila terkonfigurasi (`samlEntryPoint` + `samlCert`) → fallback Node
   (`generateSamlMetadata`), bukan 500/tebakan. Method selain GET (POST,
   PUT, DELETE, PATCH, HEAD, OPTIONS) → fallback Node.
5. Tidak ada cert/secret SAML yang dikembalikan Rust (body 404 statis).

## 3. `GET /api/providers/web-login`

Referensi: `src/app/api/providers/web-login/route.js`,
`listWebLoginProfiles` `open-sse/services/webLogin.js:131-141`,
`getWritableDataDir` `open-sse/utils/writableDataDir.js:9-30`.

1. Guard dashboardGuard (deny-by-default `/api/*`): anon 401, sesi penuh /
   CLI token / `requireLogin=false` lokal dilayani.
2. Query `provider`:
   - absen atau string kosong → daftar provider + profil (Rust);
   - terisi (termasuk `%20`) → fallback Node, karena jalur ini membaca status
     sesi browser dan bisa menyimpan koneksi.
3. Respons 200 urutan kunci persis `providers`, `profiles`
   (`web_login_list_response`, `batch54.rs:1136`):
   - `providers`: `Object.keys(WEB_LOGIN_CONFIGS)` urutan tetap
     `["grok-web","chatgpt-web","gemini-web","muse-web","deepseek-web","uc-web"]`
     (`WEB_LOGIN_PROVIDERS`, `batch54.rs:103-110`).
   - `profiles`: nama direktori di `<writableDataDir>/browser-profiles`
     selain `"web-login"`, diurutkan `.sort()` JS (perbandingan unit kode
     UTF-16, `js_sort`, `batch54.rs:1098`). Root tidak ada atau error baca →
     `[]` (catch JS). Nama non-UTF8 atau error entry → fallback Node.
4. `resolve_writable_data_dir` (`batch54.rs:1067`) mencerminkan
   `getWritableDataDir` **tanpa menulis**: kandidat `DATA_DIR`,
   `~/.yurrouter`, `<tmpdir>/yurrouter`; kandidat pertama yang belum ada →
   `None` fallback Node (JS akan `mkdirSync`), kandidat ada tapi bukan
   direktori/tidak writable → lanjut kandidat berikutnya, setelah habis pakai
   `process.cwd()`. Tidak pernah membuat direktori/file.
5. Fallback `None` ke Node: `?provider=` terisi, kandidat pertama belum ada,
   non-UTF8/error entry, JSON non-serde.

## 4. `GET /api/yur/fx-rate`

Referensi: `src/app/api/yur/fx-rate/route.js`, `getFxRate`
`src/lib/yur/fxRate.js:19-66`.

1. Guard dashboardGuard (deny-by-default `/api/*`): anon 401, sesi penuh /
   CLI token / `requireLogin=false` lokal dilayani. Mode publik 404 sebelum
   guard.
2. Handler membaca kv `yur/fxRateOverride` dan `yur/fxRateUsdIdr` read-only
   (`main.rs:1704-1716`), lalu `api::fx_rate` (`rust/yur-sidecar/src/api.rs:1191`)
   yang hanya melayani jalur pasti-tanpa-jaringan:
   - override manual: objek dengan `rate > 0` → `{rate, date,
     source:"manual", fetchedAt}`; `date = setAt.slice(0,10)` bila `setAt`
     string; `fetchedAt = Date.parse(setAt)` (0 bila absen/null); `setAt`
     non-ASCII, bukan ISO yang dukungan pasti, detik `> 59`, pecahan tanpa detik, jam 24 selain
     `24:00:00.000` (termasuk pecahan digit ke-4 non-nol), atau offset di
     luar `00..23:00..59` → `None` fallback
     (`js_date_ms` `rust/yur-sidecar/src/api.rs:565-674` sekarang memvalidasi
     batas `Date.parse` JS yang sama).
   - cache kv segar: objek dengan `rate` number non-nol dan
     `now_ms - fetchedAt < 6 jam` → `{rate, date?, source:"cache",
     fetchedAt}`. `date` null/absen/string tercermin; tipe lain → fallback.
   - selain itu (override `rate <= 0`/kosong, cache basi ≥ 6 jam, rate
     falsy, `fetchedAt` tidak valid, tidak ada cache) → `None` fallback Node
     (yang boleh fetch live `https://open.er-api.com/v6/latest/USD` atau
     mengembalikan `unknown`).
   - `finalize_fx` (`batch54.rs:1161`) menjaga urutan kunci JS dan
     serialisasi aman; gagal → fallback.
3. `PUT /api/yur/fx-rate` (set override) TIDAK dicerminkan: diproxy ke Node.
4. Tidak ada fetch jaringan/metadata dari Rust; tidak ada secret kurs.

## Verifikasi

- Golden differential: `rust/yur-sidecar/scripts/golden-api.mjs`, blok
  `// ===== Batch API #54` (~baris 23774), total corpus dikunci
  `EXPECTED_GOLDEN_TOTAL = 3928` (naik dari 3745; +183 check). Referensi
  memakai route asli lewat jiti di child process dengan `DATA_DIR` khusus
  `data54`, cookie helper, `req.nextUrl`, dan `globalThis.fetch` yang
  melempar (offline). Status, body byte, `Content-Type`,
  `Content-Disposition`, `Cache-Control`, `X-Export-Limit`, dan `Vary`
  dibandingkan persis. Kasus mencakup: auth/middleware + route MFA (401/403/
  200), validasi query urutan JS, 3 sumber × 2 format, filter, tanggal, limit
  (termasuk clamp 10.000), paginasi 505 baris (>500), escaping CSV/formula,
  redaksi payload, header; SAML 404 XML / configured fallback / mode publik;
  web-login provider+profil/urut/filter/hilang DATA_DIR; fx override manual/
  cache segar/basi/tanpa cache; method & varian path/header ganda/traversal
  fallback 404. Assertion lama `/api/usage/export` di blok request-details
  (dulu 404 fallback) kini 200 tanpa fallback.
- Unit test Rust: `rust/yur-sidecar/src/batch54.rs` (10 test) dan
  `rust/yur-db/src/lib.rs` (`export_usage_dan_routing_page`).
- Bench A/B: `rust/yur-sidecar/scripts/bench-batch54.mjs` + fixture
  `bench-batch54-fixture.mjs`, hasil JSON
  `rust/yur-sidecar/scripts/bench-batch54-results-20261226.json` (5 round
  interleaved, warmup 50, N=1000 c=1 / 1500 c=8, HTTP hop penuh, body
  byte-identik sha256 sebelum ukur):

| skenario | bytes | sha256 (16) | c=1 rps N/R (x) | c=8 rps N/R (x) | p95 ratio c=1/c=8 | CPU/req ratio c=1/c=8 |
|---|---|---|---|---|---|---|
| export-usage-json | 31512 | `24758c6fb0582354` | 518,3 / 584,5 (1,13x) | 644,1 / 2.415,2 (3,75x) | 1,10 / 0,38 | 0,83 / 0,72 |
| export-usage-csv | 15174 | `ee391085bb86bfa1` | 530,0 / 519,1 (0,98x) | 641,4 / 2.717,3 (4,24x) | 1,35 / 0,35 | 0,89 / 0,61 |
| export-routing-json | 67286 | `6e9db1cd646cf15a` | 370,7 / 278,6 (0,75x) | 432,7 / 1.323,6 (3,06x) | 1,96 / 0,52 | 1,30 / 0,98 |
| export-request-details-csv | 22949 | `1ed308ad6d38ee14` | 481,9 / 430,3 (0,89x) | 595,9 / 1.880,9 (3,16x) | 1,32 / 0,46 | 1,03 / 0,89 |
| saml-metadata | 55 | `7d3390f2b722b33b` | 1.078,8 / 4.913,2 (4,55x) | 1.403,8 / 16.378,7 (11,67x) | 0,21 / 0,10 | 0,13 / 0,11 |
| web-login-list | 131 | `3143d760a21f62ff` | 905,4 / 2.948,6 (3,26x) | 1.126,4 / 12.211,0 (10,84x) | 0,44 / 0,13 | 0,18 / 0,19 |
| fx-rate | 80 | `4667c7c06248e537` | 917,0 / 3.498,3 (3,82x) | 1.194,5 / 13.732,2 (11,50x) | 0,32 / 0,10 | 0,18 / 0,16 |

Export c=1 Rust lebih lambat/imbang (0,75–1,13x; serialisasi/escape + query
SQLite lebih berat), sedangkan c=8 Rust menang 3,06–4,24x;
route ringan menang 3,26–11,67x. RSS median Rust ~33,8–35,4 MB vs Node
~609,4–616,1 MB; finalStats Node RSS 649.072 KB / HWM 649.072 KB, Rust RSS
36.084 KB / HWM 40.912 KB. Semua 14 pasangan skenario×konkurensi punya
byte/sha256 body identik. Tetap opt-in `YUR_API_RUST`, default off.
