# Spec batch API Rust #22 — GET/PUT /api/models aman (18 Des 2026)

## Konteks + inventaris
Di atas `f7ca557c` (usage request-details, golden
1282/1282; 200 route-method asli sisa). Target:
`GET` + `PUT /api/models` (`src/app/api/models/route.js`),
dua route-method. Bedah source:

- GET: daftar `AI_MODELS` statis (turunan
  `PROVIDER_MODELS` open-sse, 3006 entri saat spec ini
  ditulis) disaring `disabledModels`, alias dari kv
  `modelAliases[fullModel] || model`, caps
  `getCapabilitiesForModel(provider, model)` 8 field,
  `thinking_levels` bila `getThinkingLevels` non-kosong,
  lalu custom models kv `customModels` yang selamat
  (kind llm, bukan shadow full/routed) ditempel dengan
  caps heuristik provider-id + override `m.caps`.
  Cache in-memory Node 30 detik (`cachedModels`),
  di-invalidate hanya oleh PUT route ini.
- Caps TIDAK murni statis di Node hidup:
  `installCatalogSource()` (instrumentation) memasang
  pembaca `DATA_DIR/model-catalog.json` (hasil
  catalog-sync models.dev); `refine()` menaikkan
  modality true + menimpa contextWindow/maxOutput
  dari file itu. File ada = caps bisa beda dari
  tabel statis.
- PUT: `{model, alias}` falsy -> 400
  `Model and alias required`; alias sudah dipakai
  model lain (`Object.entries(modelAliases)` val ===
  alias && key !== model) -> 400 `Alias already in
  use`; lalu `setModelAlias(model, alias)` =
  kv `modelAliases` key=MODEL value=alias (kebalikan
  route `/api/models/alias` batch #7 yang key=alias),
  cache Node dibersihkan, respons
  `{success:true, model, alias}`. Body rusak -> 500
  `Failed to update alias`.

Keputusan subset aman (flag fallback, pola batch
sebelumnya — di luar subset Node yang menjawab utuh):

- GET di belakang `YUR_API_RUST=1` saja. Katalog
  statis (AI_MODELS + providerAlias + caps 8 field +
  thinking_levels per entri) di-codegen dari JS hidup
  (`scripts/gen-models-catalog.mjs` ->
  `src/models_catalog.json`, pola katalog provider
  batch #4); golden membandingkan lawan JS hidup jadi
  katalog basi = golden merah. Rust menerapkan
  saringan disabled + alias dari DB segar per request
  (cache 30 detik Node TIDAK ditiru: deviasi terarah
  aman seperti pricing batch #16, selalu lebih segar,
  tidak pernah lebih basi dari commit terakhir).
- GET fallback Node bila: file `model-catalog.json`
  ada di DATA_DIR atau direktori home bawaan (caps
  dinamis catalog-sync; DATA_DIR tak writable membuat
  Node jatuh ke home, jadi keduanya dicek; data_dir
  tidak diketahui juga fallback), ada custom model yang mungkin selamat
  (caps/thinking heuristik id arbitrer tidak
  di-port; custom yang pasti terbuang — id falsy,
  kind/type bukan llm, shadow full/routed string
  persis — tidak menghalangi), atau bentuk DB di
  luar subset di bawah.
- PUT di belakang `YUR_API_RUST_WRITE=1` + token
  invalidasi + upstream loopback (gerbang pricing
  batch #16): sesudah COMMIT notify kanal baru
  `models-invalidate` membersihkan cache 30 detik
  Node persis `cachedModels = null` JS. Tanpa kanal
  itu Node yang menulis. Cek duplikat alias di dalam
  transaksi IMMEDIATE yang sama (JS membaca sebelum
  tulis tanpa transaksi; Rust lebih kuat, hasil
  sekuensial sama — pola cek templat batch #18).
  400 missing/duplikat = tanpa tulis, tanpa notify
  (JS juga tidak membersihkan cache di jalur itu).

Budget-per-key tidak disentuh/dihidupkan, branding
tetap, Keybit/xiangchipi/Kei tetap mati,
pale-tide/hermes-orkut tidak disentuh, tidak menyalin
9router-rs, tanpa push/CI/aktivasi produksi.
Kuota 15+15 tidak terpenuhi (satu agent, review
adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential
lawan JS hidup — referensi GET/PUT mereplikasi route
dengan modul katalog/caps/thinking JS hidup +
node:sqlite, konstanta diekstrak dari source supaya
drift memerahkan golden, gate = cargo test + clippy
`-D warnings` + fmt; traps JS: `||` truthiness,
`parseJson` invalid -> null/[], `__proto__`
assignment mengubah prototipe, properti warisan
Object.prototype, koersi template-string custom,
urutan kunci respons, surrogate tunggal) dan
`api-contract-testing` (klasifikasi + matriks di
bawah).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard, `/api/models` di
PROTECTED_API_PATHS + deny-by-default): GET mode
publik `x-yur-public: 1` -> 404 -> auth (CLI token /
sesi penuh TOTP / `requireLogin=false` lokal murni)
-> route, tanpa CSRF. PUT: CSRF -> mode publik ->
auth -> handler (urutan mutasi batch sebelumnya).
Kapital/trailing-slash/ter-encode path, subpath
`/api/models/...` selain route batch yang sudah ada,
dan method selain GET/PUT = fallback Node. Header
ganda/non-UTF8 (cookie/cli-token/x-yur-public/host/
origin; PUT juga sec-fetch-site) = fallback Node
sebelum mode publik. Respons `Vary: Origin`, tanpa
`Cache-Control: no-store`.

GET (query diabaikan JS, handler tanpa argumen):
urutan entri persis AI_MODELS; saringan
`list = disabled[providerAlias] || disabled[provider]
|| []`, buang bila `list.includes(model)`; entri
`{provider, model, name, kind?, fullModel,
routedModel, alias, thinking_levels?, caps{vision,
pdf, audioInput, videoInput, search, reasoning,
contextWindow, maxOutput}}` urutan kunci persis itu.
Subset DB: tiga scope kv (modelAliases,
disabledModels, customModels) dibaca SQL identik
getAll JS tanpa ORDER BY, cap 20rb baris/scope,
key/value wajib TEXT. Baris `__proto__` di scope
mana pun = fallback (prototipe). Disabled: hanya
baris yang kuncinya providerAlias/provider katalog
yang divalidasi — value JSON array-of-string, atau
JSON invalid (= [] parseJson); bentuk lain
(string/angka/objek/null/array non-string, surrogate
tunggal) = fallback (JS: includes substring/throw
500 milik Node). Baris disabled provider asing tidak
menghalangi. Alias: hanya kunci fullModel katalog
yang divalidasi — value string tak-kosong dipakai,
falsy/invalid -> model bawaan, truthy bukan-string
atau surrogate tunggal = fallback; baris asing tidak
menghalangi. Custom: semua baris harus pasti terbuang
(id falsy / kind-type bukan llm / shadow string
persis terhadap full+routed katalog yang LOLOS
saringan disabled — seenFull/seenRouted JS dibangun
dari daftar tersaring); selain itu fallback. Value
custom bukan-objek/invalid = terbuang persis JS
(`m?.id` undefined); surrogate/deep di value custom
= fallback (parse tidak dicerminkan). Tabel kv
hilang = fallback (500 JS milik Node).

PUT subset: body objek kunci subset {model, alias}
(kunci asing = fallback, pola batch #7), cap body
1 MiB pola mutasi. Falsy salah satu (absen/null/
false/0/"", termasuk falsy menang atas tipe truthy
salah) -> 400 deterministik. String tak-kosong
verbatim, <= 4000 UTF-16, model != `__proto__`
(selain itu fallback). Body bukan objek / surrogate
/ deep > 100 = fallback; JSON rusak = 500
deterministik. Di dalam transaksi: pindai semua
baris modelAliases (cap 20rb, TEXT wajib selain itu
fallback; baris `__proto__` dilewati persis
Object.entries), value terparse string === alias &&
key !== model -> 400 duplikat tanpa tulis/notify;
selain itu upsert key=model value=JSON.stringify
(alias), COMMIT, notify, 200. Value tersimpan
surrogate/invalid/bukan-string tidak pernah ===
alias string body (body surrogate sudah fallback).
Writer WAL IMMEDIATE kolom kv persis (writer batch
#7 diperluas baca-scope-dalam-transaksi), COMMIT
ambigu = 500 tanpa notify/fallback (upsert
idempoten, retry aman).

Kanal invalidasi `models-invalidate` (pola pricing):
payload v1 kunci persis {v,eventId,type=
"models.updated"}, dedupe eventId ring 1000, token
per-proses sama, guard pengecualian sempit POST path
persis + token valid sesudah CSRF + mode publik.
Cache daftar dipindah ke modul bersama
`src/lib/yur/modelsListCache.js` diimpor route
models + route internal (instance sama, pola
pricingRepo); perilaku JS route tidak berubah
(TTL 30 detik, PUT membersihkan). Route internal
BUKAN API dashboard; tanpa token sah menolak semua.

## Klasifikasi kontrak (api-contract-testing)
Tidak ada perubahan kontrak wire: GET/PUT yang sama,
field/status/error yang sama, konsumen dashboard/
CLI-tools tidak berubah. Yang berubah hanya siapa
menjawab (Rust subset vs Node) di belakang flag
default mati + dua deviasi terarah dinyatakan: GET
Rust segar DB (tanpa cache 30 detik), cek duplikat
PUT atomik. Matriks: GET kosong/alias/disabled
alias-vs-provider/custom terbuang vs selamat/file
katalog ada/bentuk aneh relevan vs asing/guard/
publik/flag mati+flag tulis; PUT sukses/timpa
sendiri/duplikat/missing/falsy/tanpa-token fallback/
CSRF/anon/publik/body rusak/asing/notify sekali/
400 tanpa notify/DB sesudah; varian path/method/
header ganda; kanal invalidasi token/payload/dedupe.

## Bukti yang dituntut
Golden lawan JS hidup naik dari 1282 (referensi
route direplikasi modul hidup, bukan salinan
tangan), unit Rust katalog/GET/PUT/kanal, unit JS
kanal invalidasi, fmt+clippy `-D warnings` bersih,
commit lokal saja. Sisa final dinyatakan jujur di
plan (198 route-method asli sesudah batch ini).
