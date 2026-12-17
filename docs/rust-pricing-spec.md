# Spec batch API Rust #16 — pricing GET/PATCH/DELETE aman (18 Des 2026)

## Konteks + pilihan batch

Di atas `7f40c646` (key-templates batch #15, golden
1000/1000; 206 route-method asli sisa). Batch ini mengambil
seluruh keluarga pricing (3 route-method):
`GET /api/pricing`, `PATCH /api/pricing`,
`DELETE /api/pricing`, di sidecar belakang flag yang sudah
ada: GET hanya `YUR_API_RUST=1`, mutasi `YUR_API_RUST=1` +
`YUR_API_RUST_WRITE=1` + token invalidasi per-proses +
upstream loopback (di atas `YUR_SIDECAR=1`, default mati).
Flag API mati = proxy Node persis lama; flag tulis mati =
GET tetap Rust, mutasi Node; token absen/upstream bukan
loopback = mutasi Node sebelum tulis. Branding tetap,
budget-per-key tetap mati (pricing adalah tabel harga
per-model untuk usage/savings, bukan kuota/budget per key;
tidak ada enforcement/penghitungan kuota yang dibaca atau
ditulis), Keybit/xiangchipi/Kei tetap mati,
pale-tide/hermes-orkut tidak disentuh, tidak menyalin
9router-rs, tanpa push/CI/aktivasi produksi. Kuota 15+15
tidak terpenuhi (satu agent, review adversarial sendiri,
dinyatakan jujur).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit = keluarga pricing, perilaku
termasuk bug dipertahankan — bentuk di luar subset
fallback Node yang menjalankan JS apa adanya, diff =
golden differential lawan referensi JS hidup, gate =
cargo test + clippy `-D warnings` + fmt; whole-app:
front door sidecar + fallback rate turun 3 route) dan
`api-contract-testing` (klasifikasi + matriks di bawah;
konsumen = PricingModal + halaman settings/pricing
dashboard berauth, kontrak = route.js + pricingRepo.js +
pricing.js hidup, bukan skema dokumentasi; mock notify
golden hanya membuktikan payload kanal, bukan perilaku
Node asli — itu dibuktikan unit test kanal JS).

Sengaja tetap Node: method selain GET/PATCH/DELETE
(POST/PUT/HEAD/OPTIONS Node), subpath di bawah
`/api/pricing/` (termasuk `defaults` — `GET_DEFAULTS` di
route.js bukan handler Next, tidak ada
`pricing/defaults/route.js`, jadi Node yang menjawab
404-nya), kapital/trailing-slash/path ter-encode, dan
semua bentuk di luar subset aman di bawah (fallback
sebelum jawab/tulis; body mutasi di-replay utuh ke Node).

## Cache Node + kanal invalidasi baru (inti batch ini)

`pricingRepo.getPricing()` punya cache in-memory 5 detik
(`CACHE_TTL_MS = 5000`) yang hanya di-invalidate oleh
mutasi JS sendiri (`updatePricing`/`resetPricing`/
`resetAllPricing` -> `invalidate()`). Konsumen cache:
route GET/DELETE pricing, `ladder.js`, `savings.js`.
Batch #10 meninggalkan GET pricing di Node karena cache
ini. Batch ini menutupnya dengan dua keputusan:

1. **GET Rust selalu segar dari DB** (tidak meniru cache
   5 detik, tidak mengisi cache Node). Deviasi terarah
   aman yang dinyatakan eksplisit: jawaban Rust bisa
   lebih segar daripada cache Node yang basi maks 5
   detik (mis. DB diubah jalur lain sesudah Node
   meng-cache), tidak pernah lebih basi dari data
   ter-commit, dan tidak menulis apa pun. Meniru cache
   di sidecar justru lebih buruk: PATCH bentuk fallback
   yang ditulis Node (cache Node di-invalidate JS) akan
   terlihat basi di cache sidecar. Konsumen dashboard
   (PricingModal/halaman pricing) toleran terhadap data
   lebih segar; konsumen Node yang membaca sesudah GET
   Rust tetap membaca DB segar saat cache Node kosong.
2. **PATCH/DELETE Rust wajib notify invalidasi** sesudah
   COMMIT, sebelum respons, lewat kanal baru
   `POST /api/yur/internal/pricing-invalidate` (pola
   kanal combos/settings/node/key/connection: token
   per-proses `YUR_INTERNAL_INVALIDATE_TOKEN` yang sama,
   payload v1 ketat `{v,eventId,type:"pricing.updated"}`
   kunci persis, dedupe eventId ring 1000, guard
   dashboardGuard pengecualian sempit sesudah CSRF +
   mode publik, endpoint tidak bisa dicapai klien lewat
   proxy sidecar). Route internal mengimpor
   `invalidatePricingCache` dari
   `@/lib/db/repos/pricingRepo.js` — file yang sama yang
   di-re-export `localDb.js` untuk route pricing dan
   diimpor langsung ladder/savings, jadi instance cache
   yang dibersihkan adalah cache yang sama. Tanpa audit:
   route+repo JS memang tanpa audit untuk pricing.
   Notify juga untuk mutasi tanpa tulis efektif
   (PATCH `{}`, DELETE reset yang sudah kosong) karena
   JS selalu `invalidate()`. Respons 400/500 deterministik
   tanpa notify (JS tidak sampai invalidate). Notify
   gagal = log + respons sukses tetap (mutasi sudah
   commit; pola kanal existing), cache Node basi maks
   sisa TTL 5 detik — jendela yang sama yang memang
   diizinkan cache JS.

Tanpa token/upstream loopback mutasi fallback Node
sebelum tulis: Rust tidak pernah menulis pricing tanpa
bisa membersihkan cache Node.

## Perilaku JS yang dicerminkan (record)

Guard bersama (dashboardGuard; `/api/pricing` ada di
PROTECTED_API_PATHS dan deny-by-default `/api/*`): CSRF
mutasi dulu (`sec-fetch-site: cross-site` / Origin beda
host / Origin invalid -> 403) -> mode publik
`x-yur-public: 1` (YUR_PUBLIC_MODE=1) -> 404
`{error:"Not found"}` -> auth (CLI token / sesi penuh
TOTP / `requireLogin=false` lokal murni) -> 401
`{error:"Unauthorized"}` -> route. Auth mendahului
validasi body/query. Query GET/PATCH diabaikan; query
DELETE dibaca (di bawah). Respons `Vary: Origin`, tanpa
`Cache-Control: no-store` (route JS tidak menyetelnya).
Error DB JS = 500 `Failed to fetch|update|reset pricing`;
Rust tidak membuat 500 baru selain cermin deterministik
di bawah — DB/skema/bentuk tidak pasti = fallback Node
yang mereproduksi JS persis. Header guard/auth ganda atau
nilai header non-UTF8 = fallback. Body mutasi cap 1 MiB
pola batch mutasi sebelumnya (Content-Length lebih =
proxy streaming utuh; chunked lebih = 413 satu-satunya
deviasi wire yang sudah ada).

Data: kv scope `pricing`, key = provider, value = JSON
objek `{model: {input,output,cached,reasoning,
cache_creation}}`. `getAll` JS: `SELECT key, value FROM
kv WHERE scope = ?` tanpa ORDER BY — urutan baris
mengikuti query plan SQLite (indeks `idx_kv_scope` =
urutan sisip, tanpa indeks = urutan key autoindex PK).
Rust memakai SQL identik untuk baca GET dan baca-ulang
sesudah tulis di dalam transaksi, jadi urutan provider
di respons mengikuti plan yang sama, bukan tebakan.
`parseJson(value)` fallback `null`; value bukan string
(Buffer/angka/null kolom) dikembalikan apa adanya.

### GET /api/pricing (merged defaults + user)

`getPricing()`: mulai dari `PROVIDER_PRICING` pricing.js
(saat ini `gh` + `tokenrouter`, tabel ter-embed codegen
batch #10 — golden meminta semua kunci lawan
`PROVIDER_PRICING` JS hidup, lupa codegen = merah),
provider default urutan konstanta, model default urutan
konstanta. User provider yang sama: model yang sudah ada
di-merge field `{...default, ...user}` (posisi model +
field default tetap, field user baru menempel di
belakang), model baru menempel urutan entri user. User
provider lain menempel sesudah default urutan baris
`getAll`. Kunci integer-like naik duluan persis
`JSON.stringify` di tiap level (`js_ordered`).

Subset Rust (selain itu fallback): key provider bukan
`__proto__`/warisan `Object.prototype`
(`constructor`/`toString`/dst — di JS provider warisan
hilang dari respons dan `__proto__` mempolusi
`Object.prototype` proses Node; bug itu tidak
dikodifikasi, Node yang menjalankannya apa adanya),
value user ter-parse objek polos atau falsy
(`0`/`false`/`""` -> provider default tetap default,
provider user-saja jadi `{}` persis spread JS; null/rusak
di provider user-saja juga `{}`, tapi null/rusak di
provider default membuat `Object.entries(null)` JS throw
-> 500 route, jadi fallback Node, tidak dikodifikasi),
model bukan `__proto__`/warisan, harga model objek polos
atau `null` (null + default = salinan default, null
tanpa default = `null` persis JS), angka aman JS
(integer <= 2^53-1, float finite bukan -0), tanpa
surrogate/overflow/deep (>100), key/value kolom TEXT,
tanpa key duplikat (skema adversarial tanpa PK).

### PATCH /api/pricing (respons user-pricing saja)

Urutan JS: parse body (rusak -> 500
`Failed to update pricing`, bukan 400) -> body
null/bukan objek -> 400 `Invalid pricing data format`
-> validasi entri urutan `Object.entries` (integer-like
duluan): models null/bukan objek -> 400
`Invalid pricing for provider: <p>`; harga model
null/bukan objek -> 400 `Invalid pricing for model:
<p>/<m>`; field di luar lima -> 400 `Invalid pricing
field: <k> for <p>/<m>`; nilai bukan angka/NaN/negatif
-> 400 `Invalid pricing value for <k> in <p>/<m>: must
be non-negative number` -> `updatePricing` transaksi:
per provider `merged = {...current, ...modelBaru}`
(model diganti utuh, bukan merge field; current =
`parseJson(row, {}) || {}`), upsert
`ON CONFLICT(scope,key)`, invalidate cache, respons
`getUserPricing()` (hanya user, bukan merged — beda
GET/DELETE, dipertahankan persis).

Subset Rust: body objek polos (array fallback — entri
indeks JS tidak dicerminkan), provider/model bukan
`__proto__`/warisan, models + harga objek polos (array
fallback; null/skalar = 400 persis di atas), field
subset lima, nilai angka finite >= 0, < 1e21, dan di luar [1e-6, 1e-5) (format eksponen serde vs desimal JS untuk teks tersimpan)
(`1e999`/Infinity lolos validasi JS lalu tersimpan
`null` — fallback, bukan dikodifikasi; -0 dinormalisasi
0 persis `JSON.stringify`; float integer dinormalisasi
integer supaya teks tersimpan kanonis), current provider
yang di-patch objek polos/falsy (array/string current
spread indeks JS = fallback), semua baris pricing lain
tercerminkan untuk respons (value JSON apa pun yang
aman; key `__proto__`/warisan/duplikat/non-TEXT =
fallback). PATCH `{}` = tanpa tulis, tetap notify +
respons user persis JS. Konsumen nyata PricingModal
mengirim seluruh merged pricing (gh+tokenrouter semua
model) — payload itu wajib lolos subset (golden
memverifikasi persis bentuknya dari `PROVIDER_PRICING`
hidup).

### DELETE /api/pricing (respons merged)

Query `provider`/`model` nilai pertama menang,
`URLSearchParams` (`+` = spasi, percent-decode, persen
invalid literal). Cabang JS persis: provider+model
non-kosong -> hapus model itu dari baris provider
(baris jadi kosong -> baris dihapus; baris absen =
no-op); provider saja (model absen/kosong) -> hapus
baris provider; selain itu — termasuk **model saja
tanpa provider** — reset SEMUA pricing (perilaku JS
dipertahankan, bukan diperbaiki). Sesudahnya invalidate
+ respons `getPricing()` merged segar. Body diabaikan
persis JS (cap body pola mutasi tetap berlaku).
Provider/model `__proto__`/warisan/berkontrol/U+FFFD
hasil decode = fallback. Current baris target untuk
hapus-model harus objek polos/falsy (string/array
current: `delete` primitif JS bisa throw — fallback).
Semua baris lain harus tercerminkan untuk respons
merged, selain itu rollback + fallback sebelum tulis
efektif (keputusan respons dihitung dari baca-ulang
dalam transaksi; tidak tercerminkan = rollback).

## Klasifikasi kontrak (api-contract-testing)

- Provider: sidecar Rust di belakang flag; consumer:
  PricingModal + halaman settings/pricing (fetch GET,
  PATCH seluruh merged, DELETE tanpa query) + konsumen
  cache Node (ladder/savings lewat `getPricing`).
- Bukan perubahan skema/wire: status, envelope (objek
  pricing langsung, bukan `{pricing}`), pesan error,
  urutan kunci, dan isi DB sesudah mutasi dicerminkan
  persis untuk subset; di luar subset Node menjawab.
  Satu-satunya deviasi perilaku: GET lebih segar dari
  cache 5 detik (di atas) + notify gagal basi maks 5
  detik. Tidak ada field baru/hilang, tidak ada versi
  baru.
- Matriks golden: GET merged default+override+provider
  user-saja+null/falsy+integer-key; PATCH sukses
  multi-provider (ganti model utuh, provider baru,
  bentuk PricingModal penuh), `{}` notify, 400 tiap
  cabang validasi + urutan entri, body rusak 500,
  null/skalar 400; DELETE model/provider/semua/model-
  saja-reset-semua, query duplikat/plus/persen/kosong;
  guard anon/CSRF/publik/CLI/requireLogin=false; notify
  tepat satu per mutasi sukses + payload persis + token,
  nol notify untuk 400/500/GET/fallback; fallback
  method/subpath/kapital/trailing/header/bentuk
  aneh (`__proto__`, warisan, array, Infinity, surrogate,
  overflow, deep, huge, BLOB, duplikat, tabel hilang,
  trigger); flag tulis mati/token absen/API mati;
  konkurensi PATCH berlawanan; DB utuh sesudah fallback.
  Referensi JS hidup: `PROVIDER_PRICING` diimpor dari
  pricing.js asli, merge/validasi/reset ditulis ulang
  dari route+repo di golden, konstanta source dicek.
- Unit JS kanal: token, payload ketat (kunci ekstra/
  hilang, type asing, eventId), dedupe, ukuran, JSON
  rusak — pola test kanal existing.
- Unit Rust: merge GET, validasi PATCH + normalisasi
  angka, cabang DELETE, writer (upsert multi, hapus
  scope, rollback respons tak tercerminkan, bukan
  WAL/kolom ekstra/trigger).

## Writer

`pricing_writer.rs` pola writer existing: DB READ_WRITE
tanpa CREATE, `journal_mode` wajib `wal` (hanya dibaca),
kolom `kv` persis scope/key/value, nol trigger di `kv`,
indeks UNIQUE `(scope,key)` terverifikasi (tanpa itu
upsert `ON CONFLICT` JS tidak tercerminkan), satu
transaksi `BEGIN IMMEDIATE`: baca semua baris pricing
(SQL identik `getAll`), keputusan pemanggil, terapkan
tulis (upsert per provider / delete baris / delete
scope), baca-ulang baris, hitung respons dari keadaan
sesudah tulis — tidak tercerminkan = rollback +
fallback. Commit ambigu = 500 `Failed to update|reset
pricing` tanpa fallback/notify (PATCH/DELETE idempoten
untuk retry permintaan sama). Respons dihitung dalam
transaksi (JS membaca ulang sesudah commit; beda hanya
di bawah tulis konkuren di celah itu — snapshot Rust
atomik, arah aman).

## Sisa sesudah batch ini

203 route-method asli belum tersentuh. Belum: PUT
providers priority/name/apiKey/PSD/proxy + PUT keys
access/grup/templat/aturan/kuota/reset, models
catalog-sync/test + GET/PUT /api/models, usage lain 9
route, OAuth/auth mutasi, cli-tools/tunnel/headroom/
pxpipe, executor/translator penuh, switch penulis DB,
single binary final, tes HP, aktivasi produksi
(pale-tide/hermes-orkut tidak disentuh), push/CI.
