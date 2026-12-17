# Spec batch API Rust #12 — PUT {isActive} + DELETE /api/providers/:id aman (18 Des 2026)

## Konteks + pilihan batch
Di atas `e19fd5a8` (keys PUT/DELETE batch API #11,
golden 807/807; 220 route asli sisa). Batch ini
mengambil dua route mutasi providers yang tersisa dari
batch mutasi #6 (create apikey `d538e858`): **PUT
`/api/providers/:id` subset `{isActive: boolean}` saja
+ DELETE `/api/providers/:id`** di sidecar belakang
flag yang sama `YUR_API_RUST_WRITE=1` di atas
`YUR_API_RUST=1` di atas `YUR_SIDECAR=1`, default mati.
GET by id tetap Node.

Alasan subset ini yang paling aman:

- Payload dashboard nyata terverifikasi subset:
  `ConnectionsCard.handleToggleActive` mengirim persis
  `{isActive}` boolean, `handleDelete`/`handleBulkDelete`
  mengirim DELETE tanpa body. PUT dashboard lain
  (`{priority}` swap urutan, `{proxyPoolId}`, form edit
  name/apiKey/PSD, `{providerSpecificData}` sinkron
  model/proteksi) tetap Node utuh.
- **PUT Rust tidak menyentuh kolom `data` sama sekali:**
  satu UPDATE `isActive` + `updatedAt` saja. JS
  menulis ulang seluruh baris dari merge `rowToConn`
  (dekripsi -> merge -> re-enkripsi envelope salt/iv
  baru). Untuk baris **kanonis** (di bawah) hasil akhir
  JS yang teramati identik dengan UPDATE dua kolom
  Rust: isi `data` hasil re-enkripsi JS setara semantik
  (cleaned field sama, secrets map sama; salt/iv
  envelope memang acak per tulis bahkan JS-vs-JS,
  envelope tidak pernah keluar API), kolom lain sama,
  `updatedAt` sama-sama `now` ISO ms. Toggle Rust
  dengan demikian tidak bisa merusak kredensial:
  envelope lama utuh byte-per-byte.
- Baris non-kanonis = fallback Node yang menjalankan
  normalisasi/migrasi JS persis: state `plaintext`
  (JS memigrasi secret ke envelope saat PUT), state
  `error` (JS PUT membuang envelope yang gagal dibuka
  — rahasia hilang permanen di jalur JS; Rust tidak
  meniru dan tidak menahan diam-diam, Node yang
  memutuskan), envelope tanpa secret terkumpul (JS
  membuang envelope), secret bersarang di luar empat
  field yang di-strip respons, PSD bukan objek polos,
  `data` bukan JSON kanonis, dsb.
- **DELETE mencerminkan `reorderInTx` JS:** sesudah
  hapus, sibling se-provider dinomori ulang 1..N urut
  `(priority || 0)` naik lalu `updatedAt` turun (sort
  stabil, urutan SELECT rowid). Rust membaca sibling
  hanya kolom `id`/`priority`/`updatedAt` — kolom
  `data` sibling tidak pernah di-SELECT untuk DELETE.
  Sibling non-kanonis (priority bukan integer
  aman/null, updatedAt bukan ISO ms Z/null/kosong, id
  bukan teks) = fallback Node.
- Efek samping Node: PUT **tanpa audit** (route +
  `updateProviderConnection` tidak memanggil
  `recordAuditEvent`) dan tanpa cache koneksi
  in-memory (konsumen membaca DB segar), jadi PUT
  tidak butuh notify. DELETE audit
  `connection.deleted` detail `{id}` dicerminkan lewat
  perluasan kanal invalidasi connection yang sudah
  ada. Gerbang token invalidasi + upstream loopback
  tetap berlaku untuk keduanya (seragam dengan batch
  mutasi lain; tanpa token keduanya fallback Node,
  perilaku tetap benar).
- Secret tidak keluar: PUT mendekripsi `data` di
  memori hanya untuk membangun respons + memastikan
  state kanonis (jalur yang sama dengan GET providers
  Rust batch #3); respons men-strip
  `apiKey`/`accessToken`/`refreshToken`/`idToken`
  persis `toProviderConnectionResponse`, payload
  invalidasi tanpa secret/nama/envelope, log tanpa
  secret. Master secret tidak pernah dibuat Rust;
  dekripsi gagal = state error = fallback Node.

Branding tetap, budget-per-key tetap mati (tidak
disentuh batch ini), Keybit/xiangchipi/Kei tetap mati
(tidak ada di registry/katalog; baris lama provider
apa pun yang kanonis tetap bisa di-toggle/hapus
persis JS, tanpa menghidupkan providernya),
pale-tide/hermes-orkut tidak disentuh, tidak menyalin
9router-rs, tanpa push/CI/aktivasi produksi. Kuota
15+15 tidak terpenuhi (satu agent, review adversarial
sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential
lawan JS hidup, gate = cargo test + clippy
`-D warnings` + fmt; unit sidecar sudah ada, bukan
bridge baru; traps JS: truthiness `||`, urutan kunci
integer-like, JSON.stringify kanonis, sort stabil +
komparator NaN, integer aman 2^53) dan
`api-contract-testing` (klasifikasi + matriks di
bawah).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard): CSRF (sec-fetch-site
cross-site / Origin beda host / Origin rusak -> 403) ->
mode publik `x-yur-public: 1` -> 404 -> auth (CLI
token / sesi penuh TOTP / requireLogin=false lokal
murni) -> route. Urutan sama persis batch mutasi
sebelumnya. Header guard/auth non-UTF8 = proxy Node
(JS membaca string latin1; pola batch #10/#11). Body
cap 1 MiB, chunked > cap = 413 (deviasi wire yang
sama), Content-Length > cap = proxy streaming Node.
Tanpa token invalidasi sah / upstream bukan loopback
http = fallback Node sebelum tulis.
Id path: satu segmen persis; varian
kapital/trailing-slash/segmen tambahan/hasil decode
rusak = proxy Node (Next yang memutuskan), bukan 404
sidecar. Subroute statis di bawah `/api/providers/`
(`client`, `kilo`, `suggested-models`, `test-batch`,
`validate`, `web-login`, `search-by-model`, `import`,
`proxy-assignments`, `model-sync`) menang atas `[id]`
di Next: PUT/DELETE ke nama itu = proxy Node, bukan
toggle koneksi bernama itu. Segmen `.`/`..` dan
backslash (literal maupun %5c) ditolak sidecar: parser
WHATWG upstream menormalisasi `\` jadi `/`, jadi
`/api/providers/..\settings` tidak boleh di-proxy
berubah path (pola batch #11). Method selain
PUT/DELETE (GET by id, POST, PATCH, HEAD, …) = proxy
Node. Id DELETE >400 karakter = fallback Node
(payload invalidasi audit dibatasi 400); PUT tanpa
audit tidak dibatasi itu.

### PUT /api/providers/:id (route.js + connectionsRepo)
Urutan route: parse JSON (rusak -> 500 `Failed to
update connection`; body `null` melempar saat
destrukturisasi -> 500 yang sama) ->
`getProviderConnectionById` tidak ada -> 404
`Connection not found` -> cek SSRF URL PSD/proxy
masuk (subset tanpa field itu: daftar URL kosong,
tidak ada cek) -> proxy config/pool (subset tanpa
field: no-op) -> `updateData = {isActive}` + merge
PSD hanya bila `existing.providerSpecificData !==
undefined` (spread existing apa adanya; subset tanpa
PSD masuk/proxy/pool) -> `updateProviderConnection`
-> 200 `{connection:
toProviderConnectionResponse(updated)}`.

`updateProviderConnection`: transaksi JS; `merged =
{...rowToConn(row), ...updateData, updatedAt: now}`
(`resetHealthStateOnActivation` no-op: patch tanpa
`testStatus`); upsert `connToRow(merged)` menulis
semua kolom + `data` hasil `encryptConnectionData`
(rest tanpa kolom/encryptionState/encryptionError);
`data.priority` absen di patch = tidak ada
`reorderInTx`. Tanpa audit. `rowToConn`: extra hasil
dekripsi di-spread dulu, lalu kolom `id, provider,
authType, name, email, priority, isActive (===1),
createdAt, updatedAt, encryptionState[, encryptionError]`
menimpa di posisi masing-masing. Respons strip
`apiKey/accessToken/refreshToken/idToken`; PSD
di-strip `sessionToken`+`opendesignControlKey` hanya
bila provider credentialForm aws atau
`opendesignControlKey !== undefined`, selain itu PSD
apa adanya (termasuk `sessionToken` — celah JS yang
tidak ditiru: baris seperti itu fallback).
`encryptConnectionData`: secret string non-kosong
field rahasia (set + regex connCrypto) dikumpulkan ke
envelope baru dan dihapus dari cleaned (string kosong
field rahasia ikut terhapus); tanpa secret terkumpul
envelope lama di rest dipertahankan — rest merged
tidak membawa `_yurEnc`, jadi tanpa secret envelope
DB hilang.

Subset aman Rust (di luar = fallback Node sebelum
tulis):
- Body objek polos, kunci subset `{isActive}` persis
  dan `isActive` boolean. Kunci asing apa pun
  (priority/name/apiKey/testStatus/lastError/
  globalPriority/defaultModel/PSD/proxyPoolId/
  connectionProxy*/dll) = fallback. `{}` dan
  `isActive` absen = fallback. `isActive` bukan
  boolean (koersi `isActive === false ? 0 : 1` JS)
  = fallback. Non-objek (`null` termasuk) = fallback.
  Escape surrogate / nesting >100 = fallback. JSON
  rusak = 500 generik route (mendahului cek
  keberadaan id, persis JS).
- Baris tidak ada = 404 `Connection not found`
  deterministik, tanpa tulis/notify.
- Baris kanonis (selain itu fallback): `id` TEXT
  persis id path; `provider`/`authType`/`name`/
  `email`/`createdAt` TEXT atau NULL; `priority` NULL
  atau integer aman (|x| <= 2^53-1); `isActive`/
  `updatedAt` lama apa pun (ditimpa); `data` TEXT
  objek JSON kanonis: parse objek polos, kedalaman
  <=100, `JSON.stringify` JS (urutan kunci
  integer-like) identik byte-per-byte dengan isi
  kolom, angka integer aman saja, tanpa karakter
  kontrol di string/kunci, tanpa kunci non-ASCII,
  tanpa kunci `__proto__`/`constructor`/`prototype`
  di mana pun, tanpa kunci kolom/encryption
  (`id, provider, authType, name, email, priority,
  isActive, createdAt, updatedAt, encryptionState,
  encryptionError`) di level atas extra.
  `providerSpecificData` absen atau objek polos tanpa
  kunci `sessionToken`/`opendesignControlKey`.
  Dekripsi state `encrypted` atau `none` saja
  (`plaintext`/`error`/fallback dekripsi = fallback
  Node); `_yurEnc` hanya ada pada state encrypted
  dengan kunci persis `[v,salt,iv,tag,data]`, `v=1`,
  base64 kanonis berpadding panjang persis JS.
  Secret string di extra hasil dekripsi hanya boleh
  di empat field strip respons level atas, minimal
  satu non-kosong bila state encrypted (envelope
  tanpa secret terkumpul akan dibuang JS), tidak ada
  yang kosong; secret string di tempat lain (termasuk
  PSD `connectionProxyUrl` kosong, `clientSecret`,
  bersarang/array) = fallback. Field rahasia
  non-string dipertahankan JS apa adanya dan
  dicerminkan.
  Di bawah syarat ini UPDATE `isActive`+`updatedAt`
  Rust = keadaan akhir teramati upsert penuh JS
  (data setara semantik, envelope lama utuh), dan
  respons Rust = respons JS termasuk urutan kunci
  (extra terdekripsi minus strip, lalu blok kolom,
  `encryptionState` state lama persis JS).

### DELETE /api/providers/:id (route.js + connectionsRepo)
JS: body diabaikan (route tidak mem-parse);
`deleteProviderConnection`: transaksi, baca `provider`
baris, tidak ada -> false -> 404 `Connection not
found` tanpa audit/reorder; ada -> DELETE baris +
`reorderInTx(provider)` (sibling `WHERE provider = ?`
tanpa ORDER BY, `rowToConn` tiap sibling, sort
`(priority || 0)` naik lalu `new Date(updatedAt || 0)`
turun, UPDATE `priority = i+1` hanya bila
`(priority || 0) !== i+1`, `updatedAt` sibling tidak
diubah) -> audit `connection.deleted` detail `{id}`
-> 200 `{message: "Connection deleted successfully"}`.
Error lain -> 500 `Failed to delete connection`.

Subset aman Rust: baris target `id` TEXT persis,
`provider` TEXT atau NULL (NULL: reorder JS
`WHERE provider = NULL` tidak menyentuh siapa pun,
dicerminkan tanpa reorder; provider bukan teks/null
= fallback). Sibling (provider sama, id beda, urutan
rowid): `id` TEXT, `priority` NULL/integer aman,
`updatedAt` NULL/`""` (epoch 0 persis `|| 0`) atau
ISO ms Z kanonis `YYYY-MM-DDTHH:MM:SS.mmmZ` tanggal
sah. Selain itu fallback (koersi priority teks/real,
`Date.parse` format bebas/NaN, id BLOB milik Node).
Kolom `data` sibling/target tidak di-SELECT untuk
DELETE. Trigger apa pun di `providerConnections` =
fallback (DELETE+UPDATE priority Rust vs JS bisa
memicu berbeda). Id duplikat = fallback. Foreign key
tetap ON di koneksi writer: DELETE yang ditolak FK =
error sebelum commit = fallback Node yang gagal
persis sama.

## Klasifikasi kontrak (api-contract-testing)
Provider: PUT/DELETE /api/providers/:id di belakang
dashboardGuard, konsumen dashboard (toggle + hapus
tunggal/bulk). Klasifikasi: **bukan perubahan wire**.
Subset provider Rust di belakang flag tulis yang sama;
bentuk di luar subset aman tetap provider Node lama
(fallback sebelum tulis) sehingga kontrak longgar JS
(patch priority/name/apiKey/PSD/proxy/pool, koersi
isActive, migrasi plaintext, pembuangan envelope
error, reorder koersi) tidak berubah untuk klien mana
pun. Kontrak internal invalidasi diperluas di bawah
(v1 yang sama, satu type baru); Rust+Node satu versi
launcher; Node lama tanpa type baru = notify 400
fail-open tercatat (mutasi commit, audit hilang),
bukan korup. Rollback = matikan `YUR_API_RUST_WRITE`.

## Kanal invalidasi (perluasan kanal connection)
Endpoint sama `POST
/api/yur/internal/connection-invalidate`, token
per-proses yang sama, payload v1 kunci persis per
type: `connection.saved` `{v, eventId, type, id,
provider, authType: "apikey"}` (tidak berubah),
`connection.deleted` `{v, eventId, type, id}`. Id
1..400. Lookup type wajib `hasOwn` (type warisan
prototype seperti `__proto__`/`constructor` ditolak,
pola batch #11). Node menerapkan `recordAuditEvent`
persis connectionsRepo per type, dedupe eventId ring
1000 yang sama. Pengecualian guard + penolakan klien
lewat sidecar tidak berubah. Payload tidak membawa
apiKey/envelope/nama/provider (deleted). Dampak
terburuk pemegang token: satu entri audit palsu
saved/deleted — bukan baca/tulis DB, bukan
toggle/hapus koneksi sungguhan, bukan membocorkan
secret. Notify gagal sesudah COMMIT = respons sukses
tetap, log stderr tanpa token/secret; sisa jujur:
audit hilang (ring in-memory memang hilang saat
restart juga di jalur JS).

## Writer
Perluas `rust/yur-db/src/providers_writer.rs`: kontrak
sama writer sebelumnya (READ_WRITE tanpa CREATE,
journal wajib `wal` hanya dibaca, satu transaksi
BEGIN IMMEDIATE, kolom tabel `providerConnections`
persis skema 10 kolom, Fallback/Respond rollback,
COMMIT ambigu = Ambiguous tanpa fallback/notify, 500
generik route per method). `mutate_id`: baris target
dibaca di dalam transaksi (PUT butuh `data` ciphertext
untuk dekripsi respons; DELETE tidak men-SELECT kolom
`data` target maupun sibling — sibling hanya
`id/priority/updatedAt`), keputusan
murni pemanggil atas baris+sibling itu; paling banyak
satu UPDATE dua kolom, atau satu DELETE + UPDATE
priority sibling hasil reorder yang divalidasi writer
(id sibling dikenal, target 1..N unik). Error tulis
sebelum commit (FK, CHECK, lock) = fallback aman.
COMMIT ambigu PUT: toggle mungkin sudah berlaku,
pemanggil retry idempoten (nilai boolean yang sama;
`updatedAt` bergerak). COMMIT ambigu DELETE: koneksi
mungkin sudah terhapus + sibling ternomori ulang,
retry menerima 404 — kelas risiko yang sama ada di JS
(crash sesudah DELETE sebelum respons), dicatat jujur.

## Golden + matriks kontrak
Perluas `golden-api.mjs` (mock invalidasi connection
yang sama; konstanta error/audit/reorder diekstrak
dari source JS hidup — route [id] + connectionsRepo —
anti-drift; referensi rowToConn/merge/respons ditulis
ulang JS hidup dari baris DB, secret hanya diperiksa
boolean dekripsi):
- Sukses PUT: toggle baris apikey terenkripsi bentuk
  create (testStatus + PSD proxy + envelope) dan
  baris oauth (access/refresh/idToken terenkripsi +
  PSD + extra displayName/defaultModel) true->false->
  true: 200, urutan kunci respons persis referensi JS,
  `data` byte-identik sebelum/sesudah (envelope utuh,
  dekripsi apiKey boolean tetap cocok), kolom selain
  isActive/updatedAt identik, updatedAt maju format
  ISO ms, nol notify (PUT tanpa audit JS), secret
  tidak ada di respons/notify/GET; toggle nilai sama
  tetap 200. Baris state none tanpa secret + PSD
  absen ikut sukses.
- Sukses DELETE: hapus tengah pool 1..N sibling
  ternomori ulang persis referensi reorder JS
  (termasuk tie priority sama updatedAt turun, priority
  null/0, updatedAt null), 200 pesan persis, notify
  deleted tepat satu + token + tanpa cookie + payload
  tanpa secret/nama, GET list Rust tidak lagi
  melihatnya; DELETE ulang 404 tanpa notify/reorder.
- Error deterministik: PUT/DELETE id tidak ada 404
  persis (tanpa notify/tulis), PUT JSON rusak 500
  generik (termasuk id tidak ada: parse mendahului
  404), nol notify, DB utuh.
- Guard: CSRF cross-site/Origin beda sebelum auth,
  anon 401, CLI token lolos, requireLogin=false lokal
  lolos, mode publik 404 + CSRF duluan, flag tulis
  mati fallback, token absen fallback, notify gagal
  DELETE 200 tetap + DB terhapus/ternomori, endpoint
  internal via sidecar 404, GET by id + POST/PATCH
  tetap Node, subroute statis validate/import tetap
  Node.
- Fallback PUT (DB utuh, nol notify): kunci
  priority/name/apiKey/PSD/proxyPoolId/connectionProxy/
  testStatus/kunci asing, `{}`, isActive
  angka/string/null, non-objek, surrogate,
  kapital/trailing-slash/segmen tambahan path;
  baris non-kanonis satu per satu (plaintext secret,
  envelope error/master beda, envelope tanpa secret,
  secret PSD connectionProxyUrl, clientSecret
  level atas, PSD null/string/sessionToken, data
  bukan JSON kanonis `1e2`/kunci duplikat/spasi,
  kunci kolom di extra, priority teks/integer
  raksasa, BLOB).
- Fallback DELETE (DB utuh, nol notify): sibling
  priority teks/real, updatedAt format bebas, id
  sibling BLOB, provider BLOB, trigger di
  providerConnections, id >400.
- Konkurensi: dua PUT bersamaan nilai berlawanan
  dua-duanya 200 (yang terakhir menang, nol notify);
  PUT+DELETE bersamaan tidak 500; dua DELETE sibling
  bersamaan pool akhir tetap 1..N.
Unit JS `connection-invalidate.test.js`: deleted audit
persis, kunci ekstra per type ditolak (saved ber-
provider di deleted ditolak), type warisan prototype
ditolak, dedupe lintas type, saved tidak berubah.
Unit Rust providers_mut + writer: klasifikasi body
PUT, kanonis/non-kanonis per kolom/data/state/secret,
respons urutan + strip + integer-like, 404, reorder
tie/null/epoch, payload invalidasi per type, writer
update/delete/reorder/trigger/kolom ekstra/BLOB
fallback, DELETE sibling tanpa kolom data.

## Di luar batch
GET by id providers, PUT priority/name/apiKey/
testStatus/lastError/globalPriority/defaultModel/
PSD/proxy/pool, subroute models/overrides/test,
OAuth/cookie/web-login/import/validate, migrasi
plaintext, aktivasi produksi, push/CI, tes HP,
single binary final.
