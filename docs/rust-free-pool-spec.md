# Batch #50: GET /api/free-pool/catalog + GET /api/free-pool/sync (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; every other
method stays on Node through the existing fallback. Batch ini menambah dua
route API read-only ke sidecar Rust.

## Konteks + pilihan batch

Kedua route membaca data lokal SQLite (`freeCatalog`, `freeCatalogTombstones`,
`freeQuota`, dan `kv` scope `freePool`) tanpa fetch eksternal, tanpa timer,
dan tanpa state in-memory. Di bawah `dashboardGuard` keduanya adalah route
`/api/*` biasa (deny-by-default): tidak termasuk `PUBLIC_API_PATHS`,
`PROTECTED_API_PATHS`, maupun `LOCAL_ONLY_PATHS`.

1. `GET /api/free-pool/catalog` (`src/app/api/free-pool/catalog/route.js:34-62`)
   — daftar katalog free-pool, mode ringkas `?summary=1`, atau filter
   `?provider=` dan `?status=`. Difilter dengan
   `listFreeCatalogEntries(filter)` (`src/lib/db/repos/freePoolRepo.js:64-73`)
   dan bentuk tiap entry dari `rowToEntry`
   (`src/lib/db/repos/freePoolRepo.js:14-46`).
2. `GET /api/free-pool/sync` (`src/app/api/free-pool/sync/route.js:16-22`)
   — status feed: jumlah entry, hitungan per status, dan state JSON feed
   `snapshot`, `live`, `seed` dari `kv` scope `freePool`
   (`getFreePoolStatus`, `open-sse/services/freePool/service.js:383-394`).

Tidak ada perubahan auth/guard, `custom-server.js`, penanganan
`X-Forwarded-For`, atau skema DB. Route tidak pernah menulis DB.

## Referensi JS (perilaku yang dicerminkan)

### Guard middleware

`src/dashboardGuard.js`:

- `/api/free-pool/catalog` dan `/api/free-pool/sync` masuk jalur
  deny-by-default `pathname.startsWith("/api/")`: `isPublicApi(pathname)` false,
  lalu harus punya CLI token valid (`x-9r-cli-token`) atau `isAuthenticated`
  (sesi dashboard penuh, atau `requireLogin === false` pada request lokal murni).
- Tanpa itu: 401 `{"error":"Unauthorized"}` dengan `Vary: Origin`.
- Mode publik (`YUR_PUBLIC_MODE=1` + `x-yur-public: 1`) dan path bukan
  `/api/health`/`/api/version`: 404 `{"error":"Not found"}` sebelum guard.
- `LOCAL_ONLY_PATHS` tidak memuat keduanya, jadi CLI token sah tetap diterima.
- MFA aktif + cookie plain (tanpa `totpVerified`) ditolak middleware 401.

### `GET /api/free-pool/catalog`

Urutan `route.js`:

1. Query diparse dengan `new URL(request.url).searchParams` (nilai pertama
   untuk key duplikat, `+` menjadi spasi, `%XX` didekode).
2. Bila `searchParams.get("summary") === "1"`:
   - baca semua entry (`listFreeCatalogEntries({})`), urut SQL
     `provider ASC, modelId ASC`;
   - agregasi per `entry.provider` menjadi
     `{ provider, total, active, routable }`:
     - `total += 1` untuk setiap entry,
     - `active += 1` bila `entry.status === "active"`,
     - `routable += 1` bila `entry.routable === 1 && entry.status === "active"`;
   - `providers = Object.values(byProvider).sort((a,b) => b.active - a.active || a.provider.localeCompare(b.provider))`;
   - respons 200 berurutan kunci
     `{ providers, totalProviders, totalEntries }` dengan
     `totalProviders = providers.length`, `totalEntries = entries.length`.
   - Query `provider`/`status` diabaikan pada mode summary.
3. Selain summary:
   - `filter = {}`; `provider` ditambahkan hanya bila `searchParams.get("provider")`
     truthy (string tidak kosong); `status` hanya bila truthy.
   - `entries = listFreeCatalogEntries(filter)`:
     `SELECT * FROM freeCatalog [WHERE provider = ? AND/OR status = ?] ORDER BY provider ASC, modelId ASC`.
   - `byStatus` menghitung jumlah per `entry.status` (objek JS, urutan kunci
     `JSON.stringify`: indeks array kanonis dulu, lalu urutan sisip).
   - respons 200 berurutan kunci `{ entries, total, byStatus }`, `total = entries.length`.
4. Setiap entry dari `rowToEntry` berurutan kunci persis:
   `provider, modelId, displayName, source, status, sizeLabel,
   intelligenceRank, speedRank, rpmLimit, rpdLimit, tpmLimit, tpdLimit,
   monthlyTokenBudget, contextWindow, capabilities, power, powerSource,
   routable, fetchedAt, verifiedAt, observedModelId, observedAt,
   consecutiveFailures, lastError, lastSeenAt, overrideJson, createdAt,
   updatedAt`.
   - `capabilities = parseJson(row.capabilities, ["chat"])`
     (`src/lib/db/helpers/jsonCol.js:1-5`): `null`/tidak ada -> `["chat"]`;
     string -> `JSON.parse`, gagal -> `["chat"]`; nilai non-string dikembalikan apa adanya.
   - `routable = row.routable === 1 || row.routable === true ? 1 : 0`.
   - `consecutiveFailures = row.consecutiveFailures || 0`.
   - `overrideJson = parseJson(row.overrideJson, null)`: `null`/gagal -> `null`.
5. Error query/DB ditangkap route -> 500 `{"error":"Failed to list catalog"}`.
   Sidecar memilih fallback Node untuk query/skema/bentuk ambigu, sehingga
   Node yang menghasilkan 500 persis bila tabel/kolom hilang.

### `GET /api/free-pool/sync`

`getFreePoolStatus` (`open-sse/services/freePool/service.js:383-394`):

1. `count = countFreeCatalogEntries()`:
   `SELECT COUNT(*) AS c FROM freeCatalog` lalu `?.c ?? 0`.
2. Baca tiga state feed dari `kv` scope `freePool`
   (`getFreePoolFeedState`, `src/lib/db/repos/freePoolRepo.js:257-261`):
   `snapshot`, `live`, `seed` dengan
   `SELECT value FROM kv WHERE scope = 'freePool' AND key = ?`.
   Bila baris tidak ada -> `null`; bila ada -> `parseJson(row.value, null)`
   (JSON rusak -> `null`; JSON valid -> nilai apa adanya).
3. `byStatus` dihitung dari `listFreeCatalogEntries()` (semua entry,
   urutan SQL `provider ASC, modelId ASC`).
4. Respons 200 berurutan kunci persis:
   `{ entries, byStatus, snapshot, live, seed }`.
5. Error query/DB ditangkap route -> 500
   `{"error":"Failed to load free-pool status"}`; sidecar fallback Node.

## Implementasi Rust

### `rust/yur-db/src/lib.rs`

- `FREE_CATALOG_COLUMNS`: 28 kolom yang dibaca `rowToEntry`.
- `list_free_catalog_entries(provider, status) -> Result<Option<Vec<Value>>>`:
  `SELECT <28 kolom> FROM freeCatalog [WHERE provider = ?] [AND status = ?]
  ORDER BY provider ASC, modelId ASC`; kombinasi WHERE membentuk daftar `where`
  berurutan persis `listFreeCatalogEntries` (`provider` lalu `status`).
- `list_free_catalog_summary_rows() -> Result<Option<Vec<Value>>>`:
  `SELECT provider, status, routable FROM freeCatalog ORDER BY provider ASC,
  modelId ASC` (hanya kolom yang memengaruhi mode summary).
- `list_free_catalog_statuses() -> Result<Option<Vec<String>>>`:
  `SELECT status FROM freeCatalog ORDER BY provider ASC, modelId ASC`; hanya
  nilai TEXT yang diterima, nilai tipe lain -> `None` (fallback Node).
- `count_free_catalog() -> Result<Option<i64>>`: `SELECT COUNT(*) AS c FROM
  freeCatalog`, hanya integer 0..=9007199254740991.
- Semua lewat `rows_as_json_checked` (None bila BLOB / integer di luar safe JS /
  REAL non-finite) atau `kv_get_scalar` untuk state feed (`SELECT value FROM kv
  WHERE scope = ? AND key = ?`, scope `freePool`). Tabel/kolom hilang -> `Err`,
  pemanggil fallback Node.

### `rust/yur-sidecar/src/free_pool.rs` (baru)

- `ENTRY_KEYS`: urutan 28 kunci `rowToEntry`.
- `parse_json_col(v, fallback)`: `parseJson` persis (`null`/tidak ada -> fallback;
  non-string -> apa adanya; string -> `parse_stored_json`; JSON rusak -> fallback;
  `Err(())` mungkin sah di JS tapi tidak di serde -> `None`).
- `entry_from_row(row)`: membentuk entry 28 field; `capabilities` fallback
  `["chat"]`, `overrideJson` fallback `null`, `routable = 1` hanya bila
  `routable == 1` atau `true` (selain itu 0), `consecutiveFailures` truthy ?
  nilai : 0; `json_js_stringify_safe` gagal -> `None`.
- `catalog_response(rows)`: `{entries, total, byStatus}`; `byStatus` dihitung
  per status, kunci warisan `Object.prototype` -> `None`; `js_ordered_mut`
  diterapkan supaya kunci integer-like dan objek hasil `parseJson` berurutan
  seperti `JSON.stringify` JS.
- `summary_response(rows)`: rollup per provider `{provider, total, active,
  routable}`, `active` hanya `status === "active"`, `routable` hanya
  `routable === 1 && status === "active"`; sort `active desc` lalu provider
  `localeCompare`; hanya provider ASCII `[a-z0-9-]` dan bukan kunci warisan yang
  diterima (selain itu `None` = fallback Node); respons `{providers,
  totalProviders, totalEntries}`.
- `feed_value(stored)`: scalar kv -> `parseJson(value, null)`; BLOB / angka tak
  aman / REAL non-finite / format angka serde beda JS -> `None` (fallback Node).
- `sync_response(statuses, count, snapshot, live, seed)`: byStatus dari status
  entry urut SQL, respons `{entries, byStatus, snapshot, live, seed}` + feed lewat
  `feed_value`. Error input ambigu -> `None`.
- 6 unit test: urutan kunci + default, byStatus integer key, summary rollup +
  sort, karakter provider tidak aman -> fallback, variasi feed state, urutan
  kunci sync.

### `rust/yur-sidecar/src/main.rs`

- `mod free_pool;` dan route Axum:
  `.route("/api/free-pool/catalog", any(api_route))` dan
  `.route("/api/free-pool/sync", any(api_route))`.
- Kedua path ditambahkan ke `API_BATCH_PATHS`, `API_BATCH2_PATHS`,
  `is_api_batch_path` (termasuk subpath `/api/free-pool/catalog/` dan
  `/api/free-pool/sync/`), dan daftar gerbang header ganda/non-UTF8 di
  `api_route`.
- Handler di `api_batch2` setelah guard umum:
  - `GET /api/free-pool/catalog`: `summary = query_param(query, "summary") ==
    Some("1")`; jika summary -> `list_free_catalog_summary_rows` +
    `summary_response`; selain itu `provider`/`status` dari `query_param`
    (nilai non-kosong saja, `strip_nul` sebelum diikat seperti
    `withNullByteSafeParams` driver JS) -> `list_free_catalog_entries` +
    `catalog_response`.
  - `GET /api/free-pool/sync`: `list_free_catalog_statuses`, `count_free_catalog`,
    lalu `kv_get_scalar("freePool", key)` untuk `snapshot`, `live`, `seed` ->
    `sync_response`.
  - Semua `None`/`Err` -> `Batch2::Fallback`; `Some` -> `Batch2::Allow(body,
    false)` (200 JSON + `Vary: Origin`).

Request non-GET/HEAD/varian path tidak pernah masuk handler (fallback Node).

## Kontrak fallback

Fallback Node utuh (tidak pernah respons parsial/tebakan) untuk:

- semua method non-GET, `HEAD`, varian path (kapital, trailing slash, subpath,
  persen-encode), header ganda/non-UTF8, header publik ganda;
- mode publik 404 ditangani sidecar sebelum guard;
- query/skema gagal, tabel/kolom hilang, BLOB/angka di luar safe JS/REAL
  non-finite di kolom yang dibaca, JSON yang mungkin sah di JS tetapi tidak
  dicerminkan serde, format angka serde beda JS;
- status/provider `__proto__`/kunci warisan prototype, provider non-ASCII atau
  ambigu pada sort `localeCompare`, `capabilities`/`overrideJson` non-string
  yang tak bisa dicerminkan, dsb.


## Bench Node vs Rust (26 Des 2026)

Sumber: `rust/yur-sidecar/scripts/bench-batch50-results-20261226.json`, perintah:

```bash
node rust/yur-sidecar/scripts/bench-batch50.mjs \
  --node-port 20360 --node-pid 1893283 \
  --sidecar-port 20361 --sidecar-pid 1893285 \
  --token-file /home/boxd/bench50/data/bench50-cookie.txt \
  --rounds 5 \
  --out rust/yur-sidecar/scripts/bench-batch50-results-20261226.json
```

Setup: Node 24.22.3 `.next/standalone/custom-server.js` vs release sidecar
`YUR_API_RUST=1`, DB fixture `bench-batch50-fixture.mjs` (64 entry freeCatalog,
8 provider x 8 model; kv scope `freePool` snapshot/live/seed), `requireLogin=true`,
cookie sesi penuh, `FREEPOOL_SYNC=off` saat boot Node/sidecar, 5 round interleaved, warmup 50,
N=2000 (c=1) / N=3000 (c=8), HTTP hop penuh. Respons byte-identik:

- `/api/free-pool/catalog` 42.753 B sha256
  `228fe56be7b0a7a68c3d8d4fae4aed37767a724c613bc61807b7bd35b54b6d61`
- `/api/free-pool/catalog?summary=1` 504 B sha256
  `11d2334045072910a1809cbf16e1f2e88ceeb07281af7d79b335792e3acec214`
- `/api/free-pool/sync` 360 B sha256
  `055869d716a6cb655bc5e316c4f04fc565317b370b558feffb5c9b5e8812451f`

Median 5 round:

| Skenario | Target | rps | p50 ms | p95 ms | p99 ms | CPU/req ms | RSS MB |
|---|---|---:|---:|---:|---:|---:|---:|
| catalog c=1 | Node | 653,43 | 1,420 | 1,887 | 4,224 | 1,585 | 635,1 |
| | Rust | 614,95 | 1,443 | 2,595 | 2,877 | 1,415 | 29,9 |
| catalog c=8 | Node | 792,00 | 9,694 | 13,119 | 14,806 | 1,403 | 640,8 |
| | Rust | 2247,16 | 3,100 | 6,400 | 9,272 | 1,180 | 35,9 |
| catalog-summary c=1 | Node | 719,47 | 1,338 | 1,730 | 3,438 | 1,360 | 635,5 |
| | Rust | 2821,58 | 0,351 | 0,520 | 0,633 | 0,265 | 35,8 |
| catalog-summary c=8 | Node | 855,19 | 8,971 | 12,087 | 14,196 | 1,297 | 639,1 |
| | Rust | 10980,90 | 0,672 | 1,260 | 1,635 | 0,223 | 35,9 |
| sync c=1 | Node | 717,44 | 1,328 | 1,735 | 4,197 | 1,385 | 639,4 |
| | Rust | 2795,79 | 0,338 | 0,473 | 0,538 | 0,265 | 35,9 |
| sync c=8 | Node | 805,69 | 9,083 | 13,584 | 21,282 | 1,443 | 639,9 |
| | Rust | 11200,58 | 0,662 | 1,231 | 1,593 | 0,220 | 35,9 |

Rasio Rust/Node (median): catalog c=1 rps 0,94x (Rust sedikit lebih lambat;
p95 1,38x), c=8 2,84x; catalog-summary c=1 3,92x, c=8 12,84x; sync c=1
3,90x, c=8 13,90x. CPU/req 0,15–0,89x; RSS median 29,9–35,9 MB vs 635,1–640,8
MB. `finalStats`: Node RSS 694.772 KB / HWM 702.748 KB; Rust RSS 37.348 KB / HWM
38.072 KB. Respons catalog penuh 42 KB memang berat di serde/JSON.stringify
kedua target, jadi keunggulan Rust paling jelas di summary/sync; tetap opt-in
`YUR_API_RUST` default mati.

## Rencana uji (golden diferensial)

Blok Batch #50 di `rust/yur-sidecar/scripts/golden-api.mjs` memakai child
process `jiti` yang mengimpor route asli
`src/app/api/free-pool/catalog/route.js` dan
`src/app/api/free-pool/sync/route.js` dengan `DATA_DIR` khusus (`dataDir50`)
yang berisi tabel `freeCatalog`/`kv`/`settings`/auth seed. Setiap respons
sidecar dibandingkan status, body, `Vary`, dan urutan kunci terhadap referensi
JS hidup.

Cakupan:

1. Source assert route catalog/sync (`summary === "1"`, filter provider/status,
   `listFreeCatalogEntries`, `countFreeCatalogEntries`,
   `getFreePoolFeedState`, pesan error 500).
2. Auth: anon 401, cookie sesi 200, CLI token 200, `requireLogin=false` lokal
   anon 200, Origin asing 401, mode publik 404, header ganda/path
   varian/method non-GET/HEAD -> fallback Node.
3. Catalog: daftar penuh dengan urutan kunci persis, `capabilities` JSON
   valid/rusak, `overrideJson` valid/null, `routable` 1/0/teks, filter
   `provider`, `status`, keduanya, tidak cocok, query duplikat/ter-encode/persen tak lengkap/UTF-8 terpotong/`%00`, `byStatus` kunci status integer-like,
   `summary=1` agregasi + urutan, `byStatus` kosong/isi, BLOB/unsafe
   integer/tabel hilang -> fallback lalu pulih.
4. Sync: `entries`, `byStatus`, feed `snapshot`/`live`/`seed` (valid,
   kosong, JSON rusak -> null, kunci integer diurutkan seperti JS), BLOB
   feed -> fallback, tabel hilang -> fallback, lalu pulih.
5. Keduanya: mode publik 404, traversal ditolak sidecar 404, header ganda
   fallback, tanpa fallback pada jalur normal.
