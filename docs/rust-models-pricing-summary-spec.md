# Spec batch API Rust #10 — models pricing-summary read-only aman: POST /api/models/pricing-summary (18 Des 2026)

## Konteks + inventaris + pilihan batch
Di atas `5b008283` (models custom/availability,
golden 695/695; 223 route asli belum tersentuh).
Kelompok pricing/models sisa:

- `POST /api/models/pricing-summary`: hitung harga
  per model, baca kv `pricing` segar per model
  (`getPricingForModel` repo -> `getUserPricing()`
  tanpa cache) + tabel konstanta
  `open-sse/providers/pricing.js` + heuristik free.
  Tanpa tulis, tanpa jaringan, tanpa audit/cache
  yang perlu invalidasi. **Batch ini.**
- `GET /api/pricing`: merge user+default lewat
  cache in-memory 5 detik (`pricingRepo.getPricing`)
  dan berpasangan PATCH/DELETE mutasi. Cache Node
  tidak bisa dicerminkan DB (sama alasan GET
  /api/models cache 30 detik); tetap Node utuh.
- `GET/PUT /api/models`, `catalog-sync`, `test`:
  cache katalog / jaringan provider; tetap Node.

Satu route saja: `POST /api/models/pricing-summary`
di sidecar belakang `YUR_API_RUST=1` (di atas
`YUR_SIDECAR=1`, default mati). Ini POST read-only:
**bukan** flag tulis — `YUR_API_RUST_WRITE` tidak
dibutuhkan dan tidak mengubah apa pun, tanpa token
invalidasi, tanpa notify, tanpa tulis DB. Method
lain (GET/PUT/DELETE/HEAD/dst) tetap Node.
Rollback = matikan flag; tanpa migrasi data.

Keamanan data: hanya baris kv scope `pricing`
(key+value) read-only `query_only`, yaitu harga
yang memang dikembalikan route JS ke dashboard
berauth. Tidak ada kolom secret yang di-SELECT,
tidak ada dekripsi. Budget-per-key tidak
disentuh/dihidupkan (ini harga katalog, bukan
kuota kunci), branding tetap, Keybit/xiangchipi/
Kei tetap mati, pale-tide/hermes-orkut tidak
disentuh, tidak menyalin 9router-rs, tanpa
push/CI/aktivasi produksi. Kuota 15+15 tidak
terpenuhi (satu agent, review adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup
di bawah, port satu unit, diff = golden
differential lawan JS hidup termasuk fungsi
`pricing.js` asli yang diimpor golden, gate =
cargo test + clippy `-D warnings` + fmt; traps JS:
`__proto__`/properti warisan Object.prototype,
urutan kunci integer-like + duplikat,
`String(rawId||"")`, `Number(field||0)`, regex
glob `i` tanpa `u` + `.*` tidak menyeberang
newline, `toLowerCase` free-namespace, angka
f64) dan `api-contract-testing` (klasifikasi +
matriks).

Tabel konstanta: `MODEL_PRICING` (134 model),
`PROVIDER_PRICING` (gh 1 + tokenrouter 111),
`PATTERN_PRICING` (53 pola), `FREE_MODEL_NAMESPACES`,
`ZERO_PRICING` di-embed dari codegen
`scripts/gen-pricing-tables.mjs` (pola
gen-provider-catalog batch #4) ke
`src/pricing_tables.json`. Golden meminta SEMUA
kunci model + provider-model lawan fungsi JS asli,
jadi pricing.js berubah tanpa codegen ulang =
golden merah, bukan harga basi diam-diam.

## Perilaku JS yang dicerminkan (record)
Guard dashboardGuard (`/api/models` di
PROTECTED_API_PATHS + deny-by-default, bukan
LOCAL_ONLY), urutan persis: CSRF POST (sec-fetch
cross-site / Origin beda host / Origin invalid ->
403, sebelum auth) -> mode publik `x-yur-public: 1`
-> 404 -> auth (CLI token / sesi penuh TOTP /
`requireLogin=false` lokal murni) -> route.
Query diabaikan. Kapital/trailing-slash/ter-encode
path dan method selain POST = fallback Node.
Respons `Vary: Origin`, tanpa
`Cache-Control: no-store`.

Route (`pricing-summary/route.js`):
`body = await request.json().catch(() => ({}))`;
`providerId` string else `""`; `providerAlias`
string else `providerId`; `models` array
`slice(0,1000)` else `[]`. Per entri
`id = String(rawId || "")`, kosong dilewati.
`resolved = getPricingForModel(providerId,id) ||
(alias !== providerId ? getPricingForModel(alias,id)
: null)` (repo: kv user dulu bila truthy, lalu
konstanta). `free = isZeroPricing(resolved) ||
isFreeModel(id) || isFreeModel(alias+"/"+id) ||
id.endsWith(":free")`;
`isPaid = !!resolved && !free &&
!isZeroPricing(resolved)`. Respons
`{pricing: {id: {pricing: resolved, isFree, isPaid}}}`.
Error tak terduga -> 500
`{error:"Failed to fetch pricing summary"}`.

Konstanta (`pricing.js getPricingForModel`):
1. `PROVIDER_PRICING[provider][model]` truthy;
2. `isFreeModel(model)` (lowercase startsWith
   `cline-free/`) -> ZERO_PRICING;
3. `MODEL_PRICING[base]` lalu `MODEL_PRICING[model]`
   (`base` = sesudah `/` terakhir);
4. pola glob pertama yang cocok ke base atau model
   (`*` = `.*`, case-insensitive, jangkar penuh);
5. selain itu `null`.

`isZeroPricing`: bukan objek -> false; lima field
input/output/cached/reasoning/cache_creation
`Number(pricing[key] || 0) === 0` semua.

Subset Rust (selain itu fallback Node SEBELUM
jawab, body di-replay utuh):

- Header guard/auth (sec-fetch-site/origin/host/
  cookie/x-9r-cli-token) non-UTF8 = fallback (JS
  membaca latin1 dan bisa menolak; Rust tidak
  menebak). Objek kv user di-parse malas sekali per
  provider/alias per request; alias yang tidak
  pernah dikonsultasikan tidak memaksa fallback.

- Body <= 1 MiB (cap sama mutasi; Content-Length
  deklarasi > cap = proxy streaming utuh; chunked
  > cap = 413, satu-satunya deviasi wire, sama
  seperti batch mutasi). Body rusak/kosong =
  `{}` persis JS -> `{pricing:{}}`; body JSON
  `null` = 500 persis JS (akses properti null);
  body bukan objek lain (array/string/angka/bool)
  = `{pricing:{}}` persis JS. Parse gagal yang di
  JS sah (escape surrogate tak berpasangan,
  nesting > 100, angka overflow `1e999`) =
  fallback, bukan ditebak `{}`.
- `providerId`/`providerAlias`/id model ASCII saja
  (non-ASCII = fallback: `toLowerCase`/regex `i`
  Unicode JS tidak dicerminkan). Entri models
  falsy (null/false/0/"") dilewati persis JS;
  string non-kosong diproses; truthy bukan string
  (angka/bool/objek/array, `String()` JS) =
  fallback. Slice 1000 pertama persis JS (entri
  ke-1001+ tidak pernah dilihat, termasuk yang
  aneh).
- Nama warisan Object.prototype (`__proto__`,
  `constructor`, `toString`, `valueOf`,
  `hasOwnProperty`, dst) sebagai provider/alias/id
  = fallback: lookup JS `userPricing[provider]`,
  `MODEL_PRICING[model]`, assignment
  `pricing["__proto__"]` semuanya bocor ke
  prototype. Baris kv `pricing` berkunci
  `__proto__` = fallback (mengubah prototype
  objek getAll).
- Kv `pricing`: baris provider/alias yang diminta
  absen / value rusak (parseJson -> null) =
  konstanta persis JS. Value ter-parse bukan objek
  (string/array/angka/bool) = fallback (indexing
  `length`/indeks JS). Objek: lookup model own-key
  saja; nilai falsy = lanjut konstanta persis JS;
  nilai truthy bukan objek = fallback; objek
  harga keluar verbatim urutan `JSON.stringify`
  (`api::js_ordered`), angka aman JS (integer
  <= 2^53-1, float finite bukan -0), nesting
  <= 100. Lima field harga: absen/null/false/""/0
  = 0 persis `||`; angka = dirinya; truthy bukan
  angka (string "0", true, array, objek —
  `Number()` JS) = fallback. Field ekstra apa pun
  keluar verbatim.
- Urutan `pricing`: kunci integer-like menaik
  duluan, sisanya urutan sisip pertama; id duplikat
  menimpa nilai, posisi pertama tetap (persis
  assignment objek + JSON.stringify JS).
- Glob pola: `*` cocok urutan apa pun kecuali
  newline/CR (regex `.*` JS), literal ASCII
  case-insensitive, jangkar penuh, urutan pola
  persis tabel, base dicoba sebelum model penuh
  per pola (satu pola yang cocok salah satu menang
  atas pola berikutnya).

## Klasifikasi kontrak (api-contract-testing)
Provider: satu route POST read-only di belakang
dashboardGuard, konsumen halaman provider dashboard
(filter harga Available Models, membaca
`data.pricing[id].isFree/isPaid/pricing`).
Klasifikasi: **bukan perubahan wire**. Subset Rust
di belakang flag yang sama; bentuk di luar subset
tetap dijawab Node persis sebelumnya (termasuk 500
route bila DB rusak — Rust fallback, tidak meniru
500 kecuali body `null` yang pasti). Tidak ada
field baru/hilang, status/header sama, urutan
kunci sama. Rollback = matikan `YUR_API_RUST`
(atau `YUR_SIDECAR`), tanpa migrasi data.

Matriks tes (golden differential lawan JS hidup +
unit Rust):

| Kasus | Harapan |
|---|---|
| kosong/models absen/bukan array/body rusak/kosong/bukan objek | `{pricing:{}}` persis JS |
| body `null` | 500 persis JS |
| semua 134 MODEL_PRICING + 112 provider-model | persis fungsi pricing.js asli |
| pola glob (codex/claude/gemini/gpt/qwen/kimi/deepseek/glm/minimax/grok, kapital, newline) | pola pertama persis JS, newline tidak cocok `.*` |
| free: cline-free kapital, alias cline-free, :free, zero user, {} user | isFree/isPaid persis JS |
| user kv menimpa konstanta, alias fallback, providerId menang atas alias, nilai user falsy lanjut konstanta | persis repo JS |
| user value rusak/absen | konstanta persis JS |
| duplikat id, id integer-like `2`/`10`, slice 1000 | urutan+timpa persis JS |
| entri falsy dilewati; entri angka/bool/objek/array, id/provider non-ASCII, nama warisan, __proto__ kv | fallback Node |
| user value bukan objek, harga truthy bukan objek, field string/true/array, integer raksasa, -0.0, overflow, surrogate body/kv, BLOB kv | fallback Node |
| CSRF cross-site/origin asing/origin invalid (juga anon + mode publik) | 403 duluan persis guard |
| anon 401, CLI token, requireLogin=false lokal/asing, mode publik 404 | guard sama batch berauth |
| flag mati, GET/PUT/DELETE/HEAD, kapital, slash, ter-encode, query, flag tulis nyala/mati | fallback Node / query diabaikan / hasil sama, DB utuh, nol notify |
| tabel kv hilang | fallback Node (500 JS tetap milik Node) |

## Rencana implementasi
1. `scripts/gen-pricing-tables.mjs` -> 
   `src/pricing_tables.json` (data saja, logika di
   Rust).
2. `rust/yur-sidecar/src/pricing.rs`:
   `summary_response(body_bytes, kv_rows) ->
   Option<(u16, Value)>` murni (None = fallback),
   reuse `api::js_ordered` + `models_mut::array_index`
   bila cocok. Tanpa yur-db baru (`kv_scope_rows`
   yang sudah ada).
3. `main.rs`: path ke router + API_BATCH_PATHS,
   handler POST read-only (CSRF -> publik -> cap
   body -> auth -> hitung; fallback replay body,
   reuse `finish_mutation` tanpa notify). Tanpa
   launcher baru (DATA_DIR sudah diteruskan flag
   yang sama).
4. Golden: impor fungsi pricing.js asli + referensi
   route/repo ditulis ulang dari source, seed kv
   pricing, matriks di atas, hitung fallback
   persis, nol notify, DB utuh.
5. Gate: cargo test yur-sidecar (+ yur-db tak
   berubah), fmt, clippy `-D warnings`, golden
   penuh. Review adversarial sesudah hijau, fix,
   commit lokal. Update plan + graphify lesson.

Sisa sesudah batch ini (jujur): 222 route asli
belum tersentuh (223-1), termasuk GET/PATCH/DELETE
/api/pricing, models catalog-sync/test + GET/PUT
/api/models, usage lain 9 route, key-templates,
PUT/DELETE keys/providers/nodes/pools, OAuth/auth
mutasi, cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB,
single binary final, tes HP, aktivasi produksi,
push/CI.
