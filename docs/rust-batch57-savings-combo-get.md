# Batch #57: GET `/api/yur/savings` + GET `/api/combos/[id]` Rust sidecar

Status: opt-in `YUR_API_RUST`, default off. Read-only GET only; mutasi dan
semua jalur yang tidak bisa dicerminkan persis tetap Node lewat fallback utuh.
Batch ini menambah dua route API read-only ke sidecar Rust.

## Konteks + pilihan batch

Kedua route hanya membaca SQLite lokal dan tidak membutuhkan jaringan, tidak
menulis file/direktori, dan tidak memutasi database.

1. **`GET /api/yur/savings`** — mencerminkan
   `src/app/api/yur/savings/route.js` (GET) +
   `src/lib/yur/savings.js` (`periodRange`, `getSavingsSettings`,
   `getMostExpensivePricing`, `getModelPricing`, `priceTokensMicroUsd`,
   `computeSavings`) +
   `src/lib/yur/fxRate.js` (`getFxRate` jalur pasti-tanpa-jaringan lewat
   `api::fx_rate`) +
   `src/lib/db/repos/pricingRepo.js` (`getPricing`, `getPricingForModel`) +
   `open-sse/providers/pricing.js`:
   - `period = searchParams.get("period") || "30d"`; `7d` = 7 hari, `30d`
     (default/periode lain) = 30 hari, `all` = rentang 30 hari dengan label
     `"Semua"`; kunci warisan `Object.prototype` (`__proto__`,
     `constructor`, `toString`, `valueOf`, …) membuat `periodRange` melempar
     `RangeError("Invalid time value")` → route membalas 500
     `{"error":"Invalid time value"}`.
   - Settings kv scope `yur`: `savingsDefaultModel` (string truthy selain
     `null`) dan `compareBudgetMicroUsd` (number > 0, default `500000`).
   - Ledger `yurCostLedger` dengan filter
     `timestamp >= startIso AND timestamp <= endIso AND includeInSavings = 1
     ORDER BY id ASC`; baris `costMicroUsd NULL` dihitung unknown (token-nya
     ikut unknown, tidak ikut baseline), baris lain dijumlahkan dan
     dibandingkan dengan harga termahal + harga default model.
   - Kurs hanya jalur override manual (`fxRateOverride` dengan `rate > 0`) atau
     cache kv segar `< 6 jam` (`fxRateUsdIdr`); fetch live, cache basi, dan
     kurs belum diketahui fallback Node.
   - Respons mengikuti urutan kunci JS: `period`, `periodLabel`, `startIso`,
     `endIso`, `requests`, `promptTokens`, `completionTokens`, `unknownRows`,
     `unknownPromptTokens`, `unknownCompletionTokens`, `actualMicroUsd`,
     `actualIdr`, `baselineExpensive`, `baselineDefault`, `fxRate`,
     `fxDate` (hilang bila `fx.date` undefined), `fxSource`, `estimated`, lalu
     `settings: {defaultModel, compareBudgetMicroUsd}`.
2. **`GET /api/combos/[id]`** — mencerminkan
   `src/app/api/combos/[id]/route.js` (GET) +
   `src/lib/db/repos/combosRepo.js` (`getComboById`, `rowToCombo`) +
   `src/lib/db/helpers/jsonCol.js` (`parseJson`):
   - Baca satu baris `combos WHERE id = ?`; `models` di-`JSON.parse` dengan
     fallback `[]`; kolom hilang menjadi `null`; urutan kunci `id`, `name`,
     `kind`, `models`, `createdAt`, `updatedAt`.
   - Tidak ditemukan → 404 `{"error":"Combo not found"}`.

### Yang TIDAK di-port (tetap Node)

- `POST /api/yur/savings` (ubah settings default model / budget Compare).
- `PUT`/`DELETE` `/api/combos/[id]` dan semua mutasi combo.
- Subroute statis `/api/combos/presets`, `/api/combos/preview`,
  `/api/combos/health` dan subpath lain.
- `GET /api/yur/savings` saat kurs perlu fetch live, cache basi, atau bentuk
  kurs yang ambigu.
- Semua nilai database yang tidak bisa dicerminkan persis (BLOB, integer di
  luar safe JS, REAL non-finite, teks non-UTF8, JSON yang sah di JS tetapi
  tidak di serde, kunci warisan prototipe, tipe token/cost ledger non-number).

## Implementasi

- `rust/yur-sidecar/src/batch57.rs` (baru):
  - `period_range`, `SavingsSettings`/`savings_settings`, `ModelPrice`,
    `most_expensive_price`, `model_price`, `price_tokens_micro_usd`,
    `to_idr`, `ledger_token`, `ledger_cost`, `SavingsInput`,
    `SavingsOutcome::{Body, InvalidTimeValue, Fallback}`, `savings_response`,
    `combo_response`.
  - 7 unit test: period 7d/30d/all/warisan, settings, most-expensive pricing,
    model pricing/fallback, price & IDR rounding, savings response (termasuk
    baris unknown), combo response (array/rusak/null/surrogate/hilang).
- `rust/yur-db/src/lib.rs`:
  - `combo_row_by_id` memakai `row_by_id_checked` dengan query eksplisit
    `SELECT id, name, kind, models, createdAt, updatedAt FROM combos WHERE id = ?1 LIMIT 2`.
  - `list_cost_ledger_savings` memakai `rows_as_json_checked` dengan query
    `SELECT * FROM yurCostLedger WHERE timestamp >= ?1 AND timestamp <= ?2 AND includeInSavings = 1 ORDER BY id ASC`.
  - Unit test `combo_row_by_id_dan_cost_ledger_savings`.
- `rust/yur-sidecar/src/pricing.rs`:
  `const_pricing`, `user_object`, `resolve` dijadikan `pub(crate)` untuk
  dipakai ulang `batch57.rs` (tidak ada duplikasi tabel harga).
- `rust/yur-sidecar/src/main.rs`:
  - Route `.route("/api/yur/savings", any(api_route))`.
  - `API_BATCH_PATHS`/`API_BATCH2_PATHS`, daftar header-guard `api_route`,
    prefix `/api/yur/savings/` di `is_proxy_path`.
  - `api_batch2` cabang `"/api/yur/savings"`: validasi period → `period_range`,
    parse kv fx/settings, `api::fx_rate`, baca scope pricing + merge, baca
    ledger, panggil `batch57::savings_response`; `Body` → JSON 200 + `Vary:
    Origin`, `InvalidTimeValue` → 500 `{"error":"Invalid time value"}`,
    `Fallback` → proxy Node.
  - `combo_id_route`: GET (hanya saat `YUR_API_RUST=1`) dengan flag
    `api_rust`, `percent_decode_strict`, static subroute/`id_mirrorable`
    fallback, lalu `by_id_read` dengan `ByIdKind::Combo(id)`:
    `Found` → `batch57::combo_response`, `None` → fallback, `NotFound` → 404
    `{"error":"Combo not found"}`. PUT/DELETE tetap jalur `combos_mutation`.
  - Test `is_proxy_path` untuk `/api/yur/savings` + varian kapital, trailing
    slash, subpath, traversal.
- `rust/yur-sidecar/scripts/golden-api.mjs`: blok golden Batch #57 sebelum
  penutupan mock; referensi memakai route.js asli lewat `jiti` di child
  process dengan `DATA_DIR` khusus.

### Fallback matrix (Node proxy utuh)

- Non-GET (POST/PUT/DELETE/PATCH/OPTIONS/HEAD).
- Varian path: kapital (`/API/YUR/SAVINGS`, `/API/COMBOS/<id>`), trailing
  slash, subpath, percent-encode nama route (`/api/yur/%73avings`), id combo
  kosong (`/api/combos/`), subroute statis ter-encode (`%70resets`,
  `%70review`, `%68ealth`).
- BLOB `kv` untuk `savingsDefaultModel` dan `compareBudgetMicroUsd`.
- Kunci warisan `Object.prototype` yang diuji: seluruh 12 nama
  `pricing::INHERITED` (`__defineGetter__`, `__defineSetter__`,
  `__lookupGetter__`, `__lookupSetter__`, `__proto__`, `constructor`,
  `hasOwnProperty`, `isPrototypeOf`, `propertyIsEnumerable`, `toLocaleString`,
  `toString`, `valueOf`).
- Deviasi konservatif yang sengaja fallback ke Node (bukan salah output):
  `ledger_token`/`ledger_cost` (`rust/yur-sidecar/src/batch57.rs:274-299`)
  menolak nilai token/cost non-number padahal JS `r.promptTokens || 0` akan
  meng-coerce string/objek truthy; `user_object`
  (`rust/yur-sidecar/src/pricing.rs:249-272`) menolak pricing user berbentuk
  array; route JS membaca `computeSavings()` dan `getSavingsSettings()`
  sebagai dua await terpisah (`src/app/api/yur/savings/route.js:15-16`),
  sedangkan Rust membaca dua baris kv settings sekali
  (`rust/yur-sidecar/src/main.rs:1889-1903`) — hanya terbedakan bila settings
  berubah di tengah request.
- Dynamic id combo: escape `%` rusak (`%ZZ`), non-UTF8 (`%FF`), slash
  ter-encode (`%2F`), static subroute ter-encode (`%70resets`), karakter
  kontrol (`%00`), BLOB/non-UTF8, JSON yang hanya sah di JS (surrogate tunggal
  `["\uD800"]`).
- Header non-UTF8 atau duplikat untuk `cookie`, `x-9r-cli-token`,
  `x-yur-public`, `host`, `origin`.
- Savings: kurs tidak ada/basi/tanpa `fetchedAt`, bentuk override/cache ambigu,
  settings JSON yang sah di JS tetapi ditolak serde, token/cost ledger bukan
  number atau BLOB.
- Traversal `%2e%2e`/`%5c` ditolak 404 `sidecar only proxies /v1/*` oleh guard
  `is_proxy_path` tanpa diteruskan ke Node.

## Auth + security

- Guard middleware sidecar berlaku sebelum handler: tanpa kredensial → 401
  `{"error":"Unauthorized"}` + `Vary: Origin`; CLI token `x-9r-cli-token`
  valid atau cookie sesi `auth_token` MFA-aware (plain cookie ditolak saat MFA
  aktif) → lanjut; `requireLogin=false` hanya mengizinkan request lokal murni;
  mode publik `YUR_PUBLIC_MODE=1` dengan `x-yur-public: 1` → 404
  `{"error":"Not found"}` sebelum auth.
- **Auth / token storage**: route tidak menulis, tidak me-refresh, dan tidak
  mengembalikan token. Verifikasi token memakai mekanisme guard existing
  (`jwt-secret`, `auth/cli-secret` di `DATA_DIR`); tidak ada secret provider
  atau API key yang dibaca/ditulis. Respons savings hanya angka/tanggal/rate +
  settings non-rahasia; respons combo hanya kolom combo.
- **Credential/token leaks**: tidak ada logging body/kredensial di handler;
  query `period` hanya dibandingkan ke daftar tetap dan kunci warisan; tidak
  ada nilai token/secret yang dimasukkan ke respons atau pesan error.
- **Header manipulation**: `Vary: Origin` dipasang pada respons Rust; guard
  menolak/fallback untuk header sensitif ganda/non-UTF8; `Host`/`Origin` hanya
  dipakai oleh helper auth existing untuk penentuan lokal; tidak ada
  `X-Forwarded-For` yang dipercaya langsung (warisan `custom-server.js`/guard
  sidecar).
- **SSRF**: handler tidak melakukan request keluar sama sekali. `api::fx_rate`
  hanya membaca kv untuk jalur manual/cache segar; fetch live/stale tetap Node.
  Harga model dibaca dari registry ter-embed + kv pricing lokal; combo hanya
  SQLite lokal. Tidak ada URL dari user yang di-fetch.
- **Read-only**: SQLite dibuka read-only (`YurDb::open_readonly` / koneksi
  read-only), query hanya `SELECT`; tidak ada `mkdir`, tulis file, atau mutasi
  DB. (Seperti route sidecar read-only lain, SQLite WAL dapat membuat file
  side-car `-shm`/`-wal` bila belum ada di direktori writable; isi DB tidak
  berubah.)

## Golden diferensial

- File: `rust/yur-sidecar/scripts/golden-api.mjs`, total terkunci
  `EXPECTED_GOLDEN_TOTAL = 4445` (naik 159 dari 4286).
- Hasil: **4445/4445 pass** (0 fail).
- Referensi JS: child process `jiti` mengimpor
  `src/app/api/yur/savings/route.js` dan `src/app/api/combos/[id]/route.js`
  asli dengan `DATA_DIR` khusus; `fetch` diganti error offline.
- `startIso`/`endIso` dinormalisasi ke `<TS>` untuk perbandingan, sementara
  waktu Rust diverifikasi berada di bracket `[before, after]` request dan
  `startIso === endIso - periode` persis. Seluruh field lain dibandingkan byte
  per byte, termasuk urutan kunci.
- Cakupan baru: guard auth/mode publik/requireLogin lokal, CLI token, cookie
  plain/totp/MFA, period default/7d/30d/all/tak dikenal/kosong/encoded/ganda/
  warisan, settings default model + compare budget (termasuk JSON rusak dan
  JSON JS-only), ledger kosong/unknown/baris dikecualikan/non-number/BLOB,
  kurs manual/cache segar/tanpa date/date null/basi/bentuk aneh, pricing
  override user, combo model JSON array/objek/rusak/null/string/number/BLOB/
  surrogate, 404 + nama warisan, static subroute, traversal, method/varian
  path/header, flag off, dan pemulihan setelah fallback.
- Catatan cache kurs: `getFxRate` JS menyimpan `memCache` per proses; variasi
  cache yang mengubah kv di tengah test memakai child referensi baru supaya
  perbandingan mencerminkan perilaku proses segar.
- Perubahan test lama: kasus mutasi combo `GET /api/combos/c1` (yang memang
  dulu fallback karena GET by id belum di-port) diganti menjadi path subroute
  `GET /api/combos/c1/extra`, karena `GET /api/combos/c1` kini dilayani Rust.

## Bench Node vs Rust real

Script:
- `rust/yur-sidecar/scripts/bench-batch57-fixture.mjs`
- `rust/yur-sidecar/scripts/bench-batch57.mjs`
- Hasil mentah: `rust/yur-sidecar/scripts/bench-batch57-results-20261227.json`.

Pengukuran: 5 round interleaved (urutan Node/Rust berganti tiap round),
warmup 50 per skenario, N=1000 untuk c=1 dan N=1500 untuk c=8, HTTP hop penuh
(klien → Next production server `custom-server.js` atau `yur-sidecar` →
SQLite), fixture SQLite sama. PID nyata dari `ss -ltnp`: Node `2507793` port
`20398`, Rust `2507878` port `20399`.

- Parity respons diverifikasi sebelum timing:
  - `savings-default` (804 B, normalisasi `startIso`/`endIso` ke `<TS>`):
    sha256 `399bb1418c4a3aa4ab449ad1b9c8cf282438a7bb06e19e5e7b0d86eacfe26bb2`
  - `savings-7d` (802 B, normalisasi sama):
    sha256 `7b3b8f6c3c38e7dcda62d15eee401500c3ba47a6a45224477b4ddb50d7fc1121`
  - `combo-bench` (194 B, raw byte-identik):
    sha256 `bd0afda6bd952376fdd786dbfec71a2fb465a567d1b90c8811ffc57e702b9d91`
- Setiap respons savings saat bench juga dicek `startIso`/`endIso` valid dan
  selisihnya tepat 30 hari / 7 hari.
- Alasan normalisasi: `startIso`/`endIso` dibuat dari `new Date()` per request
  sehingga tidak mungkin identik antar request; seluruh field lain identik
  byte. Panjang body tetap 804/802 B.

Median 5 run (rps, p50/p95/p99 ms, CPU/req ms, RSS MB):

| Skenario | c | Target | rps | p50 | p95 | p99 | CPU/req | RSS |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| savings-default | 1 | Node | 704.1 | 1.26 | 2.03 | 3.35 | 1.730 | 602.2 |
| savings-default | 1 | Rust | 1451.9 | 0.58 | 1.16 | 1.38 | 0.560 | 21.5 |
| savings-default | 8 | Node | 925.3 | 7.92 | 13.74 | 17.71 | 1.287 | 602.4 |
| savings-default | 8 | Rust | 5776.6 | 1.22 | 2.56 | 3.84 | 0.427 | 21.5 |
| savings-7d | 1 | Node | 757.2 | 1.22 | 1.75 | 3.28 | 1.350 | 602.4 |
| savings-7d | 1 | Rust | 1317.4 | 0.68 | 1.16 | 1.27 | 0.610 | 21.5 |
| savings-7d | 8 | Node | 940.9 | 7.93 | 12.52 | 14.48 | 1.220 | 602.6 |
| savings-7d | 8 | Rust | 6007.6 | 1.22 | 2.43 | 3.22 | 0.433 | 22.1 |
| combo-bench | 1 | Node | 921.7 | 1.01 | 1.29 | 2.35 | 1.130 | 602.6 |
| combo-bench | 1 | Rust | 978.3 | 1.00 | 1.56 | 1.70 | 0.890 | 22.2 |
| combo-bench | 8 | Node | 1041.4 | 6.99 | 11.72 | 20.80 | 1.233 | 617.1 |
| combo-bench | 8 | Rust | 1457.5 | 5.37 | 7.98 | 9.84 | 2.220 | 22.2 |

Ringkasan rasio (Rust/Node):
- `savings-default`: rps c=1 **2.06x**, c=8 **6.24x**; p95 Node/Rust 1.74x /
  5.37x; CPU/req Node/Rust 3.09x / 3.02x.
- `savings-7d`: rps c=1 **1.74x**, c=8 **6.39x**; p95 1.52x / 5.16x;
  CPU/req 2.21x / 2.82x.
- `combo-bench`: rps c=1 **1.06x**, c=8 **1.40x**; p95 0.83x / 1.47x;
  CPU/req 1.27x / 0.56x.
  - Catatan jujur: combo GET c=1 p95 Rust 1.56 ms vs Node 1.29 ms (sedikit
    lebih tinggi) dan CPU/req c=8 Rust 2.220 ms vs Node 1.233 ms (lebih
    tinggi); RSS Rust tetap ~28x lebih rendah dan throughput c=8 lebih tinggi.
- RSS median Node ~602–617 MB vs Rust ~21,5–22,2 MB. `finalStats`: Node RSS
  664524 KB / HWM 677520 KB vs Rust RSS 22852 KB / HWM 22852 KB.
- Fixture `bench-batch57-fixture.mjs` menolak menulis ke `DATA_DIR` non-bench
  kecuali `--force` (guard di baris 29-38).
- Fitur tetap opt-in `YUR_API_RUST` (default mati).

## Temuan reviewer gate + perbaikan

Reviewer independen read-only (subagent terpisah): **0 temuan P0, 0 P1,
0 P2, 6 P3** — semuanya diperbaiki/ditindaklanjuti:

1. **P3 — section reviewer gate masih placeholder**
   (`docs/rust-batch57-savings-combo-get.md:236-238`).
   - Perbaikan: section ini diisi dengan hasil gate + perbaikan.
2. **P3 — loop kunci warisan `Object.prototype` belum memakai daftar lengkap**
   (`rust/yur-sidecar/scripts/golden-api.mjs` loop `period warisan`,
   `rust/yur-sidecar/src/batch57.rs:674-696`).
   - Perbaikan: unit test kini mengiterasi seluruh 12 nama
     `pricing::INHERITED` (`rust/yur-sidecar/src/pricing.rs:21-34`), dan golden
     juga menguji ke-12 nama tersebut (bertambah 8 check).
3. **P3 — BLOB kv untuk dua key settings belum diuji**
   (`rust/yur-sidecar/scripts/golden-api.mjs` blok settings).
   - Perbaikan: ditambah `Buffer.from("1")` untuk `savingsDefaultModel` dan
     `compareBudgetMicroUsd`, keduanya diharapkan fallback Node.
4. **P3 — subroute statis ter-encode `preview`/`health` dan id combo kosong
     belum diuji** (`rust/yur-sidecar/scripts/golden-api.mjs` blok combo).
   - Perbaikan: ditambah kasus `/api/combos/%70review`,
     `/api/combos/%68ealth`, dan `/api/combos/` sebagai fallback Node.
5. **P3 — fixture bench destruktif tanpa guard `DATA_DIR`**
   (`rust/yur-sidecar/scripts/bench-batch57-fixture.mjs:35-49`, `54-78`).
   - Perbaikan: fixture sekarang menolak menulis ke `DATA_DIR` yang bukan
     `<...>/bench57/data` kecuali diberi `--force`
     (`rust/yur-sidecar/scripts/bench-batch57-fixture.mjs:29-38`).
6. **P3 — deviasi fallback konservatif perlu didokumentasikan**
   (`rust/yur-sidecar/src/batch57.rs:274-299`,
   `rust/yur-sidecar/src/pricing.rs:249-272`,
   `src/app/api/yur/savings/route.js:15-16`,
   `rust/yur-sidecar/src/main.rs:1889-1903`).
   - Perbaikan: didokumentasikan di bagian Fallback matrix di atas; tidak ada
     perubahan kode karena semua jalur tersebut fallback utuh ke Node.

Setelah perbaikan, total golden menjadi **4445/4445 pass** dengan
`EXPECTED_GOLDEN_TOTAL = 4445` (`rust/yur-sidecar/scripts/golden-api.mjs:27018`).
