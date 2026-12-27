# Batch #59: GET `/api/yur/free-rankings` Rust sidecar

Status: opt-in `YUR_API_RUST`, default off. Read-only GET only; mutasi dan
semua jalur yang tidak bisa dicerminkan persis tetap Node lewat fallback utuh.
Batch ini menambah satu route API read-only ke sidecar Rust.

## Konteks + pilihan batch

`GET /api/yur/free-rankings` hanya membaca SQLite lokal (enam query
`SELECT`), tidak membutuhkan jaringan, tidak menulis file/direktori, dan tidak
memutasi database. Route mengembalikan peringkat penyedia gratis beserta
breakdown skor dan daftar model yang digerbang keluar. Dipilih dari
`docs/rust-parity-ledger.md` sebagai route GET read-only berikutnya yang belum
di-port ke sidecar Rust.

### `GET /api/yur/free-rankings`

Mencerminkan:

- `src/app/api/yur/free-rankings/route.js` (`GET`, `dynamic = "force-dynamic"`,
  tanpa cek auth di route — dijaga middleware `dashboardGuard`).
- `src/lib/yur/freeRankings.js` (`normalizeFreeRankingKey`, `normalizePoolKey`,
  `round`, `getFreeRankings`, `buildFreeRankings`).
- `src/lib/yur/freeScore.js` (`WEIGHTS`, `PRIOR`, `CONFIDENCE_K`,
  `MIN_SAMPLES`, `INSUFFICIENT_LABEL`, `WILSON_Z`, `LATENCY_REF_MS`,
  `LATENCY_MAX_MS`, `LATENCY_BUCKETS`, `mapAuthenticityVerdict`,
  `estimateP95FromBuckets`, `aggregateDecayedRollupRows`, `scoreFreeModel`).
- `src/lib/yur/native.js` fallback JS (`wilsonLowerBoundFallback`,
  `latencyScoreFallback`, `timeDecayWeightFallback`,
  `combineFreeScoreFallback`, `estimateP95Fallback`).
- `src/lib/yur/strategies.js` (`quotaSummary`: yang dibaca hanya
  `remainingFrac` dan `exhausted`).
- `src/lib/yur/quotaPool.js` (`getPoolReservedMap`).
- `src/lib/yur/freeNoAuth.js` (`deactivatedProviderIds`,
  `listFreeNoAuthLlmProviders`).
- `src/sse/services/comboSteps.js` (`ALIAS_TO_ID`, `canonicalProviderId`),
  `src/lib/providers/providerMetadata.js` (`isFreeProvider`).
- `src/lib/db/repos/yurRepo.js` (`listHealthRollup`, `listMaskingStatus`),
  `freePoolRepo.js` (`listFreeCatalogEntries`, `listFreeQuotaStates`),
  `connectionsRepo.js` (`getProviderConnections` — hanya `provider` dan
  `isActive` yang dipakai untuk deaktivasi provider no-auth).
- Registry provider (`getProviderCatalog`) untuk model statis provider free
  no-auth LLM.

Perilaku:

- **Query `range`**: `HEALTH_RANGES[params.get("range")] ? params.get("range")
  : "24h"`. Nilai valid `1h`, `24h`, `7d`, `30d`; kosong/tak dikenal → `24h`;
  nilai ganda → nilai pertama; query `%XX`/`+` di-decode sama seperti route
  lain. Kunci warisan `Object.prototype` (`toString`, `__proto__`,
  `constructor`) → fallback Node.
- **Enam query read-only paralel** (`Promise.all` dengan `.catch(() => []/new
  Map())` di JS): `listHealthRollup({ sinceBucketHour })` (`SELECT * FROM
  yurHealthRollup WHERE bucketHour >= ? ORDER BY bucketHour ASC`),
  `listFreeCatalogEntries()` (`freeCatalog`), `listMaskingStatus()` (`SELECT
  * FROM yurMaskingStatus ORDER BY lastScanAt DESC`), `listFreeQuotaStates()`
  (`SELECT * FROM freeQuota ORDER BY provider ASC, modelId ASC`),
  `getPoolReservedMap()` (`SELECT poolKey, COALESCE(SUM(tokens), 0) AS
  reserved FROM yurQuotaReservations WHERE status = 'active' AND expiresAt > ?
  GROUP BY poolKey`), `getProviderConnections()` (`SELECT * FROM
  providerConnections`). Rust: error DB / DB hilang / bentuk tak tercerminkan →
  fallback Node utuh.
- **Universe model**: (a) entri `freeCatalog` berstatus `active`; (b) model
  yang punya baris rollup `source != 'chaos'` dalam rentang dan provider
  kanoniknya termasuk provider gratis registry; (c) model statis provider free
  no-auth LLM (`opencode` 11, `kilo-gateway` 15, `devin-cli` 35, `pollinations`
  31 = 92 model; `mimo-free` hidden). Provider no-auth tersingkir bila punya
  ≥1 koneksi dan semuanya nonaktif (`isActive === false`); tanpa koneksi tetap
  muncul.
- **Kunci join** `provider/model`: provider di-trim lalu dikanonikkan lewat
  `ALIAS_TO_ID` (`entry.alias` → `entry.aliases[]` → `entry.id`, nilai terakhir
  menang; alias `oc`/`kgw`/`dv`/`pol`/`gc`/`hf`/`cf` dst.), model di-trim.
  Katalog: kunci sama → baris terakhir menang, posisi kunci pertama tetap.
  Masking: severity `palsu` 4 > `curiga` 3 > `lolos-ringan` 2 > `asli` 1 >
  `belum-terverifikasi` 0 (default -1), perbandingan ketat `>`, posisi pertama
  tetap. Reserved: jumlah per poolKey ternormalisasi.
- **Skor** (`freeScore.js`): bobot `s 0.35, l 0.2, a 0.2, q 0.15, c 0.1`, prior
  `0.5`, `CONFIDENCE_K 10`, `MIN_SAMPLES 20`, label `"data belum cukup"`,
  `WILSON_Z 1.96`, latensi referensi 500 ms maks 20.000 ms. Peluruhan waktu
  `0.5^(umur/12 jam)`, bobot tepat 1 untuk `ageMs <= 0`; baris `chaos` selalu
  dilewati. S = Wilson lower bound `successes/(successes+failures)`; L =
  `clamp01(1 - ln(p95/500)/ln(20000/500))`; A = Wilson lower bound
  `probesOk/probesTotal`; Q = `asli 1`, `lolos-ringan 0.75`, `curiga 0.5`,
  `palsu` gerbang keluar, default/`belum-terverifikasi` 0.5; C =
  `clamp01(quotaHeadroom)`. Bobot yang komponennya `null` dihapus lalu
  dinormalisasi ulang; `confidence = n/(n+10)`; `score = 100 *
  (confidence*raw + (1-confidence)*0.5)`; `ranked = !gated && raw != null &&
  n >= 20`. Estimasi p95 dari histogram memakai target
  `ceil(0.95*latencyCount)`, batas bucket `[500, 1000, 2000, 5000, 15000,
  15000]`.
- **Kuota** (`quotaSummary`): `null` bila tak ada state; limit hanya dipakai
  bila `typeof limit === "number" && limit > 0`; `used = Σ state[metric+"Used"]
  ?? 0`; `frac = max(0, (limit - used - (tpm/tpd ? reservedTokens : 0)) /
  limit)`; `exhausted` bila ada `state.exhaustedUntil && state.exhaustedUntil
  > now`; `remainingFrac = min(frac)` atau `null`.
- **Urutan field item** (23): `provider, model, displayName, inCatalog,
  catalogStatus, score, confidence, ranked, rank, label, n, requests,
  successes, failures, successRate, p95LatencyMs, probesOk, probesTotal,
  authenticityVerdict, quotaHeadroom, quotaExhausted, breakdown{s,l,a,q,c},
  weights{s,l,a,q,c}`. `displayName = entry?.displayName ||
  noAuthByKey.get(key)?.displayName || null`; `inCatalog = !!entry`;
  `catalogStatus = entry?.status || null`; `label = ranked ? null : "data belum
  cukup"`; `p95LatencyMs` tidak dibulatkan. Item bergerbang `palsu` masuk
  `excluded` sebagai `{...item, gateReason: "palsu"}` (kunci terakhir).
- **Urutan**: `ranked` dulu; ranked `(score desc, key localeCompare)`;
  non-ranked `(n desc, score desc, key localeCompare)`; `rank = ++rank` hanya
  untuk ranked; `excluded` diurutkan `localeCompare` pada kunci.
- **Respons**: `{checkedAt, range, summary{total, rankedCount,
  insufficientCount, excludedCount}, rankings, excluded}`. `checkedAt =
  new Date(nowMs).toISOString()`.

### Yang TIDAK di-port (tetap Node)

- Non-GET (`POST`, `PUT`, `DELETE`, `PATCH`, `OPTIONS`, `HEAD`) dan semua
  varian path (kapital, trailing slash, subpath, percent-encode nama route).
  `HEAD` fallback Node tanpa body.
- Nilai yang tidak bisa dicerminkan persis: BLOB, teks non-UTF8, INTEGER di luar
  safe JS (`±(2^53-1)`), REAL non-finite, angka non-numerik di kolom numerik
  yang dibaca, kunci warisan `Object.prototype`, karakter kunci di luar ASCII
  printable (sort `localeCompare` bergantung ICU), header sensitif ganda atau
  non-UTF8, DB hilang/error.
- Locale runtime bukan en-US-equivalent: `String.prototype.localeCompare` di
  Node/ICU mengikuti locale efektif `LC_ALL` (bila ada, termasuk string kosong)
  → `LC_MESSAGES` → `LANG`. Rust hanya melayani locale tidak diset, kosong,
  `C`, `POSIX`, `C.*`, atau `en`/`en_*`/`en-*` tanpa `@variant`; locale lain
  (mis. `tr_TR.UTF-8`, `lt_LT.UTF-8`, `az_AZ.UTF-8`, `da_DK.UTF-8`,
  `th_TH.UTF-8`, `fr_FR.UTF-8`), variant `@euro`, atau nilai non-UTF8 →
  fallback Node utuh (`batch59.rs::locale_is_en_us_compatible`, dipanggil
  `main.rs:2839` sebelum parsing `range`). `LOCALE_RANKS` hanya berlaku untuk
  tabel root/en-US.
- Fallback konservatif (sengaja lebih ketat dari koersi JS): kolom numerik
  nullable (mis. `reserved`, `rpmUsed`, `tpdUsed`) hanya menerima `null`/tidak
  ada atau JSON number finite — string numerik `"5"` atau bool → fallback Node
  meskipun `Number("5")` di JS menghasilkan angka (`batch59.rs:308`
  `strict_opt_number`); id model provider free no-auth yang truthy tetapi bukan
  string → fallback Node (`catalog.rs::free_no_auth_model_id`); `serviceKinds`
  truthy non-array → fallback Node.
- Mode publik `YUR_PUBLIC_MODE=1` + `x-yur-public: 1` → `404` `{"error":"Not
  found"}`; `x-yur-public` ganda → fallback Node.
- Traversal `%2e%2e`/`..%5c` ditolak `404` `sidecar only proxies /v1/*` oleh
  guard `is_proxy_path` tanpa proxy.
- Flag `YUR_API_RUST` tidak diset/off → fallback Node.

## Implementasi

- `rust/yur-sidecar/src/batch59.rs` (baru, 1601 baris):
  - Konstanta `WEIGHTS`, `PRIOR`, `CONFIDENCE_K`, `MIN_SAMPLES`,
    `INSUFFICIENT_LABEL`, `WILSON_Z`, `LATENCY_REF_MS`, `LATENCY_MAX_MS`,
    `LATENCY_COLS`, `BUCKET_MAX`, `LOCALE_RANKS` (peta rank `localeCompare` ICU
    untuk 95 karakter ASCII printable 0x20..=0x7E, hanya tabel root/en-US).
  - Gate locale `locale_value_is_en_us_compatible`,
    `locale_is_en_us_compatible_from`, `locale_is_en_us_compatible`
    (`batch59.rs:134–171`), `OrderedMap` dengan `get_mut` (urutan sisip tetap,
    `batch59.rs:119`).
  - Helper `locale_compare`/`key_sortable` (di luar ASCII printable → `None`),
    `normalize_free_ranking_key`, `normalize_pool_key`, `strict_opt_number`,
    `round_value`, `time_decay_weight`, `wilson_lower_bound`, `latency_score`,
    `map_authenticity_verdict`, `estimate_p95_from_buckets`,
    `aggregate_decayed_rollup_rows`, `combine_free_score`, `score_free_model`,
    `quota_summary`, `verdict_severity`, `deactivated_provider_ids`,
    `compare_rankings`.
  - `free_rankings_response` (`batch59.rs:773`, signature elided
    `&RankingsInput<'_>`) membungkus `free_rankings_inner` (`batch59.rs:777`),
    membangun seluruh respons, memanggil `js_ordered_mut` +
    `json_js_stringify_safe` (gagal → `None` = fallback Node).
  - 14 unit test: `locale_env_compatibility`,
    `ordered_map_get_mut_keeps_position`, `strict_opt_number_conservative`,
    `locale_compare_matches_icu_ascii`, `score_math_constants`,
    `combine_score_golden`, `authenticity_verdict_mapping`, `p95_bucket_edges`,
    `fallback_on_inherited_verdict_and_non_ascii`,
    `masking_severity_highest_wins_first_position_kept`,
    `quota_summary_and_reserved_tokens`,
    `deactivated_provider_only_when_all_connections_inactive`,
    `ranking_sort_ranked_then_n_then_score_then_key`,
    `no_auth_universe_and_catalog_key_order`.
- `rust/yur-sidecar/src/catalog.rs`: `service_kinds` menjadi `pub(crate)`;
  tambah `is_free_entry` (`category === "free" || category === "freeTier" ||
  hasFree === true`), `canonical_provider_id` (`ALIAS_TO_ID` urut registry,
  nilai terakhir menang), `free_provider_ids` (provider gratis kanonik),
  `FreeNoAuthModel`/`FreeNoAuthProvider`/`free_no_auth_model_id`/
  `free_no_auth_llm_providers` (filter kategori `free`, `noAuth`, tidak
  hidden/terdeaktivasi, `serviceKinds` berisi `"llm"` default `["llm"]`, model
  ber-`id` dengan `kind`/`type` kosong atau `"llm"` dan bukan `imageGen`; id
  truthy non-string → `None` fallback Node).
- `rust/yur-sidecar/scripts/gen-provider-catalog.mjs`: menyertakan `models`
  hanya untuk provider yang bisa masuk freeNoAuth (`category === "free" &&
  noAuth && !hidden`: `opencode` 12, `kilo-gateway` 15, `devin-cli` 35,
  `pollinations` 31; setelah filter LLM 92 model) dengan field `id`, `name`,
  `kind`, `type`, `imageGen`; `rust/yur-sidecar/src/provider_catalog.json`
  diregenerasi (430 entri, 128.003 byte; sebelumnya sempat 286.242 byte karena
  `models` semua provider ikut tersemat).
- `rust/yur-db/src/lib.rs`: `list_health_rollup_rows` (baris 2259),
  `list_masking_status_rows` (2275), `pool_reserved_rows` (2290), semuanya
  lewat `rows_as_json_checked` (`SELECT *` / kolom asli, `None` bila BLOB /
  integer di luar safe JS / REAL non-finite / TEXT non-UTF8).
- `rust/yur-sidecar/src/main.rs`: `mod batch59;`; route
  `.route("/api/yur/free-rankings", any(api_route))` (baris 415); path masuk
  `API_BATCH_PATHS` (605), `API_BATCH2_PATHS` (1242), subpath `is_api_batch_path`
  (716), daftar header-guard `api_route` (6504), cabang dispatch `api_batch2`
  (baris 2829): cek `locale_is_en_us_compatible()` (baris 2839, locale
  non-en-US → fallback), lalu membaca enam query dan memanggil
  `batch59::free_rankings_response` (`Some` → `Batch2::Allow(v, false)`,
  selain itu `Batch2::Fallback`). Test `is_proxy_path` eksplisit untuk route
  ini (baris 7063–7072).

### Auth + security

- Guard middleware sidecar berlaku sebelum handler, sama seperti route
  dashboard lain: `dashboardGuard` adalah **deny-by-default untuk `/api/*`**.
  Tanpa kredensial → `401` `{"error":"Unauthorized"}` + `Vary: Origin`; CLI
  token `x-9r-cli-token` valid atau cookie sesi `auth_token` MFA-aware (cookie
  plain ditolak saat MFA aktif) → lanjut; `requireLogin=false` hanya
  mengizinkan request lokal murni (termasuk anon lokal saat MFA aktif, sesuai
  perilaku JS `isAuthenticated`); mode publik `YUR_PUBLIC_MODE=1` +
  `x-yur-public: 1` → `404` `{"error":"Not found"}` sebelum auth. Route ini
  tidak punya cek auth tambahan di level route (seperti JS).
- **Auth / token storage**: route tidak menulis, tidak me-refresh, dan tidak
  mengembalikan token. Verifikasi token memakai mekanisme guard existing
  (`jwt-secret`, `auth/cli-secret` di `DATA_DIR`). Handler hanya membaca
  `providerConnections` untuk menghitung provider no-auth yang seluruh
  koneksinya nonaktif; data koneksi, `apiKey`, token, dan field sensitif tidak
  pernah dikembalikan.
- **Credential/token leaks**: respons hanya memuat statistik kesehatan/skor,
  nama model, status katalog, verdict masking, dan angka kuota. `lastError`
  dari rollup tidak ikut keluar. Query seluruhnya parameterized, tanpa SQL dari
  input user. Golden memindai eksplisit dua nilai secret fixture
  (`sk-free-secret-59`, `quota-secret-59`) di respons Rust dan referensi JS,
  ditutup check `batch59 tidak ada secret bocor di respons`.
- **Header manipulation**: respons Rust memasang `Vary: Origin`; header sensitif
  ganda (`cookie`, `x-yur-public`, `x-9r-cli-token`, dll.) atau non-UTF8 →
  fallback Node utuh; `Host`/`Origin` hanya dipakai helper auth existing untuk
  penentuan lokal; `X-Forwarded-For` tidak dipercaya di handler (warisan
  `custom-server.js` / guard sidecar).
- **SSRF**: handler tidak melakukan request keluar sama sekali; hanya membaca
  SQLite lokal. Tidak ada URL/baseUrl yang di-fetch.
- **Read-only**: SQLite dibuka read-only, query hanya `SELECT`; tidak ada
  `mkdir`, tulis file, atau mutasi DB oleh handler. (Seperti route sidecar
  read-only lain, SQLite WAL dapat membuat file side-car `-shm`/`-wal` bila
  belum ada di direktori writable; isi DB tidak berubah.)

## Golden diferensial

- File: `rust/yur-sidecar/scripts/golden-api.mjs`, blok Batch #59 mulai baris
  27702, total terkunci `EXPECTED_GOLDEN_TOTAL = 4635` (baris 28545; naik 77
  dari 4558).
- Hasil: **4635/4635 pass** (0 fail), exit 0, tanpa panic di log sidecar.
- Referensi JS: child process `jiti` mengimpor
  `src/app/api/yur/free-rankings/route.js` asli dengan `DATA_DIR` khusus dan
  environment dibersihkan (`INITIAL_PASSWORD`, `DATA_DIR`, `JWT_SECRET`,
  `YUR_MASTER_SECRET`, `YUR_PUBLIC_MODE`, `YUR_FEATURE_*`,
  `NEXT_PUBLIC_YUR_FEATURE_*` dihapus).
- Determinisme locale: `startSidecar` membuang `LANG`/`LC_ALL`/`LC_MESSAGES`/
  `LC_COLLATE` warisan lalu default `LANG=C.UTF-8`, `LC_ALL=C.UTF-8` (test
  locale memberi override di `env`); `cleanRef59` juga memaku `LANG=C.UTF-8`,
  `LC_ALL=C.UTF-8` dan menghapus `LC_MESSAGES` agar referensi JS tidak
  bergantung locale host/CI.
- Fixture:
  - `data59` (utama): katalog aktif/nonaktif, alias provider (`oc`,
    `gemini`/`gc`, `devin-cli`), rollup traffic/probe/chaos dengan
    `bucketHour` masa depan (`H_FUT`) sehingga bobot peluruhan tepat 1
    (deterministik antar request), seluruh enam bucket latensi, masking
    (alias, verdict ganda, severity, warisan), kuota + reservasi aktif/kedaluwarsa,
    koneksi nonaktif/aktif untuk pollinations/kilo-gateway/openai.
  - `data59empty`: skema kosong → 92 model no-auth statis, summary `{total:92,
    rankedCount:0, insufficientCount:92, excludedCount:0}`.
  - `data59missing`: direktori `db/` kosong → fallback Node.
- Cakupan: guard auth anon/CLI salah/cookie expired/garbage/wrongSv/MFA
  pending (401), CLI valid, cookie plain MFA off/on, TOTP, `requireLogin=false`
  lokal anon/plain MFA on/off + remote anon 401; default 24h + summary utama
  `{total:87, rankedCount:10, insufficientCount:73, excludedCount:4}` +
  `checkedAt` ISO; range 1h/24h/7d/30d/kosong/tak dikenal/ganda/encoded/plus
  param lain; deaktivasi/aktivasi pollinations; fallback katalog displayName
  BLOB/non-UTF8, limit di luar safe integer, limit string diabaikan; fallback
  kuota `rpmUsed` string, verdict masking warisan, kunci non-ASCII, kunci
  non-printable (tab), rollup REAL non-finite, number non-numerik, `lastError`
  BLOB, koneksi data BLOB; pemulihan setelah fallback; semua method non-GET
  fallback + HEAD tanpa body; `x-yur-public` ganda / `cookie` ganda / header
  non-UTF8 fallback; varian path kapital/trailing slash/subpath/persen-encode
  fallback; range warisan `toString`/`__proto__`/`constructor` fallback;
  traversal 404 tanpa proxy; pemindaian secret; DB kosong; DB hilang; flag off;
  mode publik 404, `x-yur-public` ganda fallback, dan mode publik tanpa header
  normal; gate locale — `LC_ALL=tr_TR` dan `LC_ALL=lt_LT` fallback Node utuh,
  `LC_ALL=en_US + LANG=tr_TR` dan `LC_ALL` kosong + `LANG=tr_TR` dilayani Rust
  dan byte-identik dengan referensi.
- Normalisasi satu-satunya: prefix `{"checkedAt":"<ISO valid>"` diganti
  `<checkedAt>` di kedua sisi; field lain dibandingkan mentah. Setiap respons
  dipindai terhadap nilai secret fixture.

## Bench Node vs Rust real

Script:
- `rust/yur-sidecar/scripts/bench-batch59-fixture.mjs`
- `rust/yur-sidecar/scripts/bench-batch59.mjs`
- Hasil mentah: `rust/yur-sidecar/scripts/bench-batch59-results-20261227.json`.

Pengukuran: 5 round interleaved (urutan Node/Rust berganti tiap round),
warmup 50 per skenario, N=1000 untuk c=1 dan N=1500 untuk c=8, HTTP hop penuh
(klien → Next production server `custom-server.js` atau `yur-sidecar` →
SQLite), fixture SQLite sama. PID nyata dari `ss -ltnp`: Node `2671434` port
`20500`, Rust `2671433` port `20501`.

Fixture (`bench-batch59-fixture.mjs /home/boxd/bench59/data`) membuat 49 baris
`freeCatalog` (40 model aktif berdata + 5 katalog tanpa data + entri
nonaktif/alias), 73 baris `yurHealthRollup` (traffic, probe, chaos, alias,
provider non-gratis; `bucketHour` masa depan → bobot 1), 43 baris
`yurMaskingStatus`, 11 baris `freeQuota`, 17 baris `yurQuotaReservations`,
tanpa koneksi → universe 139 item (36 ranked, 97 insufficient, 6 excluded).
Saat menjalankan Node untuk bench, `FREEPOOL_SYNC=off` dan
`MODEL_CATALOG_SYNC=off` wajib: tanpa itu timer boot free-pool (30 dtk seed,
90 dtk snapshot, 150 dtk live refresh) menambah ±531 baris `freeCatalog` di
tengah pengukuran dan ukuran body berubah (terbukti pada run pertama yang
gagal dengan `ukuran body berubah 69177 -> 337286`).

Perintah utama:

```bash
# Node target (setelah migrasi DB + fixture)
DATA_DIR=/home/boxd/bench59/data HOSTNAME=127.0.0.1 PORT=20500 \
  FREEPOOL_SYNC=off MODEL_CATALOG_SYNC=off \
  node .next/standalone/custom-server.js --port 20500

# Rust target
YUR_SIDECAR=1 YUR_SIDECAR_PORT=20501 \
  YUR_NODE_UPSTREAM=http://127.0.0.1:20500 YUR_API_RUST=1 \
  DATA_DIR=/home/boxd/bench59/data YUR_VERSION=1.13.4 \
  rust/yur-sidecar/target/release/yur-sidecar

node rust/yur-sidecar/scripts/bench-batch59.mjs \
  --node-port 20500 --node-pid 2671434 \
  --sidecar-port 20501 --sidecar-pid 2671433 \
  --token-file /home/boxd/bench59/data/bench59-cookie.txt \
  --rounds 5 \
  --out rust/yur-sidecar/scripts/bench-batch59-results-20261227.json
```

Parity respons diverifikasi sebelum timing dan setiap sampel/warmup dicek
bukan fallback Node (header `vary` persis `Origin`, tanpa header keamanan
Next); semua 80 run byte-identik setelah normalisasi `checkedAt`:

- `rankings-default` (`/api/yur/free-rankings`, 69177 B):
  sha256 `bc01e03e5cac062ba07500819e38fafe2014b99712910c5d1b9f61082a1475de`
- `rankings-1h` (`/api/yur/free-rankings?range=1h`, 69176 B):
  sha256 `5e3fdd5ba42b1ad5106c99a0eb06081fcf76a7d84f9e8a4830fcabaf8a5c193b`
- `rankings-7d` (`/api/yur/free-rankings?range=7d`, 69176 B):
  sha256 `689c2448734d0007ede8ad8c5b4c99213c22b95dcd20fed81f3b2778bd89dbf9`
- `rankings-30d` (`/api/yur/free-rankings?range=30d`, 69177 B):
  sha256 `355dfde7062e36d5a0815dd9d23f6095fab943ca02b9be3342fe1952c9138282`

Median 5 run (rps, p50/p95/p99 ms, CPU/req ms, RSS MB):

| Skenario | c | Target | rps | p50 | p95 | p99 | CPU/req | RSS |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| rankings-default | 1 | Node | 269.3 | 3.50 | 4.89 | 7.82 | 4.010 | 584.6 |
| rankings-default | 1 | Rust | 218.8 | 5.06 | 6.19 | 7.24 | 4.270 | 72.6 |
| rankings-default | 8 | Node | 300.2 | 25.76 | 30.69 | 44.35 | 3.680 | 585.1 |
| rankings-default | 8 | Rust | 1063.8 | 7.02 | 12.99 | 16.23 | 2.993 | 75.3 |
| rankings-1h | 1 | Node | 266.6 | 3.47 | 4.88 | 8.18 | 3.940 | 585.1 |
| rankings-1h | 1 | Rust | 238.1 | 3.70 | 5.90 | 6.28 | 3.910 | 72.8 |
| rankings-1h | 8 | Node | 302.7 | 26.01 | 29.61 | 40.05 | 3.593 | 585.1 |
| rankings-1h | 8 | Rust | 1114.2 | 6.59 | 12.62 | 16.56 | 2.920 | 75.6 |
| rankings-7d | 1 | Node | 271.7 | 3.51 | 4.64 | 7.71 | 3.810 | 585.1 |
| rankings-7d | 1 | Rust | 236.9 | 3.99 | 6.02 | 6.68 | 3.970 | 73.3 |
| rankings-7d | 8 | Node | 301.9 | 25.95 | 28.91 | 41.83 | 3.613 | 585.1 |
| rankings-7d | 8 | Rust | 1094.8 | 6.79 | 12.65 | 16.35 | 2.860 | 74.6 |
| rankings-30d | 1 | Node | 270.2 | 3.47 | 4.78 | 6.37 | 3.820 | 584.9 |
| rankings-30d | 1 | Rust | 223.1 | 4.54 | 6.05 | 6.38 | 4.190 | 73.7 |
| rankings-30d | 8 | Node | 299.8 | 26.05 | 30.28 | 44.46 | 3.780 | 585.2 |
| rankings-30d | 8 | Rust | 1103.9 | 6.71 | 12.68 | 15.72 | 2.927 | 74.8 |

Ringkasan rasio (Rust/Node dari median di tabel):
- `c=1`: rps **0.81x–0.89x**; p50 1.07x–1.45x; p95 **1.21x–1.30x**; p99
  **0.77x–1.00x**; CPU/req Rust/Node **0.99x–1.10x** (Rust lebih tinggi di
  default/7d/30d, sedikit lebih rendah di 1h; Node/Rust 0.91x–1.01x).
- `c=8`: rps **3.54x–3.68x**; p50 0.25x–0.27x; p95 **0.42x–0.44x**; p99
  **0.35x–0.41x**; CPU/req Rust/Node **0.77x–0.81x** (Node/Rust
  **1.23x–1.29x** lebih hemat).
- RSS median: Rust **72.6–75.6 MB** vs Node **584.6–585.2 MB**; rasio median
  Node/Rust **7.73x–8.05x** (median rasio per round 7.73x–8.05x).
- `finalStats` (`--node-pid 2671434`, `--sidecar-pid 2671433`): Node ticks
  20372 / RSS 599.276 KB / HWM 675.560 KB; Rust ticks 17879 / RSS 77.224 KB /
  HWM 81.144 KB.

## Reviewer gate independen

Subagent reviewer independen (read-only, sesi
`ses_d49506e64ffeL3f5Z4S5n3VuE7`) memberi verdict **Conditional PASS**: 0
temuan P0/P1, 0 blocker keamanan, 1 P2 + 5 P3. Semua temuan sudah diperbaiki
dan diverifikasi ulang:

| # | Severity | Temuan | Perbaikan |
|---|---|---|---|
| R-1 | P2 | `String.prototype.localeCompare` bergantung locale runtime ICU, tetapi Rust memakai tabel tetap `LOCALE_RANKS`; golden tidak memaku `LANG`/`LC_ALL`. Bukti reviewer: `LC_ALL=tr_TR.UTF-8` membuat `"I".localeCompare("i") = -1` (en-US `+1`), Rust `+1`; `lt_LT`, `az_AZ`, `da_DK`, `th_TH` juga berbeda. | Gate locale efektif `LC_ALL` → `LC_MESSAGES` → `LANG` di `batch59.rs:134–171` (`locale_value_is_en_us_compatible*`); locale selain unset/kosong/`C`/`POSIX`/`C.*`/`en*` tanpa `@variant` → `Batch2::Fallback` (`main.rs:2839`). Komentar tabel dikoreksi (`batch59.rs:72–84`). Golden memaku `LANG=C.UTF-8`/`LC_ALL=C.UTF-8` di `startSidecar` dan `cleanRef59` (`golden-api.mjs:525–545`, `28080–28094`), plus check baru `LC_ALL=tr_TR`/`lt_LT` fallback dan `LC_ALL=en_US + LANG=tr_TR`/`LC_ALL="" + LANG=tr_TR` dilayani Rust (`golden-api.mjs:28410–28446`). Unit test `locale_env_compatibility` (`batch59.rs:1149`). |
| R-2 | P3 | Angka ringkasan bench di dokumen tidak cocok dengan JSON: c=1 CPU/req tertulis 0.90x–1.08x (sebenarnya 0.93x–1.11x pada run awal) dan RSS median ~10.8x–11.3x (rasio median 10.78x–11.35x). | Ringkasan rasio dihitung ulang dari `bench-batch59-results-20261227.json` dan diperbaiki. Setelah perbaikan reviewer, bench dijalankan ulang dengan binary final (PID Node 2671434 / Rust 2671433); angka final ada di tabel Bench (CPU/req c=1 0.99x–1.10x; c=8 Rust/Node 0.77x–0.81x; RSS median 7.73x–8.05x). |
| R-3 | P3 | `strict_opt_number` (`batch59.rs:308`) menolak string numerik/bool (fallback) padahal JS `Number()` mengoersi; perilaku konservatif ini belum didokumentasikan/teruji. | Dijelaskan eksplisit di bagian "Yang TIDAK di-port" dan ditambah unit test `strict_opt_number_conservative` (`batch59.rs:1219`). |
| R-4 | P3 | `free_no_auth_llm_providers` (`catalog.rs:515–524` sebelum perbaikan) mengembalikan fallback untuk id model truthy non-string, belum terdokumentasi/teruji. | Helper `free_no_auth_model_id` (`catalog.rs:475`) memisahkan kasus skip vs fallback, didokumentasikan di "Yang TIDAK di-port", dan diuji `free_no_auth_model_id_conservative` (`catalog.rs:678`). |
| R-5 | P3 | `provider_catalog.json` membengkak 286.242 byte (master 122.628) karena `models` semua 430 provider ikut tersemat; hanya provider free no-auth yang membutuhkan `models`. | `gen-provider-catalog.mjs:51` sekarang menyertakan `models` hanya untuk `category === "free" && noAuth && !hidden` (4 provider: opencode 12, kilo-gateway 15, devin-cli 35, pollinations 31); `provider_catalog.json` diregenerasi menjadi 128.003 byte. |
| R-6 | P3 | Gaya: `free_rankings_response<'a>` memakai lifetime eksplisit yang bisa di-elide, dan unit test mengakses field internal `OrderedMap.index`/`.values` langsung. | Signature publik menjadi `free_rankings_response(input: &RankingsInput<'_>)` (`batch59.rs:773`) dengan helper privat `free_rankings_inner<'a>` (`batch59.rs:777`); akses internal diganti `OrderedMap::get_mut` (`batch59.rs:119`) dan diuji `ordered_map_get_mut_keeps_position` (`batch59.rs:1207`). |

## Bukti verifikasi

- `cargo fmt --check` untuk `yur-core`, `yur-db`, `yur-executor`,
  `yur-sidecar`: exit 0 (semua).
- `cargo clippy --offline --locked --all-targets -- -D warnings` untuk
  `yur-db` dan `yur-sidecar`: exit 0.
- `cargo test --offline --locked`: `yur-core` 6 test, `yur-db` 48+5 test,
  `yur-executor` 8+1 test, `yur-sidecar` 314 test — semua pass, exit 0.
- `cargo build --manifest-path rust/yur-sidecar/Cargo.toml --offline --locked
  --release`: exit 0 (17.48 dtk).
- `node rust/yur-sidecar/scripts/golden-api.mjs
  rust/yur-sidecar/target/release/yur-sidecar`: `golden-api: 4635/4635 pass`,
  exit 0 (`EXPECTED_GOLDEN_TOTAL = 4635`), 0 baris `FAIL`, tanpa panic di log.
- `npx eslint` untuk `golden-api.mjs`, `bench-batch59.mjs`,
  `bench-batch59-fixture.mjs`, `gen-provider-catalog.mjs`: exit 0.
- `git diff --check`: exit 0.
