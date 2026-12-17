# Spec batch API Rust #15 — key-templates aman (18 Des 2026)

## Konteks + pilihan batch
Di atas `2b2fa289` (GET by id keys/providers/proxy-pools,
golden 959/959; 211 route-method asli sisa). Batch ini
mengambil seluruh keluarga key-templates (5 route-method):
`GET /api/key-templates`, `POST /api/key-templates`,
`GET /api/key-templates/:name`,
`PUT /api/key-templates/:name`,
`DELETE /api/key-templates/:name`, di sidecar belakang
flag yang sudah ada: GET hanya `YUR_API_RUST=1`, mutasi
`YUR_API_RUST=1` + `YUR_API_RUST_WRITE=1` (di atas
`YUR_SIDECAR=1`, default mati). Tanpa token invalidasi /
upstream loopback / notify: route+repo JS tanpa audit
dan tanpa cache (konsumen `getEffectiveKeyRules` +
cek templat di route keys membaca DB segar tiap
request), jadi tidak ada kanal baru — pola batch #7
models alias/disabled. Flag API mati = proxy Node
persis lama; flag tulis mati = GET tetap Rust, mutasi
Node. Branding tetap, budget-per-key tetap mati
(templat hanya aturan routing; field kuota/budget apa
pun di body dibuang persis `validateRoutingRules` JS,
tidak ada enforcement/penghitungan/reset/kuota yang
dibaca atau ditulis), Keybit/xiangchipi/Kei tetap mati,
pale-tide/hermes-orkut tidak disentuh, tidak menyalin
9router-rs, tanpa push/CI/aktivasi produksi. Kuota
15+15 tidak terpenuhi (satu agent, review adversarial
sendiri, dinyatakan jujur).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit = keluarga key-templates,
perilaku termasuk bug dipertahankan — bentuk di luar
subset fallback Node yang menjalankan JS apa adanya,
diff = golden differential lawan referensi JS hidup,
gate = cargo test + clippy `-D warnings` + fmt) dan
`api-contract-testing` (klasifikasi + matriks di bawah;
konsumen = dashboard endpoint berauth, kontrak =
route.js + keyTemplatesRepo.js + validateRoutingRules
hidup, bukan skema dokumentasi).

Sengaja tetap Node: method selain GET/POST pada list
dan selain GET/PUT/DELETE pada `:name`
(PATCH/HEAD/OPTIONS Node), subpath di bawah `:name`,
kapital/trailing-slash/path ter-encode, dan semua
bentuk di luar subset aman di bawah (fallback sebelum
jawab/tulis; body mutasi di-replay utuh ke Node).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard; `/api/key-templates`
bukan PROTECTED_API_PATHS/LOCAL_ONLY/ALWAYS_PROTECTED
tetapi deny-by-default `/api/*`): CSRF mutasi dulu
(`sec-fetch-site: cross-site` / Origin beda host /
Origin invalid -> 403) -> mode publik
`x-yur-public: 1` (YUR_PUBLIC_MODE=1) -> 404
`{error:"Not found"}` -> auth (CLI token / sesi penuh
TOTP / `requireLogin=false` lokal murni) -> 401
`{error:"Unauthorized"}` -> route. Auth mendahului
eksistensi + validasi body. Query diabaikan semua
handler. Respons `Vary: Origin`, tanpa
`Cache-Control: no-store` (route JS tidak menyetelnya).
Error DB JS = 500 `Failed to list|create|fetch|update|
delete key template(s)`; Rust tidak membuat 500 baru
selain cermin deterministik di bawah — DB/skema/bentuk
tidak pasti = fallback Node yang mereproduksi JS
persis.

Nama segmen `:name`: satu segmen mentah, percent-decode
sekali (param Next), lalu handler JS
`decodeURIComponent(name)` LAGI. Subset Rust hanya nama
hasil decode pertama yang tidak mengandung `%` (decode
kedua = identitas), `/`, `\`, U+FFFD, karakter kontrol,
dan bukan `.`/`..`; selain itu proxy Node (double-decode
+ URIError nama ber-`%` diputuskan JS apa adanya —
templat `100%` memang 500 di JS, tidak diperbaiki
diam-diam). `+` literal bukan spasi. Backslash/dot =
penolakan traversal sidecar existing 404 tanpa proxy
(parser WHATWG upstream menormalisasi `\` jadi `/`).
Header guard/auth ganda atau nilai header non-UTF8 =
fallback. Body mutasi cap 1 MiB pola batch mutasi
sebelumnya (Content-Length lebih = proxy streaming
utuh; chunked lebih = 413 satu-satunya deviasi wire
yang sudah ada).

`rowToTemplate`: urutan kunci persis
`id, name, rules, createdAt, updatedAt`;
`rules = parseJson(row.rules, {}) || {}` (string JSON
objek/array/skalar truthy apa adanya, rusak/null/0/
false/"" -> `{}`, kolom bukan string dikembalikan apa
adanya lalu `|| {}`), skalar kolom lain apa adanya.

### GET /api/key-templates (`{templates}`)
`SELECT * FROM keyTemplates ORDER BY name ASC` (kolasi
BINARY kolom apa adanya) -> rowToTemplate semua baris.
Satu baris bentuk tak tercerminkan = fallback seluruh
list (tidak menjawab setengah).

### GET /api/key-templates/:name (`{template}` / 404)
`getKeyTemplateByName`: nama kosong -> null (tak
tercapai dari segmen), `WHERE name = ?`; tidak ada ->
404 `{error:"Templat tidak ditemukan"}`. Duplikat nama
(skema adversarial tanpa UNIQUE) = fallback (urutan
`db.get` JS tak dispesifikasikan).

### POST /api/key-templates (201 `{template}`)
Urutan JS: parse body (rusak -> 500
`Failed to create key template`; body `null` ->
destrukturisasi throw -> 500 sama; body array/skalar
-> `name` undefined -> 400) -> `name` wajib string
trim-tak-kosong selain itu 400
`{error:"name wajib diisi"}` -> `validateRoutingRules
(rules ?? null)` gagal -> 400 error validasi ->
insert `{id: uuidv4, name: name.trim(), rules:
value || {}, createdAt = updatedAt = now ISO}` ->
re-read by id. Nama duplikat (UNIQUE) -> 409
`{error:"nama templat sudah dipakai"}`. Kunci body
asing di luar `{name, rules}` = fallback subset
(JS mengabaikannya; Node yang menjawab).

### PUT /api/key-templates/:name (`{template}` / 404)
Urutan JS: lookup nama dulu (404 mendahului parse
body!) -> parse body (rusak/`null` -> 500
`Failed to update key template`; array/skalar ->
patch kosong) -> `body.name !== undefined`: wajib
string trim-tak-kosong (400 sama), patch.name = trim
-> `body.rules !== undefined`:
`validateRoutingRules(body.rules)` (null sah -> value
null), gagal 400 -> `updateKeyTemplate(id, patch)`
transaksi: merged = `{...rowToTemplate(row), ...patch}`,
`UPDATE SET name, rules = stringifyJson(merged.rules
|| {}), updatedAt = now WHERE id`, re-read. Jadi PUT
rename-saja/patch-kosong MENULIS ULANG rules tersimpan
ternormalisasi (urutan kunci integer-like JS, skalar/
array apa adanya, falsy -> `{}`) + updatedAt baru.
Rename ke nama templat lain -> UNIQUE 409; rename ke
nama sendiri sah. Key yang menunjuk nama lama TIDAK
ikut diganti JS (yatim) — dicerminkan, tidak
di-cascade. Kunci body asing = fallback subset.

### DELETE /api/key-templates/:name (`{message}`)
Lookup nama (404 sama) -> `deleteKeyTemplate(id)`.
BUG JS dipertahankan lewat fallback, bukan dicerminkan
di Rust dan bukan diperbaiki: route memeriksa
`res.ok && res.reason === "in_use"` padahal repo
mengembalikan boolean, jadi blokir in-use 409 tidak
pernah jalan dan templat yang masih dipakai key tetap
terhapus dengan 200 `{message:"Templat dihapus"}`.
Subset Rust hanya menghapus bila TIDAK ada
`apiKeys.keyTemplate = nama`; masih dipakai = fallback
Node yang menjalankan JS apa adanya (hasil teramati
sama, bug tidak dikodifikasi di Rust). Body DELETE
diabaikan persis JS.

### validateRoutingRules (cermin fallback JS/native)
`null`/absen -> `{ok, value:null}`; bukan objek/array
-> 400 `aturan routing harus berupa objek`. Urutan
cek + error pertama menang: allowCombos, allowModels
(null/absen lewati; bukan array / entri bukan string /
entri trim-kosong -> 400 `<field> harus berupa daftar
string`; hasil trim + dedup exact urutan pertama),
allowTiers (bukan array / entri di luar
light/medium/heavy -> 400; dedup), maxPower
(null/absen lewati; angka finite 1..10 selain itu 400
`maxPower harus 1-10`, hasil `Math.floor`; BUKAN angka
= fallback — koersi `Number("5")`/`Number(true)` JS
tidak dicerminkan), defaultTier, contextCompression
(off/lite/dedup/trim), chaosMode
(off/timeout/error-500/slow/garbage) — enum salah ->
400 masing-masing. Kunci rules asing dibuang persis JS
(termasuk field kuota/budget). Urutan kunci hasil:
allowCombos, allowModels, allowTiers, maxPower,
defaultTier, contextCompression, chaosMode; hasil
kosong -> value null. Trim = himpunan whitespace JS
persis (termasuk U+FEFF/NBSP/Zs/LS/PS, tanpa U+0085),
bukan `char::is_whitespace` Rust. Batas subset:
nama/entri >4000 unit UTF-16 atau daftar >1000 entri
= fallback (bukan 400 baru); nama segmen mutasi
>4000 juga fallback (GET nama panjang tetap lookup).

### Subset aman bersama (di luar = fallback sebelum jawab/tulis)
- Baca: kolom eksplisit `id, name, rules, createdAt,
  updatedAt`; BLOB / integer |x|>2^53-1 / REAL
  non-finite di kolom terpilih = fallback. Teks rules
  JSON: nesting >100, escape surrogate, eksponen
  overflow `1e999` = fallback; angka hasil akhir tidak
  aman JS (integer >2^53-1, -0 bersarang) = fallback.
  Tabel/kolom hilang = fallback. Kolom ekstra tabel
  diabaikan baca (SELECT eksplisit = SELECT * JS untuk
  rowToTemplate).
- Tulis: satu transaksi WAL `BEGIN IMMEDIATE`, kolom
  keyTemplates persis schema.js (nama+urutan), nol
  trigger keyTemplates (+ apiKeys untuk cek in-use
  DELETE), baris target/nama dibaca ulang di dalam
  transaksi (keputusan atas keadaan terkunci),
  paling banyak satu INSERT/UPDATE/DELETE, COMMIT.
  Respond/Fallback = rollback tanpa tulis. Commit
  ambigu = 500 generik route tanpa fallback (POST bisa
  menggandakan; PUT/DELETE idempoten untuk retry).
  Error tulis sebelum commit (termasuk UNIQUE tak
  terduga) = rollback + fallback aman. Id POST =
  uuid v4 pola combos; timestamp ISO ms pola existing.
  Duplikat nama/id di dalam transaksi = fallback
  kecuali 409 deterministik nama tunggal yang sudah
  ada (POST/rename PUT persis UNIQUE JS).
- Body JSON nesting >100 / escape surrogate / eksponen
  overflow `1e999` (Infinity JS vs serde menolak) =
  fallback, bukan 500.
- Tidak membaca/menulis tabel kuota, kolom kuota key,
  secret key/keyHash (cek in-use hanya
  `apiKeys.keyTemplate`), provider, atau jaringan.

## Klasifikasi kontrak (api-contract-testing)
Kompatibel persis, bukan ekstensi: status
(200/201/400/401/403/404/409), envelope
(`{templates}`/`{template}`/`{message}`/`{error}`),
urutan kunci, nullability, dan pesan error Indonesia
sama dengan provider JS hidup untuk subset; di luar
subset provider JS sendiri yang menjawab (fallback),
jadi tidak ada divergensi yang bisa diamati konsumen
dashboard. Tidak ada field ditambah/dihapus; khusus
field budget/kuota TIDAK ditambahkan ke templat.
Konsumen lama/baru sama (satu dashboard endpoint).

## Matriks tes
Golden differential (sidecar hidup, mock Node =
penanda fallback, referensi JS ditulis ulang dari
route/repo/validateRoutingRules hidup + konstanta
source diekstrak): list urut nama + rules
objek/rusak/skalar/array/falsy persis ref, GET by name
+ 404, anon 401 mendahului 404/400, CLI token,
requireLogin=false lokal, mode publik 404, CSRF
403 mendahului publik/auth, flag API mati fallback,
flag tulis mati GET Rust + mutasi fallback, token
invalidasi absen mutasi tetap Rust + nol notify,
query diabaikan, PATCH/HEAD/OPTIONS/kapital/trailing/
subpath fallback, nama spasi/plus/unicode ditemukan,
nama `%`/`%2F`/`%00`/UTF-8 rusak fallback +
`%5C`/`..` 404 sidecar, header ganda/non-UTF8
fallback, BLOB/huge/surrogate/overflow/deep rules
fallback, duplikat nama fallback, tabel hilang
fallback.
POST: sukses 201 trim+dedup+floor+urutan kunci +
baris DB persis, rules absen/null/kosong -> `{}`,
nama kosong/bukan string 400, tiap error validasi
400 (objek/daftar/tiers/maxPower/enum), maxPower
string fallback, body rusak/null 500, body
array/skalar 400, kunci asing fallback, duplikat 409,
field budget dibuang.
PUT: rename+rules, patch kosong/array updatedAt +
rules ternormalisasi, rename-saja rules skalar utuh,
rules null -> `{}`, 404 mendahului body rusak, nama
kosong 400, validasi 400, rename duplikat 409, rename
sendiri 200, key penunjuk nama lama yatim persis JS,
kunci asing/maxPower string fallback tanpa tulis.
DELETE: sukses + baris hilang, 404, masih dipakai
fallback (baris TIDAK dihapus Rust; mock Node =
penanda, JS hidup yang akan menghapus), body diabaikan.
Unit Rust: shaping template + validateRoutingRules
semua cabang + js_trim FEFF/NEL, body shape
POST/PUT, writer insert/update/delete/in-use/duplikat/
trigger/kolom ekstra/bukan WAL.

## Bukti yang dituntut sebelum commit
Golden lama 959 tetap hijau + kasus batch ini;
sidecar + yur-db cargo test, fmt, clippy
`-D warnings`; review adversarial sendiri (auth/CSRF/
publik urutan, 404 PUT mendahului parse, bug in-use
tidak dikodifikasi/diperbaiki, budget tidak disentuh,
fallback tidak menulis/menjawab setengah, rename tidak
cascade); commit lokal saja.

## Hasil
Golden lawan JS hidup 1000/1000 (959 lama + 41 cek
batch ini), sidecar unit 85/85, yur-db 35+5, fmt +
clippy `-D warnings` kedua crate bersih. Review
adversarial sendiri: urutan CSRF -> publik -> auth,
auth mendahului 404/400, PUT 404 mendahului parse
body, bug in-use DELETE tidak dikodifikasi dan tidak
diperbaiki (in-use fallback Node), field budget
dibuang tanpa disentuh, fallback tidak menulis/
menjawab setengah, rename tidak cascade ke key,
overflow body `1e999` fallback bukan 500, maxPower
10.9 ditolak persis JS (range sebelum floor).

## Di luar batch
PUT providers priority/name/apiKey/PSD/proxy, PUT keys
access/grup/templat/aturan/kuota/reset, pricing,
models catalog/test + GET/PUT /api/models, usage lain,
OAuth/auth mutasi, cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB, single
binary final, aktivasi produksi, push/CI, tes HP.
Sisa sesudah batch: 206 route-method asli.
