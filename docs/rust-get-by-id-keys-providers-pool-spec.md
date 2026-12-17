# Spec batch API Rust #14 — GET by id keys/providers/proxy-pools read-only aman (18 Des 2026)

## Konteks + pilihan batch
Di atas `18eba6f1` (provider-nodes + proxy-pools
PUT/DELETE, golden 930/930; 214 route-method asli sisa).
Batch ini mengambil tiga GET by id yang sengaja ditinggal
batch #11/#12/#13: `GET /api/keys/:id`,
`GET /api/providers/:id`, `GET /api/proxy-pools/:id`,
di sidecar belakang `YUR_API_RUST=1` saja (di atas
`YUR_SIDECAR=1`, default mati). Bukan flag tulis:
`YUR_API_RUST_WRITE` tidak relevan (hidup/mati sama),
tanpa token invalidasi, tanpa upstream loopback, tanpa
notify/audit/tulis DB/jaringan. Flag API mati = proxy
Node persis lama. Branding tetap, budget-per-key tetap
mati (GET key by id JS memang tanpa quotaUsage/fxRate;
tidak ada enforcement/penghitungan/reset), Keybit/
xiangchipi/Kei tetap mati, pale-tide/hermes-orkut tidak
disentuh, tidak menyalin 9router-rs (arsitektur sidecar
+ fallback yang sudah ada), tanpa push/CI/aktivasi
produksi. Kuota 15+15 tidak terpenuhi (satu agent,
review adversarial sendiri, dinyatakan jujur).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit = tiga GET sekeluarga by-id,
diff = golden differential lawan referensi JS hidup,
gate = cargo test + clippy `-D warnings` + fmt; bug/
kesempitan JS tidak diperbaiki diam-diam — bentuk di
luar subset fallback Node yang menjalankan JS apa
adanya) dan `api-contract-testing` (klasifikasi +
matriks di bawah; konsumen = dashboard berauth,
kontrak = route.js + repo JS hidup, bukan skema
dokumentasi).

Sengaja tetap Node: semua method selain GET pada tiga
path ini (PUT/DELETE subset batch #11/#12/#13 tidak
berubah, POST/PATCH/HEAD/OPTIONS Node), subroute statis
providers (`client|import|kilo|model-sync|
proxy-assignments|search-by-model|suggested-models|
test-batch|validate|web-login`) + proxy-pools
(`{cloudflare,deno,netlify,vercel}-deploy`) untuk SEMUA
method termasuk GET (handler statis Next menang atas
`[id]`, walau ada baris ber-id sama), subpath di bawah
`:id`, kapital/trailing-slash/path ter-encode, dan
semua bentuk di luar subset aman di bawah (fallback
sebelum jawab; GET tanpa body yang dibaca Rust, request
di-proxy utuh).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard; ketiga prefix di
PROTECTED_API_PATHS + deny-by-default, bukan
LOCAL_ONLY/ALWAYS_PROTECTED): GET tanpa CSRF (CSRF
hanya POST/PUT/PATCH/DELETE) -> mode publik
`x-yur-public: 1` (YUR_PUBLIC_MODE=1) -> 404
`{error:"Not found"}` -> auth (CLI token / sesi penuh
TOTP / `requireLogin=false` lokal murni) -> 401
`{error:"Unauthorized"}` -> route. Auth mendahului
eksistensi: anon id tak ada pun 401, bukan 404.
Query diabaikan ketiga handler (tidak membaca
searchParams; `?includeUsage=true` pool dan
`?catalog=1` provider tidak berpengaruh). Respons
sukses/404/401/404-publik `Vary: Origin` seperti batch
berauth lain, tanpa `Cache-Control: no-store` (route
JS tidak menyetelnya). Error DB JS = 500
`Failed to fetch key|connection|proxy pool`; Rust
tidak pernah membuat 500 sendiri — DB/skema/bentuk
tidak pasti = fallback Node yang mereproduksi 500/
sukses JS persis.

Id segmen: satu segmen mentah, percent-decode sekali
(`%252F` = id literal `%2F`, `+` literal bukan spasi,
`%20`/UTF-8 sah dicari apa adanya). Kosong, hasil
decode mengandung `/` (`%2F`), U+FFFD (UTF-8 rusak),
atau karakter kontrol (`%00` dst) = proxy Node (Next
yang memutuskan). Backslash (`%5C`/literal) dan segmen
`.`/`..` = penolakan traversal sidecar existing 404
tanpa proxy (parser WHATWG upstream menormalisasi
`\` jadi `/`, jadi meneruskannya bisa mengubah path
tujuan; perilaku batch #11-#13 dipertahankan). Id sangat panjang tetap lookup
(read-only, tanpa payload audit). Lookup SQL yang sama
`WHERE id = ?` (kolasi/affinity kolom ikut apa
adanya), ambil maks 2 baris: 0 = 404 spesifik, >1
(duplikat hanya mungkin skema adversarial tanpa PK) =
fallback (urutan `db.get` JS tak dispesifikasikan).
Header guard/auth (`cookie`, `x-9r-cli-token`,
`x-yur-public`, `host`, `origin`) ganda atau nilai
header apa pun non-UTF8 = fallback (semantik gabung/
latin1 Node tidak dicerminkan).

### GET /api/keys/:id (`{key}` / 404 `Key not found`)
`getApiKeyById` = `SELECT * FROM apiKeys WHERE id=?`
-> `rowToKey` saja. TANPA quotaUsage, TANPA fxRate
(beda dari GET list) — budget-per-key tidak disentuh.
Urutan kunci rowToKey persis: `id, key:null, name,
machineId, isActive, createdAt, access, rpmLimit,
tpmLimit, keyGroup, keyTemplate, routingRules,
quotaTokenDaily, quotaTokenMonthly,
quotaUsdDailyMicro, quotaUsdMonthlyMicro,
quotaIdrDaily, quotaIdrMonthly, keyPrefix,
mustRotate`.

- `isActive`/`mustRotate`/`accessRestricted` hanya
  angka 1 yang true (`===1`, REAL 1.0 ikut; 2/"1"/null
  false). `rpmLimit`/`tpmLimit`/kuota `?? null` (0 dan
  "" tetap, teks tetap teks). `keyGroup`/`keyTemplate`
  `|| null` ("" /0/null -> null, 5 tetap 5).
  `name`/`machineId`/`createdAt` skalar apa adanya.
- `access` = keyAccessFromColumns: tak restricted =
  `{restricted:false,allow:[]}` (accessAllow tidak
  dibaca JS); restricted = parse accessAllow (rusak/
  bukan array -> []), normalizeAllowList (string saja,
  trim, buang kosong, dedup case-insensitive ejaan
  pertama menang). Entri non-ASCII (trim/toLowerCase
  Unicode JS) = fallback.
- `routingRules` = parseJson(...,null): string JSON
  apa pun (objek/array/skalar), rusak -> null, kolom
  bukan string dikembalikan apa adanya; urutan kunci
  integer-like bersarang persis JSON.stringify.
- `keyPrefix` = tersimpan truthy apa adanya; selain
  itu derivasi `String(key).slice(0,12)` hanya bila
  key truthy dan bukan `hash:` (hash/kosong/null ->
  null). Kolom `keyHash` TIDAK di-SELECT Rust (hash
  tidak pernah masuk memori jalur ini); `key` hanya
  untuk derivasi prefix persis JS, key utuh tidak
  keluar (`key:null` selalu). Key legacy non-ASCII
  tanpa prefix tersimpan = fallback (slice UTF-16);
  prefix tersimpan + key non-ASCII tetap Rust (key
  tidak disentuh JS).

### GET /api/providers/:id (`{connection}` / 404 `Connection not found`)
`getProviderConnectionById` = `SELECT * FROM
providerConnections WHERE id=?` -> `rowToConn`
(parseJson data {} + decryptConnectionData connCrypto)
-> `toProviderConnectionResponse`. TANPA enrich nama
kompatibel dan TANPA katalog (beda dari GET list):
provider `openai-compatible-*`/`anthropic-compatible-*`
ber-name null tetap null walau node/PSD nodeName ada;
tabel providerNodes tidak dibaca sama sekali.
Urutan: extra data tersebar duluan, lalu
`id, provider, authType, name, email, priority,
isActive, createdAt, updatedAt, encryptionState`
(+ `encryptionError` hanya state error), kunci
integer-like JSON.stringify naik duluan rekursif;
kunci kolom menimpa extra di posisi extra.

- Strip persis toProviderConnectionResponse (sempitnya
  dipertahankan, tidak diperlebar/dipersempit):
  top-level `apiKey/accessToken/refreshToken/idToken`
  selalu dibuang; `providerSpecificData.sessionToken`
  + `opendesignControlKey` hanya dibuang bila provider
  credentialForm aws (bedrock, bedrock-xai) ATAU
  opendesignControlKey !== undefined (null ikut);
  selain itu sessionToken PSD tetap keluar persis JS
  di belakang auth dashboard. Secret bersarang lain
  (PSD apiKey dst) tetap persis JS. PSD truthy bukan
  objek (string/array/angka): destrukturisasi JS
  dicerminkan (indeks menyebar bila strip berlaku,
  utuh bila tidak); PSD falsy utuh.
- Dekripsi envelope batch #3 dipakai ulang: state
  none/plaintext/encrypted/error; envelope gagal/
  master salah/hilang = state error + pesan JS,
  bagian plaintext tetap, secret tidak keluar, master
  tidak pernah dibuat Rust. Bentuk dekripsi tak
  tercerminkan (DecryptOutcome::Fallback) = fallback
  Node. Data rusak -> extra {} state none; data
  array/skalar menyebar persis JS.
- `priority`/`provider`/`authType`/`email` skalar apa
  adanya (priority teks tetap teks — tanpa sort by-id);
  `isActive` hanya angka 1.

### GET /api/proxy-pools/:id (`{proxyPool}` / 404 `Proxy pool not found`)
`getProxyPoolById` = `SELECT * FROM proxyPools WHERE
id=?` -> `rowToPool` -> `maskPool`. TANPA
boundConnectionCount (beda list includeUsage), tanpa
sort (updatedAt sampah tetap keluar apa adanya; list
fallback untuk itu), tanpa baca koneksi.
Urutan: extra data tersebar, lalu `id, isActive,
testStatus, createdAt, updatedAt`, lalu mask
`proxyUrl` (posisi extra bila ada, ekor bila absen),
kunci integer-like naik duluan.

- maskPool persis: `String(pool.proxyUrl || "")`
  dengan regex `relay_secret=[^&\s]+` kemunculan
  pertama yang cocok -> `relay_secret=***`
  (kemunculan kosong pertama dilewati regex ke yang
  kedua). proxyUrl angka/bool dicerminkan String();
  objek/array = fallback. Field extra lain (termasuk
  yang bernama secret) keluar apa adanya persis JS di
  belakang auth; hanya relay_secret yang dimask JS.
- `isActive` hanya angka 1; `testStatus`/tanggal
  skalar apa adanya; data rusak -> extra {} +
  `proxyUrl:""`; data array/string menyebar indeks.

### Subset aman bersama (di luar = fallback sebelum jawab)
- Baris terpilih: kolom eksplisit sama seperti list
  (keys tanpa keyHash), BLOB / integer |x|>2^53-1 /
  REAL non-finite di kolom terpilih = fallback (driver
  JS Buffer/presisi f64/Infinity tidak dicerminkan).
  Tabel/kolom hilang (skema lama) = fallback (Node
  yang sync/menjawab). Kolom ekstra di tabel diabaikan
  JS maupun Rust.
- Teks JSON yang diparse (keys routingRules +
  accessAllow saat restricted; providers/pool data):
  nesting >100, escape surrogate `\uD800-\uDFFF`
  (termasuk pasangan sah), atau eksponen overflow
  `1e999` = fallback (serde menolak/mengaburkan yang
  JSON.parse JS terima). Parse gagal sungguhan =
  nilai fallback JS persis ({}/null/[]). Angka hasil
  akhir tidak aman JS (integer >2^53-1, -0, non-finite
  bersarang dari data/envelope) = fallback.
- List GET ketiga resource tidak berubah perilakunya
  (refactor shaping per-baris saja, byte-identik);
  guard ekstra di atas hanya jalur by-id.

## Klasifikasi kontrak (api-contract-testing)
Kompatibel persis, bukan ekstensi: status, envelope
(`{key}`/`{connection}`/`{proxyPool}`/`{error}`),
urutan kunci, nullability, dan strip/mask sama dengan
provider JS hidup untuk subset; di luar subset
provider JS sendiri yang menjawab (fallback), jadi
tidak ada divergensi yang bisa diamati konsumen
dashboard. Tidak ada field ditambah/dihapus: khusus
quotaUsage/fxRate/boundConnectionCount/catalog/nama
kompatibel TIDAK ditambahkan ke by-id walau list
punya. Konsumen lama/baru sama (satu dashboard).

## Matriks tes
Golden differential (sidecar hidup, mock Node =
penanda fallback, referensi JS ditulis ulang dari
route/repo hidup + konstanta source diekstrak):
sukses ketiga resource urutan kunci+isi persis,
404 spesifik, anon 401 (termasuk id tak ada), CLI
token, requireLogin=false lokal, mode publik 404,
flag API mati fallback, flag tulis mati tetap Rust,
query diabaikan, HEAD/POST/PATCH fallback, kapital/
trailing-slash/subpath/statis GET fallback, id
`%2F`/`%00`/UTF-8 rusak fallback + `%5C`/`..` 404
sidecar tanpa fallback, id
spasi/plus/unicode/`%252F` ditemukan, header ganda/
non-UTF8 fallback, nol notify + DB utuh.
Keys: hashed (hash/key utuh tidak keluar), legacy
prefix derivasi, hash tanpa prefix null, prefix
tersimpan + key non-ASCII Rust, key non-ASCII tanpa
prefix fallback, access restricted dedup/rusak/tak
restricted, routingRules integer-key/rusak/skalar,
kuota/rpm 0-vs-null, isActive 2, BLOB/huge fallback,
surrogate/overflow/deep routingRules fallback.
Providers: plaintext strip top-level, envelope
terdekripsi strip, envelope master salah state error
tanpa secret, kompatibel name null tanpa enrich,
bedrock sessionToken strip, openai sessionToken
tetap, opendesign null strip, PSD string, data
rusak/array, priority teks, BLOB/huge/surrogate/
overflow/deep data fallback.
Pool: mask relay_secret (pertama/kedua/&/spasi),
tanpa proxyUrl -> "", includeUsage diabaikan tanpa
bound count, updatedAt sampah Rust, data rusak/array,
proxyUrl angka/bool Rust + objek fallback, integer-key
extra urutan, BLOB/huge/surrogate/overflow/deep
fallback. Duplikat id (tabel tanpa PK dibuat ulang
sementara) fallback; tabel hilang fallback.
Unit Rust: shaping by-id ketiga resource + guard
angka/surrogate, DB by-id found/not-found/duplicate/
checked, id mirrorable.

## Bukti yang dituntut sebelum commit
Golden lama 930 tetap hijau + kasus batch ini;
sidecar + yur-db cargo test, fmt, clippy
`-D warnings`; review adversarial sendiri (auth
mendahului 404, statis menang, secret tidak keluar
melebihi JS, fallback tidak menjawab setengah,
list tidak regresi); commit lokal saja.

## Hasil
Golden lawan JS hidup 959/959 (930 lama - 3 ekspektasi
GET-by-id-fallback batch #11/#12/#13 yang kini Rust +
32 cek batch ini), sidecar unit 80/80, yur-db 32+5,
fmt + clippy `-D warnings` kedua crate bersih.
Review adversarial sendiri: auth mendahului 404,
statis menang atas baris ber-id sama, secret tidak
keluar melebihi JS (keyHash tidak di-SELECT, strip/
mask persis), fallback tidak menjawab setengah,
list ketiga resource tidak regresi (golden lama).

## Di luar batch
PUT providers priority/name/apiKey/PSD/proxy, PUT keys
access/grup/templat/aturan/kuota/reset, pricing,
models catalog/test + GET/PUT /api/models, usage lain,
key-templates, OAuth/auth mutasi, cli-tools/tunnel/
headroom/pxpipe, executor/translator penuh, switch
penulis DB, single binary final, aktivasi produksi,
push/CI, tes HP. Sisa sesudah batch: 211 route-method
asli.
