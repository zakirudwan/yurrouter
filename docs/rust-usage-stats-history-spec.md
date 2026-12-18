# Spec batch API Rust #23 — usage stats/history aman via kanal state Node: GET /api/usage/stats + GET /api/usage/history (18 Des 2026)

## Konteks + inventaris + pilihan batch
Di atas `e8982a23` (GET/PUT /api/models, golden
1320/1320; 198 route-method asli sisa). Usage tersisa
7 route: `[connectionId]` (+ claude-reset,
codex-reset-credits), `stats`, `history`, `stream`,
`export`. `stats`/`history` sama-sama
`getUsageStats(period)` (stats: `period` query default
`7d`, validasi `{today,24h,7d,30d,60d,all}`; history:
tanpa argumen = `all`, query diabaikan). Dua
route-method baru di sidecar belakang `YUR_API_RUST=1`
(di atas `YUR_SIDECAR=1`, default mati). Bukan flag
tulis: nol mutasi/invalidasi/audit; flag tulis nyala
tidak mengubah jalur (golden membuktikan nol notify).

Kenapa dulu ditahan: `getUsageStats` membaca state
in-memory Node `pendingRequests` + `lastErrorProvider`
(selain itu murni DB: `usageHistory`, `usageDaily`,
nama koneksi/node). Rust tidak bisa menebak state itu,
dan menjawab `pending` kosong akan berbohong saat ada
request aktif. Solusi batch ini = kanal state Node
read-only baru (pola kanal invalidasi, arah baca):

- Endpoint internal Node
  `GET /api/yur/internal/usage-state`, header
  `x-yur-internal-token`, token per-proses BARU
  `YUR_INTERNAL_STATE_TOKEN` (terpisah dari token
  invalidasi: token baca tidak bisa menginvalidasi,
  token invalidasi tidak bisa membaca state).
  Launcher membangkitkannya hanya saat
  `YUR_API_RUST=1` (token operator sah >=32 dihormati),
  disetel ke env Node + anak Rust, tidak pernah dilog.
  Flag API mati = tidak disentuh sama sekali.
- Guard: pengecualian sempit sesudah CSRF (GET, tak
  relevan) + mode publik: hanya GET path persis +
  token state valid yang lewat; route memeriksa token
  lagi (constant-time, env <32 = tolak semua). Selain
  itu deny-by-default (401 anon). Klien lewat sidecar
  tidak bisa mencapai path internal (bukan path batch,
  `is_proxy_path` false -> 404 sidecar).
- Payload v1 ketat:
  `{v:1, pending:{byModel:{k:count},byAccount:{conn:{k:count}}}, errorProvider:"..."}`
  snapshot JSON dalam Node (deep copy; `errorProvider`
  sudah di-window 10 detik di Node persis
  `getUsageStats`). Tanpa secret: pending hanya nama
  model/provider + id koneksi + hitungan; tidak ada
  apiKey/token/isi request.
- Rust hanya memakai kanal bila token ada DAN upstream
  loopback http polos (token tidak pernah dikirim ke
  non-loopback; cek sama kanal invalidasi). Urutan:
  guard publik->auth -> validasi period 400 (stats)
  -> fetch state (timeout 5 dtk, cap body 1 MiB,
  tanpa redirect) -> agregasi DB read-only -> jawab.
  Fetch gagal/timeout/status bukan 200/bentuk aneh =
  fallback proxy request utuh ke Node (belum ada tulis
  apa pun, GET tanpa body yang dikonsumsi). Anon/
  publik/period-invalid tidak pernah memicu fetch
  state (guard + validasi duluan).
- Skew snapshot: state diambil sesudah guard, DB
  sesudah state; JS membaca pending sebagai referensi
  hidup yang diserialisasi di akhir dan DB di tengah —
  keduanya inherently racy terhadap request aktif.
  Deviasi hanya soal milidetik snapshot, bukan bentuk;
  golden deterministik dengan state statis.

Keamanan data:

- SELECT Rust dibatasi kolom yang dibaca JS untuk
  wire ini: usageHistory (timestamp/provider/model/
  connectionId/apiKey-hash/endpoint/token-count/cost/
  tokens/status), usageDaily (dateKey/data),
  providerConnections (id/name/email/priority — kolom
  `data` envelope TIDAK di-SELECT/didekripsi; di
  rowToConn JS kolom name/email menimpa dekripsi),
  providerNodes (id/name). `apiKeys` TIDAK disentuh:
  `rowToKey` selalu `key:null`, jadi `apiKeyMap` JS
  selalu kosong dan `keyName` tidak pernah dari map —
  golden mengunci konstanta source itu; secret key
  tidak pernah masuk proses Rust. apiKey di
  usageHistory/usageDaily adalah hash slice-16 (atau
  nilai lama); keluar hanya ter-mask/hash-bucket
  persis JS, tidak pernah mentah (golden cek string
  mentah tidak muncul; nilai yang memang harus keluar
  ter-mask persis JS).
- Budget-per-key tidak disentuh/dihidupkan (tidak ada
  quotaUsage/enforcement), branding tetap,
  Keybit/xiangchipi/Kei tetap mati,
  pale-tide/hermes-orkut tidak disentuh, tidak
  menyalin 9router-rs, tanpa push/CI/aktivasi
  produksi. Kuota 15+15 tidak terpenuhi (satu agent,
  review adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential
lawan referensi `getUsageStats` JS hidup — agregasi
direplikasi dengan Date/node:sqlite/crypto hidup +
konstanta diekstrak dari source route/repo supaya
drift memerahkan golden, gate = cargo test + clippy
`-D warnings` + fmt; traps JS: `||` truthiness,
Object.entries urutan integer-like, kunci warisan
Object.prototype, slice/trim/length UTF-16, template
null->"null", f64 + JSON Infinity/NaN->null, -0,
integer SQLite >2^53-1 beda driver, query
URLSearchParams nilai pertama) dan
`api-contract-testing` (klasifikasi + matriks).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard, deny-by-default):
mode publik `x-yur-public: 1` -> 404 -> auth (CLI
token / sesi penuh TOTP / `requireLogin=false` lokal
murni) -> route. GET tanpa CSRF. Kapital/trailing-
slash/ter-encode path, subpath, method selain GET =
fallback Node. Header ganda/non-UTF8
(cookie/cli-token/x-yur-public/host/origin) = fallback
Node sebelum mode publik (pola batch #19/#21).
Respons `Vary: Origin`, tanpa `Cache-Control`.
Error `getUsageStats` (tabel usage hilang dsb) -> JS
500 `{error:"Failed to fetch usage stats"}`; Rust
fallback Node, tidak meniru 500.

stats: `period = searchParams.get("period") || "7d"`;
di luar set valid -> `400 {error:"Invalid period"}`
SEBELUM state/DB usage disentuh, sesudah guard (anon
invalid 401, publik invalid 404, tabel usage hilang
invalid tetap 400). history: period `all`, query
apa pun diabaikan (termasuk `period=xxx`).

Zona lokal = TZ Node (parser batch #8). Zona tak
tercerminkan: period `all`/history tetap Rust (tidak
butuh tanggal lokal), `today`/`7d`/`30d`/`60d`
fallback, `24h` tetap Rust (epoch murni), period
invalid tetap 400.

Bentuk respons (urutan kunci persis):
`{totalRequests,totalPromptTokens,totalCompletionTokens,totalCachedTokens,totalCost,byProvider,byModel,byAccount,byApiKey,byEndpoint,last10Minutes,pending,activeRequests,recentRequests,errorProvider}`.
Entri byProvider `{requests,promptTokens,completionTokens,cachedTokens,cost}`;
byModel +`{rawModel,provider,lastUsed}`; byAccount
+`{rawModel,provider,connectionId,accountName,lastUsed}`;
byApiKey +`{rawModel,provider,apiKeyMasked,keyName,apiKeyKey,lastUsed}`;
byEndpoint +`{endpoint,rawModel,provider,lastUsed}`
(meta sesudah lima angka, urutan itu).
recentRequests `{timestamp,model,provider,promptTokens,completionTokens,cachedTokens,status}`;
activeRequests `{model,provider,account,count}`;
last10Minutes 10x `{requests,promptTokens,completionTokens,cost}`.
Angka f64 JS (overflow Infinity -> JSON null, -0->0);
`totalRequests` = jumlah `byProvider.requests`.
Peta stats urutan kunci JS: integer-like menaik dulu,
lalu urutan sisip (JSON.stringify).

### Bagian bersama
- connectionMap: koneksi urut `(priority||999)`
  menaik stabil (SELECT tanpa ORDER BY lalu sort JS),
  `map[id] = name || email || id`, duplikat id =
  terakhir menang persis JS. providerNodeNameMap:
  `if (n.id && n.name) map[n.id]=n.name`, duplikat id
  node = fallback (urutan SELECT * vs id,name bisa
  beda plan). Query koneksi/node gagal (tabel/kolom
  hilang) = fallback Node (JS catch -> map kosong;
  fallback menjawab persis itu). Cap 20rb baris.
- recentRequests: 100 baris usageHistory terbaru
  (ORDER BY id DESC), token dari JSON `tokens`
  (`prompt_tokens||input_tokens||0` dst), buang yang
  prompt+completion dua-duanya 0, dedupe
  `model|provider|prompt|completion|timestamp.slice(0,16)`,
  ambil 20. provider `||""`, status `||"ok"`.
- last10Minutes: 10 bucket menit epoch berakhir menit
  kini, baris `timestamp >= now-9mnt-awal AND <= now`
  (string ISO), masuk bucket menitnya.
- pending/activeRequests/errorProvider dari state
  Node. activeRequests: iterasi byAccount->modelKey,
  count>0, nama akun connectionMap atau
  `Account ${connId.slice(0,8)}...`, model/provider
  dari regex `/^(.*) \((.*)\)$/` (greedy; newline =
  tidak match -> provider "unknown").

### Cabang harian (7d/30d/60d/all + history)
`loadDaysInRange` persis chart (cutoff tanggal lokal
`today-(N-1)`, all tanpa WHERE, ORDER BY dateKey).
Per hari: total dari field hari; byProvider/byModel/
byAccount/byApiKey/byEndpoint diagregasi dari objek
harian (meta rawModel/provider/endpoint/apiKey;
byModel rawModel/provider cadangan dari kunci
`mk.split("|")`; nama provider tampil dari node map;
byApiKey bucket `sha256(apiKeyTrim).hex[0:16]|model|provider`
atau `local-no-key` gabungan semua lokal, mask
`maskApiKey`, keyName dari mask/`Local (No API Key)`;
byAccount kunci `${model} (${provider} - ${akun})`).
lastUsed awal dateKey, naik bila dateKey lebih besar
(perbandingan string JS). Overlay: baris usageHistory
`timestamp >= max(now-period, now-2hari)` menaikkan
lastUsed byModel/byAccount/byApiKey/byEndpoint ke
timestamp baris bila lebih baru (Date compare);
bucket apiKey overlay hash apiKey TIDAK di-trim
(persis JS, beda dari cabang harian yang trim).

### Cabang live (today/24h)
Baris `timestamp >= tengah-malam-lokal` (today) /
`>= now-24jam` (24h), tanpa batas atas (masa depan
ikut). Per baris: token JSON menang atas kolom
(`tokens.prompt_tokens||input_tokens||kolom||0`),
cached hanya JSON, cost kolom; agregasi sama seperti
harian per baris (requests++), lastUsed timestamp
terbaru; byApiKey hash apiKey mentah (mask dari
trim), tanpa apiKey -> bucket `local-no-key` (meta
baris pertama menang).

### Subset Rust (selain itu fallback Node sebelum jawab)
- State: payload v1 kunci persis; pending byModel/
  byAccount objek, count integer 0..=1e6, total entri
  <=20rb, kunci bukan warisan Object.prototype
  (`__proto__`/`constructor`/`toString`/dst — lookup
  connectionMap JS atas kunci itu mewarisi), string
  tanpa lone surrogate (JSON parse serde menolak
  escape tak berpasangan -> fallback); errorProvider
  string. Token absen/upstream non-loopback/fetch
  gagal = fallback utuh.
- Teks/null saja untuk id/name/email/provider/model/
  connectionId/endpoint/status/timestamp/apiKey
  (angka/BLOB = koersi/template/slice JS tidak
  ditebak; timestamp angka di recent melempar di JS).
  priority angka subset chart (`null`/`""`/`0`->999,
  integer aman/REAL finite; teks lain fallback).
- Numerik kolom + field harian subset chart:
  `x||0` untuk null/`""`/false/absen/-0, integer
  |x|<=2^53-1, REAL finite; teks lain/true/objek/
  array/BLOB/Inf/integer raksasa = fallback. Field
  token JSON: absen/falsy -> rantai `||` lanjut,
  number finite -> nilai, truthy bukan number =
  fallback. `tokens`/`data` harian: null -> `{}`,
  teks JSON rusak -> `{}`, bukan objek -> nol/entri
  kosong persis JS; BLOB/angka kolom = fallback;
  nesting >100, escape surrogate, literal overflow
  `1e999` = fallback.
- Objek harian byX: absen/falsy -> kosong; truthy
  bukan objek (termasuk array) = fallback; nilai
  entri bukan objek (null melempar di JS) = fallback.
  Meta rawModel/provider/endpoint: teks atau falsy
  (rantai cadangan JS); truthy bukan teks = fallback.
  ak.apiKey truthy bukan teks = fallback (`.trim`
  melempar JS). Trim/mask/slice UTF-16 persis JS;
  potongan membelah surrogate pair = fallback.
- dateKey harian teks kanonis `YYYY-MM-DD` kalender
  valid, tanpa duplikat (selain itu fallback; JS
  lastUsed/Date parse longgar tidak ditebak).
  Timestamp baris ter-SELECT teks ISO subset batch
  #8 (`parse_iso_ms`); longgar/BLOB = fallback.
  Kunci stats hasil (byProvider/byModel/byAccount/
  byApiKey/byEndpoint) warisan Object.prototype =
  fallback (assignment JS mengubah prototipe/lookup
  mewarisi). Iterasi entri harian urutan
  Object.entries (integer-like dulu).
- Cap: harian 20rb, live/overlay/last10 1jt baris,
  koneksi/node 20rb; lebih = fallback.

## Klasifikasi kontrak (api-contract-testing)
Provider: dua route di belakang dashboardGuard +
satu endpoint internal baru token-only; konsumen
dashboard usage (stats period pilihan, history).
Klasifikasi: **bukan perubahan wire** untuk
stats/history. Subset Rust di belakang flag yang
sama; bentuk di luar subset tetap dijawab Node
persis sebelumnya (termasuk 500 route dan pending
hidup). Endpoint internal baru bukan API dashboard:
tanpa token state tidak ada data (403 route/401
guard), tidak terdaftar di sidecar untuk klien.
Tidak ada field baru/hilang, status/header sama,
urutan array/kunci sama. Rollback = matikan
`YUR_API_RUST` (atau `YUR_SIDECAR`); token state
berhenti dibangkitkan, endpoint internal menolak
semua tanpa env. Tanpa migrasi (nol tulis).

Matriks tes (golden differential lawan JS hidup +
unit Rust + unit JS kanal/launcher/guard):

| Kasus | Harapan |
|---|---|
| 6 period + history + default/kosong/duplikat/encoded query | agregat persis referensi JS hidup (state mock statis) |
| period invalid, anon, publik, tabel usage hilang, TZ rusak | 400 sesudah guard sebelum state/DB; 401/404 duluan; all/history tetap Rust di TZ rusak |
| pending aktif/nol/byAccount regex aneh/errorProvider | pending+active persis state; nol state fetch untuk anon/publik/invalid |
| token state absen/salah/fetch gagal/upstream non-loopback | fallback utuh; token invalidasi tidak bisa baca state dan sebaliknya (unit JS) |
| daily/live seed kaya: node name, akun, mask/hash bucket, lokal gabung, overlay, recent dedupe, last10 | persis referensi; apiKey mentah tidak keluar |
| bentuk aneh: __proto__/warisan, BLOB/teks-angka/Inf/raksasa, meta aneh, dateKey non-kanonis, timestamp longgar, entri null | fallback yang ditandai satu per satu, lalu pulih Rust |
| flag mati, flag tulis nyala, POST/HEAD, kapital, slash, ter-encode, subpath, header ganda, path internal via sidecar | fallback/404; Rust read-only nol notify |
| requireLogin=false lokal vs Origin asing, CLI token | guard sama batch berauth |
| tabel usageHistory/usageDaily hilang terpisah | period terkait fallback, invalid tetap 400 |
| launcher: API mati/API nyala/tulis nyala/token operator | token state hanya saat API nyala; invalidasi tetap hanya tulis (unit JS) |

## Rencana implementasi
1. JS: `src/lib/yur/usageState.js` (token validasi
   constant-time + payload snapshot dari
   pendingRequests/lastErrorProvider yang diekspor
   usageRepo), route internal, guard pengecualian,
   launcher token state, unit test ketiganya.
2. `rust/yur-db`: query stats read-only cap (koneksi
   +priority, node, recent 100, last10, overlay,
   live) kolom persis spec, secret tidak di-SELECT
   selain apiKey-hash usage yang memang dibaca JS.
3. `rust/yur-sidecar/src/usage_stats.rs`: agregasi
   murni (Option = fallback) + validasi state;
   helper zona/tanggal/angka dari usage.rs dibuka
   pub(crate). `main.rs`: route + path batch +
   handler async guard->period->fetch state->agregasi.
4. Golden: mock Node melayani usage-state statis
   (catat hit + token), referensi getUsageStats JS
   hidup, konstanta source, matriks di atas, hitung
   fallback + state-fetch persis, nol notify.
5. Gate: cargo test yur-db + yur-sidecar, fmt,
   clippy `-D warnings`, unit JS terkait, eslint file
   baru, golden penuh. Review adversarial sesudah
   hijau, fix, commit lokal. Update plan + graphify.

Sisa sesudah batch ini (jujur): 196 route-method asli
belum tersentuh (198-2), termasuk usage lain 5 route
(stream SSE state, export payload, [connectionId]
jaringan+refresh menulis), catalog-sync +
models/test POST, PUT providers/keys sisa, OAuth/auth
mutasi, cli-tools/tunnel/headroom/pxpipe, executor/
translator penuh, switch penulis DB, single binary
final, tes HP, aktivasi produksi (pale-tide/
hermes-orkut tidak disentuh), push/CI.
