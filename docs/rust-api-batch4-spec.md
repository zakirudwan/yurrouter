# Spec batch API routes Rust #4 (18 Des 2026)

## Pilihan batch + alasan
Batch #3 menunda satu-satunya sisa `GET /api/providers`:
`?catalog=1` fallback Node karena katalog registry
(`getProviderCatalog()` di `src/shared/constants/providers.js` =
`REGISTRY.map(getProviderMetadata)`, 430 entri, ±183KB JSON hidup)
belum di-port. Batch ini mem-port katalog itu read-only di sidecar
di belakang flag yang sama `YUR_API_RUST=1`, fallback Node untuk
semua yang tidak pasti. Tidak ada mutasi, Node tetap satu-satunya
penulis DB dan pemilik registry; branding tetap; budget-per-key
tetap mati (`GET /api/keys` tetap ditunda, tidak dihidupkan lewat
Rust); Keybit/xiangchipi/Kei tidak disentuh; tidak menyalin
9router-rs.

Ditunda dengan alasan eksplisit:
- `GET /api/keys`: sama seperti batch #3 (quotaUsage budget-per-key
  mati atas perintah user + fxRate jaringan).
- Enkripsi/migrasi/status enkripsi, mutasi, LOCAL_ONLY: jalur
  tulis/batch tersendiri, sama seperti batch #2/#3.
- Konsumen katalog lain (`freeRankings.js`, `AI_PROVIDERS` /
  `buildProviderEntry` di providers.js): bukan kontrak HTTP batch
  ini; hanya bentuk `getProviderMetadata` yang keluar di
  `?catalog=1` yang dicerminkan.

## Sumber data + codegen (anti-drift)
Registry adalah 430 file JS (`open-sse/providers/registry/`) yang
hanya bisa dievaluasi JS; Rust tidak menafsirkan JS. Jadi:
- `rust/yur-sidecar/scripts/gen-provider-catalog.mjs` mengimpor
  REGISTRY hidup dan mengekstrak **field mentah** yang dibaca
  `getProviderMetadata`/`resolveProviderServiceKinds`/
  `collectProviderBaseUrls`/`isLocalProvider`/`isFreeProvider`/
  `isTosAvoidProvider`/`isExcludedFromAuto` ke
  `rust/yur-sidecar/src/provider_catalog.json` (ter-commit,
  deterministik, urutan registry persis). Field: id, uiAlias,
  alias, display{name,icon,color,textIcon,deprecationNotice},
  category, priority, hidden, noAuth, serviceKinds,
  media.serviceKinds, keberadaan kunci MEDIA_KIND_FROM_CONFIG,
  baseUrl terdeklarasi (transport + blok config + transports[]),
  authModes, authType, hasFree, freeQuotas, freeNote,
  passthroughModels, hasOAuth, tosAvoid, excludedFromAuto,
  deprecationNotice. `undefined` JS hilang di JSON persis seperti
  di respons (mis. alias gitlab/mmf).
- Logika metadata-nya sendiri **di-port ke Rust**
  (`rust/yur-sidecar/src/catalog.rs`), bukan JSON katalog jadi yang
  ditempel: urutan field, truthiness `||`, nullish `??`, `!!`,
  dedup Set serviceKinds, label kategori, isLocal/isFree/tosAvoid/
  excludedFromAuto semua dihitung Rust dari field mentah.
- Anti-drift: golden differential (CI) membangun katalog referensi
  dari JS hidup (REGISTRY + providerMetadata.js asli, alias `@/`
  ditulis ulang ke path file) dan membandingkan byte-per-byte
  (urutan kunci termasuk) dengan respons sidecar. Registry berubah
  tanpa menjalankan ulang codegen -> golden merah, bukan katalog
  basi diam-diam. Codegen dijalankan manual saat registry berubah:
  `node rust/yur-sidecar/scripts/gen-provider-catalog.mjs`.
- JSON mentah gagal parse di Rust -> `providers_response` None ->
  fallback Node (tidak panic, tidak menebak).

## Kontrak katalog (cermin providerMetadata.js + providerMeta.js)
Per entri, urutan field persis `getProviderMetadata`:
id, alias (`uiAlias || alias`; falsy keduanya -> kunci hilang di
JSON seperti JS undefined), name (`display.name || id`), icon /
color / textIcon (`display.x || null`), category, categoryLabel
(PROVIDER_CATEGORIES: apikey/oauth/freeTier/free/webCookie;
tak dikenal -> `String(category || "unknown")`), priority
(`?? 999`, null ikut 999), hidden/noAuth (`!!`), serviceKinds,
authModes/authType (`|| null`), hasFree (`!!`), freeQuotas/
freeNote (`|| null`), passthroughModels/hasOAuth (`!!`), isLocal,
isFree, tosAvoid, excludedFromAuto.
- serviceKinds: Set berurutan — deklarasi `serviceKinds` (bila
  array), lalu `media.serviceKinds`, lalu turunan
  MEDIA_KIND_FROM_CONFIG dalam urutan objek providerMeta.js
  (ttsConfig->tts, sttConfig->stt, embeddingConfig->embedding,
  imageConfig->image, imageToTextConfig->imageToText,
  videoConfig->video, musicConfig->music, searchViaChat->
  webSearch, fetchConfig->webFetch, systemoneConfig->systemone,
  ocrConfig->ocr) bila kunci config !== undefined; dedup kemunculan
  pertama; kosong -> ["llm"].
- isLocal: ada baseUrl terdeklarasi persis "local-device" atau
  cocok /localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0/i (substring,
  case-insensitive ASCII; pola ASCII jadi folding non-ASCII JS
  tanpa flag u tidak relevan).
- isFree: category free/freeTier ATAU `hasFree === true` (ketat,
  beda dari field hasFree yang `!!`).
- tosAvoid: `tosAvoid === true` atau
  `(display.deprecationNotice ?? deprecationNotice) ===
  "RISK_NOTICE"` (nullish: display null jatuh ke field atas).
- excludedFromAuto: boolean eksplisit menang; selain itu tosAvoid.

## Kontrak GET /api/providers?catalog=1
Guard sama persis batch #2/#3 (CLI token / sesi penuh TOTP /
requireLogin=false lokal murni / mode publik x-yur-public -> 404 /
401 {error:"Unauthorized"} / Vary: Origin). Dulu catalog=1 fallback
**sebelum** guard (guard JS yang memutuskan); sekarang guard Rust
yang sama dengan jalur tanpa catalog yang memutuskan — paritas
guard sudah dibuktikan golden batch #2/#3.
- `catalog` dibaca seperti `URLSearchParams.get`: nilai pertama
  menang, percent-decode (`%31` = "1"), `+` = spasi. Hanya persis
  "1" yang menyalakan katalog; nilai lain (0/true/kosong/tidak ada)
  = respons batch #3 tanpa kunci catalog.
- Respons `{connections:[...], catalog:[...]}` — urutan kunci
  connections lalu catalog persis spread route.js. Koneksi persis
  batch #3 (dekripsi connCrypto, strip, nama kompatibel). Tanpa
  Cache-Control tambahan.
- Method selain GET, path kapital/trailing-slash, flag mati, DB/
  secret tidak tersedia, bentuk koneksi tak tercerminkan -> fallback
  Node persis seperti sebelumnya. Tidak ada env launcher baru.

## Golden differential
Perluas `rust/yur-sidecar/scripts/golden-api.mjs`: katalog
referensi dari JS hidup (bukan salinan tangan), matriks:
catalog=1 kontrak penuh byte/urutan-kunci vs referensi +
connections tetap kontrak batch #3, catalog=1 anon 401 (bukan
fallback), catalog=0/true/kosong tanpa kunci catalog,
catalog=%31 menyala, duplikat catalog=0&catalog=1 mati dan
catalog=1&catalog=0 menyala (nilai pertama), POST catalog=1
fallback, mode publik catalog=1 404, flag-off catalog=1 fallback,
jumlah entri + id unik + alias hilang (gitlab/mmf) + tosAvoid/
isLocal/isFree/serviceKinds turunan terverifikasi dari referensi
hidup. Mock Node = penanda fallback; yang harus dijawab Rust tidak
boleh menyentuh mock. Unit Rust: entri sintetis untuk tiap aturan
metadata (truthiness/nullish/Set/label tak dikenal/isLocal/
tosAvoid/excludedFromAuto) + katalog ter-embed parse + 430 entri.

## Di luar batch
Keys, enkripsi/migrasi, mutasi, LOCAL_ONLY, executor/translator,
switch penulis DB, single binary final, tes HP, aktivasi produksi,
push/CI (proxy). Kuota 15+15 tidak terpenuhi (satu agent).
