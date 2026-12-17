# Spec batch mutasi API Rust #1 — combos POST/PUT/DELETE (18 Des 2026)

## Pilihan batch + alasan
Batch API #1–#5 semuanya read-only; Node satu-satunya penulis DB.
Batch mutasi pertama yang paling aman adalah combos:
`POST /api/combos`, `PUT /api/combos/:id`, `DELETE /api/combos/:id`.
Alasan: satu tabel (`combos`, 6 kolom, tanpa enkripsi/secret),
validasi murni (`validateComboGraph`/`findComboReferrers` di
`src/sse/services/comboSteps.js`), tidak ada fetch jaringan, tidak
ada enforcement budget-per-key (tetap mati, tidak disentuh),
Keybit/xiangchipi/Kei tetap mati, branding tetap, pale-tide tidak
disentuh, tidak menyalin 9router-rs (arsitektur sidecar yang sudah
ada diteruskan).

Tiga prasyarat batch ini, sesuai brief:
1. **CSRF guard di-port** persis `dashboardGuard.js` baris CSRF.
2. **DB writer Rust transaksional WAL** di `yur-db` (sebelumnya
   read-only murni): `BEGIN IMMEDIATE`, validasi ulang di dalam
   transaksi, satu tulis, `COMMIT`.
3. **Flag fallback Node**: flag baru `YUR_API_RUST_WRITE=1` di atas
   `YUR_API_RUST=1` di atas `YUR_SIDECAR=1`. Default mati = semua
   mutasi proxy Node persis lama. Launcher hanya meneruskan flag
   tulis bila `YUR_API_RUST=1` (pola yang sama dengan master
   secret batch #3).

Skill: `rust-anything` (record → port → diff → gate; CLI
`rust-anything` tidak terpasang di VM ini, jadi record = golden
differential JS hidup yang sudah jadi pola batch #1–#5, diff =
golden itu, gate = `cargo test` + clippy `-D warnings` + fmt) dan
`api-contract-testing` (klasifikasi + matriks di bawah).

## Klasifikasi kontrak (api-contract-testing)
Provider: `src/app/api/combos/route.js` POST +
`src/app/api/combos/[id]/route.js` PUT/DELETE +
`combosRepo` (create/update/delete) + `comboSteps`
(validate/findReferrers), di belakang `dashboardGuard`
(`/api/combos` di PROTECTED_API_PATHS, bukan LOCAL_ONLY, bukan
jalur publik mode publik).
Konsumen dikenal: dashboard Next + Svelte (`api.js`) — membaca
objek combo `{id,name,kind,models,createdAt,updatedAt}` (+
`warnings` opsional), `{success:true}` untuk DELETE, envelope
error `{error}`.
Klasifikasi: **bukan perubahan wire**. Migrasi provider bertahap
di belakang flag tulis terpisah: status, bentuk, urutan kunci,
pesan error persis JS untuk bentuk yang ditangani Rust; bentuk
di luar itu jatuh ke provider Node lama (fallback sebelum tulis).
Rollback = matikan `YUR_API_RUST_WRITE` (atau fallback otomatis
per request sebelum tulis).

## Urutan guard (cermin dashboardGuard.proxy)
Untuk mutasi combos saat flag tulis nyala, urutan persis JS:
1. **CSRF** (sebelum auth, sebelum mode publik — persis JS):
   method POST/PUT/DELETE + path `/api/*` bukan LLM publik:
   - `sec-fetch-site: cross-site` → 403
     `{error:"CSRF: cross-site ditolak"}`.
   - `Origin` ada: host Origin (lowercase) ≠ host header `Host`
     (lowercase) → 403 `{error:"CSRF: Origin tidak sama"}`;
     Origin tak terparse URL → 403
     `{error:"CSRF: Origin tidak valid"}`. `Host` kosong/hilang
     → cek Origin dilewati (persis `if (hh && ...)` JS).
   - Semua respons guard membawa `Vary: Origin`.
   Catatan parse: `new URL(origin).host` JS menerima skema apa
   pun dan membuang userinfo/port default; port Rust menerima
   `scheme://[userinfo@]host[:port]` dan membandingkan host:port
   apa adanya (lowercase). Origin dengan port default eksplisit
   (`https://host:443` vs Host `host`) di JS lolos, di Rust
   ditolak 403 — beda arah aman (lebih ketat), dicatat sebagai
   sisa perbedaan, bukan diam-diam. Origin tanpa `://`, host
   kosong, atau karakter kontrol/spasi → tidak valid (JS juga
   melempar untuk bentuk itu).
2. **Mode publik**: `YUR_PUBLIC_MODE=1` + `x-yur-public: 1` →
   404 `{error:"Not found"}` (jalur publik tidak pernah melihat
   dashboard API).
3. **Auth** sama persis batch #2: CLI token / sesi penuh TOTP /
   `requireLogin=false` lokal murni → lolos; selain itu 401
   `{error:"Unauthorized"}`. Auth tidak pasti (file token/secret
   hilang, DB tak terbaca) → fallback Node sebelum tulis.
Flag tulis mati → tidak ada guard Rust sama sekali: proxy Node
utuh, guard JS yang memutuskan (perilaku lama persis).

## Kontrak handler (cermin route + repo + comboSteps)
Urutan kunci combo: `id, name, kind, models, createdAt,
updatedAt`, lalu `warnings` terakhir hanya bila ada.
- POST: body objek JSON. `name` wajib truthy (400
  `"Name is required"`), regex `^[a-zA-Z0-9_.\-]+$` (400
  `"Name can only contain letters, numbers, -, _ and ."`), nama
  sudah ada (exact, case-sensitive seperti `getComboByName`)
  400 `"Combo name already exists"`, `validateComboGraph`
  error → 400 gabungan `"; "`. Sukses 201 combo baru
  (`id` uuid v4, `kind: kind || null`, `models: models || []`,
  `createdAt = updatedAt = now ISO ms Z`), `warnings` hanya
  bila non-kosong.
- PUT: urutan JS persis — bila `body.name` truthy: regex 400,
  lalu nama dipakai combo lain 400; baru `prev` dicari (404
  `"Combo not found"`); rename combo yang masih dirujuk → 409
  pesan Indonesia persis JS (daftar perujuk urutan `getCombos`
  = createdAt ASC); validasi graf bila `models !== undefined ||
  body.name` (model gabungan = models baru atau prev); tulis
  merge `{...prev, ...body, updatedAt: now}` untuk kolom
  name/kind/models; 200 combo hasil merge, `warnings` hanya
  bila non-kosong.
- DELETE: prev 404; masih dirujuk → 409 pesan persis JS; hapus;
  200 `{success:true}`. Body diabaikan persis JS.
- `validateComboGraph`/`normalizeStep`/`findComboReferrers`
  dicerminkan persis: langkah string trim; objek
  model/combo-ref/wildcard dengan field string trim non-kosong;
  selain itu error `langkah combo tidak dikenal, dilewati: …`
  (JSON.stringify dipotong 120 / String(entry) dipotong 120);
  wildcard tanpa `*`/`?` → warning; combo-ref ke nama tak ada
  (case-insensitive) → error; ref ke combo virtual
  (`kind` ada dan ≠ `"llm"`) → error; siklus DFS path-stack →
  error berisi jalur `a → b → a` (nama lowercase persis JS);
  diamond bukan siklus. Perujuk: combo lain (nama beda
  case-insensitive) yang punya combo-ref ke nama itu.
- JSON body rusak → 500 `{error:"Failed to create/update
  combo"}` persis catch JS (deterministik, bukan fallback).

## Bentuk yang jatuh ke Node (fallback SEBELUM tulis)
Rust hanya menangani bentuk bertipe baik; sisanya Node yang
menjawab persis semantik JS-nya (koersi, spread, dsb):
- Body bukan objek JSON polos (array/string/angka/null), kunci
  body di luar `{name, models, kind}` (PUT: kunci ekstra bocor
  ke respons JS lewat spread — tidak dicerminkan diam-diam),
  `name` bukan string, `models` bukan array/null/absen,
  `kind` bukan string/null/absen, entri models mengandung
  non-ASCII (trim/toLowerCase/slice UTF-16 JS), escape
  surrogate `\uD800–\uDFFF` di body, body > 1 MiB dengan
  Content-Length dinyatakan.
- Body chunked > 1 MiB: sudah terlanjur dibaca Rust, dijawab
  413 `{error:"Payload too large"}` — satu-satunya deviasi
  wire batch ini, hanya untuk body combo raksasa tanpa
  Content-Length (dashboard selalu mengirim Content-Length).
- DB: file hilang (Rust tidak membuat DB), `journal_mode`
  bukan `wal` (Node yang menyetel WAL saat membuka; Rust tidak
  mengubah mode jurnal), kolom `combos` tidak persis skema,
  baris combos berisi BLOB / bukan teks / models JSON nesting
  > 100 / nama-models non-ASCII, settings/auth tidak pasti.
- Path kapital, trailing slash, segmen ekstra, id kosong/
  berisi slash-backslash hasil decode, subroute statis
  `presets`/`preview`/`health` (bukan `[id]`),
  method lain (termasuk GET `/api/combos/:id` — belum di-port,
  tetap Node), flag mati.
Fallback replay meneruskan body apa adanya plus kredensial
`x-9r-cli-token` dan penanda `x-yur-public` (stempel
kepercayaan lain tetap dibuang proxy): guard Node melihat
auth/mode yang sama seperti request langsung.
Fallback selalu **sebelum** tulis apa pun. Sekali transaksi
dimulai, kegagalan = rollback lalu fallback hanya bila rollback
pasti; error COMMIT yang ambigu → 500 generik route, **tidak**
pernah fallback (fallback sesudah tulis bisa menggandakan
mutasi). `BEGIN IMMEDIATE` gagal karena lock (busy_timeout
5000 ms habis) = belum ada tulis → fallback Node aman.

## Writer transaksional WAL (yur-db)
- Buka `READ_WRITE` tanpa `CREATE`; PRAGMA cermin
  `schema.js` PRAGMA_SQL: `synchronous=NORMAL`,
  `temp_store=MEMORY`, `mmap_size`, `cache_size`,
  `foreign_keys=ON`, `busy_timeout=5000`. `journal_mode`
  **dibaca** dan wajib `wal` (lihat fallback di atas) — WAL
  yang diset Node dipakai bersama; pembaca/penulis SQLite lain
  (Node) melihat commit Rust lewat WAL yang sama.
- Satu transaksi `BEGIN IMMEDIATE` per mutasi: baca ulang semua
  combos di dalam transaksi (cek nama/perujuk/graf atas keadaan
  terkunci, bukan snapshot sebelum lock), satu
  INSERT/UPDATE/DELETE, verifikasi `changes == 1`, COMMIT.
  Dua POST nama sama bersamaan: yang kedua menunggu lock lalu
  melihat nama sudah ada → 400, bukan 500/UNIQUE bocor.
- `id` uuid v4 dari `/dev/urandom` (tanpa crate baru; cadangan
  hash waktu/pid/counter bila urandom tak terbaca — id bukan
  rahasia, yang penting unik + format v4).
- Timestamp `new Date().toISOString()` dicerminkan
  (`YYYY-MM-DDTHH:mm:ss.sssZ` UTC dari jam sistem).

## Efek samping Node yang TIDAK bisa dicerminkan (jujur)
Mutasi JS juga: (1) `recordAuditEvent` ke ring buffer
in-memory securityLog (flag `securityLog` default OFF; bila
dinyalakan, event combo dari Rust hilang), (2)
`invalidateWildcardCache()` (cache wildcard Node basi ≤ 60
dtk), (3) `resetComboRotation` (indeks round-robin Node tidak
direset; jinak). Inilah alasan flag tulis terpisah dan default
mati: aktivasi produksi butuh kanal invalidasi ke Node atau
penerimaan eksplisit ketiga sisa ini. DB tetap kebenaran
bersama — GET combos Rust/Node langsung melihat hasil tulis.

## Golden differential + matriks kontrak
Perluas `rust/yur-sidecar/scripts/golden-api.mjs`: instance
sidecar ketiga dengan `YUR_API_RUST_WRITE=1` di DB WAL yang
sama (penulis Node golden tetap hidup). Referensi JS hidup:
`normalizeStep`/`validateComboGraph`/`findComboReferrers`
diekstrak dari `comboSteps.js` asli (pola ekstraksi
DEFAULT_SETTINGS batch #2), route disimulasikan dari source
route/repo; id/timestamp dinormalisasi formatnya lalu baris DB
dicocokkan.
- Sukses: POST polos + wildcard-warning + combo-ref, PUT
  ganti models, PUT rename, PUT tanpa perubahan, DELETE.
- Error kontrak: nama kosong/format/duplikat, ref tak ada,
  ref virtual, siklus, langkah tak dikenal, PUT/DELETE 404,
  rename/hapus dirujuk 409, JSON rusak 500.
- Guard: CSRF cross-site/Origin beda/Origin rusak 403 (tanpa
  auth pun, urutan JS), Origin sama lolos, tanpa Origin lolos,
  anon 401, CLI token lolos, requireLogin=false lokal lolos,
  mode publik 404.
- Fallback: flag tulis mati, body bentuk aneh/kunci ekstra/
  non-ASCII, kapital/trailing-slash, GET by id, body raksasa
  Content-Length; mock Node = penanda, yang dijawab Rust tidak
  boleh menyentuh mock; yang fallback tidak boleh mengubah DB.
- Konkurensi: dua POST nama sama paralel → tepat satu 201,
  satu 400, satu baris di DB.
Unit Rust: keputusan CSRF, regex nama, normalize/validate/
referrers (siklus, diamond, virtual), format timestamp/uuid,
writer rollback saat bentuk tak pasti, journal bukan WAL
menolak.

## Di luar batch
Mutasi lain (keys/providers/settings/dll), GET combos by id,
kanal invalidasi audit/wildcard/rotation ke Node, enkripsi/
migrasi, LOCAL_ONLY, executor/translator, single binary final,
tes HP, aktivasi produksi, push/CI (proxy). Kuota 15+15 tidak
terpenuhi (satu agent, review adversarial sendiri).
