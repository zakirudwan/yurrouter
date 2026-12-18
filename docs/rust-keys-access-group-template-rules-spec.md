# Spec batch API Rust #18 — PUT keys access/grup/templat/aturan aman tanpa budget-per-key (18 Des 2026)

## Konteks + pilihan batch
Di atas `1a1b1fb9` (providers PUT priority/name batch
API #17, golden 1087/1087; 203 route-method asli sisa).
Batch ini **memperluas subset PUT `/api/keys/:id`** yang
sudah ada dari batch #11 (`{isActive: boolean}` saja)
menjadi subset `{isActive?, access?, keyGroup?,
keyTemplate?, routingRules?}` — minimal satu kunci,
kombinasi apa pun — di sidecar belakang flag yang sama
`YUR_API_RUST_WRITE=1` di atas `YUR_API_RUST=1` di atas
`YUR_SIDECAR=1`, default mati. Bukan route-method baru:
sisa route-method asli tetap 203 sesudah batch ini;
yang menyusut adalah sisa subset PUT keys (kuota/
reset/rpm/tpm tetap Node). DELETE keys tidak berubah.

Alasan subset ini yang paling aman berikutnya:

- Payload dashboard nyata terverifikasi subset satu
  field: toggle `{isActive}` (sudah Rust),
  `handleUpdateKeyAccess` mengirim `{access}`,
  `KeyRoutingRules.save` mengirim `{keyGroup}`,
  `{keyTemplate}`, atau `{routingRules}` (termasuk
  `routingRules: null` hapus aturan). Kombinasi
  multi-field diterima route JS dan dicerminkan karena
  urutan validasi + audit-nya deterministik di bawah.
- **Budget-per-key tidak dihidupkan dan tidak
  disentuh:** kunci kuota apa pun (`quotaTokenDaily`,
  …, `quotaIdrMonthly`), `resetQuotaUsage`,
  `rpmLimit`/`tpmLimit`, `name`/`machineId`, dan kunci
  asing lain di body = fallback Node sebelum tulis.
  Kolom kuota/rpm/tpm baris yang ada tidak ditulis
  ulang Rust (UPDATE hanya kolom patch); cap yang
  sudah terpasang dipertahankan byte-per-byte persis
  hasil akhir JS, tanpa enforcement/penghitungan/reset
  baru di mana pun. Tabel `apiKeyQuotaUsage` tidak
  dibaca/ditulis jalur PUT. Kunci budget di dalam
  `routingRules` dibuang `validateRoutingRules` JS
  persis seperti sebelumnya (bukan aktivasi kuota).
- PUT JS (`updateApiKey`) menulis ulang banyak kolom
  dari merge `rowToKey` yang lossy. Rust hanya
  menangani baris yang kolom **di luar patch**-nya
  kanonis (penulisan-ulang JS = identik), sehingga
  UPDATE kolom patch Rust = keadaan DB akhir JS.
  Kolom yang ditimpa patch tidak perlu kanonis (nilai
  lama junk ditimpa persis JS). Baris non-kanonis di
  luar patch = fallback Node yang menjalankan
  normalisasi lossy-nya persis.
- Efek samping Node: audit `api_key.updated` detail
  `{id, fields: Object.keys(updateData)}` — dicerminkan
  lewat perluasan kanal invalidasi api-key yang sudah
  ada (`fields` = subhimpunan terurut rute di bawah).
  Tidak ada cache key in-memory (konsumen membaca DB
  segar per request), jadi perubahan langsung berlaku
  begitu COMMIT, sama seperti JS.
- Secret tidak disentuh: writer tidak pernah
  men-SELECT kolom `key`/`keyHash` untuk PUT.
  `keyPrefix` kosong (derivasi JS membaca kolom `key`
  legacy) = fallback Node, bukan membaca secret.

Branding tetap, Keybit/xiangchipi/Kei tetap mati,
pale-tide/hermes-orkut tidak disentuh, tidak menyalin
9router-rs, tanpa push/CI/aktivasi produksi. Kuota
15+15 tidak terpenuhi (satu agent, review adversarial
sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential lawan
JS hidup, gate = cargo test + clippy `-D warnings` +
fmt; traps JS: truthiness, urutan kunci integer-like
`Object.keys`, trim ECMAScript, `toLowerCase`,
JSON.stringify kanonis, integer aman 2^53, overflow
1e999 = Infinity JS) dan `api-contract-testing`
(klasifikasi + matriks di bawah).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard): CSRF (sec-fetch-site
cross-site / Origin beda host / Origin rusak -> 403) ->
mode publik `x-yur-public: 1` -> 404 -> auth (CLI token /
sesi penuh TOTP / requireLogin=false lokal murni) ->
route. Urutan sama persis batch mutasi sebelumnya;
tanpa token invalidasi sah / upstream bukan loopback
http = fallback Node sebelum tulis (gerbang jalur
tulis). Header guard/auth non-UTF8 = proxy Node. Body
cap 1 MiB sama seperti batch sebelumnya. Id path satu
segmen persis; kapital/trailing-slash/segmen tambahan
= proxy Node; `.`/`..`/backslash ditolak sidecar
existing; id >400 karakter = fallback (payload
invalidasi dibatasi 400).

### Urutan route PUT (route.js [id])
1. Parse JSON: rusak -> 500 `Failed to update key`
   (mendahului cek id). Body non-objek (`null`
   melempar saat destrukturisasi -> 500 JS; array/
   string/angka destrukturisasi jadi semua undefined
   -> update kosong + audit `fields: []`) = fallback
   Node, koersi tidak ditiru. Escape surrogate /
   nesting >100 / overflow eksponen (1e999 = Infinity
   JS, serde menolak) = fallback, bukan 500 bohong.
2. `getApiKeyById` tidak ada -> 404 `Key not found`,
   **mendahului semua validasi field**. Bentuk body di
   luar subset (kunci asing/kuota/reset, `{}`,
   `isActive` bukan boolean) = fallback Node sebelum
   tulis, jadi urutan 404-vs-400 JS tetap dijalankan
   Node apa adanya untuk bentuk itu.
3. `isActive` (bila ada): tanpa validasi JS (truthiness
   saat simpan). Subset Rust: boolean saja, selain itu
   fallback.
4. `access` (bila ada): `validateKeyAccessInput`
   -> 400 persis di bawah.
5. `keyGroup` (bila ada): bukan null dan (bukan string
   atau trim kosong) -> 400
   `keyGroup harus berupa string atau null`; nilai =
   null atau string ter-trim. (`""` = 400, beda
   keyTemplate.)
6. `keyTemplate` (bila ada): bukan null/`""` dan bukan
   string -> 400 `keyTemplate harus berupa string atau
   null`; `""`/null -> null (lepas templat); string
   lain (tanpa trim, whitespace saja termasuk) wajib
   ada di `keyTemplates` -> selain itu 404
   `templat "<name>" tidak ada`. Cek keberadaan ini
   mendahului validasi routingRules.
7. `routingRules` (bila ada): `validateRoutingRules`
   -> 400 persis skema batch #15; null / hasil kosong
   -> value null (hapus aturan).
8. `validateQuotaCaps(quotaInput)`: dalam subset
   quotaInput kosong (kunci kuota/asing sudah
   fallback di langkah bentuk), selalu ok. Urutan JS
   (kuota sesudah aturan) terjaga lewat fallback.
9. `updateApiKey(id, updateData)`: merge rowToKey +
   data, UPDATE kolom persis batch #11, audit
   `api_key.updated` `{id, fields}` dengan fields
   urutan sisip updateData rute: `isActive`, `access`,
   `keyGroup`, `keyTemplate`, `routingRules` (bukan
   urutan body). 200 `{key: rowToKey sesudah update}`
   tanpa `quotaUsage`.

### Nilai baru per field (kolom + respons)
- `isActive` boolean -> kolom 1/0, respons boolean.
- `access`: objek polos; kunci ekstra -> 400
  `access: unexpected field(s) <daftar Object.keys
  JS: integer-like dulu numerik, lalu urutan sisip>`;
  `restricted` bukan boolean -> 400
  `access.restricted must be a boolean`; `allow`
  absen = `[]`, bukan array / entri bukan string ->
  400 `access.allow must be an array of strings`;
  panjang mentah >200 -> 400
  `access.allow has more than 200 entries`; entri
  trim-nya >256 unit UTF-16 -> 400
  `access.allow entries must be at most 256
  characters`. Nilai = `{restricted, allow:
  normalizeAllowList}` (trim ECMAScript, buang kosong,
  dedupe case-insensitive ejaan pertama menang).
  Kolom: `accessRestricted` 1/0, `accessAllow`
  JSON.stringify(allow ternormalisasi) bila restricted
  else `"[]"` — allow yang dikirim saat restricted
  false dibuang persis JS, respons `{restricted:
  false, allow: []}`. Entri non-ASCII (toLowerCase
  Unicode JS vs Rust bisa bergeser) atau mengandung
  karakter kontrol (escape JSON.stringify `\b`/`\f`
  vs serde) = fallback sesudah cek 400 di atas.
- `keyGroup`: kolom/respons null atau string ter-trim.
- `keyTemplate`: kolom/respons null atau nama verbatim
  (tanpa trim) yang terverifikasi ada.
- `routingRules`: `validate_rules` batch #15 dipakai
  ulang persis (trim himpunan whitespace JS, dedup,
  maxPower range-sebelum-floor, koersi Number
  non-angka = fallback, kunci asing/budget dibuang,
  daftar kosong `allowCombos: []` dipertahankan).
  Value null -> kolom NULL, respons null. Objek ->
  kolom JSON.stringify value (urutan field
  allowCombos, allowModels, allowTiers, maxPower,
  defaultTier, contextCompression, chaosMode),
  respons objek yang sama. String ternormalisasi
  mengandung karakter kontrol = fallback (escape
  stringify beda byte).

### Baris kanonis di luar patch
Sama batch #11 untuk kolom yang tidak ditimpa patch:
`id` TEXT sama path; `name`/`machineId`/`createdAt`
TEXT atau NULL; `rpmLimit`/`tpmLimit`/kuota x6 NULL
atau integer aman; `keyPrefix` TEXT tak kosong;
`mustRotate` NULL atau integer. Khusus kolom patch
yang absen: `isActive` kolom 0/1 (2/NULL/junk ditulis
ulang JS jadi 0 — absen = fallback, ada di patch =
ditimpa boolean baru); access pasangan kanonis batch
#11; `keyGroup`/`keyTemplate` NULL atau TEXT tak
kosong; `routingRules` NULL atau TEXT parse-truthy
yang JSON.stringify JS-nya identik byte-per-byte.
Kolom yang ada di patch: nilai lama apa pun (termasuk
junk/BLOB) boleh, ditimpa persis JS. BLOB di kolom
yang dibaca untuk respons di luar patch = fallback.

### Templat: cek dalam transaksi
Keberadaan `keyTemplate` diperiksa writer di dalam
transaksi IMMEDIATE yang sama (kolom `keyTemplates`
persis skema; tabel hilang/kolom beda/error = tidak
pasti = fallback Node yang menjalankan JS apa adanya,
termasuk 500-nya). Ini lebih kuat dari JS (cek di
route, tulis belakangan): hasil Rust selalu salah satu
hasil interleaving JS yang mungkin (templat ada saat
tulis, atau 404), tidak pernah menulis menunjuk
templat yang sudah hilang di tengah transaksi.

## Klasifikasi kontrak (api-contract-testing)
Provider: PUT /api/keys/:id di belakang
dashboardGuard, konsumen dashboard (toggle, panel
access, panel aturan/grup/templat). Klasifikasi:
**bukan perubahan wire**. Subset provider Rust di
belakang flag tulis yang sama; bentuk di luar subset
aman tetap provider Node lama (fallback sebelum tulis)
sehingga kontrak longgar JS (koersi isActive, patch
kuota/reset/rpm/tpm, normalisasi lossy baris
non-kanonis, access non-ASCII) tidak berubah untuk
klien mana pun. Kontrak internal invalidasi diperluas
di bawah (v1 yang sama, `fields` subhimpunan terurut
rute); Rust+Node satu versi launcher; Node lama yang
hanya menerima `["isActive"]` = notify 400 fail-open
tercatat (mutasi commit, audit hilang), bukan korup.
Rollback = matikan `YUR_API_RUST_WRITE`.

## Kanal invalidasi (perluasan kanal api-key)
Endpoint sama `POST /api/yur/internal/api-key-invalidate`,
token per-proses yang sama, payload v1 kunci persis
per type tidak berubah kecuali `api_key.updated`
`fields`: array tak kosong yang merupakan subhimpunan
terurut persis dari `["isActive", "access", "keyGroup",
"keyTemplate", "routingRules"]` (urutan rute, tanpa
duplikat/asing/kosong — validator Node menolak selain
itu). Id 1..400. Node menerapkan `recordAuditEvent`
persis apiKeysRepo, dedupe eventId ring 1000 yang
sama. Payload tidak membawa key/hash/machineId/nilai
field apa pun (nama grup/templat/allow tidak keluar).
Dampak terburuk pemegang token: <redacted> — bukan baca/tulis DB,
bukan mengubah key sungguhan, bukan membocorkan
secret. Notify gagal sesudah COMMIT = respons sukses
tetap, log stderr tanpa token/secret; sisa jujur:
audit hilang (ring in-memory memang hilang saat
restart juga di jalur JS).

## Writer
Perluas `rust/yur-db/src/keys_writer.rs`: kontrak sama
writer sebelumnya (READ_WRITE tanpa CREATE, journal
wajib `wal` hanya dibaca, satu transaksi BEGIN
IMMEDIATE, kolom `apiKeys` persis 22, trigger
apiKeys/apiKeyQuotaUsage = fallback, id duplikat =
fallback, Fallback/Respond rollback, COMMIT ambigu =
Ambiguous tanpa fallback/notify, 500 generik route).
`UpdateActive` diganti `UpdatePatch`: daftar kolom
patch divalidasi writer sebelum tulis — hanya
`isActive`/`accessRestricted` (integer 0/1),
`accessAllow` (TEXT), `keyGroup`/`keyTemplate`/
`routingRules` (TEXT atau NULL), tak kosong, tanpa
duplikat; nama kolom dari allowlist statis, nilai
selalu parameter terikat. Baris dibaca terkunci tanpa
`key`/`keyHash`; keberadaan templat (bila diminta
pemanggil) dibaca di transaksi yang sama. Error tulis
sebelum commit (FK, CHECK, lock) = fallback aman.
COMMIT ambigu PUT: patch mungkin sudah berlaku,
pemanggil retry idempoten (nilai patch yang sama;
templat yang terhapus di antara retry bisa memberi
404 templat — kelas risiko yang sama ada di JS).

## Golden + matriks kontrak
Perluas `golden-api.mjs` (mock invalidasi api-key yang
sama; konstanta error/audit/UPDATE + pesan validasi
access/grup/templat diekstrak dari source JS hidup —
route [id], keyAccess.js, konstanta keyAccess,
apiKeysRepo — anti-drift; referensi rowToKey batch #11
dipakai ulang; kasus fallback lama batch #11 yang kini
sukses dicabut/dibalik):
- Sukses per field: access restricted (trim/dedupe
  case-insensitive, urutan ejaan pertama) + access
  unrestricted dengan allow terisi (tersimpan `"[]"`),
  keyGroup trim + null, keyTemplate ada + `""` lepas +
  null, routingRules penuh (trim/dedup/floor/field
  budget dibuang) + null hapus + `{}` jadi null +
  `allowCombos: []` dipertahankan: 200, isi = referensi
  rowToKey JS, kolom DB di luar patch identik
  byte-per-byte (kuota/rpm/tpm utuh), notify updated
  tepat satu + fields persis + tanpa secret.
- Sukses kombinasi: body urutan acak
  `{routingRules, keyGroup, isActive, access}` ->
  fields audit urutan rute; baris junk di kolom yang
  ditimpa patch (accessAllow rusak, routingRules
  rusak, keyGroup `""`, isActive 2) sukses menimpa.
- Error deterministik + urutan: id tidak ada 404
  mendahului access/grup/templat/aturan invalid;
  access 400 semua cabang (bukan objek, kunci ekstra
  termasuk urutan integer-like, restricted, allow
  tipe/entri, >200, entri >256); keyGroup 400
  (`""`/angka/objek); keyTemplate 400 angka + 404
  templat tidak ada (termasuk nama whitespace) yang
  mendahului routingRules invalid; access 400
  mendahului templat 404; routingRules 400 cabang
  utama; nol notify, DB utuh, tanpa fallback.
- Guard: CSRF cross-site sebelum auth, anon 401, CLI
  token lolos, mode publik 404 + CSRF duluan, flag
  tulis mati fallback, token absen fallback, notify
  gagal 200 tetap + DB berubah.
- Fallback (DB utuh, nol notify): kuota/reset/rpm/tpm/
  name/kunci asing bersama field sah, `{}`, isActive
  angka, non-objek, surrogate, overflow 1e999,
  access non-ASCII/kontrol, maxPower string, baris
  non-kanonis di luar patch (isActive 2 tanpa isActive
  di patch, accessAllow belum normalize tanpa access
  di patch, routingRules rusak tanpa aturan di patch,
  kuota teks, keyPrefix kosong), trigger.
- Konkurensi: dua PUT field berbeda bersamaan
  dua-duanya 200 dan kedua patch bertahan; PUT access
  + DELETE bersamaan tanpa 500.
Unit JS `api-key-invalidate.test.js`: fields
subhimpunan terurut rute diterima + audit persis;
kosong/duplikat/asing/urutan salah ditolak; created/
deleted tidak berubah.
Unit Rust keys_mut + writer: klasifikasi body subset,
validasi access/grup/templat/aturan + urutan error,
kanonis per kolom patch/absen, respons rowToKey,
payload invalidasi fields, writer UpdatePatch
allowlist/tipe/duplikat, templat ada/tidak
ada/tabel hilang, secret tidak di-SELECT.

## Di luar batch
PUT kuota/reset/rpm/tpm/name/machineId, enforcement/
reset budget-per-key, access non-ASCII, aktivasi
produksi, push/CI, tes HP, single binary final.
Sisa sesudah batch: 203 route-method asli; subset PUT
keys tersisa kuota/reset/rpm/tpm.
