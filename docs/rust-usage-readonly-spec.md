# Spec batch API Rust #8 — usage read-only aman: GET /api/usage/logs + /api/usage/request-logs + /api/usage/providers (18 Des 2026)

## Konteks + inventaris + pilihan batch
Di atas `9261a9d0` (models alias/disabled, golden
603/603). Inventaris: 240 route.js = 235 asli + 5
internal invalidasi; 12 path sudah ter-port sebagian,
228 route asli belum tersentuh. Kelompok usage ada
12 route:

- `[connectionId]` (+ claude-reset, codex-reset-credits):
  jaringan ke provider + refresh OAuth MENULIS DB +
  lepas kunci 429. Bukan read-only. Tetap Node.
- `stats`, `history`, `chart`, `stream`: agregasi +
  state in-memory Node (`pendingRequests`,
  `activeRequests`, `errorProvider`, `statsEmitter`)
  yang tidak bisa dicerminkan dari DB saja. Tetap Node.
- `export`: gate sesi penuh khusus + streaming file +
  redaksi payload. Tetap Node.
- `request-details`: payload request/response
  (teredaksi) + paginasi + parse tanggal bebas.
  Tetap Node.
- `logs`, `request-logs`: identik, `getRecentLogs(200)`
  murni baca `usageHistory` + nama koneksi.
- `providers`: `DISTINCT provider` dari
  `requestDetails` + nama node/katalog. Murni baca.

Batch ini mengambil tiga yang terakhir:
`GET /api/usage/logs`, `GET /api/usage/request-logs`,
`GET /api/usage/providers` di sidecar belakang
`YUR_API_RUST=1` (di atas `YUR_SIDECAR=1`, default
mati). Bukan flag tulis: tidak ada mutasi, tidak ada
invalidasi, tidak ada audit/cache Node yang perlu
diberi tahu (konsumen membaca DB segar; route JS
tidak mencatat audit). Golden membuktikan nol notify
internal selama batch ini.

Keamanan data (alasan kelompok ini aman):

- Kolom yang di-SELECT Rust dibatasi persis kebutuhan
  respons: logs mengambil
  `timestamp, provider, model, connectionId,
  promptTokens, completionTokens, status, tokens`
  dari `usageHistory` (kolom `apiKey`, `endpoint`,
  `cost`, `meta` TIDAK pernah di-SELECT — apiKey
  mentah tidak bisa keluar jalur ini), nama akun dari
  kolom `id, name, email` `providerConnections` saja
  (kolom `data`/envelope/secret tidak di-SELECT,
  tidak didekripsi, master secret tidak disentuh —
  lihat deviasi di bawah), providers mengambil
  `DISTINCT provider` + `id, name` `providerNodes`.
- Tidak ada payload request/response, tidak ada
  jaringan, tidak ada spawn, tidak ada tulis DB
  (read-only `query_only`), budget-per-key tidak
  disentuh/dihidupkan, branding tetap,
  Keybit/xiangchipi/Kei tetap mati, pale-tide/
  hermes-orkut tidak disentuh, tidak menyalin
  9router-rs, tanpa push/CI/aktivasi produksi.
  Kuota 15+15 tidak terpenuhi (satu agent, review
  adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential
lawan JS hidup, gate = cargo test + clippy
`-D warnings` + fmt; traps JS: truthiness `||`,
nullish `??`, `String(number)` ECMAScript, slice
UTF-16, `toUpperCase` Unicode, properti warisan
Object.prototype, `new Date` parse + waktu lokal/TZ,
urutan kategori katalog) dan `api-contract-testing`
(klasifikasi + matriks di bawah).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard, `/api/usage` di
PROTECTED_API_PATHS + deny-by-default): mode publik
`x-yur-public: 1` -> 404 -> auth (CLI token / sesi
penuh TOTP / `requireLogin=false` lokal murni) ->
route. GET tanpa CSRF. Query diabaikan kedua route
(logs/providers tidak membaca searchParams).
Kapital/trailing-slash/ter-encode path dan method
selain GET = fallback Node (Next tidak peka huruf).
Respons `Vary: Origin` seperti batch berauth lain,
tanpa `Cache-Control: no-store` (route JS tidak
menyetelnya; sama seperti combos/providers/keys).

### GET /api/usage/logs dan /api/usage/request-logs
Keduanya `getRecentLogs(200)` (usageRepo.js):

```sql
SELECT timestamp, provider, model, connectionId,
  promptTokens, completionTokens, status, tokens
FROM usageHistory ORDER BY id DESC LIMIT 200
```

Baris kosong -> `[]` (koneksi tidak dibaca). Selain
itu `connMap[c.id] = c.name || c.email || ""` dari
`getProviderConnections()` (semua koneksi, urut
priority), lalu tiap baris jadi string:

```
{DD-MM-YYYY HH:mm:ss lokal} | {model||"-"} |
{provider?.toUpperCase()||"-"} | {account} |
{sent} | {received} | {status||"-"}
```

- `account = connMap[connectionId] ||
  (connectionId ? connectionId.slice(0,8) : "-")`.
  Lookup objek JS mengkoersi kunci: `connectionId`
  null mencari kunci `"null"`, `""` mencari `""`.
  `slice` = UTF-16 code unit.
- `sent = promptTokens ?? tk.prompt_tokens ?? "-"`,
  `received` sama untuk completion, dengan
  `tk = tokens ? parseJson(tokens, {}) : {}`.
  Interpolasi template = `String(nilai)`.
- Tanggal: `formatLogDate(new Date(r.timestamp))`
  waktu LOKAL server Node (TZ proses / localtime),
  `padStart(2,"0")` per komponen, tahun apa adanya.
  Timestamp ditulis `toISOString()` oleh jalur usage.
- Seluruh fungsi dibungkus try/catch: error apa pun
  (tabel hilang, provider angka -> `toUpperCase`
  bukan fungsi, `tk` null -> akses properti melempar)
  -> `[]` status 200. Route tidak pernah 500 dari
  fungsi ini.

Subset Rust (selain itu fallback Node SEBELUM jawab,
yang mengembalikan `[]`/hasil JS persis):

- Tabel `usageHistory` + kolom query ada; baris
  teratas 200 `id DESC` (id INTEGER; id bukan
  integer = fallback).
- `timestamp`: teks ISO yang pasti — `YYYY-MM-DD`
  (tengah malam UTC) atau datetime `T` berzona
  `Z`/`±HH:MM` (fraksi opsional), tanggal kalender
  valid, detik <= 59, tahun hasil 2000..2037; atau
  NULL (= epoch, `new Date(null)`). Format bebas
  lain yang diterima `Date.parse` JS (tanpa zona =
  lokal, `"123"`, RFC, dsb) = fallback. BLOB =
  fallback.
- Zona waktu lokal dicerminkan dari env `TZ` proses
  sidecar (launcher kini meneruskan `TZ` Node hanya
  saat `YUR_API_RUST=1`) atau `/etc/localtime`:
  parser TZif (v1/v2/v3, transisi + ttinfo) dan
  POSIX TZ offset-tetap (`UTC0`, `WIB-7`, `<+07>-7`)
  ditulis sendiri tanpa crate tanggal. Nama zona
  (`Asia/Jakarta`, `:Asia/Jakarta`, path absolut)
  dibaca dari `/usr/share/zoneinfo`. Di luar itu
  (POSIX DST beraturan tanpa file zoneinfo
  (`EST5EDT,M3.2.0/...`; `EST5EDT` sendiri ada file
  zoneinfo-nya dan dibaca sebagai TZif), nama
  `localtime` (Node/ICU jatuh UTC walau file symlink
  ada), file
  hilang/rusak, timestamp sesudah transisi terakhir
  TZif yang footer-nya DST, platform tanpa zoneinfo
  seperti Windows tanpa TZ POSIX) = fallback Node.
  `TZ=""` = UTC (perilaku Node terverifikasi).
  Perubahan `process.env.TZ` runtime di Node sesudah
  sidecar start tidak terlihat Rust (batas tercatat).
- `provider`: NULL/`""` -> `"-"`; string ASCII ->
  uppercase ASCII (non-ASCII = fallback, aturan
  `toUpperCase` Unicode tidak ditebak); tipe lain =
  fallback.
- `model`/`status`: NULL/`""` -> `"-"`; string
  verbatim (Unicode, `|`, newline apa adanya); tipe
  lain (BLOB; angka di kolom TEXT sudah jadi teks
  oleh afinitas SQLite) = fallback.
- `connectionId`: NULL/`""`/string. Lookup
  `connMap` persis koersi kunci JS di atas; kunci
  warisan Object.prototype (`__proto__`,
  `constructor`, `toString`, `valueOf`,
  `hasOwnProperty`, `isPrototypeOf`,
  `propertyIsEnumerable`, `toLocaleString`,
  `__defineGetter__`, `__defineSetter__`,
  `__lookupGetter__`, `__lookupSetter__`) TANPA baris
  koneksi ber-id itu = fallback (JS menghasilkan
  sumber fungsi/`[object Object]`); dengan baris
  own, nilai own yang dipakai persis JS (kecuali
  `__proto__`: assignment string diabaikan setter,
  lookup selalu Object.prototype = fallback selalu).
  Nilai own falsy (`""`) lanjut ke
  `connectionId.slice(0,8)` UTF-16; potongan yang
  membelah surrogate pair = fallback (lone surrogate
  tidak bisa diwakili String Rust).
- Koneksi: hanya kolom `id, name, email`. BLOB di
  ketiganya atau id duplikat = fallback. `name`/
  `email` NULL/`""` falsy persis `||`. Id NULL
  berkunci `"null"` persis JS.
  Deviasi disengaja: JS `getProviderConnections()`
  mendekripsi envelope semua koneksi (dan bisa
  membuat file master secret bila hilang); Rust
  tidak membaca kolom `data` sama sekali karena
  nama/email adalah kolom yang menimpa hasil
  dekripsi di `rowToConn`. Wire identik, secret
  tidak disentuh, file master tidak dibuat.
- `promptTokens`/`completionTokens`: NULL -> lanjut
  `tk`; integer |x| <= 2^53-1 dan REAL finite ->
  `String(number)` ECMAScript persis (`1e+21`,
  `1e-7`, `-0` -> `"0"`); teks verbatim (afinitas
  INTEGER membiarkan teks non-angka); BLOB/Inf/NaN/
  integer raksasa = fallback.
- `tokens`: NULL/`""` -> `{}`; teks JSON valid
  objek -> `prompt_tokens`/`completion_tokens`
  bernilai number/string/bool (String() persis;
  null/absen -> `"-"` bila kolom NULL); JSON rusak
  -> `{}` persis parseJson; JSON valid bukan objek
  (string/angka/bool/array) -> properti undefined
  persis JS; JSON `null` (JS melempar -> `[]`) dan
  nilai objek/array di dalam tokens = fallback.
  Nesting JSON > 100 dan escape surrogate tak
  berpasangan = fallback (serde menolak, JS menerima).

### GET /api/usage/providers
`getDistinctProviders()`:
`SELECT DISTINCT provider FROM requestDetails WHERE
provider IS NOT NULL ORDER BY provider ASC`, lalu
per id: nama dari `nodeMap[id]` (providerNodes,
`nodeMap[node.id] = node.name`) bila truthy, selain
itu `getProviderByAlias(id) || AI_PROVIDERS[id]`
`.name` bila ada, selain itu id itu sendiri.
Respons `{providers: [{id, name}, ...]}` urutan
kunci `id` lalu `name`.

- Urutan DISTINCT = urutan SQLite `ORDER BY provider
  ASC` (kolasi BINARY untuk teks); Rust memakai
  query yang sama persis, bukan sort sendiri.
- `AI_PROVIDERS` = gabungan kategori berurutan
  free, freeTier, oauth, apikey, webCookie (urutan
  registry di dalam kategori; id duplikat antar
  kategori: nilai kategori belakangan menang, posisi
  kunci pertama tetap — semantik spread JS).
  `getProviderByAlias` memindai `Object.values`
  urutan itu, cocok `alias === id || id === id`
  dengan `alias = uiAlias || alias` registry dan
  `name = display.name`. Data mentah dari katalog
  ter-embed batch #4 (`provider_catalog.json`);
  golden membangun referensi dari REGISTRY JS hidup
  + aturan kategori/alias/nama di atas, jadi
  registry berubah tanpa codegen = golden merah.
  Kategori di luar lima itu tidak masuk AI_PROVIDERS
  persis JS.
- Subset: provider teks (termasuk `""` -> nama `""`
  kecuali node/katalog menamai); BLOB = fallback.
  Id warisan Object.prototype tanpa node own truthy
  dan tanpa entri katalog = fallback (JS:
  `AI_PROVIDERS["toString"].name === "toString"`,
  `["constructor"].name === "Object"`, dsb).
  `__proto__` = fallback selalu (nodeMap maupun
  AI_PROVIDERS lookup-nya Object.prototype).
  Node: hanya `id, name`; BLOB/duplikat id =
  fallback; nama node NULL/`""` falsy lanjut katalog
  persis `if (nodeMap[providerId])`.

## Klasifikasi kontrak (api-contract-testing)
Provider: tiga route di belakang dashboardGuard,
konsumen dashboard (halaman usage: daftar provider
untuk filter, panel log). Klasifikasi: **bukan
perubahan wire**. Subset Rust di belakang flag yang
sama; bentuk di luar subset tetap dijawab Node
persis seperti sebelumnya (termasuk `[]` dari catch
getRecentLogs dan 500 route providers bila DB rusak
— Rust fallback, tidak meniru 500). Tidak ada field
baru/hilang, status/header sama, urutan array dan
kunci sama. Rollback = matikan `YUR_API_RUST`
(atau `YUR_SIDECAR`), tanpa migrasi data karena
tidak ada tulis.

Matriks tes (golden differential lawan JS hidup +
unit Rust):

| Kasus | Harapan |
|---|---|
| logs kosong / 1 baris / >200 baris | `[]` / format persis / tepat 200 teratas id DESC |
| TZ Asia/Jakarta, America/New_York (DST musim panas+dingin), UTC0, WIB-7, TZ kosong, tanpa TZ (/etc/localtime) | jam lokal persis referensi Intl JS hidup |
| TZ POSIX DST beraturan / zona tak dikenal | fallback Node |
| timestamp date-only, offset +07:00, fraksi, NULL, format bebas, tanggal mustahil, detik 60 | subset persis / fallback |
| provider/model/status NULL/kosong/Unicode/pipe | `"-"`/verbatim; provider non-ASCII fallback |
| connectionId cocok nama/email/kosong/null/`"null"`/warisan/`__proto__`/slice emoji | akun persis / fallback yang ditandai |
| prompt kolom int/real 1.5/1e21/teks/NULL+tokens segala bentuk | String() JS persis / fallback objek-array-null |
| apiKey di usageHistory | tidak pernah muncul di respons |
| providers distinct urut, node menang, alias cx->OpenAI Codex, id katalog, tak dikenal, `""`, warisan, `__proto__`, BLOB | nama persis referensi REGISTRY hidup / fallback |
| anon 401, CLI token, requireLogin=false lokal/asing, mode publik 404 | guard sama batch berauth |
| flag mati, method POST/HEAD, kapital, slash, query | fallback Node / query diabaikan |
| tabel usageHistory/requestDetails hilang | fallback Node (JS `[]`/500 tetap milik Node) |

## Rencana implementasi
1. `rust/yur-db`: query read-only baru
   `usage_log_rows()` (200 baris, nilai SQL mentah
   berjenis, None bila BLOB/integer raksasa di kolom
   yang tidak dicerminkan), `connection_names()`
   (id/name/email), `distinct_usage_providers()` +
   `provider_node_names()` (id/name). Kolom secret
   tidak di-SELECT.
2. `rust/yur-sidecar/src/usage.rs`: format log +
   providers response murni (Option = fallback),
   parser TZif/POSIX-tetap, `String(number)` ECMA,
   slice UTF-16, nama katalog dari
   `catalog.rs` (urutan kategori AI_PROVIDERS).
3. `main.rs`: tiga path ke router + API_BATCH_PATHS
   + API_BATCH2_PATHS, handler di `api_batch2`.
4. `scripts/sidecar-launcher.cjs`: teruskan `TZ`
   hanya saat `YUR_API_RUST=1` + tes launcher.
5. Golden: seed usageHistory/requestDetails, referensi
   JS hidup (formatLogDate via Intl zona sama,
   AI_PROVIDERS dari REGISTRY hidup, konstanta route/
   repo diekstrak source), matriks di atas, hitung
   fallback persis, nol notify.
6. Gate: cargo test yur-db + yur-sidecar, fmt,
   clippy `-D warnings`, vitest launcher, golden
   penuh. Review adversarial sesudah hijau, fix,
   commit lokal. Update plan + graphify lesson.

Sisa sesudah batch ini (jujur): 225 route asli belum
tersentuh (228-3), termasuk usage lain 9 route di
atas, models custom/availability/catalog-sync/test,
key-templates, PUT/DELETE keys/providers/nodes/pools,
OAuth/auth mutasi, cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB,
single binary final, tes HP, aktivasi produksi,
push/CI.
