# Spec batch API Rust #9 — models custom/availability read-only aman: GET /api/models/custom + GET /api/models/availability (18 Des 2026)

## Konteks + inventaris + pilihan batch
Di atas `247d281f` (usage read-only, golden 648/648;
225 route asli belum tersentuh, 15 path ter-port
sebagian). Kelompok models sisa:

- `GET /api/models` (+PUT alias): katalog 1.808 model
  + cache in-memory 30 detik + capabilities/thinking
  per model. Cache Node tidak bisa dicerminkan DB;
  tetap Node.
- `catalog-sync`, `test`: jaringan ke provider /
  uji model hidup. Tetap Node.
- `pricing-summary`: POST hitung harga (baca kv
  pricing + heuristik free); bukan kelompok ini.
- `custom`: GET daftar kv `customModels`; POST/DELETE
  mutasi (tambah/hapus + hapus alias terkait).
- `availability`: GET kunci cooldown + status
  unavailable dari koneksi; POST `clearCooldown`
  mutasi koneksi.

Batch ini mengambil dua GET terakhir saja:
`GET /api/models/custom` dan
`GET /api/models/availability` di sidecar belakang
`YUR_API_RUST=1` (di atas `YUR_SIDECAR=1`, default
mati). POST/DELETE custom dan POST availability
tetap Node utuh, termasuk saat
`YUR_API_RUST_WRITE=1` (tidak ada dispatch mutasi
baru). Bukan flag tulis: tidak ada mutasi, tidak ada
invalidasi, tidak ada audit/cache Node yang perlu
diberi tahu (route/repo JS tanpa audit; konsumen
membaca DB segar). Golden membuktikan nol notify
internal + DB utuh selama batch ini.

Keamanan data (alasan kelompok ini aman):

- Custom: hanya baris kv scope `customModels`
  (key+value), read-only `query_only`. Isi value
  adalah objek model yang memang dikembalikan route
  JS apa adanya ke dashboard berauth; tidak ada
  kolom secret yang di-SELECT.
- Availability: hanya kolom `id, provider, name,
  email, priority, data` `providerConnections`
  (authType/isActive/createdAt/updatedAt tidak
  di-SELECT). Kolom `data` wajib dibaca karena
  `modelLock_*`/`testStatus`/`lastError` hidup di
  sana, dan dekripsi envelope connCrypto yang sudah
  ada (batch #3) wajib dipakai: kunci lock untuk
  model yang namanya mengandung `token`/`secret`/
  `cookie`/dst cocok regex `isSecretField` JS,
  sehingga lock itu ikut terenkripsi ke envelope
  dan hilang dari plaintext — membaca plaintext saja
  akan menghilangkan cooldown yang sah. Secret hasil
  dekripsi hanya hidup sesaat di memori proses
  (sama seperti GET providers batch #3), tidak
  pernah masuk respons/log/Debug; yang diekstrak
  hanya `modelLock_*`, `testStatus`, `lastError`.
  Master secret tidak pernah dibuat Rust (hilang =
  state error persis JS tanpa efek samping file,
  lock non-secret tetap terbaca).
- Tidak ada jaringan, spawn, tulis DB; budget-per-key
  tidak disentuh/dihidupkan, branding tetap,
  Keybit/xiangchipi/Kei tetap mati, pale-tide/
  hermes-orkut tidak disentuh, tidak menyalin
  9router-rs, tanpa push/CI/aktivasi produksi.
  Kuota 15+15 tidak terpenuhi (satu agent, review
  adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di
bawah, port satu unit, diff = golden differential
lawan JS hidup, gate = cargo test + clippy
`-D warnings` + fmt; traps JS: urutan kunci
integer-like + `Object.values`, `__proto__` tak
terlihat, truthiness `||`, `new Date` parse,
sort stabil priority, regex secret-field menelan
kunci lock, angka JSON f64) dan
`api-contract-testing` (klasifikasi + matriks).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard, `/api/models` di
PROTECTED_API_PATHS + deny-by-default, bukan
LOCAL_ONLY): mode publik `x-yur-public: 1` -> 404 ->
auth (CLI token / sesi penuh TOTP /
`requireLogin=false` lokal murni) -> route. GET
tanpa CSRF. Query diabaikan kedua route (handler GET
tidak membaca searchParams). Kapital/trailing-slash/
ter-encode path dan method selain GET = fallback
Node (Next tidak peka huruf). Respons `Vary: Origin`
seperti batch berauth lain, tanpa
`Cache-Control: no-store` (route JS tidak
menyetelnya).

### GET /api/models/custom
`getCustomModels()` (aliasRepo.js) =
`Object.values(await customKv.getAll())`;
`getAll` (kvStore.js) =
`SELECT key, value FROM kv WHERE scope =
'customModels'` (tanpa ORDER BY; indeks PK
(scope,key) memberi urutan key BINARY, sama asumsi
batch #7) lalu `out[key] = parseJson(value)`.
Respons `{models: [...]}`.

- Urutan `Object.values`: kunci array-index kanonis
  (`"2"`, `"10"`, <2^32-1) menaik duluan, sisanya
  urutan sisip (key DB). Kunci normal
  `providerAlias|id|type` tidak pernah integer-like,
  tapi baris manual bisa.
- Kunci `__proto__`: assignment objek mengubah
  prototype, bukan own property -> tidak muncul di
  `Object.values`. Tidak dicerminkan: fallback Node.
- `parseJson`: value rusak/bukan string -> `null`
  (atau nilai mentah driver). Value sah bisa bentuk
  JSON apa pun; bentuk produksi adalah objek model
  `{providerAlias, id, type, name, caps?, transport?,
  upstreamModelId?, source?, lastSeenAt?}`.
- Di dalam value, `JSON.stringify` JS mengurutkan
  kunci integer-like bersarang menaik duluan
  (rekursif), kunci duplikat: nilai terakhir menang,
  posisi pertama tetap. Angka adalah f64 JS
  (`1.0` -> `1`, `1e21` -> `1e+21`,
  `9007199254740993` -> `9007199254740992`,
  `-0` -> `0`, `1e999` -> `Infinity` -> `null`).

Subset Rust (selain itu fallback Node SEBELUM jawab):

- Baris kv key/value TEXT (BLOB/NULL/angka kolom =
  Err query -> fallback), kunci bukan `__proto__`.
- Value parse JSON objek (bukan array/skalar/null),
  nesting <= 100, tanpa escape surrogate tak
  berpasangan (serde menolak, JS menerima). Value
  rusak/bukan objek = fallback (Node yang
  mengembalikan `null`/bentuk JS persis), bukan
  ditebak Rust.
- Angka bersarang: integer |x| <= 2^53-1, float
  finite bukan `-0`. Integer raksasa (JS membulatkan
  f64), `-0.0`, overflow `1e999` = fallback.
- Urutan: nilai kunci integer-like menaik duluan,
  sisanya urutan key DB; isi objek diurutkan ulang
  persis `JSON.stringify` (`api::js_ordered`
  rekursif yang sudah ada). Kunci `__proto__` di
  dalam value adalah own property hasil JSON.parse
  dan ikut keluar persis JS.

### GET /api/models/availability
`getProviderConnections()` (connectionsRepo.js):
semua baris, `rowToConn` (parseJson data +
dekripsi envelope, kolom
id/provider/authType/name/email/priority/isActive/
createdAt/updatedAt menimpa extra), sort stabil
`(priority || 999)` naik. Per koneksi
(route.js):

```
locks = Object.entries(conn)
  .filter(([k, v]) => k.startsWith("modelLock_") && v)
  .map(([k, v]) => ({ model: k.slice(10) || "__all",
                      until: v,
                      active: new Date(v).getTime() > now }))
  .filter(active)
```

- Tiap lock aktif -> `{provider, model,
  status: "cooldown", until, connectionId,
  connectionName: name || email || id,
  lastError: lastError || null}` urutan kunci itu.
- Tanpa lock aktif dan `testStatus ===
  "unavailable"` -> `{provider, model: "__all",
  status: "unavailable", connectionId,
  connectionName, lastError}` (TANPA kunci `until`).
- Respons `{models, unavailableCount: models.length}`.
- `modelLock_` polos -> model `"__all"`;
  `modelLock___all` -> `"__all"` juga. Nilai lock
  produksi ISO string (`buildModelLockUpdate`:
  `new Date(...).toISOString()`); `testStatus`/
  `lastError` string/null dari extra terdekripsi.
- `now = Date.now()` per koneksi di JS; Rust memakai
  satu `now_ms` per request (beda hanya lock yang
  kedaluwarsa di tengah loop sub-milidetik).

Subset Rust (selain itu fallback Node):

- Kolom id/provider/name/email string-atau-null
  (BLOB/angka/bool = fallback; afinitas TEXT membuat
  produksi selalu teks/null), priority null/angka
  finite (0/-0 -> 999 persis `||`; teks/bool/Inf =
  fallback), baris duplikat id tidak mungkin (PK).
- `data` null/rusak -> `{}` persis parseJson;
  teks JSON objek nesting <= 100 diproses; bukan
  objek (array/skalar, termasuk kolom angka/bool
  skema rakitan) tidak punya lock/status sehingga
  tanpa entri, dicerminkan seperti providers batch
  #3. Parse gagal yang di JS sah (escape surrogate,
  nesting > 100, angka overflow Infinity) =
  fallback. Dekripsi envelope memakai
  `decrypt_connection_data` batch #3 apa adanya:
  state error (master hilang/beda, envelope rusak)
  tetap menjawab dari extra non-secret persis JS;
  bentuk tak tercerminkan dekripsi (kunci
  non-ASCII, segmen restore berbahaya, field
  envelope truthy bukan string) = fallback.
- Lock: nilai falsy (null/false/0/"") dilewati
  persis filter JS. Nilai truthy bukan string
  (angka/bool/objek/array) = fallback. String
  harus ISO subset pasti yang sama dengan batch #8
  (`YYYY-MM-DD` tengah malam UTC atau datetime `T`
  berzona `Z`/`±HH:MM`, fraksi opsional, kalender
  valid, detik <= 59, tahun 2000..2037, parser
  `usage::parse_iso_ms` dipakai ulang); format
  bebas `Date.parse` lain (tanpa zona = lokal,
  RFC, jam 24:00, string rusak) = fallback.
  Aktif = epoch ms > now persis; `until` verbatim.
- `testStatus` hanya dibandingkan `=== "unavailable"`
  (tipe lain otomatis bukan, tanpa fallback).
  `lastError` yang ikut keluar: falsy -> null,
  string verbatim, truthy bukan string = fallback.
- Urutan lock = urutan kunci extra terdekripsi
  (termasuk lock yang dipulihkan dari envelope di
  posisi restore), urutan koneksi = sort stabil
  priority di atas.

## Klasifikasi kontrak (api-contract-testing)
Provider: dua route GET di belakang dashboardGuard,
konsumen dashboard (daftar model kustom di pemilih
model, panel ketersediaan/cooldown). Klasifikasi:
**bukan perubahan wire**. Subset Rust di belakang
flag yang sama; bentuk di luar subset tetap dijawab
Node persis seperti sebelumnya (termasuk 500 route
bila DB rusak — Rust fallback, tidak meniru 500).
Tidak ada field baru/hilang, status/header sama,
urutan array dan kunci sama. Rollback = matikan
`YUR_API_RUST` (atau `YUR_SIDECAR`), tanpa migrasi
data karena tidak ada tulis.

Matriks tes (golden differential lawan JS hidup +
unit Rust):

| Kasus | Harapan |
|---|---|
| custom kosong / beberapa model caps+transport+upstream+source | `{models:[]}` / persis referensi Object.values JS hidup |
| custom kunci integer-like `2`/`10` + kunci normal | integer-like menaik duluan persis JS |
| custom value kunci bersarang integer-like + duplikat + angka 1.0/1e21 | urutan+angka persis JSON.parse/stringify JS |
| custom kunci `__proto__`, value rusak/bukan objek/array, integer raksasa, -0.0, 1e999, surrogate escape, BLOB | fallback Node |
| availability kosong / lock aktif+kedaluwarsa+falsy+`__all` | persis referensi route JS hidup |
| availability unavailable tanpa lock / dengan lock aktif / testStatus lain | entri tanpa `until` / hanya cooldown / kosong |
| availability nama dari name/email/id, lastError kosong | `||` persis JS |
| availability sort priority null/0/negatif/sama stabil | urutan persis sort JS |
| availability envelope sehat (apiKey+lock model bernama token di envelope) | lock terbaca, secret tidak keluar |
| availability envelope rusak/master beda | lock plaintext tetap terbaca persis JS state error |
| availability data rusak/array/skalar | tanpa entri persis JS, bukan fallback |
| availability lock angka/bool/objek, tanggal bebas/rusak/tanpa zona, data surrogate/overflow, priority teks, kolom BLOB | fallback Node |
| anon 401, CLI token, requireLogin=false lokal/asing, mode publik 404 | guard sama batch berauth |
| flag mati, POST/DELETE custom, POST availability (juga flag tulis nyala), kapital, slash, ter-encode, HEAD, query | fallback Node / query diabaikan, DB utuh |
| tabel kv/providerConnections hilang | fallback Node (500 JS tetap milik Node) |

## Rencana implementasi
1. `rust/yur-db`: query read-only baru
   `availability_connection_rows()` (kolom minimal
   di atas, None bila BLOB/integer raksasa/REAL
   non-finite di kolom mana pun — pengetatan
   `rows_as_json_checked` yang sama, pemakai lama
   ikut fallback aman). Custom memakai
   `kv_scope_rows("customModels")` yang sudah ada.
2. `rust/yur-sidecar/src/models_read.rs`:
   `custom_response(rows)` +
   `availability_response(rows, master_source,
   now_ms)` murni (Option = fallback), reuse
   `api::js_ordered`, `usage::parse_iso_ms`
   (dinaikkan `pub(crate)`), dekripsi batch #3.
3. `main.rs`: dua path ke router + API_BATCH_PATHS
   + API_BATCH2_PATHS, handler di `api_batch2`.
   Tanpa launcher baru (DATA_DIR/master/TZ sudah
   diteruskan flag yang sama; TZ tidak dipakai
   batch ini karena zona lock eksplisit).
4. Golden: seed kv customModels + koneksi lock/
   envelope, referensi JS hidup (Object.values +
   route availability ditulis ulang dari source,
   konstanta route/repo diekstrak source), matriks
   di atas, hitung fallback persis, nol notify,
   secret tidak keluar, DB utuh.
5. Gate: cargo test yur-db + yur-sidecar, fmt,
   clippy `-D warnings`, golden penuh. Review
   adversarial sesudah hijau, fix, commit lokal.
   Update plan + graphify lesson.

Sisa sesudah batch ini (jujur): 223 route asli belum
tersentuh (225-2), termasuk models
catalog-sync/test/pricing-summary + GET/PUT
/api/models, usage lain 9 route, key-templates,
PUT/DELETE keys/providers/nodes/pools, OAuth/auth
mutasi, cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB,
single binary final, tes HP, aktivasi produksi,
push/CI.
