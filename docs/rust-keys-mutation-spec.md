# Spec batch mutasi API Rust #5 — POST /api/keys create name-only paling aman (18 Des 2026)

## Konteks + pilihan batch
Di atas `b105b410` (create provider-nodes/proxy-pools,
golden 396/396). Batch ini mengambil mutasi keys yang
paling aman: **create saja, body `{name}` saja** —
`POST /api/keys` di sidecar belakang flag yang sama
`YUR_API_RUST_WRITE=1` di atas `YUR_API_RUST=1` di atas
`YUR_SIDECAR=1`, default mati.

Alasan subset ini yang paling aman:

- Satu INSERT satu baris `apiKeys` dalam transaksi WAL
  IMMEDIATE, persis kolom yang ditulis `createApiKey` JS.
  Tidak ada merge baris lama, tidak menghapus apa pun.
- **Budget-per-key tidak dihidupkan dan tidak disentuh:**
  field kuota apa pun (`quotaTokenDaily`, …,
  `quotaIdrMonthly`), `resetQuotaUsage`, `rpmLimit`/
  `tpmLimit` di body = kunci asing = fallback Node
  sebelum tulis. Baris hasil Rust selalu kuota NULL
  (= tanpa batas, sama seperti create name-only JS) dan
  tidak ada enforcement baru di mana pun. GET keys Rust
  batch API #5 tetap baca-saja `quotaUsage`.
- Sengaja di luar batch (tetap Node utuh): PUT
  `/api/keys/:id` (isActive/access/keyGroup/keyTemplate/
  routingRules/kuota/reset — `updateApiKey` menulis ulang
  banyak kolom dari merge `rowToKey`), DELETE (menghapus
  baris + `apiKeyQuotaUsage`), GET by id, dan create
  dengan `keyGroup`/`keyTemplate`/`routingRules`/kuota.
  Catatan perilaku JS yang dipertahankan lewat fallback:
  create berpatch yang gagal validasi grup/templat/aturan
  meninggalkan key terlanjur terbuat (hanya kegagalan
  kuota yang menghapusnya) — Rust tidak meniru bug itu,
  Node yang menjalankannya persis.
- Efek samping Node: `createApiKey` mencatat audit
  `api_key.created` detail `{id, name}` — dicerminkan
  lewat kanal invalidasi baru di bawah. Tidak ada cache
  key in-memory yang perlu diinvalidasi: `validateApiKey`,
  `getApiKeyByKey`, `findApiKeyByHash` membaca DB segar
  per request (cache `rateLimit` hanya untuk defaults
  global, bukan daftar key), jadi key baru langsung sah
  begitu COMMIT, sama seperti jalur JS.
- Payload dashboard nyata terverifikasi subset:
  EndpointPageClient mengirim persis `{name}` (create
  manual + auto-provision "Default Key").

Branding tetap, Keybit/xiangchipi/Kei tetap mati,
pale-tide/hermes-orkut tidak disentuh, tidak menyalin
9router-rs, tanpa push/CI/aktivasi produksi. Kuota
15+15 tidak terpenuhi (satu agent, review adversarial
sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential lawan
JS hidup, gate = cargo test + clippy `-D warnings` +
fmt; unit sidecar sudah ada, bukan bridge baru; traps
JS: trim ECMAScript, truthiness, base64url, sha256) dan
`api-contract-testing` (klasifikasi + matriks di bawah).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard): CSRF (sec-fetch-site
cross-site / Origin beda host / Origin rusak -> 403) ->
mode publik `x-yur-public: 1` -> 404 -> auth (CLI token /
sesi penuh TOTP / requireLogin=false lokal murni) ->
route. Urutan sama persis batch mutasi #1-#4. Body cap
1 MiB, chunked > cap = 413 (deviasi wire yang sama
seperti batch sebelumnya), Content-Length > cap = proxy
streaming Node. Tanpa token invalidasi sah / upstream
bukan loopback http = fallback Node sebelum tulis.

### POST /api/keys (route.js + apiKeysRepo.createApiKey)
Urutan route: parse JSON (rusak -> 500
`Failed to create key`) -> destrukturisasi
`{name, keyGroup, keyTemplate, routingRules, ...quota}`
-> `!name` -> 400 `Name is required` -> `machineId =
getConsistentMachineId()` -> `createApiKey(name,
machineId)` -> patch opsional (di luar subset) ->
respons 201 `{key, name, id, machineId}` urutan kunci
persis itu.

`createApiKey`: id uuid v4; key plaintext
`sk-yur-` + `randomBytes(32).toString("base64url")`
(43 karakter, tanpa padding); INSERT kolom persis
`(id, key, name, machineId, isActive, createdAt,
accessRestricted, accessAllow, rpmLimit, tpmLimit,
keyHash, keyPrefix)` dengan `key = "hash:" +
sha256hex(key)`, `keyHash = sha256hex(key)`,
`keyPrefix = key.slice(0, 12)`, `isActive = 1`,
`accessRestricted = 0`, `accessAllow = "[]"` (dari
`keyAccessToColumns(KEY_ACCESS_UNRESTRICTED)`),
`rpmLimit = tpmLimit = NULL`, `createdAt` ISO ms UTC.
Kolom lain (keyGroup/keyTemplate/routingRules/kuota x6)
NULL, `mustRotate` default 0. Audit `api_key.created`
detail `{id, name}`. Nama **tidak di-trim** JS: `"   "`
lolos dan tersimpan apa adanya; duplikat nama sah
(tidak ada cek unik).

`getConsistentMachineId()` (machineId.js): raw =
`DATA_DIR/machine-id` dibaca + trim (cache per proses;
file hilang -> `machineIdSync()`/uuid acak lalu ditulis
mode 0600); hasil = `sha256hex(raw + salt).slice(0, 16)`
dengan salt = `process.env.MACHINE_ID_SALT ||
"endpoint-proxy-salt"`.

Subset aman Rust (di luar = fallback Node sebelum
tulis):
- Body objek polos, kunci subset `{name}` persis.
  Kunci asing apa pun (termasuk kuota/grup/templat/
  aturan/access/rpm/tpm/reset) = fallback. Non-objek =
  fallback (destrukturisasi JS longgar: `"abc"`/`[1]`/
  `null` menghasilkan name undefined -> 400 JS, tapi
  Rust tidak meniru koersi itu). Escape surrogate /
  nesting >100 = fallback. JSON rusak = 500 generik
  route (cermin batch sebelumnya).
- `name` absen/null/`""` = 400 `Name is required`
  deterministik (cermin `!name`). `name` string tak
  kosong (termasuk whitespace saja) = tersimpan
  verbatim tanpa trim. `name` tipe lain (angka/boolean/
  objek/array, truthy maupun falsy) = fallback (koersi
  SQLite/JS tidak ditiru).
- Nama >4000 unit UTF-16 = fallback (payload
  invalidasi audit dibatasi; fallback menjaga audit
  tidak hilang diam-diam, pola node batch #4).
- machineId: Rust membaca `DATA_DIR/machine-id` segar,
  trim ECMAScript persis (`js_trim` batch #4, bukan
  `str::trim` Rust yang beda di U+0085/U+FEFF), salt
  dari env `MACHINE_ID_SALT` (kosong = default
  `endpoint-proxy-salt`, cermin `||` JS). Launcher
  meneruskan `MACHINE_ID_SALT` ke sidecar hanya saat
  `YUR_API_RUST_WRITE=1` (sebelumnya tidak diteruskan:
  salt kustom operator akan membuat machineId Rust
  menyimpang dari Node — temuan adversarial batch ini).
  File hilang/kosong/bukan UTF-8 = fallback Node (JS
  yang membuat raw id + menulis file; Rust tidak
  menulis file machine-id). Sisa jujur: Node men-cache
  raw id per proses; file yang diganti eksternal saat
  Node hidup membuat Rust membaca nilai baru sedangkan
  Node tetap nilai lama sampai restart (kelas yang sama
  dengan `expected_cli_token` batch API #2).
- Entropi key: `getrandom` OS CSPRNG langsung (crate
  sudah ada di Cargo.lock transitif; kini dependensi
  langsung yur-sidecar), 32 byte. Gagal entropi =
  fallback Node sebelum tulis — **tidak ada** cadangan
  lemah waktu/pid/hash untuk secret (beda dari uuid id
  yang bukan rahasia). base64url tanpa padding persis
  `Buffer.toString("base64url")`.
- Secret tidak keluar: plaintext key hanya di respons
  201 ke pemanggil terauth (persis JS, satu-satunya
  kesempatan melihatnya), tidak pernah dilog, tidak di
  payload invalidasi, tidak di GET. Hash tidak pernah
  keluar: tidak di respons, tidak di invalidasi, tidak
  dilog; golden hanya memeriksa kesetaraan hash sebagai
  boolean, tidak mencetak nilai key/hash (termasuk saat
  check gagal).

Satu deviasi wire disengaja: respons 201 membawa
`Cache-Control: no-store` (route JS tidak memasangnya).
Respons berisi secret plaintext; header tambahan
kompatibel untuk semua konsumen dashboard dan menutup
cache bersama. Dicatat sebagai hardening, bukan
diklaim cermin JS.

## Klasifikasi kontrak (api-contract-testing)
Provider: POST /api/keys di belakang dashboardGuard,
konsumen dashboard (form tambah key + auto-provision).
Klasifikasi: **bukan perubahan wire** selain header
no-store di atas. Subset provider Rust di belakang flag
tulis yang sama; bentuk di luar subset aman tetap
provider Node lama (fallback sebelum tulis) sehingga
kontrak longgar JS (koersi tipe, patch grup/templat/
aturan/kuota, bug key-terlanjur-terbuat) tidak berubah
untuk klien mana pun. Kontrak internal invalidasi baru
`v:1` di bawah; Rust+Node satu versi launcher; Node lama
tanpa endpoint = notify 404 fail-open tercatat (mutasi
commit, audit hilang), bukan korup. Rollback = matikan
`YUR_API_RUST_WRITE`.

## Kanal invalidasi (baru, pola combos/settings/node)
`POST /api/yur/internal/api-key-invalidate`, token
per-proses yang sama, payload v1 kunci persis
`{v, eventId, type: "api_key.created", id, name}`
(name 1..4000 unit UTF-16, id 1..400). Node menerapkan
`recordAuditEvent` persis apiKeysRepo, dedupe eventId
ring 1000. Pengecualian guard sempit sesudah CSRF +
mode publik, hanya POST path persis + token sah; route
memeriksa token lagi. Klien tidak bisa mencapai
endpoint lewat sidecar (bukan path proxy -> 404).
Payload tidak membawa key/hash/machineId.
Dampak terburuk pemegang token: satu entri audit palsu
`api_key.created` — bukan baca/tulis DB, bukan membuat
key, bukan membocorkan secret.
Notify gagal sesudah COMMIT = respons 201 tetap, log
stderr tanpa token/secret; sisa jujur: audit hilang
sampai restart (ring in-memory memang hilang saat
restart juga di jalur JS).

## Writer
`rust/yur-db/src/keys_writer.rs`: kontrak sama writer
sebelumnya (READ_WRITE tanpa CREATE, journal wajib
`wal` hanya dibaca, satu transaksi BEGIN IMMEDIATE,
kolom tabel `apiKeys` persis skema 22 kolom, paling
banyak satu INSERT, Fallback/Respond rollback, COMMIT
ambigu = Ambiguous tanpa fallback/notify, 500 generik
route). INSERT polos: tabrakan uuid/key/keyHash unik
praktis mustahil dan error insert sebelum commit =
fallback aman (Node membuat key baru), bukan menimpa
baris orang. COMMIT ambigu: baris mungkin ter-commit
tetapi plaintext tidak sampai ke pemanggil — key aktif
yatim yang tidak diketahui siapa pun (DB hanya hash);
pemanggil retry membuat key lain. Kelas risiko yang
sama ada di JS (crash sesudah INSERT sebelum respons),
dicatat jujur, bukan disembunyikan.

## Golden + matriks kontrak
Perluas `golden-api.mjs` (mock invalidasi api-key
terpisah; konstanta prefix `sk-yur-`, salt default, dan
bentuk INSERT diekstrak dari source JS hidup —
apiKeysRepo.js + machineId.js — anti-drift; referensi
machineId/hash/base64url dihitung node:crypto hidup):
- Sukses: name biasa (201, urutan kunci
  key/name/id/machineId, format key `sk-yur-` + 43
  base64url, id uuid v4, machineId = referensi JS),
  baris DB persis (key `hash:`+sha256(key) sebagai
  boolean, keyHash cocok boolean, keyPrefix 12 awal,
  isActive/access/rpm/tpm/kuota/group/template/rules/
  mustRotate persis create JS), notify audit tepat satu
  + token + tanpa cookie + payload tanpa key/hash,
  GET list Rust melihatnya dengan `key: null` dan tanpa
  hash/plaintext di body, nama whitespace verbatim,
  duplikat nama dua-duanya 201 key beda.
- Salt kustom: sidecar dengan `MACHINE_ID_SALT` kustom
  menghasilkan machineId referensi salt itu; salt kosong
  = default.
- Error deterministik: name absen/null/"" 400 persis,
  JSON rusak 500 generik, nol notify, DB utuh.
- Guard: CSRF cross-site/Origin beda sebelum auth,
  anon 401, CLI token 201, requireLogin=false lokal
  201, mode publik 404 + CSRF duluan, flag tulis mati
  fallback, token absen fallback, notify gagal 201
  tetap + DB ada, endpoint internal via sidecar 404.
- Fallback (DB utuh, nol notify): kunci asing termasuk
  kuota (`quotaTokenDaily`), keyGroup, routingRules,
  access, resetQuotaUsage; name angka/boolean/objek;
  non-objek; surrogate; kapital/trailing-slash path;
  nama >4000; machine-id file hilang (fallback, file
  tidak dibuat Rust).
- Konkurensi: dua POST bersamaan dua-duanya 201,
  id+key beda.
Unit JS `api-key-invalidate.test.js`: payload ketat,
audit persis, dedupe, token salah 403, name/id invalid
400, payload berkey/hash ditolak (kunci tidak persis).
Unit JS sidecar-launcher: `MACHINE_ID_SALT` hanya
diteruskan saat flag tulis nyala.
Unit Rust keys_mut + writer: klasifikasi body, nama
verbatim/400/fallback, base64url vektor JS, format key,
machineId salt default/kustom/kosong, skema kolom
ekstra/BLOB fallback writer, tabrakan unik fallback.

## Di luar batch
PUT/DELETE/GET-by-id keys, create berpatch
(grup/templat/aturan/kuota/access/rpm/tpm), enforcement
budget-per-key, migrasi legacy plaintext, aktivasi
produksi, push/CI, tes HP, single binary final.
