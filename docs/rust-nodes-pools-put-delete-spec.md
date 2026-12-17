# Spec batch API Rust #13 — PUT/DELETE provider-nodes + proxy-pools aman (18 Des 2026)

## Konteks + pilihan batch
Di atas `7fd0e23a` (providers PUT/DELETE, golden 879/879;
218 route asli sisa). Batch ini mengambil empat route
mutasi tersisa dari resource yang GET + POST-nya sudah di
Rust (batch API #2 + mutasi #4): `PUT/DELETE
/api/provider-nodes/:id` dan `PUT/DELETE
/api/proxy-pools/:id`, subset paling aman di belakang flag
yang sama `YUR_API_RUST_WRITE=1` di atas `YUR_API_RUST=1`
di atas `YUR_SIDECAR=1`, default mati. Tanpa token
invalidasi sah / upstream bukan loopback http = fallback
Node sebelum tulis (gerbang seragam, termasuk pool yang
tidak notify). Branding tetap, budget-per-key tetap mati,
Keybit/xiangchipi/Kei tetap mati, pale-tide tidak
disentuh, tidak menyalin 9router-rs. Kuota 15+15 tidak
terpenuhi (satu agent, review adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential, gate =
cargo test + clippy `-D warnings` + fmt; unit sidecar
sudah ada, bukan bridge baru; perilaku bug JS tidak
diperbaiki diam-diam — bentuk berbahaya fallback Node
yang menjalankan JS apa adanya) dan
`api-contract-testing` (klasifikasi + matriks di bawah).

Payload dashboard nyata terverifikasi subset:
EditCompatibleNodeModal PUT `{name,prefix,baseUrl,
apiType?}`, AddCustomEmbeddingModal PUT
`{name,prefix,baseUrl}`, form pool PUT
`{name,proxyUrl,noProxy,isActive,strictProxy}`, toggle/
bulk pool PUT `{isActive}`, DELETE keduanya tanpa body.

Sengaja tetap Node: GET `/api/proxy-pools/:id`, subroute
statis `provider-nodes/validate` +
`proxy-pools/{cloudflare,deno,netlify,vercel}-deploy` +
`proxy-pools/:id/test`, method lain, dan semua bentuk di
luar subset aman di bawah (fallback sebelum tulis, body
di-replay utuh).

## Perilaku JS yang dicerminkan (record)

Guard bersama (dashboardGuard): CSRF (sec-fetch-site
cross-site / Origin beda host / Origin rusak -> 403) ->
mode publik `x-yur-public: 1` -> 404 -> auth (CLI token /
sesi penuh TOTP / requireLogin=false lokal murni) ->
route. Header guard/auth non-UTF8 = fallback (batch
#11/#12). Body cap 1 MiB, chunked > cap = 413 (deviasi
wire yang sama), Content-Length > cap = proxy streaming.
Id segmen: kosong/slash/backslash/U+FFFD = proxy Node
(traversal), id ter-encode `%2F` diteruskan Node.

### PUT /api/provider-nodes/:id (route + nodesRepo)
Urutan route: parse JSON (rusak -> 500 `Failed to update
provider node`, SEBELUM cek node) -> destrukturisasi
`{name,prefix,apiType,baseUrl}` (body null -> throw 500)
-> node tidak ada -> 404 `Provider node not found` ->
`name` trim kosong -> 400 `Name is required` -> `prefix`
-> 400 `Prefix is required` -> node openai-compatible +
apiType bukan `chat`/`responses` -> 400 `Invalid OpenAI
compatible API type` -> `baseUrl` trim kosong -> 400
`Base URL is required` -> `assertHttpUrl` gagal -> 400
`Only http/https URLs allowed` -> bukan lokal +
`assertPublicUrlResolved` gagal -> 400 `URL not allowed`
-> sanitasi anthropic (strip satu `/` ekor lalu suffix
`/messages`) / embedding (`/embeddings`) ->
`updateProviderNode`: merge `{...rowToNode, name, prefix,
baseUrl, apiType? (openai saja), updatedAt}` upsert,
audit `provider_node.updated` detail `{id, fields:
["name","prefix","baseUrl",("apiType")]}` -> SEMUA
koneksi `provider = id` di-update
`providerSpecificData{...lama, prefix, apiType|undefined,
baseUrl, nodeName}` lewat `updateProviderConnection`
(re-enkripsi envelope connCrypto, merge lossy) ->
respons `{node: updated}` urutan kunci rowToNode
(extra data duluan, lalu id/type/name/createdAt/
updatedAt).

Subset aman Rust (di luar = fallback Node sebelum tulis):
- Body objek polos, kunci subset `{name,prefix,apiType,
  baseUrl}` string/null/absen. Kunci asing/tipe lain/
  non-objek/surrogate/nesting >100 = fallback. JSON rusak
  = 500 generik (mendahului 404 persis JS).
- Baris kanonis: tepat satu baris id itu, `type` salah
  satu tiga type node, `name`/`createdAt`/`updatedAt`
  teks, `data` objek JSON kanonis (JSON.stringify JS
  identik byte-per-byte, angka integer aman, tanpa kunci
  berbahaya/non-ASCII) dengan kunci PERSIS
  `{prefix,apiType?,baseUrl}` urutan create (apiType
  hanya openai) dan semua nilai string. Extra key/data
  rusak/reserved = fallback (penulisan ulang JS lossy).
- NOL koneksi `provider = id` (hanya COUNT, kolom `data`
  koneksi tidak di-SELECT). Ada koneksi = fallback:
  jalur PSD + re-enkripsi envelope tetap milik JS.
  Tabel providerConnections hilang/skema tak persis/
  trigger di providerNodes/providerConnections =
  fallback (JS menulis node dulu baru melempar di
  getProviderConnections — Node yang mereproduksi).
- Error deterministik urutan JS di atas dijawab Rust
  (404 dari baris terkunci transaksi). `baseUrl` terisi:
  hanya lokal (definisi sidecar batch mutasi #4) +
  bentuk URL ketat yang pasti lolos WHATWG (fungsi yang
  sama dengan create); non-lokal (SSRF DNS JS) atau
  bentuk tak ketat (WHATWG JS memutuskan 400 vs terima)
  = fallback sesudah error deterministik yang mendahului.
- Tulis: satu `UPDATE providerNodes SET name, data,
  updatedAt WHERE id` (type/createdAt tidak disentuh;
  hasil akhir teramati identik upsert JS untuk baris
  kanonis). Audit via perluasan kanal invalidasi node.
  Id >400 unit UTF-16 = fallback (payload audit).

### DELETE /api/provider-nodes/:id
Urutan JS: node tidak ada -> 404 -> hapus semua koneksi
`provider = id` (tanpa audit per koneksi, tanpa reorder)
-> transaksi hapus baris node + `DELETE FROM kv WHERE
scope='customModels' AND key LIKE '<id>|%'` -> audit
`provider_node.deleted` `{id, name}` -> `{success:true}`.

Subset aman Rust:
- Tepat satu baris, `name` string <=4000 unit UTF-16
  atau null (payload audit); tipe lain = fallback.
  Kolom `data` node/koneksi tidak di-SELECT.
- Id tanpa `%`/`_` (wildcard LIKE JS bisa menghapus
  customModels provider lain — bug JS tidak ditiru Rust,
  fallback Node menjalankan JS apa adanya) dan <=400.
  LIKE yang sama persis di SQL Rust (termasuk
  case-insensitive ASCII SQLite) untuk id sah.
- Skema persis providerNodes + providerConnections + kv
  `(scope,key,value)`, tanpa trigger di ketiganya;
  selain itu fallback sebelum tulis (JS non-atomik:
  koneksi terhapus sebelum kegagalan node/kv — Node yang
  mereproduksi, Rust satu transaksi atomik hanya untuk
  bentuk yang pasti sukses).
- Tulis satu transaksi: DELETE koneksi provider, DELETE
  kv customModels LIKE, DELETE node tepat satu baris.
  Audit deleted via invalidasi.

### PUT /api/proxy-pools/:id (route + proxyPoolsRepo)
Urutan route BEDA: pool tidak ada -> 404 `Proxy pool not
found` SEBELUM parse body -> parse JSON (rusak -> 500
`Failed to update proxy pool`) -> `normalizeProxyPoolUpdate`
parsial hasOwn: name/proxyUrl hadir wajib string trim
tak kosong (400 `Name is required`/`Proxy URL is
required`, name duluan), noProxy hadir -> string trim
atau `""`, isActive hadir -> `=== true`, strictProxy
hadir -> `=== true`, type hadir -> enum
`[http,vercel,cloudflare,deno,netlify]` selain itu
`"http"` -> proxyUrl mengandung `relay_secret=***` =
restore proxyUrl lama utuh -> proxyUrl terisi + bukan
lokal: `assertPublicUrlResolved` gagal -> 400
`e.message` apa adanya -> `updateProxyPool` merge
`{...rowToPool, ...updates, updatedAt}` upsert (tanpa
audit/cache) -> respons `{proxyPool: maskPool(updated)}`
(mask `relay_secret=[^&\s]+` kemunculan pertama cocok;
proxyUrl absen menjadi `""` di posisi ekor).

Subset aman Rust:
- Body objek polos, kunci subset `{name,proxyUrl,
  noProxy,isActive,strictProxy,type}`; teks
  string/null/absen, boolean boolean/null/absen. Kunci
  asing/tipe lain/non-objek/surrogate/nesting = fallback
  (koersi JS tidak ditiru). JSON rusak = 500, TETAPI
  sesudah 404: keputusan bentuk dibawa ke dalam
  transaksi, baris absen menjawab 404 apa pun bentuk
  body-nya persis JS.
- Baris kanonis: tepat satu baris, `data` objek JSON
  kanonis (stringify identik, integer aman, tanpa kunci
  berbahaya/non-ASCII/reserved
  `id/isActive/testStatus/createdAt/updatedAt`, tanpa
  kunci extra bernama secret), field dikenal bertipe
  benar bila hadir (name/proxyUrl/noProxy/type string,
  strictProxy boolean, lastTestedAt/lastError
  string|null), `isActive` integer/null, `testStatus`
  string/null, `createdAt`/`updatedAt` string. Extra
  key kanonis dipertahankan persis (merge JS).
- Update parsial persis normalize di atas, termasuk
  body `{}` (hanya updatedAt berubah) dan urutan kunci
  hasil merge JS (kunci data lama di posisinya, kunci
  update baru menempel sesudah updatedAt di respons,
  urutan data tersimpan tanpa kolom ter-strip).
- proxyUrl update mengandung `relay_secret=***` =
  fallback (restore secret lama tetap milik JS; Rust
  tidak menulis ulang secret hasil restore). proxyUrl
  update + non-lokal = fallback (SSRF + pesan JS),
  sesudah error normalize deterministik. Lokal: JS
  tidak memvalidasi proxyUrl, Rust mencerminkan.
- Tulis satu `UPDATE proxyPools SET isActive, data,
  updatedAt WHERE id` (testStatus/createdAt utuh;
  isActive akhir = update bila hadir, selain itu
  `kolom === 1` persis rowToPool->poolToRow JS).
  Tanpa audit JS = nol notify.

### DELETE /api/proxy-pools/:id
Urutan JS: pool tidak ada -> 404 -> hitung koneksi
terikat `providerSpecificData.proxyPoolId === id` dari
SEMUA koneksi terdekripsi -> >0: 409 `{error:"Proxy
pool is currently in use", boundConnectionCount}` ->
hapus baris -> `{success:true}`. Tanpa audit/cache.

Subset aman Rust:
- Tepat satu baris pool (kolom data pool tidak perlu
  dibaca), skema persis proxyPools + providerConnections,
  tanpa trigger keduanya.
- Hitung terikat TANPA mendekripsi/men-SELECT secret:
  `json_extract(data,'$.providerSpecificData.proxyPoolId')
  = id` di SQL. proxyPoolId bukan field secret
  connCrypto (tidak cocok regex/nama secret), jadi di
  baris normal ia plaintext di data walau envelope ada.
  Bentuk yang bisa menyembunyikan ikatan dari scan SQL =
  fallback Node (dekripsi JS yang memutuskan): data
  koneksi mana pun mengandung `_yurEnc` (envelope
  karangan bisa menyimpan PSD), escape `\u` (kunci
  ter-escape tak terlihat json_extract), kunci
  `"providerSpecificData"`/`"proxyPoolId"` ganda
  (duplikat JSON: JS ambil terakhir, SQLite bisa beda),
  atau json_extract melempar (data rusak/BLOB/bukan
  teks). Pemeriksaan substring konservatif: kemunculan
  di dalam string nilai pun fallback, bukan salah hitung.
- Terikat >0 dijawab 409 persis JS dari hitungan scan;
  nol = satu DELETE pool tepat satu baris. Nol notify.

## Klasifikasi kontrak (api-contract-testing)
Provider: empat route di belakang dashboardGuard,
konsumen dashboard (modal edit node/embedding, form +
toggle + bulk pool). Klasifikasi: **bukan perubahan
wire**. Subset provider Rust di belakang flag tulis yang
sama; bentuk di luar subset aman tetap provider Node
lama (fallback sebelum tulis) sehingga kontrak longgar
JS (koersi tipe, SSRF DNS, URL WHATWG penuh, PSD
re-enkripsi, restore relay_secret, dekripsi hitung
terikat, LIKE wildcard) tidak berubah untuk klien mana
pun. Kontrak internal invalidasi node diperluas v1 di
bawah; Rust+Node satu versi launcher; Node lama tanpa
type baru = notify 400 fail-open tercatat (mutasi
commit, audit hilang), bukan korup. Rollback = matikan
`YUR_API_RUST_WRITE`.

## Kanal invalidasi (perluasan node v1)
`POST /api/yur/internal/provider-node-invalidate`, token
per-proses yang sama, kunci persis per type:
- `provider_node.created`: `{v,eventId,type,id,name,
  nodeType}` (lama, tidak berubah).
- `provider_node.updated`: `{v,eventId,type,id,fields}`
  fields persis `["name","prefix","baseUrl"]` atau
  `["name","prefix","baseUrl","apiType"]`.
- `provider_node.deleted`: `{v,eventId,type,id,name}`
  name string 0..4000 atau null.
Type warisan prototype (`__proto__`/`constructor`/dst)
ditolak hasOwn. Node menerapkan `recordAuditEvent`
persis nodesRepo, dedupe eventId ring 1000. Pool tidak
punya event (JS tanpa efek samping in-memory).
Dampak terburuk pemegang token: satu entri audit palsu
provider_node.* — bukan baca/tulis DB.
Notify gagal sesudah COMMIT = respons tetap, log stderr
tanpa token; audit hilang sampai restart (ring
in-memory JS juga hilang saat restart).

## Writer
Perluasan `rust/yur-db/src/nodes_pools_writer.rs`:
kontrak writer lama (READ_WRITE tanpa CREATE, journal
wajib `wal` hanya dibaca, satu transaksi BEGIN
IMMEDIATE, kolom tabel terkait persis skema, trigger =
fallback, id duplikat = fallback, Fallback/Respond
rollback, COMMIT ambigu = Ambiguous tanpa fallback/
notify, 500 generik route). Baris target dibaca ulang
terkunci di dalam transaksi; keputusan murni pemanggil
atas baris itu (+ COUNT koneksi node / scan terikat
pool). Paling banyak satu UPDATE, atau DELETE node
tiga tabel, atau DELETE pool satu baris; writer
memvalidasi keputusan menunjuk id yang sama + baris ada
sebelum menulis.

## Golden + matriks kontrak
Perluas `golden-api.mjs` (konstanta error/audit/fields/
LIKE/409 diekstrak dari source JS hidup route + repos —
anti-drift):
- Node PUT sukses: tiga type (apiType berubah, sanitasi
  anthropic/embedding, slash openai dipertahankan),
  urutan kunci respons + data DB persis, notify updated
  fields persis + token + tanpa cookie, GET list Rust
  melihatnya. Error: 404 sebelum name, name/prefix/
  apiType/baseUrl urutan, JSON rusak 500 sebelum 404.
- Node DELETE sukses: koneksi provider + kv customModels
  LIKE terhapus, kv provider lain utuh, notify deleted,
  DELETE ulang 404 nol notify.
- Pool PUT sukses: toggle isActive, edit parsial penuh
  lokal (mask relay_secret, DB tak ter-mask), `{}` hanya
  updatedAt, type invalid -> http, kunci update baru
  urutan merge, extra key kanonis utuh. Error: 404
  sebelum JSON rusak, name/proxyUrl urutan.
- Pool DELETE: bebas 200, terikat plaintext 409 hitungan
  persis, DELETE ulang 404.
- Guard: CSRF cross-site sebelum auth, anon 401, mode
  publik 404, flag tulis mati fallback, token absen
  fallback, notify gagal respons tetap + DB berubah,
  subroute statis validate/deploy + GET pool by id +
  traversal backslash tetap Node/404, header non-UTF8
  fallback.
- Fallback (DB utuh, nol notify): node PUT ada koneksi/
  data extra/non-kanonis/type asing/non-lokal/URL tak
  ketat/kunci asing; node DELETE id `%`/`_`/nama
  kepanjangan; pool PUT relay_secret=*** /non-lokal
  proxyUrl/data non-kanonis/secret extra; pool DELETE
  envelope `_yurEnc`/escape `\u`/data rusak koneksi;
  trigger di tabel terkait; tabel kv/koneksi hilang.
- Konkurensi: PUT node berlawanan dua 200; PUT+DELETE
  pool tanpa 500 baris hilang.
Unit JS `provider-node-invalidate.test.js`: tiga type,
fields terkunci, name null deleted, type prototype
ditolak, dedupe, token salah.
Unit Rust nodes_pools_mut + writer: klasifikasi,
keputusan empat route, kanonis, merge urutan, scan
terikat, skema/trigger/duplikat fallback writer.

## Di luar batch
GET pool by id, validate/test/deploy subroute, PUT
providers priority/name/apiKey/PSD/proxy, PUT keys
access/grup/kuota, pricing, models catalog/test,
usage lain, OAuth/auth mutasi, cli-tools/tunnel/
headroom/pxpipe, executor/translator penuh, switch
penulis DB, single binary final, aktivasi produksi,
push/CI, tes HP. Sisa sesudah batch: 214 route asli.
