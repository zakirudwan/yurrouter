# Batch #51: GET /api/yur/routing/labels + GET /api/yur/routing/jobs (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; every other
method stays on Node through the existing fallback. Batch ini menambah dua
route API read-only ke sidecar Rust.

## Konteks + pilihan batch

Kedua route membaca data lokal (SQLite `yurCapabilityLabels` untuk labels,
direktori `DATA_DIR/yur-jobs` untuk jobs) tanpa fetch eksternal, tanpa timer,
dan tanpa state in-memory. Di bawah `dashboardGuard` keduanya route `/api/*`
biasa (deny-by-default): tidak termasuk `PUBLIC_API_PATHS`
(`src/dashboardGuard.js:88`), `PROTECTED_API_PATHS`
(`src/dashboardGuard.js:167`), maupun `LOCAL_ONLY_PATHS`
(`src/dashboardGuard.js:188`).

1. `GET /api/yur/routing/labels`
   (`src/app/api/yur/routing/labels/route.js:12-27`) — daftar label
   capability (`listCapabilityLabels`, filter `?provider=` / `?model=`), atau
   bila `provider && model` keduanya ada: `resolveCapabilities(provider, model)`
   (`src/lib/yur/capabilities.js:63-104`) yang mengembalikan label per model.
   Cabang `provider && model` saat belum ada baris di JS menurunkan label dari
   katalog/registry lalu **menulis** lewat `setCapabilityLabel`
   (`src/lib/db/repos/yurRepo.js:502-513`); Rust hanya melayani cabang ini
   saat baris sudah ada (read-only), sisanya fallback Node.
2. `GET /api/yur/routing/jobs`
   (`src/app/api/yur/routing/jobs/route.js:15-28`) — `?id=` mengembalikan satu
   manifest + `code.tsx` via `getJob` (`src/lib/yur/jobs.js:347-358`); tanpa
   `id` mengembalikan daftar `listJobs(50)` (`src/lib/yur/jobs.js:334-345`).

Tidak ada perubahan auth/guard, `custom-server.js`, penanganan
`X-Forwarded-For`, atau skema DB. Kedua route tidak pernah menulis DB/disk.

## Referensi JS (perilaku yang dicerminkan)

### Guard middleware

`src/dashboardGuard.js`:

- `/api/yur/routing/labels` dan `/api/yur/routing/jobs` masuk jalur
  deny-by-default `pathname.startsWith("/api/")`: harus punya CLI token valid
  (`x-9r-cli-token`) atau `isAuthenticated` (sesi dashboard penuh, atau
  `requireLogin === false` pada request lokal murni).
- Tanpa itu: 401 `{"error":"Unauthorized"}` dengan `Vary: Origin`.
- Mode publik (`YUR_PUBLIC_MODE=1` + `x-yur-public: 1`) dan path bukan
  `/api/health`/`/api/version`: 404 `{"error":"Not found"}` sebelum guard.
- MFA aktif + cookie plain (tanpa `totpVerified`) ditolak middleware 401.
- Header ganda/non-UTF8 (cookie, `x-9r-cli-token`, `x-yur-public`, `host`,
  `origin`) -> fallback Node sebelum gate publik/auth supaya penggabungan
  header Node persis.

### `GET /api/yur/routing/labels`

Urutan `route.js`:

1. Query diparse dengan `new URL(request.url).searchParams` (nilai pertama
   untuk key duplikat, `+` menjadi spasi, `%XX` didekode):
   `provider = searchParams.get("provider") || null`,
   `model = searchParams.get("model") || null`.
2. Bila `provider && model` truthy:
   - `caps = await resolveCapabilities(provider, model)`.
   - Bila `listCapabilityLabels({ provider, model }).catch(() => [])` berisi
     baris (`src/lib/yur/capabilities.js:64-68`): Map `capability ->
     { level: r.level, details: r.details || {}, source: r.source }` (urutan
     sisip = urutan SQL). Route memetakan
     `[{ provider, model, capability, ...v }]` -> kunci persis
     `provider, model, capability, level, details, source` (tanpa
     `updatedAt`).
   - Bila kosong: derive dari `getFreeCatalogEntry` + `getCapabilitiesForModel`
     lalu `setCapabilityLabel` per capability. **Mutasi** -> Rust fallback Node
     agar perilaku persis.
   - `details` adalah `parseJson(r.details, {})` lalu `|| {}`: `null`, `false`,
     `0`, `""` -> `{}`; nilai truthy lain (objek, array, string non-kosong,
     angka non-nol) apa adanya.
3. Selain itu `listCapabilityLabels({ provider, model })`
   (`src/lib/db/repos/yurRepo.js:484-496`):
   - `SELECT * FROM yurCapabilityLabels [WHERE provider = ?] [AND model = ?]
     ORDER BY provider, model, capability` (kondisi ditambah hanya untuk
     filter truthy; `provider` lalu `model`).
   - Tiap baris `{ ...r, details: parseJson(r.details, {}) }`; urutan kolom
     mengikuti `SELECT *` tabel (kolom tambahan ikut di ekor), `details`
     menggantikan nilai di posisi kolom aslinya.
   - `parseJson(str, fallback)` (`src/lib/db/helpers/jsonCol.js:1-5`):
     `str == null` -> fallback; non-string -> nilai apa adanya; string ->
     `JSON.parse`, gagal -> fallback.
   - Parameter string yang mengandung NUL di-strip oleh
     `withNullByteSafeParams` (`src/lib/db/driver.js:74-82`) sebelum binding SQL;
     nilai asli tetap dipakai untuk echo `provider`/`model` di respons cabang
     `provider && model`.
   - Respons 200 `{ labels }`.
4. Error route ditangkap -> 500
   `{"error": e?.message || "Gagal memuat label capability"}`.

### `GET /api/yur/routing/jobs`

1. `id = searchParams.get("id")`.
2. Bila `id` truthy: `job = getJob(id)`:
   - `!/^[A-Za-z0-9_-]+$/.test(String(jobId || ""))` -> `null` (404).
   - `base = path.resolve(jobsDir())`; `dir = path.resolve(base, String(id))`;
     `!dir.startsWith(base + path.sep)` -> `null`.
   - `jobsDir()` = `path.join(DATA_DIR, "yur-jobs")`
     (`src/lib/yur/jobs.js:31-33`; `DATA_DIR` dari `src/lib/dataDir.js`).
   - `manifestPath = path.join(dir, "manifest.json")`; `!existsSync` -> `null`.
   - `manifest = JSON.parse(readFileSync(manifestPath, "utf8"))`; error parse
     dilempar ke route -> 500 `{"error": e?.message || "Gagal memuat job"}`.
   - `code = null`; `try { if (manifest.artifacts?.code) code =
     readFileSync(path.join(dir, "code.tsx"), "utf8"); } catch {}`.
   - Hasil `{ ...manifest, manifestPath, code }` (kunci manifest yang sudah
     ada dipertahankan posisinya saat ditimpa; kunci baru di ekor; urutan
     integer-like mengikuti `JSON.stringify`).
   - `!job` -> 404 `{"error":"job tidak ditemukan"}`; sukses 200 `{ job }`.
3. Selain itu `listJobs(50)`:
   - `dir = jobsDir()`; `!existsSync(dir)` -> `[]`.
   - `for (const name of fs.readdirSync(dir))` -> `JSON.parse` manifest;
     error dilewati (`catch`).
     - Item `{ jobId: m.jobId, recipe: m.recipe, createdAt: m.createdAt,
       ok: m.ok, audioDurationSec: m.audioDurationSec ?? null,
       singleModel: m.singleModel || null }` (property `undefined`
       dihilangkan `JSON.stringify`).
   - `sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))`
     lalu `.slice(0, 50)`.
   - Respons 200 `{ jobs }`.

## Implementasi Rust

### `rust/yur-db/src/lib.rs`

- `YurDb::list_capability_labels(provider: Option<&str>, model: Option<&str>)
  -> Result<Option<Vec<serde_json::Value>>>` (`rust/yur-db/src/lib.rs:1913`):
  `SELECT * FROM yurCapabilityLabels [WHERE ...] ORDER BY provider, model,
  capability`, kombinasi WHERE berurutan `provider` lalu `model`, lewat
  `rows_as_json_checked` (`rust/yur-db/src/lib.rs:848`). Nilai kolom
  dikonversi `sql_value_to_json` (`rust/yur-db/src/lib.rs:1978`).
- `rows_as_json_checked` mengembalikan `None` untuk BLOB, integer di luar
  rentang safe JS (`|x| > 2^53-1`), atau REAL non-finite. Error query
  (tabel/kolom hilang, DB rusak) = `Err` -> pemanggil fallback Node.

### `rust/yur-sidecar/src/routing_labels_jobs.rs`

- `parse_json_col(v, fallback)` (`:29`): mirror `parseJson` memakai
  `parse_stored_json` (`rust/yur-sidecar/src/routing_config.rs:64`): NULL/tidak
  ada -> fallback; string rusak (`Ok(None)`) -> fallback; non-string -> nilai
  apa adanya; `Err(())` (mungkin sah di JS tapi tidak dicerminkan serde) ->
  `None` = fallback Node.
- `labels_list_response(rows)` (`:42`): tiap baris dipetakan `details =
  parseJson_col(...)`, urutan kolom/`details` dipertahankan, dicek
  `json_js_stringify_safe` (angka float harus sama formatnya dengan
  `JSON.stringify` JS), lalu `js_ordered_mut` (urutan kunci integer-like).
  Respons `{ labels }`.
- `labels_for_model_response(rows, provider, model)` (`:69`): hanya untuk
  rows non-kosong; tiap baris diambil `capability`, `level`, `source`, dan
  `details = parsed_details truthy ? parsed_details : {}`. Capability harus
  string dan unik (Map JS); selain itu fallback. Kunci respons
  `{ provider, model, capability, level, details, source }`.
- `JobOutcome { Ok(Value), NotFound, Fallback }` (`:119`).
- `valid_abs_normalized` (`:136`) + `jobs_dir` (`:149`): memakai `data_dir`
  dari state (di-resolve sekali saat boot dari env `DATA_DIR` seperti
  `src/lib/dataDir.js`); hanya POSIX absolut ternormalisasi yang direktorinya
  ada. Selain itu `None` = fallback Node.
- `valid_job_id` (`:169`): mirror `^[A-Za-z0-9_-]+$`.
- `canonical_created_at(s)` (`:183`): hanya menerima bentuk persis
  `new Date().toISOString()` dari JS (`YYYY-MM-DDTHH:MM:SS.sssZ`, 24 byte ASCII,
  pemisah tetap di posisi 4/7/10/13/16/19/23 dan sisanya digit). Dengan pola
  tetap ini urutan `localeCompare` sama dengan urutan byte digit di semua
  locale ICU (diverifikasi Node/ICU untuk en-US, et-EE, th-TH, ar-EG, ja-JP,
  id-ID, de-DE, sv-SE, tr-TR, hi-IN); bentuk lain (tanpa milidetik, offset
  `+07:00`, huruf kecil, dll.) -> `None` = fallback Node, tidak menebak locale
  runtime.
- `list_jobs_at(dir, limit)` (`:211`) / `list_jobs` (`:297`): `readdir` tidak
  terurut di Rust, hasil disort descending (`b.cmp(&a)` atas string ISO kanonik
  yang panjangnya dan polanya sama) lalu di-`truncate(limit)`. Manifest
  rusak/`null` dilewati seperti `catch` JS; manifest non-objek, `createdAt`
  non-string, `createdAt` kembar (urutan stabil JS bergantung `readdir`, tidak
  dicerminkan), `createdAt` bukan ISO kanonik, atau nilai yang tidak aman
  untuk `JSON.stringify` -> fallback Node. Item memakai `js_truthy` untuk
  `singleModel || null`, `?? null` untuk `audioDurationSec`, dan menghilangkan
  field yang tidak ada di manifest seperti `JSON.stringify`.
- `get_job_at(dir, id)` (`:302`) / `get_job` (`:363`): validasi id -> `NotFound`;
  manifest tidak ada -> `NotFound`; manifest ada tapi tidak bisa dibaca/parse
  atau non-objek -> fallback Node (JS melempar/hasil `{...primitive}` rumit);
  manifest objek di-`js_ordered`, lalu `manifestPath`/`code` di-overwrite
  (posisi lama dipertahankan). `artifacts?.code` truthy -> baca `code.tsx`;
  file hilang -> `code: null`; byte non-UTF8 -> fallback Node (Node membaca
  UTF-8 dengan U+FFFD). Respons `{ job }`; `json_js_stringify_safe` dicek
  sebelum keluar.

### `rust/yur-sidecar/src/main.rs`

- `mod routing_labels_jobs;` (`:46`), route `.route("/api/yur/routing/labels",
  any(api_route))` (`:209`) dan `.route("/api/yur/routing/jobs",
  any(api_route))` (`:210`).
- Terdaftar di `API_BATCH_PATHS` (`:549-550`), `is_api_batch_path`
  (subpath `/labels/`, `/jobs/` di `:639-640`), `API_BATCH2_PATHS`
  (`:1124-1125`), dan daftar header-gate `api_route` (`:5625-5626`).
- Handler di `api_batch2` (`:2295` labels, `:2327` jobs): memakai guard umum
  (`x-yur-public: 1` mode publik -> 404 `{"error":"Not found"}`;
  `guard_allows` -> 401 `{"error":"Unauthorized"}`), lalu cabang labels/jobs
  di atas. `Batch2::DenyString(404, "job tidak ditemukan")` menghasilkan
  `{"error":"job tidak ditemukan"}` + `Vary: Origin`.

## Kontrak fallback

Fallback Node utuh (tidak pernah respons parsial/tebakan) untuk:

- semua method non-GET, `HEAD`, varian path (kapital, trailing slash, subpath,
  persen-encode), header ganda/non-UTF8, mode publik;
- tabel/kolom/DB rusak, BLOB, integer di luar safe JS, REAL non-finite atau
  REAL yang format angka serde-nya beda dari `JSON.stringify` JS (mis. 1.0),
  JSON yang mungkin sah di JS tetapi tidak dicerminkan serde;
- cabang labels `provider && model` tanpa baris (JS derive + menulis label),
  capability duplikat/non-string, `details` yang tidak aman;
- jobs: `DATA_DIR` relatif/tidak ternormalisasi/tidak ada, manifest non-UTF8 /
  non-objek / bukan JSON (termasuk JSON rusak), `createdAt` non-string,
  kembar, atau bukan bentuk kanonik `YYYY-MM-DDTHH:MM:SS.sssZ` (termasuk tanpa
  milidetik/offset zona waktu/huruf kecil/karakter non-digit), `code.tsx`
  non-UTF8, serta nilai manifest yang tidak aman untuk `JSON.stringify`.

## Bench Node vs Rust (26 Des 2026)

Sumber: `rust/yur-sidecar/scripts/bench-batch51-results-20261226.json`, perintah:

```bash
node rust/yur-sidecar/scripts/bench-batch51.mjs \
  --node-port 20370 --node-pid 1944072 \
  --sidecar-port 20371 --sidecar-pid 1944076 \
  --token-file /home/boxd/bench51/data/bench51-cookie.txt \
  --rounds 5 \
  --out rust/yur-sidecar/scripts/bench-batch51-results-20261226.json
```

Setup: Node 24.22.3 `.next/standalone/custom-server.js` vs release sidecar
`YUR_API_RUST=1`, fixture `bench-batch51-fixture.mjs` di `/home/boxd/bench51/data`
(576 baris `yurCapabilityLabels`, 60 manifest job di `yur-jobs`, cookie JWT
bersama). 5 round interleaved, warmup 50, total c=1 2000 / c=8 3000 request
per skenario. Body kedua target diverifikasi sha256 identik sebelum ukur
(`parity ok` 10/10 skenario):

- `/api/yur/routing/labels` 125232 B sha256
  `87a2c664145532fb8861e639d78bf1daa4b18380b7851bbbdee2fcd0b6a4880c`
- `/api/yur/routing/labels?provider=provider-03` 5217 B sha256
  `486c24b212761230d02280e9f534f55c1630af65972c91ad544f866379c19512`
- `/api/yur/routing/labels?provider=provider-03&model=model-3` 545 B sha256
  `0120fd6adec467fbb74e83d60e96bbb3cae366b6d1a47a41ebceb24a20046aa3`
- `/api/yur/routing/jobs` 7109 B sha256
  `d95de17cad03eee04fa67b06bb6b3c87584ce14735776cb5a66c14a9ed27eaff`
- `/api/yur/routing/jobs?id=job-000` 4915 B sha256
  `232dc00fa6a8a7c89a48bb7740c6e24952e2c1a2108ed219d837a357d5178363`

Median 5 round:

| Skenario | Target | rps | p50 ms | p95 ms | p99 ms | CPU/req ms | RSS MB |
|---|---|---:|---:|---:|---:|---:|---:|
| labels-all c=1 | Node | 314,57 | 2,920 | 4,566 | 7,409 | 3,400 | 676,8 |
| | Rust | 263,32 | 3,774 | 6,362 | 7,112 | 3,595 | 66,5 |
| labels-all c=8 | Node | 341,78 | 22,493 | 27,363 | 35,008 | 3,197 | 691,6 |
| | Rust | 846,27 | 8,854 | 16,438 | 21,074 | 3,820 | 69,3 |
| labels-provider c=1 | Node | 833,45 | 1,141 | 1,371 | 2,106 | 1,220 | 691,7 |
| | Rust | 2339,94 | 0,406 | 0,595 | 0,684 | 0,335 | 68,2 |
| labels-provider c=8 | Node | 961,79 | 7,986 | 11,549 | 13,190 | 1,167 | 691,9 |
| | Rust | 8189,61 | 0,911 | 1,691 | 2,166 | 0,290 | 68,2 |
| labels-model c=1 | Node | 893,68 | 1,066 | 1,299 | 2,411 | 1,155 | 692,0 |
| | Rust | 3231,11 | 0,293 | 0,409 | 0,477 | 0,220 | 68,2 |
| labels-model c=8 | Node | 1035,70 | 7,227 | 11,506 | 13,816 | 1,123 | 692,2 |
| | Rust | 12821,89 | 0,575 | 1,100 | 1,433 | 0,173 | 68,2 |
| jobs-list c=1 | Node | 629,55 | 1,514 | 1,804 | 3,550 | 1,600 | 692,1 |
| | Rust | 847,09 | 1,056 | 1,968 | 2,284 | 1,060 | 68,2 |
| jobs-list c=8 | Node | 696,11 | 10,869 | 14,878 | 17,096 | 1,560 | 692,5 |
| | Rust | 3193,64 | 2,257 | 4,662 | 6,099 | 0,890 | 67,9 |
| jobs-get c=1 | Node | 908,53 | 1,018 | 1,279 | 2,360 | 1,120 | 691,9 |
| | Rust | 2959,97 | 0,323 | 0,423 | 0,518 | 0,240 | 67,9 |
| jobs-get c=8 | Node | 1086,68 | 6,948 | 11,115 | 13,571 | 1,017 | 692,2 |
| | Rust | 12482,25 | 0,597 | 1,140 | 1,444 | 0,180 | 67,9 |

Rasio Rust/Node (median rps): labels-all c=1 0,84x (Rust sedikit lebih lambat
— respons 125 KB, p95 1,39x), c=8 2,48x; labels-provider c=1 2,81x, c=8
8,51x; labels-model c=1 3,62x, c=8 12,38x; jobs-list c=1 1,35x, c=8 4,59x;
jobs-get c=1 3,26x, c=8 11,49x. CPU/req 0,17–3,82 ms (Rust lebih tinggi dari
Node pada labels-all, lebih rendah di skenario lain); RSS median 66,5–69,3 MB
vs 676,8–692,5 MB. `finalStats`: Node RSS 712308 KB / HWM 712668 KB; Rust RSS
72464 KB / HWM 78648 KB. Respond labels-all 125 KB memang berat di JSON
kedua target; keunggulan Rust paling besar di daftar manifest dan label per
model/filter. Tetap opt-in `YUR_API_RUST` default mati.

## Uji golden diferensial

Blok Batch #51 di `rust/yur-sidecar/scripts/golden-api.mjs` (sebelum
`EXPECTED_GOLDEN_TOTAL = 3396`) memakai child process `jiti` yang mengimpor
route asli `src/app/api/yur/routing/labels/route.js` dan
`src/app/api/yur/routing/jobs/route.js` dengan `DATA_DIR` khusus (`dataDir51`)
berisi tabel `yurCapabilityLabels` (termasuk kolom tambahan `score REAL` di
luar `schema.js` untuk menguji `SELECT *`), tabel `settings`/`kv`/auth seed,
dan direktori `yur-jobs` berisi manifest + `code.tsx`. Setiap respons sidecar
dibandingkan status, body, `Vary`, dan urutan kunci terhadap referensi JS
hidup.

Cakupan:

1. Source assert route labels/jobs, `jobs.js`, `capabilities.js`,
   `yurRepo.js`, dan guard arrays tidak memuat kedua path.
2. Auth: anon 401, cookie sesi 200, CLI token 200, `requireLogin=false` lokal
   anon 200, Origin asing 401, XFF 401, mode publik 404 (dengan dan tanpa
   header), traversal ditolak sidecar 404, header ganda (`cookie`,
   `x-9r-cli-token`) fallback, method non-GET/HEAD dan varian path
   kapital/trailing slash/subpath/persen-encode fallback.
3. Labels: daftar penuh (urutan kunci termasuk kolom tambahan), urutan
   provider/model/capability, parse `details` (objek, kunci integer-like,
   JSON rusak -> `{}`, `false`, `null`, NULL -> `{}`, string), filter
   `provider`/`model`/keduanya, cabang `provider+model` hanya untuk baris yang
   ada, `provider+model` tanpa baris fallback Node, NUL strip + echo nilai
   asli, query duplikat/ter-encode/`+`/persen tak lengkap/UTF-8 terpotong,
   REAL 1.5 aman, REAL 1.0 / details unsafe integer / `1e999` / `1.0` /
   BLOB / level unsafe integer -> fallback lalu pulih, tabel kosong, tabel
   hilang -> fallback lalu pulih, jalur normal tanpa fallback.
4. Jobs: direktori belum ada/kosong -> `[]`, daftar 7 job dengan sort
   `createdAt` desc (`localeCompare`; Rust hanya ISO kanonik `YYYY-MM-DDTHH:MM:SS.sssZ`, non-kanonik fallback), urutan kunci item,
   `audioDurationSec` false/null, `singleModel` falsy -> null,
   limit 50 dari 55 job, `createdAt` kembar / huruf kecil / offset `+` / non-kanonik tanpa milidetik / null,
   manifest array, `jobId` unsafe integer -> fallback lalu pulih.
5. Jobs get: manifest + `manifestPath` absolut + `code.tsx`, urutan kunci dan
   override kunci yang sudah ada, `artifacts.code` null, tanpa artifacts,
   `code.tsx` hilang, id tidak ada 404, `?id=` kosong = daftar, id traversal/
   slash/titik/spasi/NUL/plus, duplikat pertama menang, manifest array /
   float 1.0 / unsafe integer / non-UTF8 / JSON rusak / null, `code.tsx`
   non-UTF8 -> fallback lalu pulih.
6. Hasil: `golden-api: 3396/3396 pass` dengan `EXPECTED_GOLDEN_TOTAL = 3396`.
