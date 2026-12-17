# Spec batch mutasi API Rust #6 — POST /api/providers create apikey subset aman (18 Des 2026)

## Konteks + pilihan batch
Di atas `d17401b9` (keys create name-only, golden
447/447). Batch ini mengambil mutasi providers yang
paling aman: **create koneksi apikey saja** —
`POST /api/providers` di sidecar belakang flag yang sama
`YUR_API_RUST_WRITE=1` di atas `YUR_API_RUST=1` di atas
`YUR_SIDECAR=1`, default mati.

Alasan subset ini yang paling aman:

- Satu INSERT satu baris `providerConnections` dalam
  transaksi WAL IMMEDIATE, persis kolom yang ditulis
  `createProviderConnection` JS untuk authType `apikey`.
  Tidak ada merge/update baris lama: tabrakan nama
  (provider + authType apikey + name sama) dijawab 409
  `PROVIDER_NAME_CONFLICT` persis JS (`allowOverwrite`
  selalu false di subset ini), bukan menimpa apiKey orang.
- **Secret tidak keluar:** apiKey plaintext hanya hidup
  di body request masuk (dan replay fallback ke Node
  sebelum tulis bila bentuk di luar subset). Di DB ia
  hanya ada di dalam envelope connCrypto v1
  (scrypt KEK + HKDF per koneksi + AES-256-GCM, port
  enkripsi cermin `connCrypto.js`; dekripsi sudah di
  Rust sejak batch API #3). Respons 201, GET list,
  payload invalidasi, dan log tidak pernah membawa
  apiKey/envelope/master secret. Golden memeriksa
  kesetaraan apiKey hasil dekripsi sebagai boolean,
  tidak mencetak nilai secret (termasuk saat check
  gagal).
- Master secret tidak pernah dibuat Rust: file
  `yur-master-secret` hilang/kosong, env
  `YUR_MASTER_SECRET` <32 byte, atau entropi
  salt/iv gagal = fallback Node sebelum tulis (JS yang
  membuat file / melempar error persis). Launcher sudah
  meneruskan `YUR_MASTER_SECRET` saat `YUR_API_RUST=1`
  (batch API #3, ada tes launcher).
- Sengaja di luar batch (tetap Node utuh): PUT/DELETE
  `/api/providers/:id` (merge + re-enkripsi + reorder),
  OAuth/cookie/web-login/import/validate/test subroute,
  provider kompatibel (openai/anthropic/custom-embedding:
  lookup node + providerSpecificData ditimpa node),
  webCookie (authType cookie), `ollama-local` (apiKey
  opsional + baseUrl), `bedrock`/`bedrock-xai`
  (apiKeyOptionalWith `profile` + credentialForm aws —
  satu-satunya dua provider itu di registry hidup),
  proxy per koneksi, proxyPoolId terisi (lookup pool),
  providerSpecificData tak kosong (azure/cloudflare/
  region/AWS/dll), displayName/globalPriority/
  defaultModel/id/allowOverwrite/overwrite.
- Efek samping Node: `createProviderConnection`
  mencatat audit `connection.saved` detail
  `{id, provider, authType}` — dicerminkan lewat kanal
  invalidasi baru di bawah. Tidak ada cache koneksi
  in-memory yang perlu diinvalidasi: konsumen
  (`getProviderConnections` dan turunannya) membaca DB
  segar per request, jadi koneksi baru langsung terlihat
  begitu COMMIT, sama seperti jalur JS.
- Payload dashboard nyata terverifikasi subset:
  AddApiKeyModal tunggal mengirim persis
  `{provider, name, apiKey, priority, proxyPoolId: null,
  testStatus}` (+ `providerSpecificData` hanya untuk
  provider khusus, yang fallback) dan bulk mengirim
  `{provider, apiKey, name, priority, testStatus}`.

Branding tetap, budget-per-key tetap mati (tidak
disentuh batch ini), Keybit/xiangchipi/Kei tetap mati
(tidak ada di registry/katalog), pale-tide/hermes-orkut
tidak disentuh, tidak menyalin 9router-rs, tanpa
push/CI/aktivasi produksi. Kuota 15+15 tidak terpenuhi
(satu agent, review adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential lawan
JS hidup, gate = cargo test + clippy `-D warnings` +
fmt; unit sidecar sudah ada, bukan bridge baru; traps
JS: truthiness `||`, urutan kunci objek, base64 standar
envelope) dan `api-contract-testing` (klasifikasi +
matriks di bawah).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard): CSRF (sec-fetch-site
cross-site / Origin beda host / Origin rusak -> 403) ->
mode publik `x-yur-public: 1` -> 404 -> auth (CLI token /
sesi penuh TOTP / requireLogin=false lokal murni) ->
route. Urutan sama persis batch mutasi #1-#5. Body cap
1 MiB, chunked > cap = 413 (deviasi wire yang sama
seperti batch sebelumnya), Content-Length > cap = proxy
streaming Node. Tanpa token invalidasi sah / upstream
bukan loopback http = fallback Node sebelum tulis.

### POST /api/providers (route.js + connectionsRepo)
Urutan route: parse JSON (rusak -> 500
`Failed to create provider`) -> `normalizeProviderId`
(trim, id persis, slugify, nama display) ->
normalizeProxyConfig (di luar subset) ->
normalizeProxyPoolId (di luar subset bila terisi) ->
validasi provider (`APIKEY_PROVIDERS` /
`FREE_TIER_PROVIDERS` / authModes `apikey` /
webCookie / kompatibel / custom-embedding; gagal ->
400 `Invalid provider`) -> apiKey wajib (kecuali
ollama-local / apiKeyOptionalWith; gagal -> 400
`API Key is required`, webCookie `Cookie value`) ->
`connectionName = name || displayName ||
AI_PROVIDERS[provider].name` (kosong -> 400
`Name is required`) -> normalizeProviderSpecificData
-> kompatibel menimpa PSD dari node -> merged PSD =
PSD + `{connectionProxyEnabled, connectionProxyUrl,
connectionNoProxy}` (+ `proxyPoolId` bila tak null) ->
`createProviderConnection({provider, authType:
"apikey", name, apiKey, priority: priority || 1,
globalPriority: null, defaultModel: null,
providerSpecificData: merged, isActive: true,
testStatus: testStatus || "unknown",
allowOverwrite: false})` -> respons 201
`{connection: toProviderConnectionResponse(conn)}`
(apiKey dibuang dari respons).

`createProviderConnection` (apikey): transaksi; cari
baris `provider=? AND authType='apikey' AND name=?`
(rowToConn mendekripsi); ada + allowOverwrite false ->
error `PROVIDER_NAME_CONFLICT` -> route 409
`{error, code, existingId, existingName}` urutan kunci
persis itu, pesan `A connection named "<name>" already
exists for provider "<provider>". Pass allowOverwrite:
true to replace it.` Tidak ada: conn
`{id: uuidv4, provider, authType, name, priority,
isActive: true, createdAt: now, updatedAt: now}` lalu
OPTIONAL_FIELDS yang tak null (di subset: `apiKey`,
`testStatus`), lalu `providerSpecificData` merged.
`connToRow`: rest `{apiKey, testStatus,
providerSpecificData}` dienkripsi connCrypto —
collectSecrets mengambil `apiKey` non-kosong,
deleteSecrets menghapus field secret string termasuk
`connectionProxyUrl: ""` yang kosong — jadi kolom
`data` JSON persis
`{testStatus, providerSpecificData:
{connectionProxyEnabled: false, connectionNoProxy: ""},
_yurEnc: {v: 1, salt, iv, tag, data}}` urutan kunci itu,
envelope base64 standar, salt 16 byte, iv 12 byte,
secrets map `{"[\"apiKey\"]": <apiKey>}`. Kolom:
`(id, provider, authType, name, email: null, priority,
isActive: 1, data, createdAt, updatedAt)`. Audit
`connection.saved` detail `{id, provider, authType}`.
Respons connection urutan kunci: `id, provider,
authType, name, priority, isActive, createdAt,
updatedAt, testStatus, providerSpecificData` dengan PSD
respons utuh `{connectionProxyEnabled: false,
connectionProxyUrl: "", connectionNoProxy: ""}` (beda
dari PSD DB yang connectionProxyUrl-nya terhapus
deleteSecrets) dan tanpa apiKey/email/encryptionState.

Subset aman Rust (di luar = fallback Node sebelum
tulis):
- Body objek polos, kunci subset `{provider, apiKey,
  name, priority, testStatus, proxyPoolId,
  providerSpecificData}` persis. Kunci asing apa pun
  (displayName/globalPriority/defaultModel/id/
  allowOverwrite/overwrite/connectionProxy*/baseUrl/
  authMethod/isActive/dll) = fallback. Non-objek =
  fallback. Escape surrogate / nesting >100 = fallback.
  JSON rusak = 500 generik route (cermin batch
  sebelumnya).
- `provider` absen/null/`""` = 400 `Invalid provider`
  deterministik. `provider` string id persis di katalog
  ter-embed (sumber sama batch API #4; golden katalog
  lawan registry hidup menjaga anti-drift) dengan
  kategori `apikey`/`freeTier` atau authModes memuat
  `apikey`, kecuali `ollama-local`/`bedrock`/
  `bedrock-xai` = subset. String lain apa pun
  (slug/nama display/trim-spasi/kompatibel prefix/
  webCookie/oauth-tanpa-apikey/free/tak dikenal) =
  fallback Node yang menormalisasi/memutuskan 400 —
  Rust tidak meniru normalizeProviderId. Tipe lain =
  fallback.
- `apiKey` absen/null/`""` sesudah provider subset sah
  = 400 `API Key is required` (urutan JS: provider
  dulu). String tak kosong = secret verbatim (JS tidak
  trim). Tipe lain = fallback.
- `name` absen/null/`""` = nama display katalog
  (cermin `AI_PROVIDERS[provider].name`; semua provider
  subset katalog punya display name, diverifikasi
  golden). String tak kosong (termasuk whitespace saja)
  = verbatim tanpa trim. Tipe lain = fallback.
- `priority` absen/null/`false`/`0`/`""` = 1 (cermin
  `priority || 1`). Integer JSON dalam ±1e9 selain 0 =
  verbatim (termasuk negatif, cermin JS). Float/string/
  boolean true/objek/array = fallback.
- `testStatus` absen/null/`false`/`0`/`""` =
  `"unknown"` (cermin `testStatus || "unknown"`).
  String tak kosong = verbatim. Tipe lain = fallback.
- `proxyPoolId` absen/null/`""`/`"__none__"` = null
  (tanpa field PSD). Nilai lain = fallback (lookup
  pool + PSD proxyPoolId milik JS).
- `providerSpecificData` absen/null/`{}` = kosong.
  Nilai lain = fallback (normalize + secret bersarang
  + bentuk khusus provider milik JS).
- Konflik nama dicek di dalam transaksi IMMEDIATE
  sebelum enkripsi (urutan JS: konflik melempar sebelum
  master secret disentuh, jadi 409 tetap dijawab walau
  master hilang). Id baris existing bukan teks =
  fallback. Enkripsi hanya sesudah lolos konflik;
  master/entropi gagal di titik itu = rollback +
  fallback Node sebelum tulis.
- KEK scrypt di-cache per proses sidecar (hash secret
  sebagai kunci cache, cermin batch API #3); enkripsi
  pertama membayar scrypt di dalam transaksi, persis
  kelas biaya JS (KEK cache per proses Node).

## Klasifikasi kontrak (api-contract-testing)
Provider: POST /api/providers di belakang
dashboardGuard, konsumen dashboard (modal tambah kunci
tunggal + bulk). Klasifikasi: **bukan perubahan wire**.
Subset provider Rust di belakang flag tulis yang sama;
bentuk di luar subset aman tetap provider Node lama
(fallback sebelum tulis) sehingga kontrak longgar JS
(normalisasi provider, PSD khusus, proxy, overwrite,
cookie/oauth/kompatibel) tidak berubah untuk klien
mana pun. Kontrak internal invalidasi baru `v:1` di
bawah; Rust+Node satu versi launcher; Node lama tanpa
endpoint = notify 404 fail-open tercatat (mutasi
commit, audit hilang), bukan korup. Rollback = matikan
`YUR_API_RUST_WRITE`.

## Kanal invalidasi (baru, pola combos/settings/node/key)
`POST /api/yur/internal/connection-invalidate`, token
per-proses yang sama, payload v1 kunci persis
`{v, eventId, type: "connection.saved", id, provider,
authType: "apikey"}` (provider pola id katalog
`^[a-z0-9][a-z0-9-]{0,127}$`, id 1..400). Node
menerapkan `recordAuditEvent` persis connectionsRepo,
dedupe eventId ring 1000. Pengecualian guard sempit
sesudah CSRF + mode publik, hanya POST path persis +
token sah; route memeriksa token lagi. Klien tidak bisa
mencapai endpoint lewat sidecar (bukan path proxy ->
404). Payload tidak membawa apiKey/envelope/nama.
Dampak terburuk pemegang token: satu entri audit palsu
`connection.saved` — bukan baca/tulis DB, bukan membuat
koneksi, bukan membocorkan secret.
Notify gagal sesudah COMMIT = respons 201 tetap, log
stderr tanpa token/secret; sisa jujur: audit hilang
sampai restart (ring in-memory memang hilang saat
restart juga di jalur JS).

## Writer
`rust/yur-db/src/providers_writer.rs`: kontrak sama
writer sebelumnya (READ_WRITE tanpa CREATE, journal
wajib `wal` hanya dibaca, satu transaksi BEGIN
IMMEDIATE, kolom tabel `providerConnections` persis
skema 10 kolom, cek konflik + paling banyak satu
INSERT, Fallback/Respond rollback, COMMIT ambigu =
Ambiguous tanpa fallback/notify, 500 generik route).
INSERT polos: tabrakan uuid praktis mustahil dan error
insert sebelum commit = fallback aman (Node membuat id
baru), bukan menimpa baris orang. COMMIT ambigu: baris
mungkin ter-commit tetapi respons tidak sampai —
pemanggil retry nama sama mendapat 409 yang menunjuk
baris itu (beda dari keys: tidak ada secret yatim,
apiKey milik pemanggil sendiri), dicatat jujur.

Enkripsi di `rust/yur-db/src/conn_crypto.rs`
(`encrypt_connection_data` subset: hanya secrets map
apiKey yang dibangun pemanggil; collect/delete generik
JS tidak di-port karena PSD tak kosong fallback).
Entropi salt/iv `getrandom` OS langsung; gagal =
fallback sebelum tulis, tanpa cadangan lemah.

## Golden + matriks kontrak
Perluas `golden-api.mjs` (mock invalidasi connection
terpisah; konstanta error/audit/konflik/envelope
diekstrak dari source JS hidup — route providers,
connectionsRepo, connCrypto — anti-drift; referensi
dekripsi node:crypto hidup yang sudah ada; secret
diperiksa boolean saja):
- Sukses: apikey biasa bentuk dashboard (201, urutan
  kunci connection + PSD respons persis, id uuid v4),
  baris DB persis (kolom + data JSON urutan kunci +
  PSD DB tanpa connectionProxyUrl + envelope v1
  salt/iv/tag panjang persis + dekripsi apiKey boolean
  cocok + plaintext tidak ada di data/respons/notify/
  GET), notify audit tepat satu + token + tanpa cookie
  + payload tanpa secret, GET list Rust melihatnya
  `encryptionState: "encrypted"` tanpa apiKey/envelope.
- Varian sukses: nama absen = display name, nama
  whitespace verbatim, priority eksplisit + testStatus
  active, priority/testStatus falsy = 1/unknown,
  proxyPoolId `__none__` + PSD `{}`, freeTier
  (openrouter), dual-auth oauth+apikey (xai).
- Konflik: nama sama provider sama 409 persis (urutan
  kunci + pesan + existingId), DB utuh, nol notify;
  nama sama provider beda 201; konflik tetap 409 walau
  master secret file hilang.
- Error deterministik: provider absen/null/`""` 400
  Invalid, apiKey absen/null/`""` 400, JSON rusak 500
  generik, nol notify, DB utuh.
- Guard: CSRF cross-site/Origin beda sebelum auth,
  anon 401, CLI token 201, requireLogin=false lokal
  201, mode publik 404 + CSRF duluan, flag tulis mati
  fallback, token absen fallback, notify gagal 201
  tetap + DB ada, endpoint internal via sidecar 404.
- Fallback (DB utuh, nol notify): kunci asing
  (displayName/defaultModel/id/allowOverwrite/
  connectionProxyEnabled), PSD tak kosong, proxyPoolId
  terisi, provider slug/nama/kompatibel/webCookie/
  oauth/ollama-local/bedrock/tak dikenal, apiKey/name/
  priority/testStatus tipe salah, non-objek, surrogate,
  kapital/trailing-slash path, master file hilang
  (fallback, file tidak dibuat Rust), env master pendek
  (fallback).
- Env master kustom sah: create 201, envelope terdekripsi
  boolean dengan secret env itu, GET sidecar sama
  encrypted.
- Konkurensi: dua POST nama beda dua-duanya 201 id
  beda; dua POST nama sama tepat satu 201 satu 409 satu
  baris.
Unit JS `connection-invalidate.test.js`: payload ketat,
audit persis, dedupe, token salah 403, provider/
authType invalid 400, payload ber-apiKey ditolak (kunci
tidak persis).
Unit Rust providers_mut + writer + conn_crypto:
klasifikasi body, urutan 400, nama display/verbatim,
priority/testStatus falsy, respons tanpa secret urutan
persis, konflik 409, skema kolom ekstra/BLOB fallback
writer, encrypt->decrypt roundtrip + master hilang
None + envelope bentuk persis.

## Di luar batch
PUT/DELETE/GET-by-id providers, OAuth/cookie/web-login/
import/validate/test, kompatibel/embedding node
connection, PSD tak kosong, proxy/pool terisi,
overwrite, migrasi plaintext, aktivasi produksi,
push/CI, tes HP, single binary final.
