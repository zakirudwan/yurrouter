# Spec batch API Rust #19 — usage chart read-only aman: GET /api/usage/chart (18 Des 2026)

## Konteks + inventaris + pilihan batch
Di atas `9073cad8` (PUT keys access/grup/templat/aturan,
golden 1146/1146; 203 route-method asli sisa). Kelompok
usage tersisa 9 route: `[connectionId]` (+ claude-reset,
codex-reset-credits), `stats`, `history`, `chart`,
`stream`, `export`, `request-details`.

Koreksi atas catatan batch #8: `chart` BUKAN state
in-memory. `getChartData` (usageRepo.js) murni baca DB —
`usageHistory` (today/24h) atau `usageDaily`
(7d/30d/60d/all) — tanpa `pendingRequests`/
`activeRequests`/`errorProvider`/`statsEmitter` (itu
`stats`/`history`/`stream`), tanpa jaringan/refresh
OAuth (`[connectionId]`), tanpa payload/redaksi
(`export`/`request-details`). Jadi chart adalah usage
route aman berikutnya, satu route-method:
`GET /api/usage/chart?period=today|24h|7d|30d|60d|all`
di sidecar belakang `YUR_API_RUST=1` (di atas
`YUR_SIDECAR=1`, default mati). Bukan flag tulis: tidak
ada mutasi/invalidasi/audit/cache Node (route JS tidak
mencatat audit, konsumen membaca DB segar). Golden
membuktikan nol notify, termasuk flag tulis nyala.

Keamanan data:

- Kolom SELECT Rust dibatasi persis query JS:
  `timestamp, promptTokens, completionTokens, cost`
  dari `usageHistory` (kolom `apiKey`/`provider`/`model`/
  `connectionId`/`endpoint`/`status`/`tokens`/`meta`
  TIDAK pernah di-SELECT) atau `dateKey, data` dari
  `usageDaily` (agregat harian; field selain
  promptTokens/completionTokens/cost/requests tidak
  dikeluarkan). Tidak ada secret/envelope/master,
  jaringan, spawn, atau tulis DB (read-only
  `query_only`).
- Budget-per-key tidak disentuh/dihidupkan, branding
  tetap, Keybit/xiangchipi/Kei tetap mati,
  pale-tide/hermes-orkut tidak disentuh, tidak menyalin
  9router-rs, tanpa push/CI/aktivasi produksi.
  Kuota 15+15 tidak terpenuhi (satu agent, review
  adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential lawan
JS hidup — referensi `getChartData` direplikasi dengan
`Date`/`Intl`/`node:sqlite` hidup + konstanta diekstrak
dari source route/repo supaya drift source memerahkan
golden, gate = cargo test + clippy `-D warnings` + fmt;
traps JS: `||` truthiness + koersi `+` string, parse
tanggal lokal/`setHours`/`setDate` DST, label
`toLocale*` en-US, `JSON.stringify` Infinity/NaN->null
dan -0->0, integer SQLite >2^53-1 melempar di
node:sqlite, urutan kunci, query URLSearchParams nilai
pertama) dan `api-contract-testing` (klasifikasi +
matriks di bawah).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard, `/api/usage` di
PROTECTED_API_PATHS + deny-by-default): mode publik
`x-yur-public: 1` -> 404 -> auth (CLI token / sesi
penuh TOTP / `requireLogin=false` lokal murni) ->
route. GET tanpa CSRF. Kapital/trailing-slash/
ter-encode path dan method selain GET = fallback Node.
Header ganda/non-UTF8 (cookie/cli-token/x-yur-public/
host/origin) = fallback Node sebelum mode publik
(seperti batch #15/#16; Node menggabung header ganda
sehingga `x-yur-public` ganda bukan `"1"`).
Respons `Vary: Origin`, tanpa `Cache-Control: no-store`
(route JS tidak menyetelnya).

Route: `period = searchParams.get("period") || "7d"`;
di luar `{today,24h,7d,30d,60d,all}` ->
`400 {error:"Invalid period"}` SEBELUM DB usage
disentuh (validasi mendahului `getChartData`), sesudah
guard (anon invalid = 401, publik invalid = 404).
Query URLSearchParams persis: nilai pertama menang,
percent-decode, `+`=spasi, `period=`/absen = `7d`,
parameter lain diabaikan. Error `getChartData` (tabel
hilang dsb) -> JS 500 `{error:"Failed to fetch chart
data"}`; Rust fallback Node, tidak meniru 500.

Zona waktu lokal = TZ Node (launcher meneruskan `TZ`
saat `YUR_API_RUST=1`, parser TZif/POSIX-tetap batch
#8). Zona tak tercerminkan (POSIX DST beraturan tanpa
file zoneinfo, nama tak dikenal/`localtime`) = fallback
Node untuk period valid; period invalid tetap 400 Rust
(validasi tidak butuh zona/DB usage).

### period=today / 24h (usageHistory)
24 bucket `{label,tokens,cost,requests}` urutan kunci
itu. today: mulai tengah malam lokal hari ini, bucket
per jam absolut (`start + i*3600000`, hari DST 23/25 jam
label bisa dobel/lompat persis JS), baris
`WHERE timestamp >= startISO`, lewati `t < start ||
t >= start+24h`. 24h: mulai `now-24h`, bucket per jam
absolut, lewati `t < start || t > now`, indeks
`min(floor((t-start)/3600000), 23)` (baris tepat `now`
masuk bucket terakhir). Label
`toLocaleTimeString("en-US",{hour:"2-digit",
minute:"2-digit",hour12:false})` waktu lokal
(tengah malam `"00:00"` di Node/ICU saat ini —
terverifikasi hidup; golden memakai labelFn JS hidup
yang sama jadi perbedaan ICU memerahkan golden, bukan
diam-diam menyimpang). Akumulasi urutan query yang sama
persis (tanpa ORDER BY): `tokens += (prompt||0) +
(completion||0)`, `cost += cost||0`, `requests += 1`,
semua f64 JS (overflow -> Infinity -> JSON `null`).

Subset Rust (selain itu fallback Node SEBELUM jawab):
- `now` tahun lokal 2000..2037; tengah malam lokal
  hari ini ada dan tunggal (midnight hilang/berulang
  saat transisi DST tepat tengah malam = fallback).
- Baris ter-SELECT <= 1.000.000 (lebih = fallback;
  JS memuat semua, Node yang menanggung).
- `timestamp` teks ISO subset batch #8
  (`parse_iso_ms`: date-only UTC / datetime `T`
  berzona, kalender valid, detik <= 59). Teks bebas/
  BLOB yang lolos `>=` string SQLite = fallback
  (JS: Invalid Date dilewati di today, melempar di
  24h -> 500; keduanya milik Node). Timestamp
  integer/real tidak pernah ter-SELECT (perbandingan
  tipe SQLite angka < teks) persis JS.
- `promptTokens`/`completionTokens`/`cost`: NULL/`""`
  -> 0 (`||`), integer |x| <= 2^53-1, REAL finite.
  Teks lain (`"5x"` -> koersi string JS `"53"`),
  BLOB, REAL Inf/NaN, integer raksasa (node:sqlite
  melempar ERR_OUT_OF_RANGE, better-sqlite3
  membulatkan — beda driver) = fallback. -0 dinormalkan
  0 (`-0 || 0`).

### period=7d / 30d / 60d / all (usageDaily)
`loadDaysInRange`: 7/30/60 =
`WHERE dateKey >= cutoff ORDER BY dateKey ASC` dengan
cutoff tanggal lokal `today-(N-1)`; all = semua baris
urut dateKey. `dayMap[dateKey] = parseJson(data, {})`.
Bucket tanggal kalender lokal (setDate): 7/30/60 =
N hari berakhir hari ini; all = dari
`new Date(dayRows[0].dateKey + "T00:00:00")` (tengah
malam lokal) sampai hari ini,
`diffDays = max(1, round((today-earliest)/86400000)+1)`,
baris kosong -> `[]`, earliest masa depan -> 1 bucket.
Label `toLocaleDateString("en-US",{month:"short",
day:"numeric"})` (`"Dec 17"`, tanpa padding).
Nilai: `tokens = (promptTokens||0)+(completionTokens||0)`,
`cost = cost||0`, `requests = requests||0` dari objek
harian; hari tanpa baris = 0 semua.

Subset Rust (selain itu fallback):
- Baris ter-SELECT <= 20.000; `dateKey` semua teks,
  tanpa duplikat (PK kanonis; duplikat urutan JS tak
  dispesifikasikan), bukan `__proto__` (assignment
  mengubah prototipe dayMap dan lookup tanggal bisa
  mewarisi), BLOB = fallback.
- all: dateKey baris pertama kanonis `YYYY-MM-DD`
  kalender valid (non-kanonis JS Invalid Date -> `[]`,
  tanggal mustahil bergeser bulan — tidak ditebak),
  tengah malam lokalnya ada+tunggal, `diffDays`
  <= 3662 (lebih = fallback, JS membuat array raksasa).
- `data`: NULL -> `{}`; teks JSON rusak -> `{}`
  (parseJson); JSON bukan objek (null/string/angka/
  bool/array) -> nol semua persis JS; objek -> field
  prompt/completion/cost/requests: absen/null/`""`/
  `false` -> 0, number finite. String lain/`true`/
  objek/array di field (koersi JS) = fallback.
  Nesting > 100, escape surrogate tak berpasangan,
  literal angka overflow (`1e999` = Infinity di
  JSON.parse, ditolak serde) = fallback. BLOB/angka
  di kolom data = fallback. Field ekstra diabaikan
  persis JS (tidak keluar).

## Klasifikasi kontrak (api-contract-testing)
Provider: satu route di belakang dashboardGuard,
konsumen dashboard usage (`UsageChart.js` period
pilihan, `HourlyTrafficChart.js` period=24h).
Klasifikasi: **bukan perubahan wire**. Subset Rust di
belakang flag yang sama; bentuk di luar subset tetap
dijawab Node persis sebelumnya (termasuk 500 route).
Tidak ada field baru/hilang, status/header sama,
urutan array/kunci sama, angka f64 yang sama (byte
JSON angka bisa beda format dari JSON.stringify,
mis. `10.0` vs `10`, nilai parse sama — sama seperti
batch sebelumnya). Rollback = matikan `YUR_API_RUST`
(atau `YUR_SIDECAR`), tanpa migrasi karena tidak ada
tulis.

Matriks tes (golden differential lawan JS hidup +
unit Rust):

| Kasus | Harapan |
|---|---|
| 6 period + default/kosong/duplikat/encoded | bucket persis referensi JS hidup (label Intl zona sama) |
| period invalid/case/spasi/%zz, anon, publik, tabel usage hilang, TZ rusak | 400 sesudah guard, sebelum DB usage/zona; 401/404 guard duluan |
| today/24h baris di dalam/luar jendela, masa depan, null/float/teks-kosong, apiKey di tabel | akumulasi persis; apiKey tidak keluar |
| timestamp integer (tak ter-SELECT), teks bebas/BLOB/teks-angka/Inf/integer raksasa | Rust persis / fallback yang ditandai |
| daily 7/30/60/all, kosong, masa depan, JSON rusak/bukan-objek/field kosong-false, field ekstra | bucket persis referensi |
| daily __proto__/BLOB dateKey/data/field string-true/1e999/earliest non-kanonis/diff raksasa | fallback |
| zona Asia/Jakarta, America/New_York, WIB-7, TZ kosong, TZ rusak | label/tanggal persis / fallback period valid |
| flag mati, flag tulis nyala, POST/HEAD, kapital, slash, ter-encode, header ganda | fallback / Rust read-only nol notify |
| requireLogin=false lokal vs Origin asing, CLI token | guard sama batch berauth |
| tabel usageHistory/usageDaily hilang terpisah | period terkait fallback, period lain tetap Rust, invalid tetap 400 |

## Rencana implementasi
1. `rust/yur-db`: `usage_chart_history_rows(since_iso)`
   + `usage_daily_rows(cutoff)` read-only, SQL identik
   JS, cap baris (None = fallback), kolom secret tidak
   di-SELECT.
2. `rust/yur-sidecar/src/usage.rs`: chart murni
   (Option = fallback) — civil/midnight lokal dari
   LocalZone batch #8, label en-US, subset numerik/
   JSON di atas, `chart_history_since` +
   `chart_daily_cutoff` supaya query persis JS.
3. `main.rs`: route + API_BATCH_PATHS +
   API_BATCH2_PATHS, handler di `api_batch2` (guard ->
   period 400 -> zona -> query), header ganda fallback
   untuk chart.
4. Golden: seed usageHistory/usageDaily relatif now,
   referensi getChartData JS hidup (Date/Intl/SQLite
   zona sama), konstanta source, matriks di atas,
   hitung fallback persis, nol notify.
5. Gate: cargo test yur-db + yur-sidecar, fmt, clippy
   `-D warnings`, golden penuh. Review adversarial
   sesudah hijau, fix, commit lokal. Update plan +
   graphify lesson.

Sisa sesudah batch ini (jujur): 202 route-method asli
belum tersentuh (203-1), termasuk usage lain 8 route
(stats/history/stream state in-memory, export/
request-details payload, [connectionId] jaringan+
refresh menulis), models catalog-sync/test +
GET/PUT /api/models, PUT providers/keys sisa,
OAuth/auth mutasi, cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB, single
binary final, tes HP, aktivasi produksi, push/CI.
