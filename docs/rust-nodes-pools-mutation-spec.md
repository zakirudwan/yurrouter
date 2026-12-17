# Spec batch mutasi API Rust #4 — POST provider-nodes + POST proxy-pools paling aman (18 Des 2026)

## Konteks + pilihan batch
Di atas `c01f3618` (PATCH settings allowlist 26 kunci, golden
323/323). Batch ini mengambil mutasi berikutnya yang paling
aman dari dua resource yang GET-nya sudah di Rust (batch API
#2): **create saja** — `POST /api/provider-nodes` dan
`POST /api/proxy-pools`. Alasan create paling aman:

- Satu INSERT satu baris dalam transaksi WAL IMMEDIATE.
  Tidak ada merge baris lama, tidak menyentuh
  `providerConnections` (tanpa re-enkripsi envelope
  connCrypto), tidak menghapus apa pun.
- Sengaja di luar batch: PUT provider-nodes (meng-update
  `providerSpecificData` semua koneksi node = jalur enkripsi),
  DELETE provider-nodes (menghapus koneksi + kv
  customModels), PUT proxy-pools (restore `relay_secret=***`
  dari baris lama + SSRF), DELETE proxy-pools (hitung koneksi
  terikat = dekripsi semua koneksi), validate/test/deploy
  subroute. Semua tetap Node utuh.
- Efek samping Node: create node mencatat audit
  `provider_node.created` (nodesRepo) — dicerminkan lewat
  kanal invalidasi baru di bawah. Create pool TIDAK punya
  efek samping in-memory di JS: tidak ada audit
  (proxyPoolsRepo), tidak ada cache (auth.js/connectionProxy
  membaca `getProxyPools` segar dari DB per request; state
  rotasi `pickProxyPoolId` tidak di-reset JS saat create).
  Mengirim event karangan untuk pool akan menyimpang dari
  JS, jadi pool tidak notify — jujur dicatat, bukan theater.
  Gerbang token/flag tetap seragam untuk keduanya supaya
  semantik rollback satu pintu.

Flag yang sama: `YUR_API_RUST_WRITE=1` di atas
`YUR_API_RUST=1` di atas `YUR_SIDECAR=1`, default mati.
Tanpa token invalidasi sah / upstream bukan loopback http =
fallback Node sebelum tulis. Branding tetap, budget-per-key
tetap mati, Keybit/xiangchipi/Kei tetap mati, pale-tide
tidak disentuh, tidak menyalin 9router-rs. Kuota 15+15
tidak terpenuhi (satu agent, review adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di bawah,
port satu unit, diff = golden differential, gate = cargo
test + clippy `-D warnings` + fmt; unit sidecar sudah ada,
bukan bridge baru) dan `api-contract-testing`
(klasifikasi + matriks di bawah).

## Perilaku JS yang dicerminkan (record)

Guard bersama (dashboardGuard): CSRF (sec-fetch-site
cross-site / Origin beda host / Origin rusak -> 403) ->
mode publik `x-yur-public: 1` -> 404 -> auth (CLI token /
sesi penuh TOTP / requireLogin=false lokal murni) -> route.
Urutan sama persis batch mutasi #1-#3. Body cap 1 MiB,
chunked > cap = 413 (deviasi wire yang sama seperti batch
sebelumnya), Content-Length > cap = proxy streaming Node.

### POST /api/provider-nodes (route.js + nodesRepo)
Urutan route: parse JSON (rusak -> 500
`Failed to create provider node`) -> `name` trim kosong ->
400 `Name is required` -> `prefix` trim kosong -> 400
`Prefix is required` -> `baseUrl` truthy: `assertHttpUrl`
(scheme http/https + URL WHATWG valid, gagal -> 400
`Only http/https URLs allowed`), lalu bila BUKAN
`isLocalRequest`: `assertPublicUrlResolved` (host literal
internal / DNS resolve ke internal -> 400 `URL not
allowed`) -> `type || "openai-compatible"` dispatch:
- openai-compatible: `apiType` wajib `chat`/`responses`
  (selain itu 400 `Invalid OpenAI compatible API type`),
  id `openai-compatible-{apiType}-{uuid}`, baseUrl =
  `(baseUrl || "https://api.openai.com/v1").trim()` apa
  adanya (tanpa strip slash).
- custom-embedding: id `custom-embedding-{uuid}`, baseUrl
  default `https://api.openai.com/v1`, sanitasi trim ->
  strip SATU `/` ekor -> strip suffix `/embeddings`.
- anthropic-compatible: id `anthropic-compatible-{uuid}`,
  baseUrl default `https://api.anthropic.com/v1`, sanitasi
  trim -> strip SATU `/` ekor -> strip suffix `/messages`.
- type lain -> 400 `Invalid provider node type` (SESUDAH
  cek SSRF baseUrl).
`createProviderNode`: baris `providerNodes(id,type,name,
data,createdAt,updatedAt)`, `data` JSON
`{prefix, apiType?, baseUrl}` (apiType undefined hilang
untuk anthropic/embedding), name/prefix ter-trim, audit
`provider_node.created` detail `{id,name,type}`, respons
201 `{node:{id,type,name,prefix,apiType?,baseUrl,
createdAt,updatedAt}}` urutan kunci persis itu. Tidak ada
cek unik name/prefix di JS — duplikat sah.

Subset aman Rust (di luar = fallback Node sebelum tulis):
- Body objek polos, kunci subset `{name,prefix,apiType,
  baseUrl,type}`, semua nilai string/null/absen. Kunci
  asing / tipe lain (JS: `name?.trim()` melempar -> 500,
  `type` angka -> dispatch aneh) = fallback. Non-objek =
  fallback. Escape surrogate / nesting >100 = fallback.
  JSON rusak = 500 generik route (cermin combos).
- `baseUrl` absen/null/`""` = default publik, tanpa cek
  SSRF di JS, ditangani Rust lokal maupun non-lokal.
  `baseUrl` string trim-kosong tapi raw tak kosong
  (`"   "`): `assertHttpUrl("")` melempar -> 400
  `Only http/https URLs allowed` deterministik, dicerminkan.
- `baseUrl` terisi + request TIDAK lokal (definisi sidecar:
  peer loopback + tanpa header forwarding + Host loopback
  + Origin loopback/absen): fallback Node — cek DNS
  `assertPublicUrlResolved` tetap milik JS, Rust tidak
  meniru resolusi DNS/WHATWG. Error name/prefix yang
  mendahului SSRF tetap dijawab Rust 400 persis urutan JS.
- `baseUrl` terisi + lokal: JS hanya `assertHttpUrl`.
  Rust hanya menerima bentuk URL ketat yang pasti lolos
  WHATWG (scheme http/https case-insensitive, host label
  DNS/IPv4/IPv6 literal terparse, port 0-65535, tanpa
  userinfo, path/query/fragment ASCII aman tanpa
  spasi/backslash/kontrol); bentuk lain = fallback Node
  yang memutuskan 400 vs terima. String tersimpan = trim
  asli, tidak dinormalisasi.
- Trim = himpunan whitespace JS persis (termasuk
  U+FEFF/U+2028/U+3000, tanpa U+0085).
- Nama ter-trim >4000 unit UTF-16 = fallback (payload
  invalidasi audit dibatasi; JS audit memotong 500 —
  fallback menjaga audit tidak hilang diam-diam).

### POST /api/proxy-pools (route.js + proxyPoolsRepo)
Urutan route: parse JSON (rusak -> 500
`Failed to create proxy pool`) -> `normalizeProxyPoolInput`:
name/proxyUrl string ter-trim wajib (400 `Name is
required` / `Proxy URL is required`, name duluan), noProxy
string ter-trim atau `""`, isActive absen -> true selain
itu `=== true`, strictProxy `=== true`, type di
`[http,vercel,cloudflare,deno,netlify]` selain itu
`"http"` -> bila BUKAN lokal: `assertPublicUrlResolved
(proxyUrl)` gagal -> 400 dengan `e.message` SSRF apa
adanya -> `createProxyPool`: id uuid, baris
`proxyPools(id,isActive,testStatus,data,createdAt,
updatedAt)` isActive 1/0, testStatus `"unknown"`, data
JSON `{name,proxyUrl,noProxy,type,strictProxy,
lastTestedAt:null,lastError:null}`, respons 201
`{proxyPool:{id,name,proxyUrl,noProxy,type,isActive,
strictProxy,testStatus,lastTestedAt,lastError,createdAt,
updatedAt}}` dengan proxyUrl ter-mask
`relay_secret=[^&\s]+` -> `relay_secret=***` (kemunculan
pertama yang cocok regex; yang tersimpan di DB tidak
ter-mask). Tanpa audit, tanpa cache.

Subset aman Rust:
- Body objek polos, kunci subset `{name,proxyUrl,noProxy,
  isActive,strictProxy,type}`; name/proxyUrl/noProxy/type
  string/null/absen, isActive/strictProxy boolean/null/
  absen (null dicerminkan: isActive null -> false,
  strictProxy null -> false, type null/invalid -> http).
  Kunci asing / tipe lain = fallback (JS mengkoersi
  diam-diam; Rust tidak meniru). Non-objek/surrogate/
  nesting = fallback, JSON rusak = 500 generik.
- Non-lokal: error name/proxyUrl deterministik dijawab
  Rust (mendahului SSRF persis JS); selebihnya fallback
  Node (DNS + pesan `e.message` milik JS).
- Lokal: JS tidak memvalidasi proxyUrl sama sekali
  (socks5/garbage tersimpan) — Rust mencerminkan persis,
  proxyUrl string apa adanya sesudah trim.

Catatan lokal: definisi sidecar lebih ketat dari
`isLocalRequest` JS (Host publik/header forwarding
membatalkan). Request yang lolos lokal sidecar adalah
request yang JS langsung pun anggap lokal (peer loopback,
Origin loopback/absen); tunnel/proxy yang menempel header
forwarding atau Host publik jatuh fallback Node yang
menjalankan cek SSRF penuh. Jalur fallback lewat proxy
sidecar menempel `x-forwarded-for` sehingga Node melihat
via-proxy dan menjalankan cek SSRF — perilaku proxy lama,
tidak diubah batch ini.

## Klasifikasi kontrak (api-contract-testing)
Provider: POST kedua route di belakang dashboardGuard,
konsumen dashboard (form tambah node/pool). Klasifikasi:
**bukan perubahan wire**. Subset provider Rust di belakang
flag tulis yang sama; bentuk di luar subset aman tetap
provider Node lama (fallback sebelum tulis) sehingga
kontrak longgar JS (koersi tipe, SSRF DNS, URL WHATWG
penuh) tidak berubah untuk klien mana pun. Kontrak
internal invalidasi baru `v:1` di bawah; Rust+Node satu
versi launcher; Node lama tanpa endpoint = notify 404
fail-open tercatat (mutasi commit, audit hilang), bukan
korup. Rollback = matikan `YUR_API_RUST_WRITE`.

## Kanal invalidasi (baru, pola combos/settings)
`POST /api/yur/internal/provider-node-invalidate`, token
per-proses yang sama, payload v1 kunci persis
`{v,eventId,type:"provider_node.created",id,name,nodeType}`
(nodeType enum tiga type node; name 1..4000). Node
menerapkan `recordAuditEvent` persis nodesRepo, dedupe
eventId ring 1000. Pengecualian guard sempit sesudah CSRF
+ mode publik, hanya POST path persis + token sah; route
memeriksa token lagi. Klien tidak bisa mencapai endpoint
lewat sidecar (bukan path proxy -> 404).
Dampak terburuk pemegang token: satu entri audit palsu
`provider_node.created` — bukan baca/tulis DB, bukan
membuat node.
Notify gagal sesudah COMMIT = respons 201 tetap, log
stderr tanpa token; sisa jujur: audit hilang sampai
restart (ring in-memory memang hilang saat restart juga
di jalur JS).

## Writer
`rust/yur-db/src/nodes_pools_writer.rs`: kontrak sama
combos/settings writer (READ_WRITE tanpa CREATE, journal
wajib `wal` hanya dibaca, satu transaksi BEGIN IMMEDIATE,
kolom tabel target persis skema, paling banyak satu
INSERT, Fallback/Respond rollback, COMMIT ambigu =
Ambiguous tanpa fallback/notify, 500 generik route).
INSERT polos, bukan upsert JS: tabrakan uuid praktis
mustahil dan error insert sebelum commit = fallback aman
(Node membuat id baru), bukan menimpa baris orang.

## Golden + matriks kontrak
Perluas `golden-api.mjs` (mock invalidasi node terpisah;
konstanta prefix/default/type diekstrak dari source JS
hidup — providerMeta.js, route provider-nodes,
VALID_PROXY_TYPES route proxy-pools — anti-drift):
- Sukses node: tiga type (default baseUrl, lokal custom
  anthropic `/messages/` ter-strip, embedding
  `/embeddings`, openai slash ekor dipertahankan), urutan
  kunci respons + data DB persis, id berprefix benar,
  notify audit tepat satu + token + tanpa cookie,
  duplikat prefix dua-duanya 201, GET list Rust melihatnya.
- Sukses pool: default + semua type valid, isActive/
  strictProxy/noProxy, mask relay_secret (termasuk
  kemunculan kedua saat pertama kosong), DB tak ter-mask,
  tanpa notify, GET list Rust ter-mask.
- Error deterministik: name/prefix/proxyUrl kosong urutan
  JS, apiType invalid, type invalid sesudah SSRF lokal,
  baseUrl spasi 400, JSON rusak 500 generik keduanya.
- Guard: CSRF cross-site/Origin beda sebelum auth, anon
  401, CLI token 201, requireLogin=false lokal 201, mode
  publik 404 + CSRF duluan, flag tulis mati fallback,
  token absen fallback, notify gagal 201 tetap + DB ada,
  endpoint internal via sidecar 404.
- Fallback (DB utuh, nol notify): kunci asing, tipe salah,
  non-objek, surrogate, kapital/trailing-slash path,
  non-lokal ber-baseUrl (node) / non-lokal pool (SSRF
  Node), lokal baseUrl bentuk tak ketat (userinfo/
  underscore/port >65535/skema ftp), nama >4000.
  Non-lokal error name tetap 400 Rust tanpa fallback.
- Konkurensi: dua POST pool bersamaan dua-duanya 201 id
  beda; dua POST node prefix sama dua-duanya 201.
Unit JS `provider-node-invalidate.test.js`: payload
ketat, audit persis, dedupe, token salah 403, type/name
invalid 400.
Unit Rust nodes_pools_mut + writer: klasifikasi, trim JS,
sanitasi baseUrl, URL ketat, mask regex, keputusan
lokal/non-lokal, skema kolom ekstra/BLOB fallback writer.

## Temuan review adversarial (diperbaiki di batch ini)
Mask `relay_secret` GET /api/proxy-pools Rust lama
(batch API #2) menyimpang dari JS dua hal: hasil mask
bukan `***` persis route JS (ekspektasi golden lama ikut
salah sehingga lolos), dan kemunculan pertama kosong
membuat kemunculan kedua tidak ter-mask (bocor). Golden
batch ini memakai regex JS hidup sebagai referensi dan
menangkap keduanya; `mask_pool` GET sekarang memakai
fungsi mask yang sama dengan POST. Payload dashboard
nyata terverifikasi subset: AddCompatibleModal mengirim
persis `{name,prefix,apiType?,baseUrl,type}`, form pool
`{name,proxyUrl,noProxy,isActive,strictProxy}` dan batch
import `{name,proxyUrl,noProxy,isActive}`.

## Di luar batch
PUT/DELETE provider-nodes + proxy-pools, validate/test/
deploy subroute, mutasi keys/providers, enkripsi/migrasi,
aktivasi produksi, push/CI, tes HP, single binary final.
