# Spec kanal invalidasi Rust→Node untuk mutasi combos (18 Des 2026)

## Konteks + tujuan
Commit `e1c7c945` (mutasi combos POST/PUT/DELETE di sidecar Rust
belakang `YUR_API_RUST_WRITE=1`, golden 204/204) menyisakan tiga
efek samping in-memory Node yang tidak bisa dicerminkan Rust:
1. `recordAuditEvent` ring buffer securityLog (di `combosRepo`:
   `combo.created`/`combo.updated`/`combo.deleted`, flag
   `securityLog` default OFF),
2. `invalidateWildcardCache()` (cache wildcard `comboSteps.js`,
   TTL 60 dtk),
3. `resetComboRotation(nama)` (indeks round-robin + sticky
   session `open-sse/services/combo.js`, hanya PUT/DELETE).

Batch ini membangun kanal invalidasi Rust→Node supaya mutasi
Rust menghasilkan efek samping yang sama persis dengan route JS,
sebelum respons dikirim ke klien. Di luar batch: mutasi lain,
aktivasi produksi, push/CI, tes HP, single binary final.
Branding tetap, budget-per-key tetap mati (tidak disentuh),
Keybit/xiangchipi/Kei tetap mati, pale-tide tidak disentuh,
tidak menyalin 9router-rs. Kuota 15+15 tidak terpenuhi (satu
agent, review adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di bawah,
port satu unit, diff = golden differential, gate = cargo
test + clippy `-D warnings` + fmt; CLI rust-anything tidak
terpasang di VM ini) dan `api-contract-testing` (klasifikasi +
matriks di bawah).

## Perilaku JS yang dicerminkan (record)
- POST sukses: `createCombo` mencatat audit
  `{type:"combo.created", actor:"dashboard",
  detail:{id, name, models:<jumlah models>}}`, lalu route
  `invalidateWildcardCache()`. TIDAK ada reset rotation.
- PUT sukses: `updateCombo` mencatat audit
  `{type:"combo.updated", detail:{id, fields:Object.keys(body)}}`
  (urutan kunci body apa adanya), lalu
  `resetComboRotation(prev.name)`, lalu bila nama berubah
  `resetComboRotation(namaBaru)`, lalu invalidate wildcard.
- DELETE sukses: `deleteCombo` mencatat audit
  `{type:"combo.deleted", detail:{id}}`, lalu
  `resetComboRotation(prev.name)`, lalu invalidate wildcard.
- Mutasi gagal (400/404/409/401/403/500 JSON rusak): tidak ada
  efek samping. Fallback ke Node: Node menjalankan efek
  sampingnya sendiri, Rust tidak mengirim apa pun.

## Klasifikasi kontrak (api-contract-testing)
Provider baru: `POST /api/yur/internal/combo-invalidate` di
Node (route Next, mengimpor `comboSteps`/`combo`/`securityLog`
dengan specifier yang sama persis seperti route combos supaya
instance modul — Map cache, state rotation, ring buffer — sama;
mengimpor file sumber lewat jalur lain bisa membuat instance
kedua yang tidak berpengaruh).
Konsumen satu-satunya: sidecar Rust sesudah COMMIT mutasi
combos. Bukan API publik/dashboard: tidak ada perubahan wire
untuk klien dashboard; respons mutasi tetap persis batch #1.
Klasifikasi: **kontrak internal baru berversi (`v:1`)**,
kompatibilitas dijaga validasi ketat + tolak bentuk tak dikenal
(bukan koersi diam-diam). Rollback = matikan
`YUR_API_RUST_WRITE` (mutasi kembali Node utuh).

## Kanal + autentikasi
- Transport: HTTP POST ke upstream Node yang sama
  (`YUR_NODE_UPSTREAM`), path tetap di atas, body JSON ≤ 16 KiB,
  header `x-yur-internal-token`. Tanpa Origin/Sec-Fetch-Site
  (lolos CSRF guard persis request non-browser), tanpa
  `x-yur-public` (mode publik tidak melihatnya; notify adalah
  trafik loopback internal, bukan jalur publik).
- Token: `YUR_INTERNAL_INVALIDATE_TOKEN`, rahasia per-proses.
  Launcher (`scripts/sidecar-launcher.cjs`) hanya saat
  `YUR_SIDECAR=1` + `YUR_API_RUST=1` + `YUR_API_RUST_WRITE=1`:
  memakai token operator bila sudah diset di env, selain itu
  membangkitkan 32 byte acak hex, menyetelnya di
  `process.env` Node (route membacanya) dan meneruskannya ke
  env anak sidecar. Flag tulis mati = token tidak dibangkitkan,
  tidak diteruskan, env Node tidak diubah. Token tidak pernah
  dilog.
- Token sah = panjang ≥ 32 karakter. Token absen/pendek di
  Rust = kanal tidak terkonfigurasi → mutasi **fallback ke
  Node sebelum tulis** (Node yang menulis + efek samping
  native), bukan tulis Rust tanpa invalidasi. Ini mengubah
  perilaku batch #1 untuk sidecar manual tanpa token; jalur
  launcher selalu punya token.
- Upstream bukan loopback (`127.0.0.1`/`localhost`/`::1`,
  skema http) = token tidak boleh dikirim keluar → sama:
  fallback Node sebelum tulis. (Proxy fallback lama tetap
  seperti semula; yang dibatasi hanya penanganan mutasi Rust.)
- Guard Node (`dashboardGuard`): pengecualian sempit sesudah
  cek CSRF + mode publik — method POST + path persis
  (lowercase) + token valid (banding constant-time terhadap
  env) → lanjut ke route. Selain itu jatuh ke
  deny-by-default lama (401 anon). Route memeriksa token lagi
  sendiri (defense in depth); sesi dashboard/CLI token saja
  tidak cukup di route.
- Klien lewat sidecar tidak bisa mencapai endpoint ini:
  `is_proxy_path` menolaknya (bukan /v1, bukan path batch),
  fallback route menjawab 404, upstream tidak disentuh.
  Traversal `/v1/../api/...`, `%2e%2e`, backslash sudah
  ditolak batch sebelumnya dan diuji lagi di golden.

## Payload v1 (validasi ketat, ekstra ditolak)
```json
{"v":1,"eventId":"<uuid v4>","type":"combo.created",
 "id":"...","name":"...","modelsCount":2}
{"v":1,"eventId":"...","type":"combo.updated","id":"...",
 "name":"<nama hasil merge>","prevName":"<nama sebelum>",
 "fields":["models","kind"]}
{"v":1,"eventId":"...","type":"combo.deleted","id":"...",
 "prevName":"<nama sebelum>"}
```
- `eventId`: string 8–64 `[A-Za-z0-9-]`; dedupe ring 1000 id
  terakhir di Node: kiriman ulang id sama → 200
  `{ok:true,deduped:true}` tanpa menerapkan lagi (audit tidak
  dobel). Rust mengirim tepat satu kali, tanpa retry.
- `type` enum tiga di atas; `id` string 1–4000; `name`/
  `prevName` string 1–4000 sesuai type; `fields` array unik
  subset `{name,models,kind}` (urutan = urutan kunci body
  klien, cermin `Object.keys`); `modelsCount` integer
  0–10000000. Kunci ekstra/kurang/tipe salah → 400, tidak ada
  efek samping. Body > 16 KiB → 413. Token salah/absen → 403.
  Method selain POST → 405 di route (guard tetap 401 anon).
- Terapkan urutan JS: audit dulu, lalu reset rotation
  (updated: prev lalu nama baru bila beda; deleted: prev;
  created: tidak ada), lalu invalidate wildcard. Flag
  `securityLog` mati = audit no-op persis JS, dua efek lain
  tetap jalan. Sukses → 200 `{ok:true}`.

## Urutan + kegagalan (jujur)
Rust: guard → auth → bentuk body → transaksi COMMIT → notify
(satu percobaan, timeout total 2 dtk) → respons mutasi.
Notify sesudah commit, sebelum respons: request berikutnya
melihat cache/rotation/audit yang sudah diperbarui.
- Notify gagal (Node mati/timeout/status bukan 200): mutasi
  SUDAH ter-commit; menjawab 500 akan berbohong (klien retry
  POST kena 400 duplikat). Jadi respons sukses tetap dikirim,
  kegagalan dilog ke stderr sidecar tanpa token/payload
  rahasia, dan sisa lama berlaku untuk mutasi itu saja
  (wildcard basi ≤ 60 dtk, rotation tidak direset, audit
  hilang bila flag nyala). Tidak ada retry (timeout ambigu +
  retry bisa mendobel audit; dedupe eventId melindungi bila
  kelak retry ditambah).
- COMMIT ambigu (batch #1): tetap 500 generik, tanpa notify
  (belum pasti tertulis; notify bisa mencatat audit untuk
  mutasi yang tidak terjadi) dan tanpa fallback.
- Respond deterministik tanpa tulis (400/404/409) dan
  fallback: tanpa notify.
- Token hidup di env proses Node (kelas yang sama dengan
  PEER_TOKEN/JWT_SECRET yang sudah ada): subproses yang
  di-spawn dashboard mewarisinya. Dampak terburuk pemegang
  token: audit palsu + reset rotation + clear cache wildcard
  — bukan baca/tulis DB. Dicatat, bukan disembunyikan.

## Golden + matriks kontrak
Perluas `rust/yur-sidecar/scripts/golden-api.mjs`: mock Node
mencatat request invalidasi (path, token header, payload)
terpisah dari hit fallback; instance mutasi diberi
`YUR_INTERNAL_INVALIDATE_TOKEN`.
- POST/PUT/DELETE sukses → tepat satu notify per mutasi,
  payload persis (type/id/name/prevName/fields urutan kunci
  body/modelsCount), token benar, dan notify tiba sebelum
  respons klien diterima.
- Error kontrak/CSRF/anon/fallback/flag mati/mode publik →
  nol notify.
- Token absen (instance write tanpa token) → mutasi fallback
  Node, DB tidak berubah oleh Rust, nol notify.
- Klien POST endpoint internal lewat sidecar → 404, mock
  tidak disentuh.
- Notify gagal: mock menjawab 500 untuk invalidasi →
  respons mutasi tetap 201 + baris DB ada (fail-open jujur).
Unit JS (`tests/unit/combo-invalidate.test.js`): validasi
payload/token, urutan terapkan, dedupe, flag securityLog mati
tetap invalidate+reset, fields urutan. Unit launcher: token
dibangkitkan+diteruskan hanya flag tulis nyala, token operator
dihormati, flag mati tidak menyentuh env. Unit Rust: payload
invalidasi dari keputusan POST/PUT/DELETE, fields urutan
kunci, upstream loopback atau bukan, token pendek = tidak
terkonfigurasi.
