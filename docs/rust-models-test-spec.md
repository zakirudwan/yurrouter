# Spec batch API Rust #20 — models test read-only aman: GET /api/models/test (18 Des 2026)

## Konteks + inventaris + pilihan batch
Di atas `a7077fc3` (usage chart, golden 1208/1208; 202
route-method asli sisa). Kandidat batch ini:
`models/catalog-sync`, `models/test`, atau
`usage/request-details`. Hasil bedah source:

- `GET /api/models/catalog-sync` TIDAK aman: respons
  mencampur file katalog dengan state in-memory Node
  (`running/lastSync/lastError/lastResult/etag/
  fileVersion` di `src/lib/modelCatalog/sync.js`).
  Rust yang menjawab dari file saja akan berbohong
  soal state sync. `POST` lebih tidak aman: fetch
  jaringan ke models.dev, tulis dua file katalog,
  `invalidateWildcardCache()`. Keduanya tetap Node
  utuh, tidak didaftarkan ke sidecar.
- `POST /api/models/test` TIDAK aman: ping model
  lewat completions/embeddings internal (jaringan +
  kredensial koneksi, pin `connectionId`), lalu
  menulis record hasil ke kv. Tetap Node utuh,
  termasuk flag tulis nyala (fallback proxy, body
  utuh diteruskan).
- `GET /api/models/test?providerAlias=ag` AMAN:
  `getModelTestResults` murni baca kv scope
  `modelTestResults` (`makeKv.getAll`, SQL
  `SELECT key, value FROM kv WHERE scope = ?` tanpa
  ORDER BY), filter prefix `alias + "/"` di memori.
  Tanpa jaringan, tanpa state in-memory, tanpa
  cache/audit/invalidasi JS (konsumen membaca DB
  segar), tanpa secret (record status ping saja:
  ok/inconclusive/status/latencyMs/error/testedAt).
  Satu route-method ini yang di-port, di belakang
  `YUR_API_RUST=1` (di atas `YUR_SIDECAR=1`, default
  mati). Bukan flag tulis: nol notify, golden
  membuktikan termasuk flag tulis nyala.
- `usage/request-details` ditunda batch berikut:
  payload percakapan teredaksi + parseInt/Date
  longgar butuh subset+golden tersendiri, tidak
  dicampur ke batch kv kecil ini.

Budget-per-key tidak disentuh/dihidupkan, branding
tetap, Keybit/xiangchipi/Kei tetap mati,
pale-tide/hermes-orkut tidak disentuh, tidak menyalin
9router-rs, tanpa push/CI/aktivasi produksi.
Kuota 15+15 tidak terpenuhi (satu agent, review
adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential
lawan JS hidup — referensi `getModelTestResults`
direplikasi dengan `node:sqlite` + `Object.entries/
fromEntries` hidup dan konstanta diekstrak dari
source route/repo supaya drift source memerahkan
golden, gate = cargo test + clippy `-D warnings` +
fmt; traps JS: `||` truthiness alias kosong,
`parseJson` invalid -> null, `__proto__` assignment
mengubah prototipe, urutan kunci integer-like,
`startsWith` prefix, query URLSearchParams nilai
pertama) dan `api-contract-testing` (klasifikasi +
matriks di bawah).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard, `/api/models` di
PROTECTED_API_PATHS + deny-by-default): mode publik
`x-yur-public: 1` -> 404 -> auth (CLI token / sesi
penuh TOTP / `requireLogin=false` lokal murni) ->
route. GET tanpa CSRF. Kapital/trailing-slash/
ter-encode path, subpath `/api/models/test/...`, dan
method selain GET (termasuk POST ping) = fallback
Node. Header ganda/non-UTF8 (cookie/cli-token/
x-yur-public/host/origin) = fallback Node sebelum
mode publik (seperti batch #15/#16/#19; Node
menggabung header ganda sehingga `x-yur-public`
ganda bukan `"1"`). Respons `Vary: Origin`, tanpa
`Cache-Control: no-store` (route JS tidak
menyetelnya; `cache:"no-store"` konsumen adalah
header request).

Route: `providerAlias =
searchParams.get("providerAlias")`, lalu
`getModelTestResults(providerAlias || null)`:
alias absen/kosong = semua record; alias terisi =
hanya kunci yang diawali `alias + "/"` (persis,
peka huruf, alias boleh mengandung `/` hasil
`%2F`). Query URLSearchParams persis: nilai pertama
menang, percent-decode, `+` = spasi, parameter lain
diabaikan. Respons `{results: {...}}`.

`getAll`: baris urutan query plan yang sama (SQL
identik tanpa ORDER BY, seperti batch #16 pricing),
`out[key] = parseJson(value)` — value teks JSON
valid = nilai itu, teks invalid/kosong = `null`,
value `null` SQL = `null`, value non-teks (BLOB/
angka) = nilai mentah driver. Urutan kunci objek
JS: integer-like menaik dulu, sisanya urutan sisip
(query); filter `Object.fromEntries` mempertahankan
aturan yang sama. Error DB (tabel kv hilang dsb)
tidak ditangkap route -> 500 Next; Rust fallback
Node, tidak meniru 500.

Subset Rust (selain itu fallback Node SEBELUM jawab):
- Baris scope <= 20.000 (cap iterasi malas di
  yur-db; lebih = fallback, Node yang menanggung
  `getAll` raksasa). Kunci <= 4000 satuan UTF-16,
  alias query <= 4000 satuan UTF-16, value teks
  <= 65.536 byte (record kanonis penulis JS jauh di
  bawah itu: error dipotong 500 char).
- Kunci dan value keduanya TEXT (BLOB/NULL/angka
  di kolom = fallback; SQL identik JS, tipe dibaca
  mentah). Kunci duplikat (PK kanonis melarang;
  skema berubah) = fallback. Kunci `__proto__` =
  fallback (assignment JS mengubah prototipe,
  entri hilang dari respons — bug JS tidak
  dikodifikasi, Node yang menjawab).
- Value: JSON valid dengan angka aman JS
  (integer |x| <= 2^53-1, float finite, bukan -0),
  nesting <= 100, tanpa escape surrogate (termasuk
  pasangan valid — penulis kanonis `JSON.stringify`
  tidak pernah mengeluarkannya), tanpa literal
  overflow (`1e999`/digit raksasa = Infinity di
  `JSON.parse`, ditolak serde) -> nilai itu,
  urutan kunci objek bersarang persis JS
  (integer-like dulu, duplikat kunci JSON terakhir
  menang di posisi pertama, persis serde
  preserve_order + js_ordered batch #9). Value
  bukan objek (string/angka/bool/array/null)
  dicerminkan apa adanya persis JS. Teks yang
  gagal parse di kedua sisi (bukan karena
  overflow/deep/surrogate di atas) -> `null`
  persis `parseJson`.
- Filter prefix diterapkan ke SEMUA baris dulu
  sebelum validasi value? Tidak: JS `getAll`
  mem-parse semua baris, tapi parse tidak pernah
  melempar (`parseJson` menangkap), jadi baris di
  luar prefix yang bentuknya aneh tidak mengubah
  respons filter. Rust meniru hasil akhirnya:
  validasi subset hanya untuk baris yang LOLOS
  filter (atau semua baris bila tanpa alias);
  baris luar prefix diabaikan utuh kecuali kunci
  `__proto__`/duplikat/cap dan tipe non-TEXT —
  semuanya mengubah objek `all` JS sebelum filter
  (prototipe/urutan/beban/kunci hasil koersi
  driver), jadi tetap fallback walau di luar prefix.

## Klasifikasi kontrak (api-contract-testing)
Provider: satu route di belakang dashboardGuard,
konsumen dashboard provider detail
(`providers/[id]/page.js` fetch
`?providerAlias=...`, membaca `results[model]`).
Klasifikasi: **bukan perubahan wire**. Subset Rust
di belakang flag yang sama; bentuk di luar subset
tetap dijawab Node persis sebelumnya (termasuk POST
ping, catalog-sync, dan 500 route). Tidak ada field
baru/hilang, status/header sama, urutan kunci sama,
nilai JSON sama (byte angka float bisa beda format
dari `JSON.stringify`, nilai parse sama — sama
seperti batch sebelumnya). Rollback = matikan
`YUR_API_RUST` (atau `YUR_SIDECAR`), tanpa migrasi
karena tidak ada tulis.

Matriks tes (golden differential lawan JS hidup +
unit Rust):

| Kasus | Harapan |
|---|---|
| tanpa alias / alias kosong / alias cocok / alias tanpa hasil / alias prefix mirip (`ag` vs `agx/`) | results persis referensi JS hidup |
| alias duplikat-pertama/encoded `%2F`/`+` spasi/parameter lain/CLI token | filter persis URLSearchParams |
| record kanonis ok/gagal/inconclusive, value null/invalid/string/angka/array, kunci integer-like, urutan sisip | cermin persis termasuk urutan kunci |
| baris luar prefix bentuk aneh + filter cocok | tetap Rust, hasil filter persis |
| `__proto__`/duplikat kunci/BLOB/NULL value/1e999/surrogate/deep/integer raksasa/-0 di dalam filter | fallback |
| anon, publik, requireLogin=false lokal vs Origin asing | 401/404/200 guard sama batch berauth |
| flag mati, flag tulis nyala, POST ping, HEAD, kapital, slash, ter-encode, subpath, header ganda | fallback / Rust read-only nol notify |
| tabel kv hilang | fallback (500 JS milik Node) |

## Rencana implementasi
1. `rust/yur-db`: `kv_scope_rows_js_order_capped`
   (SQL identik `getAll`, iterasi malas, cap baris,
   tipe non-TEXT = None; varian lama pricing
   delegasi cap tak terbatas).
2. `rust/yur-sidecar/src/models_read.rs`:
   `TEST_RESULTS_SCOPE` + `test_results_response`
   murni (Option = fallback) subset di atas.
3. `main.rs`: route + API_BATCH_PATHS +
   API_BATCH2_PATHS + subpath fallback, handler di
   `api_batch2`, header ganda fallback untuk path
   ini.
4. Golden: seed kv modelTestResults, referensi
   `getModelTestResults` JS hidup, konstanta source,
   matriks di atas, hitung fallback persis, nol
   notify.
5. Gate: cargo test yur-db + yur-sidecar, fmt,
   clippy `-D warnings`, golden penuh. Review
   adversarial sesudah hijau, fix, commit lokal.
   Update plan + graphify lesson.

Sisa sesudah batch ini (jujur): 201 route-method
asli belum tersentuh (202-1), termasuk
catalog-sync GET/POST + models/test POST (state
in-memory/jaringan/tulis), usage lain 8 route
(stats/history/stream in-memory, export/
request-details payload, [connectionId] jaringan+
refresh menulis), GET/PUT /api/models, PUT
providers/keys sisa, OAuth/auth mutasi,
cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB,
single binary final, tes HP, aktivasi produksi,
push/CI.
