# Spec batch API routes Rust #5 (18 Des 2026)

## Pilihan batch + alasan
Batch #2–#4 menunda `GET /api/keys` karena route JS menempelkan
`quotaUsage` per key + `fxRate` yang bisa memicu fetch jaringan.
Batch ini mem-port **GET saja, read-only**, di sidecar di belakang
flag yang sama `YUR_API_RUST=1`, fallback Node untuk semua yang
tidak pasti. Node tetap satu-satunya penulis DB, satu-satunya yang
fetch kurs, dan satu-satunya pemilik mutasi key (POST/PUT/DELETE
`/api/keys` + `/api/keys/:id` tetap Node).

**Budget-per-key tidak dihidupkan lewat Rust.** Rust tidak
menambah/menjalankan enforcement apa pun: tidak ada
`enforceV1KeyQuota`, tidak ada penghitungan request, tidak ada
validasi/ubah cap, tidak ada reset usage. Yang dibaca Rust persis
yang sudah dikeluarkan route JS hari ini: field cap apa adanya dari
`rowToKey` + counter `quotaUsage` yang sudah tersimpan. Catatan
jujur: komentar `keyQuota.js` menyebut override user 12 Des 2026
budget-per-key diminta, sedangkan spec batch #2–#4 menyebutnya
mati atas perintah user; batch ini mengikuti brief batch #5
(tidak menghidupkan) dan tidak mengubah perilaku JS yang ada —
keputusan produk itu di luar batch port ini.

Branding tetap; Keybit/xiangchipi/Kei tidak disentuh; tidak
menyalin 9router-rs; pale-tide tidak disentuh.

Ditunda dengan alasan eksplisit:
- Mutasi keys (POST `/api/keys`, PUT/DELETE `/api/keys/:id`,
  reset quota): jalur tulis + CSRF, batch tersendiri.
- Fetch kurs live + tulis cache kv + jalur stale-cache/
  stale-memory/unknown `getFxRate`: milik Node (lihat fxRate).
- Enkripsi/migrasi, LOCAL_ONLY, executor/translator: sama seperti
  batch sebelumnya.

## Klasifikasi kontrak (api-contract-testing)
Provider: `src/app/api/keys/route.js` GET + `apiKeysRepo.rowToKey`
+ `keyQuota.getQuotaUsage` + `fxRate.getFxRate`, di belakang
dashboardGuard (`/api/keys` di PROTECTED_API_PATHS, bukan
LOCAL_ONLY, bukan jalur publik mode publik).
Konsumen dikenal: dashboard Next (EndpointPageClient,
SummaryTiles, cli-tools, media-providers example card, mitm) +
Svelte dashboard (`api.js`/`api-keys`/`mitm`/`cli-tools`) — semua
membaca `{keys, fxRate}`, `key` selalu null, `keyPrefix` untuk
tampilan, `quotaUsage`/`fxRate` untuk kontrol kuota.
Klasifikasi: **bukan perubahan wire**. Ini migrasi provider
bertahap (staged migration) di belakang flag: bentuk respons,
status, header guard, urutan kunci persis JS; kombinasi lama
(flag mati / fallback) = provider Node lama utuh; kombinasi baru
(flag nyala) hanya menjawab bila hasilnya pasti sama dengan JS
tanpa jaringan dan tanpa tulis. Rollback = matikan
`YUR_API_RUST` (atau fallback otomatis per request).

## Guard
Sama persis batch #2–#4 (CLI token / sesi penuh TOTP /
requireLogin=false lokal murni / mode publik `x-yur-public` -> 404
`{error:"Not found"}` / 401 `{error:"Unauthorized"}` /
`Vary: Origin`). Method selain GET, path kapital/trailing-slash,
flag mati -> fallback Node. Subpath `/api/keys/:id` bukan path
batch (perilaku sidecar lama: 404, tidak diubah batch ini).
Query string diabaikan seperti route JS. Tanpa Cache-Control
tambahan (route JS tidak memasangnya).

## Kontrak GET /api/keys (cermin route.js + rowToKey)
Respons `{keys:[...], fxRate:{...}}`, urutan kunci itu. Keys
`ORDER BY createdAt ASC` (SQL yang sama). Per key urutan field
persis `rowToKey` lalu `quotaUsage` ditempel terakhir:
id, key (selalu null), name, machineId, isActive (`===1`),
createdAt, access, rpmLimit/tpmLimit (`?? null`), keyGroup/
keyTemplate (`|| null`), routingRules (`parseJson(row, null)`,
kunci integer-like diurutkan seperti JSON.stringify), 6 field
quota (`?? null`), keyPrefix, mustRotate (`===1`), quotaUsage.
- access = `keyAccessFromColumns`: restricted hanya bila kolom
  `===1`; selain itu `{restricted:false, allow:[]}`. Restricted:
  accessAllow string di-JSON.parse (rusak/bukan array -> []),
  normalizeAllowList persis (string saja, trim, buang kosong,
  dedup case-insensitive, ejaan pertama menang). Entri non-ASCII
  -> fallback Node (trim/toLowerCase Unicode JS tidak dicerminkan
  diam-diam).
- keyPrefix = `row.keyPrefix || (row.key && !startsWith("hash:")
  ? slice(0,12) : null)`. **Kolom `keyHash` tidak pernah
  di-SELECT Rust**, jadi hash secret tidak bisa keluar; kolom
  `key` hanya dibaca untuk derivasi prefix persis JS dan tidak
  pernah dikeluarkan utuh/dilog. Derivasi dari key non-ASCII atau
  key truthy bukan string -> fallback Node (slice UTF-16 JS).
  Key legacy plaintext <12 karakter: prefix = key utuh, persis
  kontrak JS hari ini (mengubahnya = perubahan kontrak terpisah).
- BLOB di kolom terpilih mana pun, integer |x| > 2^53-1 (driver JS
  kehilangan presisi), id bukan string (binding query quotaUsage),
  JSON routingRules/accessAllow nesting >100 (limit serde vs JS)
  -> fallback Node.

## quotaUsage (cermin getQuotaUsage, baca saja)
Per key: `{day, month, resetDay, resetMonth}`.
- periodKey WIB (Asia/Jakarta, UTC+7 tanpa DST): day `YYYY-MM-DD`,
  month `YYYY-MM`, dari jam request.
- day/month = baris `apiKeyQuotaUsage` persis (SELECT * urutan
  kolom schema: apiKeyId, periodType, periodKey, tokensUsed,
  costMicroUsdUsed, costIdrMicroUsed, requests,
  unknownCostRequests, updatedAt), atau objek default nol tanpa
  `updatedAt` bila baris tidak ada — persis JS.
- resetDay/resetMonth = tengah malam WIB berikutnya (harian/
  bulanan) sebagai ISO `...T17:00:00.000Z` (00:00 WIB).
- Tabel hilang / urutan kolom beda dari schema / BLOB / integer
  raksasa -> fallback Node (JS di sana meng-omit quotaUsage per
  key lewat try/catch; fallback menghasilkan respons akhir yang
  sama lewat Node, Rust tidak menebak).
- Tidak ada tulis counter/reset/enforcement (lihat budget di atas).

## fxRate (jaringan tidak pasti -> fallback Node)
Cermin `getFxRate` hanya untuk jalur yang **pasti tanpa jaringan
dan tanpa tulis**:
1. Override manual kv `yur/fxRateOverride` dengan `rate` number
   finite >0 -> `{rate, date: setAt.slice(0,10), source:"manual",
   fetchedAt: Date.parse(setAt)||0}`. `setAt` hilang/null ->
   kunci `date` hilang di JSON persis JS (undefined). Bentuk aneh
   (rate bukan number, setAt bukan string, setAt tanpa zona waktu
   berjam, tanggal tak terparse persis) -> fallback Node.
2. Selain itu cache kv `yur/fxRateUsdIdr` segar: `rate` number
   truthy dan umur `now - fetchedAt < 6 jam` (persis `<` JS;
   fetchedAt masa depan ikut segar) -> `{rate, date,
   source:"cache", fetchedAt}`. `date` wajib string/null.
3. Selain itu (cache basi/hilang/rusak, rate falsy/bukan number,
   fetchedAt bukan number) -> **fallback Node**: JS di sana fetch
   open.er-api.com (timeout 8 dtk), menulis cache kv, atau jatuh
   ke stale-cache/stale-memory/unknown, dan route meng-`catch`
   jadi `fxRate:null` bila throw. Rust tidak fetch, tidak menulis
   cache, tidak menebak kurs.
Catatan jujur: memCache proses Node tidak terlihat Rust. Bila kv
segar, JS normalnya mengembalikan entri yang sama (cache ditulis
proses yang sama memperbarui mem+kv); penulis kv eksternal yang
membuat mem Node beda dari kv adalah sisa ketidakpastian yang
diterima batch ini, sama kelasnya dengan DB-sebagai-kebenaran di
batch #2–#4. Cache basi selalu fallback, jadi jalur fetch/stale
tidak pernah ditebak Rust.
Keys kosong pun fxRate tetap dievaluasi seperti JS (fx tidak pasti
= fallback walau tidak ada key).

## Flag + fallback + env launcher
Tetap hanya `YUR_API_RUST=1` di atas `YUR_SIDECAR=1`. Tidak ada
env launcher baru (DATA_DIR sudah diteruskan saat flag nyala;
fx/quota dibaca dari DB yang sama). Flag mati = proxy Node persis
lama.

## Golden differential + matriks kontrak
Perluas `rust/yur-sidecar/scripts/golden-api.mjs` (DB golden
ditambah kolom quota apiKeys + tabel apiKeyQuotaUsage sesuai
schema.js; referensi JS hidup ditulis ulang dari route/repo/
keyQuota/fxRate, periodKeys/resetAt dihitung Intl/Date JS hidup):
- Kontrak penuh urutan-kunci: key hashed (keyHash+hash: tidak
  keluar, prefix tersimpan), key legacy plaintext (prefix slice,
  key utuh tidak keluar), key nonaktif/restricted (allow trim/
  dedup/bukan-string), routingRules objek + rusak, cap quota
  terisi/null, usage day+month ada, usage sebagian (default nol),
  urutan createdAt.
- fxRate: override manual menang atas cache; override tanpa
  setAt (date hilang); cache segar; cache basi -> fallback;
  tanpa cache/override -> fallback; override rate invalid +
  cache segar -> cache; bentuk fx aneh -> fallback.
- Guard: anon 401 bukan fallback, mode publik 404, CLI token
  lolos, requireLogin=false lokal lolos.
- Fallback: POST, kapital, trailing-slash, flag-off, BLOB,
  tabel quotaUsage hilang, kolom usage ekstra.
- Secret tidak keluar: hash, `hash:...`, key plaintext utuh.
Unit Rust: rowToKey/access/prefix, periodKeys+resetAt (batas
bulan/tahun/kabisat), fx override/cache/batas TTL persis,
quotaUsage default vs baris.
Mock Node = penanda fallback; yang harus dijawab Rust tidak boleh
menyentuh mock.

## Di luar batch
Mutasi keys, fetch/tulis fx, enkripsi/migrasi, LOCAL_ONLY,
executor/translator, switch penulis DB, single binary final, tes
HP, aktivasi produksi, push/CI (proxy). Kuota 15+15 tidak
terpenuhi (satu agent, review adversarial sendiri).
