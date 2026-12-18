# Spec batch API Rust #21 — usage request-details read-only aman: GET /api/usage/request-details (18 Des 2026)

## Konteks + pilihan batch
Di atas `a150ecb9` (models test GET, golden 1242/1242;
201 route-method asli sisa). Kandidat yang ditunda
batch #20: `usage/request-details`. Hasil bedah source
(`src/app/api/usage/request-details/route.js` +
`getRequestDetails` di
`src/lib/db/repos/requestDetailsRepo.js`):

- AMAN di-port subset: handler murni baca DB
  (`SELECT COUNT(*)` + `SELECT data ... ORDER BY
  timestamp DESC LIMIT ? OFFSET ?`), tanpa jaringan,
  tanpa state in-memory di jalur baca (writeBuffer
  `saveRequestDetail` belum ter-flush memang tidak
  terlihat JS maupun Rust — keduanya hanya membaca
  tabel), tanpa cache/audit/invalidasi JS (konsumen
  membaca DB segar), tanpa tulis.
- Payload percakapan TIDAK keluar mentah: route JS
  meredaksi `request`/`providerRequest`/
  `providerResponse`/`response` menjadi
  `{redacted:true}` bila kunci ada. Rust wajib
  redaksi persis sama, posisi kunci dipertahankan,
  kunci absen tidak ditambah. Kolom selain `data`
  tidak pernah di-SELECT (id/provider/model/
  connectionId/status hanya filter WHERE; yang keluar
  hanya isi `data` teredaksi + pagination) — secret
  tidak punya jalur keluar baru.
- Satu route-method ini di belakang `YUR_API_RUST=1`
  (di atas `YUR_SIDECAR=1`, default mati). Bukan flag
  tulis: nol notify, golden membuktikan termasuk flag
  tulis nyala. Method lain + subpath = fallback Node.
  Export (`/api/usage/export`) TIDAK ikut batch ini.

Budget-per-key tidak disentuh/dihidupkan, branding
tetap, Keybit/xiangchipi/Kei tetap mati,
pale-tide/hermes-orkut tidak disentuh, tidak menyalin
9router-rs, tanpa push/CI/aktivasi produksi.
Kuota 15+15 tidak terpenuhi (satu agent, review
adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential
lawan JS hidup — referensi `getRequestDetails` +
redaksi route direplikasi dengan `node:sqlite` hidup
dan konstanta diekstrak dari source route/repo supaya
drift source memerahkan golden, gate = cargo test +
clippy `-D warnings` + fmt; traps JS: `parseInt`
tanpa radix longgar, `new Date().toISOString()`
longgar/rollover, spread `{...d}` nilai bukan objek,
`parseJson(data, {})` invalid -> `{}`, urutan kunci
integer-like, query URLSearchParams nilai pertama)
dan `api-contract-testing` (klasifikasi + matriks).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard, `/api/usage` di
PROTECTED_API_PATHS + deny-by-default): mode publik
`x-yur-public: 1` -> 404 -> auth (CLI token / sesi
penuh TOTP / `requireLogin=false` lokal murni) ->
route. GET tanpa CSRF. Kapital/trailing-slash/
ter-encode path, subpath
`/api/usage/request-details/...`, dan method selain
GET = fallback Node. Header ganda/non-UTF8
(cookie/cli-token/x-yur-public/host/origin) =
fallback Node sebelum mode publik (pola
#15/#16/#19/#20). Respons `Vary: Origin`, tanpa
`Cache-Control: no-store`.

Route (urutan persis): `page = parseInt(get("page"))`
NaN -> 1; `pageSize = parseInt(get("pageSize"))` NaN
-> 20. `parseInt` tanpa radix: whitespace awal JS
dipotong, tanda +/-, `0x`/`0X` heksadesimal, digit
prefix saja (`2.9`->2, `1e3`->1, `42px`->42,
`0b11`->0), selain itu NaN. Validasi SEBELUM DB:
`page < 1` -> 400 `{error:"Page must be >= 1"}`,
lalu `pageSize < 1 || > 100` -> 400
`{error:"PageSize must be between 1 and 100"}`.
Filter `provider/model/connectionId/status/
startDate/endDate` hanya bila truthy (kosong/absen
diabaikan), nilai pertama menang, percent-decode,
`+` = spasi, parameter lain diabaikan.

Repo: kondisi `provider = ?` dst persis urutan
provider, model, connectionId, status,
`timestamp >= ?` (startDate), `timestamp <= ?`
(endDate) dengan param `new Date(v).toISOString()`.
`totalItems = COUNT(*)`, `totalPages =
ceil(totalItems/pageSize)`, `offset =
(page-1)*pageSize`, baris `SELECT data ... ORDER BY
timestamp DESC LIMIT pageSize OFFSET offset`
(SQL identik, urutan tie = query plan yang sama).
`details = rows.map(r => parseJson(r.data, {}))`:
teks JSON valid = nilai itu, invalid/kosong = `{}`,
non-teks = nilai mentah driver. Redaksi route:
`{...d}` lalu empat kunci payload yang ada
(`!== undefined`) diganti `{redacted:true}` di posisi
yang sama. Spread bukan-objek persis JS: array ->
objek indeks, string -> objek indeks per satuan
UTF-16, angka/bool/null -> `{}`. Respons
`{details, pagination:{page,pageSize,totalItems,
totalPages,hasNext,hasPrev}}` urutan kunci itu.
Error DB / tanggal invalid (`toISOString` melempar
RangeError) ditangkap route -> 500
`{error:"Failed to fetch request details"}`; Rust
fallback Node untuk bentuk itu, tidak meniru 500
(kecuali 400 validasi yang memang sebelum DB).

## Subset Rust (selain itu fallback Node SEBELUM jawab)
- `page`/`pageSize`: cermin `parseInt` persis di atas
  untuk digit signifikan <= 15 (desimal) / <= 13
  (heksa); lebih = fallback (pembulatan f64/Infinity
  JS tidak dikodifikasi). `page` sesudah validasi
  <= 1.000.000 (offset <= ~1e8); lebih = fallback
  (JS tetap menjawab halaman kosong, Node yang
  menanggung). 400 page/pageSize dijawab Rust persis
  JS termasuk tabel hilang (validasi sebelum DB),
  sesudah guard.
- Filter teks <= 4000 satuan UTF-16 tanpa U+FFFD
  (hasil percent-decode byte tak valid bisa beda
  pengelompokan lossy Rust vs WHATWG); lebih =
  fallback. Kesetaraan kolom diserahkan SQL identik
  (afinitas/BLOB kolom ditangani SQLite sama).
- `startDate`/`endDate`: hanya bentuk kanonis yang
  konversi `toISOString`-nya pasti: `YYYY-MM-DD`
  (tengah malam UTC), `YYYY-MM-DDTHH:mm`,
  `...THH:mm:ss`, `...THH:mm:ss.fff` (1-3 digit
  fraksi) dengan zona `Z` atau `±HH:mm` (offset
  <= 14:00, menit < 60), tanggal kalender valid,
  jam < 24, menit/detik < 60, tahun hasil UTC tetap
  0000-9999. Selain itu fallback: datetime tanpa zona
  (waktu lokal Node), format longgar
  (`12/18/2026`, `Dec 18 2026`), rollover
  (`2026-02-30` -> 2 Mar di JS), `24:00`, fraksi
  > 3 digit, offset `+0700`, tanggal invalid (500
  JS milik Node).
- `totalItems` <= 2^53-1 (COUNT di luar itu =
  fallback). Baris halaman <= pageSize <= 100,
  `data` TEXT saja (BLOB/NULL/angka = fallback),
  tiap `data` <= 1 MiB, total <= 4 MiB.
- `data`: JSON valid angka aman JS (integer
  |x| <= 2^53-1, float finite bukan -0), nesting
  <= 100, tanpa escape surrogate, tanpa literal
  overflow -> nilai itu, urutan kunci bersarang
  persis JS (integer-like dulu, duplikat terakhir
  menang di posisi pertama, `__proto__` own
  property spread dipertahankan). Teks gagal parse
  di kedua sisi -> `{}` persis `parseJson(data,{})`.
  Validasi menyeluruh termasuk subtree payload yang
  akan diredaksi: bentuk aneh di payload = fallback,
  bukan ditebak (redaksi tidak boleh jadi alasan
  melewatkan validasi).
- Detail string berkarakter astral = fallback
  (spread JS menghasilkan surrogate lepas per satuan
  UTF-16, tidak bisa dipegang String Rust); string
  BMP dicerminkan indeks per karakter. Detail
  array/angka/bool/null dicerminkan persis spread.

## Klasifikasi kontrak (api-contract-testing)
Provider: satu route di belakang dashboardGuard,
konsumen dashboard usage (`RequestDetailsTab.js`
fetch page/pageSize/provider/startDate/endDate,
membaca `details` + `pagination`). Klasifikasi:
**bukan perubahan wire**. Subset Rust di belakang
flag yang sama; bentuk di luar subset tetap dijawab
Node persis sebelumnya (termasuk 500 route, tanggal
longgar, page raksasa). Tidak ada field baru/hilang,
status/header sama, urutan kunci sama, redaksi sama,
nilai JSON sama (byte angka float bisa beda format
dari `JSON.stringify`, nilai parse sama — sama
seperti batch sebelumnya). Rollback = matikan
`YUR_API_RUST` (atau `YUR_SIDECAR`), tanpa migrasi
karena tidak ada tulis.

Matriks tes (golden differential lawan JS hidup +
unit Rust):

| Kasus | Harapan |
|---|---|
| kosong, kanonis multi-baris, urutan timestamp DESC + tie, pagination page/pageSize/hasNext/hasPrev | persis referensi JS hidup |
| redaksi 4 kunci (ada sebagian/semua, nilai null/objek/string), kunci absen tidak ditambah, posisi kunci | `{redacted:true}` persis, payload mentah tidak keluar |
| filter provider/model/connectionId/status, kosong diabaikan, duplikat-pertama, encoded, `+` spasi | persis referensi |
| start/endDate kanonis (date-only, Z, offset, fraksi), batas inklusif | persis referensi |
| parseInt longgar (`2.9`,`0x2`,` 2`,`+2`,`42px`,NaN->default) + 400 page/pageSize urutan | persis JS, 400 sebelum DB |
| data invalid->`{}`, bukan-objek (array/string BMP/angka/null), duplikat kunci, `__proto__`, integer-like | cermin spread persis |
| tanggal longgar/rollover/tanpa-zona/invalid, page raksasa/digit raksasa, filter raksasa | fallback |
| data BLOB/1e999/surrogate/deep/integer raksasa/-0/raksasa, string astral, tabel hilang | fallback (500 JS milik Node) |
| anon, publik, requireLogin=false lokal vs Origin asing | 401/404/200 guard sama batch berauth |
| flag mati, flag tulis nyala, POST/HEAD, kapital, slash, ter-encode, subpath, header ganda | fallback / Rust read-only nol notify |

## Rencana implementasi
1. `rust/yur-db`: `request_details_page(conds,
   limit, offset)` — COUNT + SELECT data SQL identik
   repo, param teks terikat, `data` non-TEXT =
   None (fallback), cap total data di pemanggil.
2. `rust/yur-sidecar/src/request_details.rs` murni:
   `parse_int_js`, `canonical_date_iso`,
   `parse_query` (Outcome: Page400/PageSize400/
   Fallback/Filter), `details_response` (parseJson
   + spread + redaksi + pagination). Option =
   fallback.
3. `main.rs`: route + API_BATCH_PATHS +
   API_BATCH2_PATHS + subpath fallback, handler di
   `api_batch2` (400 lewat Batch2::Deny), header
   ganda fallback untuk path ini.
4. Golden: buat ulang tabel requestDetails (+kv
   sesi yang di-drop batch #20), seed kanonis +
   aneh, referensi JS hidup, konstanta source,
   matriks di atas, hitung fallback persis, nol
   notify.
5. Gate: cargo test yur-db + yur-sidecar, fmt,
   clippy `-D warnings`, golden penuh. Review
   adversarial sesudah hijau, fix, commit lokal.
   Update plan + graphify lesson.

Sisa sesudah batch ini (jujur): 200 route-method
asli belum tersentuh (201-1), termasuk
catalog-sync GET/POST + models/test POST (state
in-memory/jaringan/tulis), usage lain 7 route
(stats/history/stream in-memory, export payload,
[connectionId] jaringan+refresh menulis), GET/PUT
/api/models, PUT providers/keys sisa, OAuth/auth
mutasi, cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB,
single binary final, tes HP, aktivasi produksi,
push/CI.
