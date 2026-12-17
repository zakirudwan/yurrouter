# Spec batch API Rust #7 — GET/PUT/DELETE /api/models/alias + GET/POST/DELETE /api/models/disabled (18 Des 2026)

## Konteks + inventaris + pilihan batch
Di atas `d538e858` (providers create apikey, golden
518/518). Inventaris route hidup di repo ini:
**240 file `route.js`** di `src/app/api` = 235 route
asli + 5 endpoint internal invalidasi Rust->Node
(combo/settings/provider-node/api-key/connection).
Per segmen teratas: yur 38 (termasuk 5 internal),
cli-tools 27, v1 23, oauth 21, auth 17, providers 16,
usage 12, pxpipe 8, models 8, tunnel 7, proxy-pools 7,
translator 6, media-providers 6, headroom 6, combos 5,
version 4, settings 4, provider-nodes 3, mcp 3,
free-pool 3, v1beta 2, keys 2, key-templates 2, a2a 2,
dan 1 masing-masing tags/shutdown/pricing/metrics/
locale/init/health/dashboard. Method diekspor:
GET 145, POST 147, DELETE 38, OPTIONS 26, PUT 14,
PATCH 4.

Sudah di-port sebagian di sidecar (10 path):
health, version, settings/require-login, auth/status
(GET/OPTIONS tertentu), settings (GET+PATCH allowlist),
combos (GET+POST, PUT/DELETE :id), provider-nodes
(GET+POST create), proxy-pools (GET+POST create),
providers (GET+catalog, POST create apikey), keys
(GET, POST create name-only). Semua di belakang flag
default mati + fallback Node sebelum tulis.

Batch ini mengambil kelompok berikutnya yang paling
aman: **dua route kv murni** —
`GET|PUT|DELETE /api/models/alias` dan
`GET|POST|DELETE /api/models/disabled` di sidecar.
GET di belakang `YUR_API_RUST=1`, mutasi di belakang
`YUR_API_RUST_WRITE=1` di atasnya, di atas
`YUR_SIDECAR=1`, semua default mati.

Alasan kelompok ini yang paling aman:

- Storage satu tabel `kv(scope,key,value)` yang sudah
  dibaca Rust; scope `modelAliases` (key=alias,
  value=JSON string model) dan `disabledModels`
  (key=providerAlias, value=JSON array id). Satu baris
  per mutasi, transaksi WAL IMMEDIATE, tanpa secret,
  tanpa jaringan, tanpa spawn, tanpa file.
- **Tidak ada efek samping Node yang perlu
  diinvalidasi:** route + repo JS tidak mencatat audit,
  tidak menyentuh cache in-memory. Konsumen
  (`/api/models`, `/api/v1/models`, `sse/services/model.js`,
  dashboard) membaca DB segar per request
  (`getModelAliases`/`getDisabledModels` langsung ke
  kv), jadi hasil COMMIT Rust langsung terlihat sama
  seperti jalur JS. Karena itu batch ini sengaja
  **tanpa kanal invalidasi baru dan tanpa syarat token
  invalidasi/upstream loopback** — menambahkannya hanya
  memperluas permukaan token tanpa manfaat. CSRF +
  mode publik + auth guard tetap persis batch mutasi
  sebelumnya. Golden membuktikan nol notify ke semua
  endpoint internal selama batch ini.
- Sengaja di luar batch (tetap Node utuh): models
  lain (custom/route/availability/catalog-sync/
  pricing-summary/test), key-templates (aturan key —
  dekat budget-per-key, tidak disentuh), PUT/DELETE
  keys/providers/nodes/pools, OAuth/auth mutasi,
  cli-tools/tunnel/headroom/pxpipe (spawn/file host),
  usage agregasi, v1 executor penuh.

Branding tetap, budget-per-key tetap mati (tidak
disentuh), Keybit/xiangchipi/Kei tetap mati,
pale-tide/hermes-orkut tidak disentuh, tidak menyalin
9router-rs, tanpa push/CI/aktivasi produksi. Kuota
15+15 tidak terpenuhi (satu agent, review adversarial
sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential
lawan JS hidup, gate = cargo test + clippy
`-D warnings` + fmt; traps JS: truthiness `!x`,
urutan kunci objek integer-like, `__proto__`/
properti warisan Object.prototype, Set dedupe,
parseJson fallback) dan `api-contract-testing`
(klasifikasi + matriks di bawah).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard, `/api/models` di
PROTECTED_API_PATHS + deny-by-default): CSRF mutasi
(sec-fetch-site cross-site / Origin beda host /
Origin rusak -> 403) -> mode publik `x-yur-public: 1`
-> 404 -> auth (CLI token / sesi penuh TOTP /
requireLogin=false lokal murni) -> route. GET tanpa
CSRF, urutan publik/auth sama batch berauth read-only.
Body cap mutasi 1 MiB, chunked > cap = 413 (deviasi
wire yang sama seperti batch sebelumnya),
Content-Length > cap = proxy streaming Node.
Kapital/trailing-slash/ter-encode path = fallback
Node (Next tidak peka huruf). Method lain = fallback
Node. Query: nilai pertama menang, `+` = spasi,
percent-decode (cermin URLSearchParams untuk bentuk
subset; nilai aneh di bawah fallback).

### GET /api/models/alias
`getModelAliases()` = `aliasKv.getAll()`: SELECT
key,value kv scope modelAliases (tanpa ORDER BY;
indeks PK (scope,key) membuat urutan key BINARY),
`out[key] = parseJson(value)` (rusak -> null).
Respons `{aliases: out}`. Urutan kunci objek JS:
kunci integer-like kanonis (array index 0..2^32-2)
dulu menaik, sisanya urutan sisip.
Subset Rust: semua key teks, semua value JSON string,
tidak ada key `__proto__` (JS `out["__proto__"]=string`
diabaikan setter prototipe — alias tak terlihat;
bentuk itu fallback Node). Key integer-like
dicerminkan urutannya persis JS. Value bukan string /
JSON rusak / BLOB = fallback Node.

### PUT /api/models/alias
Parse JSON (rusak -> 500 `Failed to update alias`) ->
`{model, alias}` -> `!model || !alias` -> 400
`Model and alias required` -> `setModelAlias(alias,
model)` upsert kv value `JSON.stringify(model)` ->
200 `{success: true, model, alias}` urutan kunci itu.
Subset Rust: body objek polos kunci subset
`{model, alias}` persis (kunci asing = fallback,
walau JS mengabaikannya); model+alias string tak
kosong (verbatim, tanpa trim, whitespace sah) =
upsert; absen/null/`""`/`false`/`0` salah satu =
400 deterministik; tipe truthy lain = fallback
(koersi JS/SQLite tidak ditiru); alias `__proto__` =
fallback; panjang model/alias >4000 UTF-16 =
fallback. Non-objek = fallback. Escape surrogate /
nesting >100 = fallback.

### DELETE /api/models/alias?alias=
`alias` query absen/kosong -> 400 `Alias required`;
selain itu `deleteModelAlias(alias)` DELETE kv
(idempoten, tak ada = tetap sukses) -> 200
`{success: true}`. Body diabaikan JS. Subset Rust:
alias `__proto__` / >4000 = fallback; selain itu
persis. Query lain diabaikan persis JS.

### GET /api/models/disabled[?providerAlias=]
`getDisabledModels()`: SELECT kv scope disabledModels,
`out[key] = parseJson(value, [])`. Tanpa
providerAlias (absen/kosong) -> `{disabled: out}`;
dengan providerAlias -> `{ids: all[providerAlias] ||
[]}`.
Subset Rust: semua key teks bukan `__proto__`, semua
value JSON array-of-string; selain itu fallback.
Query providerAlias properti warisan Object.prototype
(`__proto__`, `constructor`, `toString`, `valueOf`,
`hasOwnProperty`, `isPrototypeOf`,
`propertyIsEnumerable`, `toLocaleString`,
`__defineGetter__`, `__defineSetter__`,
`__lookupGetter__`, `__lookupSetter__`) = fallback
(JS `all["toString"]` tanpa baris = fungsi warisan
truthy -> `{ids:{}}`, tidak dicerminkan). Urutan
kunci disabled persis aturan integer-like JS di atas.

### POST /api/models/disabled
Parse JSON (rusak -> 500 `Failed to disable models`)
-> `!providerAlias || !Array.isArray(ids)` -> 400
`providerAlias and ids[] required` ->
`disableModels`: transaksi baca baris,
`current = parseJson(value, []) || []`,
`merged = [...new Set([...current, ...ids])]`
(dedupe, urutan pertama menang), upsert
`JSON.stringify(merged)` — termasuk ids kosong /
semua sudah ada: baris tetap di-upsert (baris `[]`
baru bila belum ada). Respons 200 `{success: true}`.
Subset Rust: body objek kunci subset
`{providerAlias, ids}`; providerAlias string tak
kosong bukan `__proto__` <=4000; ids array <=1000
string masing-masing <=4000 (kosong sah); baris lama
absen atau array-of-string; selain itu fallback
(providerAlias/ids falsy deterministik 400:
absen/null/`""`/`false`/`0` providerAlias, atau ids
absen/bukan array — ids falsy bukan array jadi 400
juga; ids tipe lain bukan array = 400 persis
`Array.isArray`, termasuk string/objek/angka).
Baris lama value bukan array-of-string / JSON rusak /
BLOB = fallback (spread JS atas string/objek tidak
ditiru).

### DELETE /api/models/disabled?providerAlias=[&id=]
providerAlias absen/kosong -> 400
`providerAlias required`. `enableModels(provider,
id ? [id] : [])`: tanpa id (absen/kosong) DELETE
baris utuh tanpa membaca; dengan id: baca current,
filter id keluar, hasil kosong DELETE baris, selain
itu upsert hasil. Baris absen + id = sukses tanpa
baris. Respons 200 `{success: true}`. Body diabaikan.
Subset Rust: providerAlias `__proto__`/>4000, id
>4000 = fallback; baris lama (bila dibaca) bukan
array-of-string = fallback.

## Klasifikasi kontrak (api-contract-testing)
Provider: dua route di belakang dashboardGuard,
konsumen dashboard (ModelsCard, provider page,
cli-tools cards) + pembaca internal models/v1.
Klasifikasi: **bukan perubahan wire**. Subset Rust di
belakang flag yang sama; bentuk di luar subset tetap
provider Node lama (fallback sebelum tulis) sehingga
kontrak longgar JS (koersi tipe, kunci asing,
`__proto__`, value kv aneh) tidak berubah untuk klien
mana pun. Tidak ada kontrak internal baru (tanpa
invalidasi — lihat alasan di atas). Rollback =
matikan `YUR_API_RUST_WRITE` (mutasi) /
`YUR_API_RUST` (GET).

## Writer + reader
Reader: `YurDb::kv_scope_rows(scope)` read-only
(SELECT key,value WHERE scope=? ORDER BY key — urutan
indeks PK yang sama dengan query JS tanpa ORDER BY,
dibuat eksplisit supaya deterministik; key/value
bukan TEXT = Err = fallback).
Writer `rust/yur-db/src/models_kv_writer.rs`: kontrak
sama writer sebelumnya (READ_WRITE tanpa CREATE,
journal wajib `wal` hanya dibaca, satu transaksi
BEGIN IMMEDIATE, kolom kv persis scope/key/value,
paling banyak satu upsert/delete, Fallback/Respond
rollback, COMMIT ambigu = Ambiguous tanpa fallback,
500 generik route per method). Keputusan pemanggil
menerima baris lama scope+key (absen / teks /
unmirrorable) di dalam transaksi supaya merge/filter
disabled atomik persis transaksi JS. Commit ambigu:
upsert/delete idempoten — retry permintaan sama
menghasilkan keadaan sama (beda dari create keys/
providers: tidak ada secret/baris yatim), dicatat
jujur; respons 500 generik tetap karena hasil commit
tidak pasti.

## Golden + matriks kontrak
Perluas `golden-api.mjs` (konstanta error/scope
diekstrak dari source JS hidup — route alias/disabled,
aliasRepo, disabledModelsRepo — anti-drift; referensi
getAll/getDisabledModels JS hidup atas DB yang sama):
- GET sukses: alias seed urutan key + integer-like
  (urutan kunci respons persis JS), disabled semua +
  per-provider + provider tak dikenal `[]` +
  providerAlias kosong = semua, anon 401, mode publik
  404, flag mati fallback.
- PUT sukses: alias baru + timpa alias lama + model/
  alias whitespace verbatim + query diabaikan; baris
  DB persis (scope/key/value JSON string); GET Rust
  melihatnya. 400: model/alias absen/null/kosong/
  false/0. JSON rusak 500. Guard: CSRF cross-site/
  Origin beda/sebelum auth, anon 401, CLI token,
  requireLogin=false lokal, mode publik 404 + CSRF
  duluan, flag tulis mati fallback.
- DELETE alias: ada, tak ada (idempoten), query
  absen/kosong 400, body diabaikan.
- POST disabled sukses: merge dedupe urutan pertama,
  ids kosong membuat baris `[]`, ids semua sudah ada
  utuh, provider baru. 400: providerAlias
  absen/kosong/false, ids absen/bukan array
  (string/objek/angka). JSON rusak 500.
- DELETE disabled: satu id, id terakhir menghapus
  baris, tanpa id menghapus baris, id tak ada utuh,
  baris absen sukses, providerAlias absen 400.
- Fallback (DB utuh): kunci asing body, tipe truthy
  salah, non-objek, surrogate, alias/provider
  `__proto__`, query warisan Object.prototype,
  kapital/trailing-slash, method lain (POST alias /
  PUT disabled), value kv aneh seed (alias bukan
  string, disabled bukan array, JSON rusak) GET +
  mutasi terkait fallback, panjang >4000, ids >1000.
- Tanpa invalidasi: nol notify internal tambahan
  selama seluruh batch; token invalidasi absen tetap
  mutasi Rust sukses (beda batch sebelumnya, disengaja
  + dibuktikan golden); flag tulis mati fallback.
- Konkurensi: dua POST disabled provider sama ids
  beda -> dua-duanya 200, hasil gabungan utuh (merge
  di dalam transaksi IMMEDIATE); dua PUT alias sama
  -> dua 200 satu baris.
Unit Rust models_mut + writer + reader: klasifikasi
body/query, urutan 400, dedupe/filter, urutan kunci
integer-like, `__proto__`/warisan fallback, skema
kolom ekstra/BLOB fallback writer, upsert/delete/
merge/enable commit + rollback.

## Di luar batch
Models custom/availability/catalog-sync/pricing-
summary/test/route, key-templates, PUT/DELETE
keys/providers/nodes/pools, OAuth/auth mutasi,
cli-tools/tunnel/headroom/pxpipe, usage, v1 penuh,
aktivasi produksi, push/CI, tes HP, single binary
final.
