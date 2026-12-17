# Spec batch API Rust #11 — PUT/DELETE /api/keys/:id aman tanpa budget-per-key (18 Des 2026)

## Konteks + pilihan batch
Di atas `25f76671` (models pricing-summary read-only
batch API #10, golden 745/745; 222 route asli sisa).
Batch ini mengambil dua route mutasi keys yang tersisa
dari batch mutasi #5 (create name-only `d17401b9`):
**PUT `/api/keys/:id` subset `{isActive: boolean}` saja
+ DELETE `/api/keys/:id`** di sidecar belakang flag yang
sama `YUR_API_RUST_WRITE=1` di atas `YUR_API_RUST=1` di
atas `YUR_SIDECAR=1`, default mati. GET by id tetap Node.

Alasan subset ini yang paling aman:

- Payload dashboard nyata terverifikasi subset:
  `EndpointPageClient.handleToggleKey` mengirim persis
  `{isActive}` boolean, `handleDeleteKey` mengirim
  DELETE tanpa body. PUT lain dashboard (`{access}`,
  grup/templat/aturan, kuota) tetap Node utuh.
- **Budget-per-key tidak dihidupkan dan tidak disentuh:**
  kunci kuota apa pun (`quotaTokenDaily`, …,
  `quotaIdrMonthly`), `resetQuotaUsage`, `access`,
  `keyGroup`, `keyTemplate`, `routingRules`,
  `rpmLimit`/`tpmLimit`, dan kunci asing lain di body
  PUT = fallback Node sebelum tulis. Kolom kuota baris
  yang sudah ada tidak ditulis ulang Rust (satu-satunya
  kolom yang di-UPDATE adalah `isActive`); cap yang
  sudah terpasang dipertahankan apa adanya persis hasil
  akhir JS, tanpa enforcement/penghitungan/reset baru
  di mana pun. DELETE yang baris `apiKeyQuotaUsage`-nya
  masih ada = fallback Node (JS yang menghapus counter
  itu, termasuk yatim untuk id yang sudah tidak ada —
  Rust tidak menghapus satu baris usage pun).
- PUT JS (`updateApiKey`) menulis ulang banyak kolom
  dari merge `rowToKey` yang lossy (normalisasi access,
  `keyGroup ""` -> NULL, routingRules rusak -> NULL,
  dst). Rust hanya menangani baris **kanonis**: baris
  yang penulisan-ulang JS-nya identik dengan isi
  sekarang kecuali `isActive`, sehingga UPDATE satu
  kolom Rust menghasilkan keadaan DB akhir yang sama
  persis dengan JS. Baris non-kanonis = fallback Node
  yang menjalankan normalisasi lossy-nya persis.
  Rincian kanonis di bawah.
- Efek samping Node: audit `api_key.updated` detail
  `{id, fields: ["isActive"]}` dan `api_key.deleted`
  detail `{id}` — dicerminkan lewat perluasan kanal
  invalidasi api-key yang sudah ada. Tidak ada cache
  key in-memory (`validateApiKey`/`getApiKeyByKey`
  membaca DB segar per request), jadi toggle/delete
  langsung berlaku begitu COMMIT, sama seperti JS.
- Secret tidak disentuh: writer tidak pernah
  men-SELECT kolom `key`/`keyHash` untuk PUT/DELETE.
  Baris yang `keyPrefix`-nya kosong (derivasi prefix
  JS membaca kolom `key` legacy plaintext) = fallback
  Node, bukan membaca secret di Rust.

Branding tetap, Keybit/xiangchipi/Kei tetap mati,
pale-tide/hermes-orkut tidak disentuh, tidak menyalin
9router-rs, tanpa push/CI/aktivasi produksi. Kuota
15+15 tidak terpenuhi (satu agent, review adversarial
sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential lawan
JS hidup, gate = cargo test + clippy `-D warnings` +
fmt; unit sidecar sudah ada, bukan bridge baru; traps
JS: truthiness, urutan kunci integer-like, JSON.stringify
kanonis, integer aman 2^53) dan `api-contract-testing`
(klasifikasi + matriks di bawah).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard): CSRF (sec-fetch-site
cross-site / Origin beda host / Origin rusak -> 403) ->
mode publik `x-yur-public: 1` -> 404 -> auth (CLI token /
sesi penuh TOTP / requireLogin=false lokal murni) ->
route. Urutan sama persis batch mutasi sebelumnya.
Header guard/auth non-UTF8 = proxy Node (JS membaca
string latin1; pola pricing-summary batch #10). Body
cap 1 MiB, chunked > cap = 413 (deviasi wire yang sama
seperti batch sebelumnya), Content-Length > cap = proxy
streaming Node. Tanpa token invalidasi sah / upstream
bukan loopback http = fallback Node sebelum tulis.
Id path: satu segmen persis; varian kapital/trailing-
slash/segmen tambahan/hasil decode rusak = proxy Node
(Next yang memutuskan), bukan 404 sidecar. Segmen
`.`/`..` dan backslash (literal maupun %5c) ditolak
sidecar: parser WHATWG upstream menormalisasi `\`
jadi `/`, jadi `/api/keys/..\settings` tidak boleh
di-proxy berubah path (pola traversal batch #5,
sekalian menutup celah yang sama di combos/:id). Method selain PUT/DELETE (GET by id, POST,
PATCH, HEAD, …) = proxy Node. Id >400 karakter =
fallback Node (payload invalidasi audit dibatasi 400;
fallback menjaga audit tidak hilang diam-diam).

### PUT /api/keys/:id (route.js + apiKeysRepo.updateApiKey)
Urutan route: parse JSON (rusak -> 500
`Failed to update key`; body `null` melempar saat
destrukturisasi -> 500 yang sama) -> destrukturisasi
`{isActive, access, keyGroup, keyTemplate,
routingRules, resetQuotaUsage, ...quotaInput}` ->
`getApiKeyById` tidak ada -> 404 `Key not found` ->
validasi access/grup/templat/aturan -> validasi kuota
-> `updateApiKey(id, updateData)` -> reset opsional ->
200 `{key: updated}` dengan `updated` = `rowToKey`
baris sesudah update (tanpa `quotaUsage`; itu hanya
GET list). Audit `api_key.updated` detail
`{id, fields: Object.keys(updateData)}` hanya bila
baris ada.

`updateApiKey`: transaksi JS; `merged = {...rowToKey(row),
...data}`; UPDATE kolom persis `(name, machineId,
isActive, accessRestricted, accessAllow, rpmLimit,
tpmLimit, keyGroup, keyTemplate, routingRules,
quotaTokenDaily, …, quotaIdrMonthly)` dari merged,
`isActive` disimpan `merged.isActive ? 1 : 0`, access
lewat `keyAccessToColumns(merged.access)`,
`keyGroup`/`keyTemplate` lewat `|| null`, routingRules
lewat `merged.routingRules ? JSON.stringify(...) :
null`, kuota/rpm/tpm lewat `?? null`. Kolom `id`,
`key`, `createdAt`, `keyHash`, `keyPrefix`, `mustRotate`
tidak ditulis ulang. `rowToKey`: `key: null`,
`isActive` boolean hanya bila kolom `=== 1`,
`access` dari `keyAccessFromColumns` (restricted hanya
bila kolom `=== 1`; allow = normalizeAllowList hasil
parse, trim + dedupe case-insensitive, entri bukan
string dibuang; parse rusak -> `[]`), `keyGroup`/
`keyTemplate` lewat `|| null`, `routingRules` lewat
`parseJson` (rusak -> null), kuota/rpm/tpm apa adanya
(`?? null`), `keyPrefix` tersimpan truthy menang selain
itu derivasi `key.slice(0, 12)` legacy (hash: -> null),
`mustRotate` hanya bila kolom `=== 1`. Urutan kunci
respons persis rowToKey: id, key, name, machineId,
isActive, createdAt, access{restricted, allow},
rpmLimit, tpmLimit, keyGroup, keyTemplate,
routingRules, kuota x6, keyPrefix, mustRotate.

Subset aman Rust (di luar = fallback Node sebelum
tulis):
- Body objek polos, kunci subset `{isActive}` persis
  dan `isActive` boolean. Kunci asing apa pun
  (termasuk kuota/access/grup/templat/aturan/reset/
  rpm/tpm/name/machineId) = fallback. `{}` dan
  `isActive` absen = fallback (JS menulis ulang +
  audit `fields: []`; bukan payload dashboard, Node
  yang menjalankannya persis). `isActive` bukan boolean
  (angka/string/null/objek — koersi truthiness JS)
  = fallback. Non-objek (`null` termasuk: JS 500,
  tapi Rust tidak meniru koersi destrukturisasi) =
  fallback. Escape surrogate / nesting >100 = fallback.
  JSON rusak = 500 generik route (cermin batch
  sebelumnya; mendahului cek keberadaan id, persis JS).
- Baris tidak ada = 404 `Key not found` deterministik,
  tanpa tulis, tanpa audit (cermin JS; validasi subset
  tidak punya error lain yang bisa mendahului 404).
- Baris kanonis (selain itu fallback): `id` TEXT;
  `name`/`machineId`/`createdAt` TEXT atau NULL;
  access persis salah satu: (`accessRestricted = 0`
  dan `accessAllow = "[]"`) atau (`accessRestricted =
  1` dan `accessAllow` = JSON.stringify kanonis dari
  daftar string yang sudah ter-normalize: tiap entri
  ASCII, trim ECMAScript-nya dirinya sendiri, tak
  kosong, dedupe case-insensitive ASCII, serialisasi
  ulang identik byte-per-byte); `rpmLimit`/`tpmLimit`
  dan kuota x6 NULL atau integer aman
  (|x| <= 2^53-1; TEXT/REAL/integer raksasa yang
  presisinya hilang di number JS = fallback);
  `keyGroup`/`keyTemplate` NULL atau TEXT tak kosong;
  `routingRules` NULL atau TEXT yang parse-nya truthy
  dan JSON.stringify(parse) identik byte-per-byte
  (angka `1e2`/`1.0`, kunci duplikat, spasi, nilai
  falsy `"null"`/`"false"`/`"0"` = fallback; respons
  routingRules urutan kunci integer-like JS);
  `keyPrefix` TEXT tak kosong (selain itu derivasi
  membaca kolom `key` = fallback); `mustRotate` NULL
  atau integer. Nilai `isActive` lama apa pun boleh
  (ditimpa boolean baru persis JS). BLOB di kolom mana
  pun yang dibaca = fallback (Buffer driver JS).
  Di bawah syarat ini UPDATE `isActive` satu kolom =
  keadaan akhir UPDATE penuh JS, dan respons rowToKey
  Rust = respons JS termasuk urutan kunci.

### DELETE /api/keys/:id (route.js + apiKeysRepo.deleteApiKey)
JS: body diabaikan (route tidak mem-parse); hapus
baris `apiKeyQuotaUsage` untuk id itu (error ditelan),
lalu DELETE baris `apiKeys`; `changes > 0` -> audit
`api_key.deleted` detail `{id}` + 200
`{message: "Key deleted successfully"}`; tidak ada
baris -> 404 `Key not found` (usage yatim tetap
terhapus JS dalam kasus ini); error lain -> 500
`Failed to delete key`.

Subset aman Rust: hanya bila tabel `apiKeyQuotaUsage`
ada dengan kolom persis skema dan **nol** baris usage
untuk id itu (diperiksa di dalam transaksi IMMEDIATE
yang sama, jadi tidak ada balapan penulis lain).
Usage ada / tabel hilang / kolom beda = fallback Node
sebelum tulis (JS yang menghapus usage + menelan
error). Baris ada -> DELETE satu baris + audit; baris
tidak ada + usage nol -> 404 deterministik tanpa
tulis/audit. Trigger apa pun di `apiKeys` (dan
`apiKeyQuotaUsage` untuk DELETE) = fallback: UPDATE/
DELETE satu kolom Rust dan UPDATE penuh/hapus-usage
JS bisa memicu trigger secara berbeda. Foreign key
tetap ON di koneksi writer (cermin schema.js): DELETE
yang ditolak FK = error sebelum commit = fallback
Node yang gagal persis sama.

## Klasifikasi kontrak (api-contract-testing)
Provider: PUT/DELETE /api/keys/:id di belakang
dashboardGuard, konsumen dashboard (toggle + hapus).
Klasifikasi: **bukan perubahan wire**. Subset provider
Rust di belakang flag tulis yang sama; bentuk di luar
subset aman tetap provider Node lama (fallback sebelum
tulis) sehingga kontrak longgar JS (koersi isActive,
patch access/grup/templat/aturan/kuota/reset,
normalisasi lossy baris non-kanonis, hapus usage)
tidak berubah untuk klien mana pun. Kontrak internal
invalidasi diperluas di bawah (v1 yang sama, dua type
baru); Rust+Node satu versi launcher; Node lama tanpa
type baru = notify 400 fail-open tercatat (mutasi
commit, audit hilang), bukan korup. Rollback = matikan
`YUR_API_RUST_WRITE`.

## Kanal invalidasi (perluasan kanal api-key)
Endpoint sama `POST /api/yur/internal/api-key-invalidate`,
token per-proses yang sama, payload v1 kunci persis
per type: `api_key.created` `{v, eventId, type, id,
name}` (tidak berubah), `api_key.updated` `{v, eventId,
type, id, fields}` dengan `fields` persis
`["isActive"]`, `api_key.deleted` `{v, eventId, type,
id}`. Id 1..400. Node menerapkan `recordAuditEvent`
persis apiKeysRepo per type, dedupe eventId ring 1000
yang sama. Pengecualian guard + penolakan klien lewat
sidecar tidak berubah. Payload tidak membawa key/hash/
machineId/nilai isActive. Dampak terburuk pemegang
token: satu entri audit palsu created/updated/deleted
— bukan baca/tulis DB, bukan toggle/hapus key
sungguhan, bukan membocorkan secret.
Notify gagal sesudah COMMIT = respons sukses tetap,
log stderr tanpa token/secret; sisa jujur: audit
hilang (ring in-memory memang hilang saat restart juga
di jalur JS).

## Writer
Perluas `rust/yur-db/src/keys_writer.rs`: kontrak sama
writer sebelumnya (READ_WRITE tanpa CREATE, journal
wajib `wal` hanya dibaca, satu transaksi BEGIN
IMMEDIATE, kolom tabel `apiKeys` persis skema 22 kolom,
Fallback/Respond rollback, COMMIT ambigu = Ambiguous
tanpa fallback/notify, 500 generik route per method).
Baris dibaca di dalam transaksi **tanpa** kolom
`key`/`keyHash`; keputusan murni pemanggil atas baris
itu; paling banyak satu UPDATE satu kolom atau satu
DELETE. Error tulis sebelum commit (FK, CHECK, lock)
= fallback aman. COMMIT ambigu PUT: toggle mungkin
sudah berlaku, pemanggil retry idempoten (nilai
boolean yang sama). COMMIT ambigu DELETE: key mungkin
sudah terhapus, retry menerima 404 — kelas risiko yang
sama ada di JS (crash sesudah DELETE sebelum respons),
dicatat jujur.

## Golden + matriks kontrak
Perluas `golden-api.mjs` (mock invalidasi api-key yang
sama; konstanta error/audit/UPDATE diekstrak dari
source JS hidup — route [id] + apiKeysRepo — anti-drift;
referensi rowToKey ditulis ulang JS hidup dari baris
DB, secret hanya diperiksa boolean):
- Sukses PUT: toggle baris kanonis penuh (access
  restricted ter-normalize, grup/templat, routingRules
  kunci integer-like, rpm/tpm, kuota cap terpasang,
  mustRotate) true->false->true: 200, urutan kunci
  rowToKey persis, isi = referensi JS, kolom DB selain
  isActive identik byte-per-byte (kuota tidak disentuh),
  notify updated tepat satu per sukses + token + tanpa
  cookie + payload tanpa secret; toggle nilai sama
  tetap 200 + audit (JS tidak punya jalan pintas).
- Sukses DELETE: baris kanonis tanpa usage terhapus,
  200 pesan persis, notify deleted satu, GET list Rust
  tidak lagi melihatnya; DELETE ulang 404 tanpa notify.
- Error deterministik: PUT/DELETE id tidak ada 404
  persis (tanpa notify/tulis), PUT JSON rusak 500
  generik (termasuk id tidak ada: parse mendahului
  404), nol notify, DB utuh.
- Guard: CSRF cross-site/Origin beda sebelum auth,
  anon 401, CLI token lolos, requireLogin=false lokal
  lolos, mode publik 404 + CSRF duluan, flag tulis
  mati fallback, token absen fallback, notify gagal
  200 tetap + DB berubah/terhapus, endpoint internal
  via sidecar 404, GET by id + POST/PATCH tetap Node.
- Fallback PUT (DB utuh, nol notify): kunci kuota/
  access/grup/templat/aturan/reset/rpm/kunci asing,
  `{}`, isActive angka/string/null, non-objek, surrogate,
  kapital/trailing-slash/segmen tambahan path, id
  >400; baris non-kanonis satu per satu (accessAllow
  belum ter-normalize, accessRestricted NULL/2,
  keyGroup "", routingRules rusak/`1e2`/falsy,
  keyPrefix kosong, kuota TEXT/integer raksasa, BLOB).
- Fallback DELETE (DB utuh, nol notify): usage masih
  ada (baris ada maupun yatim id tidak ada), tabel
  usage hilang, trigger di apiKeys.
- Konkurensi: dua PUT bersamaan nilai berlawanan
  dua-duanya 200 (yang terakhir menang, audit dua);
  PUT+DELETE bersamaan tidak 500.
Unit JS `api-key-invalidate.test.js`: updated/deleted
audit persis, fields selain `["isActive"]` ditolak,
kunci ekstra per type ditolak, dedupe lintas type,
created tidak berubah.
Unit Rust keys_mut + writer: klasifikasi body PUT,
kanonis/non-kanonis per kolom, respons rowToKey urutan
+ integer-like, 404, payload invalidasi per type,
writer update/delete/usage-ada/trigger/kolom
ekstra/BLOB fallback, secret tidak di-SELECT.

## Di luar batch
GET by id keys, PUT access/grup/templat/aturan/kuota/
reset/rpm/tpm, enforcement/reset budget-per-key,
migrasi legacy plaintext, aktivasi produksi, push/CI,
tes HP, single binary final.
