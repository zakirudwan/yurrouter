# Spec batch API Rust #17 — PUT providers priority/name aman (18 Des 2026)

## Konteks + pilihan batch
Di atas `9b5d8db7` (pricing batch API #16, golden
1043/1043; 203 route-method asli sisa). Batch ini
**memperluas subset PUT `/api/providers/:id`** yang
sudah ada dari batch #12 (`{isActive: boolean}` saja)
menjadi subset `{isActive?, priority?, name?}` —
minimal satu kunci, kombinasi apa pun dari ketiganya —
di sidecar belakang flag yang sama
`YUR_API_RUST_WRITE=1` di atas `YUR_API_RUST=1` di atas
`YUR_SIDECAR=1`, default mati. Bukan route-method baru:
sisa route-method asli tetap 203 sesudah batch ini;
yang menyusut adalah sisa subset PUT providers
(apiKey/PSD/proxy/pool/globalPriority/defaultModel/
testStatus/lastError tetap Node).

Alasan subset ini yang paling aman berikutnya:

- Payload dashboard nyata terverifikasi subset:
  `handleSwapPriority` (ConnectionsCard + halaman
  provider) mengirim persis `{priority: index}` integer
  0-based dua PUT bersamaan; toggle `{isActive}` sudah
  Rust. Form edit penuh (name+apiKey+priority+
  proxyPoolId+PSD) tetap Node utuh karena apiKey/PSD/
  pool di luar subset; `{name}` tunggal adalah bentuk
  rename murni yang kontraknya di bawah.
- **Rust hanya UPDATE kolom patch + `updatedAt`** (plus
  UPDATE `priority` sibling hasil reorder bila priority
  ada): kolom `data`/envelope tidak disentuh
  byte-per-byte, persis kunci batch #12. Untuk baris
  kanonis batch #12 hasil akhir teramati upsert penuh JS
  identik (re-enkripsi JS hanya rotasi salt/iv acak).
- **Priority memicu `reorderInTx` JS** sesudah upsert:
  seluruh pool se-provider dinomori ulang 1..N urut
  `(priority || 0)` naik lalu `updatedAt` turun (sort
  stabil). Target ikut pool dengan priority diminta +
  `updatedAt` baru (`now`), sibling dengan nilai lama.
  Respons membawa **priority diminta apa adanya**
  (merged sebelum reorder), walau DB ternormalisasi
  beda — mis. `{priority: 99}` respons 99, DB jadi N;
  `{priority: 0}` dashboard respons 0, DB jadi 1.
  Perbedaan respons-vs-DB ini kontrak JS, dicerminkan
  persis + golden, bukan "diperbaiki".
- **Name tanpa cek unik di JS PUT**: rename boleh
  duplikat nama apikey se-provider (409 hanya di
  create), boleh kosong, boleh null (kolom NULL).
  Dicerminkan persis; Rust tidak menambah aturan baru
  yang mengubah kontrak, dan fallback pun hanya
  memindahkan duplikat yang sama ke Node.
- Efek samping Node: PUT **tanpa audit** (route +
  `updateProviderConnection` tidak memanggil
  `recordAuditEvent`, untuk priority/name sama seperti
  isActive) dan tanpa cache koneksi in-memory (konsumen
  membaca DB segar per request), jadi **nol notify /
  nol kanal invalidasi baru**. Gerbang token invalidasi
  + upstream loopback tetap berlaku seragam dengan
  batch mutasi lain (tanpa token = fallback Node
  sebelum tulis, perilaku tetap benar) — token adalah
  gerbang masuk jalur tulis Rust, bukan berarti ada
  event untuk dikirim.
- Secret tidak keluar: dekripsi `data` target di memori
  hanya untuk respons + cek kanonis (jalur batch #12),
  respons strip empat field persis
  `toProviderConnectionResponse`, kolom `data` sibling
  tidak pernah di-SELECT untuk reorder (hanya
  id/priority/updatedAt), payload/log tanpa secret/
  nama/envelope. Master secret tidak pernah dibuat
  Rust; dekripsi gagal = state error = fallback Node.

Branding tetap, budget-per-key tetap mati (tidak
disentuh), Keybit/xiangchipi/Kei tetap mati (tidak
dihidupkan; baris lama provider apa pun yang kanonis
tetap bisa di-rename/reorder persis JS), pale-tide/
hermes-orkut tidak disentuh, tidak menyalin
9router-rs, tanpa push/CI/aktivasi produksi. Kuota
15+15 tidak terpenuhi (satu agent, review adversarial
sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential
lawan referensi JS hidup, gate = cargo test + clippy
`-D warnings` + fmt; traps JS: truthiness `||`,
`priority || 0`, sort stabil + komparator updatedAt,
integer aman 2^53, `-0`, urutan kunci integer-like,
JSON.stringify kanonis) dan `api-contract-testing`
(klasifikasi + matriks di bawah).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard): CSRF (sec-fetch-site
cross-site / Origin beda host / Origin rusak -> 403) ->
mode publik `x-yur-public: 1` -> 404 -> auth (CLI
token / sesi penuh TOTP / requireLogin=false lokal
murni) -> route. Urutan sama persis batch #12. Header
guard/auth non-UTF8 = proxy Node. Body cap 1 MiB,
chunked > cap = 413, Content-Length > cap = proxy
streaming Node. Tanpa token invalidasi sah / upstream
bukan loopback http = fallback Node sebelum tulis.
Id path satu segmen persis; kapital/trailing-slash/
segmen tambahan/decode rusak = proxy Node; subroute
statis `/api/providers/*` (validate, import, dll)
menang atas `[id]` = proxy Node; segmen `.`/`..` dan
backslash ditolak sidecar. Method selain PUT/DELETE =
proxy Node (GET by id sudah Rust batch #14, tidak
berubah). Semua ini perilaku existing batch #12/#14,
tidak diubah batch ini selain subset body PUT.

### PUT /api/providers/:id (route.js + connectionsRepo)
Urutan route: parse JSON (rusak -> 500 `Failed to
update connection`; body `null` melempar destrukturisasi
-> 500 sama) -> `getProviderConnectionById` tidak ada
-> 404 `Connection not found` -> cek SSRF URL PSD/proxy
masuk (subset tanpa field itu: daftar kosong) -> proxy
config/pool (subset tanpa field: no-op) -> `updateData`
hanya field terdefinisi (`name`/`priority`/`isActive`
subset ini) + merge PSD existing apa adanya bila
`existing.providerSpecificData !== undefined` ->
`updateProviderConnection` -> 200 `{connection:
toProviderConnectionResponse(updated)}`.

`updateProviderConnection`: transaksi JS; `merged =
{...rowToConn(row), ...updateData, updatedAt: now}`
(`resetHealthStateOnActivation` no-op: patch tanpa
`testStatus`); upsert `connToRow(merged)` menulis semua
kolom + `data` re-enkripsi; **`if (data.priority !==
undefined) reorderInTx(db, existing.provider)`**;
`result = merged` (sebelum reorder). Tanpa audit.
`connToRow`: `name ?? null`, `priority ?? null`,
`isActive === false ? 0 : 1` atas merged (merged
isActive dari patch boolean, atau dari `rowToConn`:
`row.isActive === 1 || === true`).

Konsekuensi yang wajib dicerminkan/dijaga:

- Priority ada (termasuk 0/negatif): reorder pool
  se-provider. Provider NULL: `WHERE provider = NULL`
  tidak menyentuh siapa pun, priority target tersimpan
  verbatim diminta (99 tetap 99 di DB + respons).
  Provider teks: DB target + sibling ternomori 1..N,
  respons priority tetap diminta. Sibling hanya
  di-UPDATE `priority`-nya; `updatedAt` sibling tidak
  berubah; target `updatedAt = now` sebelum reorder
  ikut kunci sort (tie priority: target biasanya
  terdepan karena terbaru, kecuali sibling `updatedAt`
  masa depan > now, yang tetap di depan target persis
  komparator JS).
- Name ada: kolom `name` = string verbatim / null ->
  NULL; respons name sama; tanpa reorder, tanpa cek
  duplikat, tanpa derivasi nama github (derivasi hanya
  create).
- isActive absen: merged isActive = `row.isActive ===
  1`; upsert JS **menormalisasi kolom isActive ke 0/1**
  walau patch hanya name/priority. Baris lama isActive
  bukan integer 0/1 (2, teks, null, real) dengan patch
  tanpa isActive = fallback Node (JS yang
  menormalisasi); dengan isActive boolean di patch,
  nilai lama apa pun tertimpa persis batch #12.
- Sibling untuk reorder: JS `rowToConn` tiap sibling
  (dekripsi fail-closed tidak throw; data rusak ->
  extra `{}`) tapi sort hanya memakai kolom
  priority/updatedAt/id. Sibling plaintext/error/data
  rusak **tidak** menghalangi reorder dan datanya tidak
  diubah JS (UPDATE priority saja) — Rust tidak
  men-SELECT `data` sibling sama sekali, hasil sama,
  secret sibling tidak pernah keluar.
- Tie penuh target-vs-sibling (priority sama DAN
  `updatedAt` sibling == `now` target): urutan stabil
  JS ditentukan posisi rowid target di SELECT pool;
  writer Rust membaca sibling tanpa target sehingga
  posisi itu tidak diketahui = **fallback Node** untuk
  tie persis itu saja. Tie sibling-vs-sibling aman
  (urutan rowid sibling diketahui), tie priority dengan
  updatedAt beda aman (komparator memutuskan).

Subset aman Rust (di luar = fallback Node sebelum
tulis):

- Body objek polos, kunci subset `{isActive, priority,
  name}` persis, minimal satu kunci. Kunci asing apa
  pun (apiKey/globalPriority/defaultModel/testStatus/
  lastError/lastErrorAt/PSD/proxyPoolId/
  connectionProxy*/`__proto__`/dll) = fallback. `{}`
  = fallback. Non-objek (`null` termasuk) = fallback.
  Escape surrogate / nesting >100 / angka overflow
  1e999 (Infinity JS, serde menolak) = fallback, bukan
  500. JSON
  rusak = 500 generik route (mendahului 404).
  Kunci duplikat di body: terakhir menang, persis
  JSON.parse JS maupun serde.
- `isActive` boolean saja (koersi JS = fallback).
- `priority` number bernilai integer aman saja
  (|x| <= 2^53-1; notasi `2.0`/`1e2`/`-0` adalah number
  integer yang sama di JSON.parse JS, diterima sebagai
  2/100/0). Float pecahan, string angka, boolean, null,
  array/objek, integer > 2^53-1 (JS number membulatkan)
  = fallback.
- `name` string tanpa karakter kontrol (< 0x20) atau
  null. String kosong sah (tersimpan `""`), non-ASCII
  sah, duplikat sah. Angka/boolean/array/objek, string
  berkarakter kontrol (escape JSON.stringify vs serde
  bisa beda + konsumen DB) = fallback.
- Baris tidak ada = 404 deterministik, tanpa
  tulis/notify (termasuk patch priority/name).
- Baris target kanonis persis batch #12 (id TEXT
  persis; provider/authType/email/createdAt TEXT atau
  NULL; name/priority lama TEXT-NULL / NULL-integer-aman
  hanya bila tidak ditimpa patch — kolom tertimpa tidak
  terbaca merged JS;
  `data` JSON kanonis byte-identik JSON.stringify;
  tanpa kunci kolom/encryption/`__proto__`/non-ASCII
  di extra; PSD absen/objek polos tanpa
  sessionToken/opendesignControlKey; state encrypted/
  none saja; secret string hanya empat field strip
  level atas, minimal satu non-kosong bila encrypted).
  Tambahan batch ini: isActive absen di patch ->
  kolom isActive lama integer 0/1 saja.
- Priority ada + provider teks: sibling (provider
  sama, id beda, urutan rowid) kanonis persis DELETE
  batch #12: id TEXT unik, priority NULL/integer aman,
  updatedAt NULL/`""` (epoch 0) atau ISO ms Z kanonis
  tanggal sah; plus tidak ada tie penuh
  target-vs-sibling di atas. Selain itu fallback
  (koersi priority teks/real, Date.parse format
  bebas/NaN, id BLOB milik Node). Priority absen:
  sibling tidak divalidasi/dibaca untuk keputusan
  (name/isActive saja sukses walau sibling junk,
  persis JS yang tidak reorder).
- Priority ada + provider NULL: tanpa reorder,
  sibling kosong. Provider bukan teks/null sudah
  fallback dari cek kanonis respons.
- Trigger apa pun di `providerConnections`, id target
  duplikat, skema kolom tidak persis = fallback
  (writer existing).

Di bawah syarat ini UPDATE kolom patch + updatedAt
(+ UPDATE priority reorder) Rust = keadaan akhir
teramati upsert+reorder JS, dan respons Rust = respons
JS termasuk urutan kunci dan priority-diminta-vs-DB.

## Klasifikasi kontrak (api-contract-testing)
Provider: PUT /api/providers/:id di belakang
dashboardGuard, konsumen dashboard (swap priority,
toggle, form edit) + klien API mana pun. Klasifikasi:
**bukan perubahan wire**. Subset provider Rust di
belakang flag tulis yang sama diperluas; bentuk di
luar subset aman tetap provider Node lama (fallback
sebelum tulis) sehingga kontrak longgar JS (patch
apiKey/PSD/proxy/pool, koersi priority/name/isActive,
migrasi plaintext, pembuangan envelope error, reorder
koersi sibling) tidak berubah untuk klien mana pun.
Tidak ada kontrak internal baru (nol invalidasi PUT);
rollback = matikan `YUR_API_RUST_WRITE`. Konsumen
lama yang mengandalkan respons priority = diminta
(bukan ternormalisasi) tetap mendapat persis itu.

## Kanal invalidasi
Tidak diperluas: PUT priority/name/isActive tanpa
audit + tanpa cache Node = nol notify, sama seperti
batch #12. Kanal connection existing
(saved/deleted) tidak berubah; payload tidak membawa
nama/priority/secret. Gerbang token + upstream
loopback di main tetap syarat masuk jalur tulis
(seragam, fail-safe fallback), dibuktikan golden
token-absen. Notify gagal tidak relevan untuk PUT ini;
DELETE tetap seperti batch #12.

## Writer
Perluas `rust/yur-db/src/providers_writer.rs`:
keputusan baru `UpdatePatch` menggantikan
`UpdateActive` (isActive-only adalah kasus khusus):
patch opsional name (`Option<Option<String>>`:
absen/null/teks), priority (`Option<i64>` diminta),
isActive (`Option<bool>`), reorder
`Vec<(id, priority)>` yang boleh memuat target +
sibling, updatedAt, status, body. Writer memvalidasi
sebelum menulis apa pun: decision id = id target,
baris ada, id reorder dikenal (target atau sibling),
unik, target 1..=ukuran pool (sibling+1) unik —
reorder kosong selalu sah (provider NULL / tanpa
priority / sudah urut). Eksekusi satu transaksi
IMMEDIATE existing: satu UPDATE target hanya kolom
patch yang ada + `updatedAt` (kolom `data` tidak
disentuh), lalu UPDATE `priority` per entri reorder
(termasuk target bila ternormalisasi beda dari
diminta). Error tulis sebelum commit (FK/CHECK/lock)
= rollback fallback aman. COMMIT ambigu = Ambiguous
tanpa fallback/notify, 500 generik; retry patch yang
sama idempoten keadaan akhir (name/isActive sama,
priority diminta sama -> reorder sama, hanya
updatedAt bergerak).

Keputusan murni di `providers_mut.rs`:
`put_body_shape` mengembalikan patch (bukan lagi
`keys_mut::PutShape` boolean saja), `decide_put`
menerima patch + sibling, membangun respons kanonis
dengan nilai patch, menghitung reorder pool
(target priority diminta + updatedAt now) hanya bila
priority ada + provider teks.

## Golden + matriks kontrak
Perluas `golden-api.mjs` (mock invalidasi connection
yang sama; konstanta diekstrak dari source JS hidup —
route [id] destrukturisasi name/priority +
connectionsRepo reorder/upsert — anti-drift; referensi
respons ditulis ulang JS hidup dari baris DB, secret
hanya diperiksa boolean dekripsi). Kasus lama batch
#12 yang menguji `{priority}`/`{name}` sebagai
fallback dibalik menjadi sukses Rust; fallback body
lain tetap. Matriks batch ini:

- Sukses priority: pool 4 se-provider, PUT
  `{priority: 0}` target tengah -> respons priority 0
  persis referensi, DB pool 1..N urut benar, data
  byte-identik, kolom lain utuh, updatedAt maju, nol
  notify, secret tidak keluar. `{priority: 99}` ->
  respons 99, DB target N (terakhir). Priority negatif
  -> terdepan. Tie priority sibling updatedAt
  lama/baru/masa-depan/null/`""` persis komparator JS.
  Sibling plaintext-secret: reorder sukses, data
  sibling utuh, secret tidak di respons/notify.
  Provider NULL `{priority: 99}`: DB + respons 99
  verbatim, tanpa reorder.
- Sukses name: `{name: "Baru"}` respons+DB persis
  referensi, data byte-identik, isActive/priority
  lama utuh, nol notify. Name kosong, null, non-ASCII,
  duplikat nama apikey se-provider: sukses persis JS.
  OAuth + state none ikut rename.
- Sukses kombinasi: `{name, priority, isActive}`
  atomik satu respons; `{priority, isActive}`,
  `{name, isActive}`. isActive absen + kolom lama 0/1
  respons bool lama.
- Error deterministik: PUT priority/name id tidak ada
  404 persis; JSON rusak 500 mendahului 404; nol
  notify, DB utuh.
- Guard: CSRF cross-site/Origin beda sebelum auth
  untuk priority+name, anon 401, mode publik 404 +
  CSRF duluan, flag tulis mati fallback, token absen
  fallback, requireLogin=false lokal lolos, subroute
  statis + method lain tetap Node.
- Fallback body (DB utuh, nol notify): kunci asing
  apiKey/PSD/proxyPoolId/globalPriority/defaultModel/
  testStatus/lastError, `{}`, priority
  float/string/bool/null/>2^53-1, name
  angka/bool/objek/kontrol, isActive non-boolean,
  non-objek, surrogate.
- Fallback baris/sibling (DB utuh, nol notify):
  target non-kanonis batch #12 dengan patch
  priority/name (plaintext, envelope error, PSD
  sessionToken), isActive lama 2 + patch name saja
  (tapi sukses bila isActive ikut di patch), sibling
  priority teks/real + priority patch, sibling
  updatedAt bebas + priority patch, sibling id BLOB +
  priority patch; name saja dengan sibling junk tetap
  sukses (tanpa reorder JS). Trigger fallback.
- Konkurensi: dua PUT swap priority bersamaan
  dua-duanya 200, pool akhir permutasi 1..N, nol
  notify; PUT priority + DELETE sibling bersamaan
  tanpa 500, pool akhir 1..N.
Unit Rust providers_mut + writer: klasifikasi patch
(semua kombinasi, batas integer aman, -0, kunci
duplikat terakhir-menang, name kontrol/null/kosong),
respons patch urutan+strip, reorder target
0/99/negatif/tie/masa-depan/provider-null, tie penuh
target fallback, sibling junk hanya menghalangi
priority, isActive lama non-0/1, writer UpdatePatch
kolom parsial + reorder target/sibling + validasi
reorder tidak valid tanpa tulis + data utuh.

## Di luar batch
PUT apiKey/globalPriority/defaultModel/testStatus/
lastError/lastErrorAt/PSD/proxy/pool, subroute
models/overrides/test, OAuth/cookie/web-login/import/
validate, migrasi plaintext, aktivasi produksi,
push/CI, tes HP, single binary final. Sisa sesudah
batch: 203 route-method asli belum tersentuh + subset
PUT providers di atas + PUT keys
access/grup/templat/aturan/kuota/reset.
