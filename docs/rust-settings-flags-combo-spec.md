# Spec batch mutasi API Rust #3 — settings featureFlags/comboStrategy aman (18 Des 2026)

## Konteks + pilihan batch
Di atas `9f838437` (PATCH settings allowlist 21 kunci skalar,
golden 286/286). Batch ini memperluas allowlist yang sama
dengan kelompok berikutnya yang efek samping route-nya bisa
dicerminkan penuh lewat kanal invalidasi yang sudah ada:
`featureFlags` + strategi rotasi global. Lima kunci baru
(allowlist 21 → 26), bertipe ketat — di luar bentuk aman =
fallback Node sebelum tulis apa pun, Node menjalankan
semantik JS utuh (termasuk koersi/normalisasi longgarnya):

- `featureFlags`: objek polos, kunci subset 21 flag dikenal
  (`FEATURE_FLAGS` featureFlags.js), nilai boolean saja.
  Flag tak dikenal / nilai non-boolean / bukan objek
  (null/array/string) = fallback (JS membuangnya diam-diam;
  Rust tidak meniru pembuangan diam-diam). Nilai tersimpan
  persis route JS: `normalizeFeatureFlags` (urutan
  FEATURE_FLAGS, bukan urutan body) lalu flag terkunci env
  (`flagEnvOverrides`: `NEXT_PUBLIC_YUR_FEATURE_*` menang
  atas `YUR_FEATURE_*`, nilai tak dikenal diabaikan) DIHAPUS
  dari yang disimpan supaya tidak hidup lagi saat env
  dicabut. Objek kosong sah = semua flag settings mati.
  Semantik ganti-total persis JS/dashboard (kirim objek
  penuh), bukan merge per flag.
- `comboStrategy`: enum strategi combo dikenal saja —
  `fallback`, `round-robin`, `smart`, `fusion` (legacy
  chat handler) + `p2c`, `least-used`, `cost-optimized`,
  `reset-aware`, `expiry-first`, `headroom`,
  `quota-weighted`, `quota-share` (registry strategies.js).
  String lain (termasuk `smart-ladder`, yang appliesTo
  smart bukan combo) / bukan string = fallback.
- `fallbackStrategy`: enum akun `fill-first`,
  `round-robin`, `least-used` (UI profil + auth.js).
  Lainnya = fallback.
- `comboStickyRoundRobinLimit`, `stickyRoundRobinLimit`:
  integer 1..=100 (UI maks 100/10; batas aman generik).
  0/negatif/float/string/>100 = fallback.

Sengaja tetap di luar: `comboStrategies` (objek per combo +
normalisasi pipelineSettings + error 400), `providerStrategies`,
`providerModelSync`, `fairshare`, `persona`, `alertTargets`,
`alertScannerEnabled`, webhook, password/OIDC, proxy,
auth, tunnel/cloud/mitm/dns, `piiMaskingEnabled`, kunci tak
dikenal/`__proto__`, campuran allowlist+asing. Flag yang
sama: `YUR_API_RUST_WRITE=1` di atas `YUR_API_RUST=1` di atas
`YUR_SIDECAR=1`, default mati. Tanpa token invalidasi sah /
upstream bukan loopback http = fallback Node sebelum tulis.
Branding tetap, budget-per-key tetap mati,
Keybit/xiangchipi/Kei tetap mati, pale-tide tidak disentuh,
tidak menyalin 9router-rs. Kuota 15+15 tidak terpenuhi
(satu agent, review adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di bawah,
port satu unit, diff = golden differential, gate = cargo
test + clippy `-D warnings` + fmt; unit sidecar sudah ada,
bukan bridge baru) dan `api-contract-testing`
(klasifikasi + matriks di bawah).

## Perilaku JS yang dicerminkan (record)
Route `src/app/api/settings/route.js` PATCH, sesudah guard
+ validasi OIDC (keadaan OIDC-saja tersimpan tetap
fallback, batch #2):
1. `featureFlags` dinormalisasi + flag env-locked dihapus
   (di atas) SEBELUM `updateSettings`.
2. `updateSettings(body)`: transaksi merge atas raw,
   `setSettingsFlags(merged.featureFlags)`, audit
   `settings.updated` fields = Object.keys(body) urutan
   body (audit digerbang flag `securityLog` SESUDAH cache
   flag disegarkan: mematikan securityLog = audit patch ini
   ikut mati, menyalakan = audit tercatat — urutan
   invalidasi batch #2 sudah persis ini).
3. Bila body menyentuh `featureFlags`: 
   `ensureAlertScanner(settings)` fire-and-forget (dynamic
   import, error hanya warn) — timer scanner mengikuti
   flag telegramAlerts + alertScannerEnabled tersimpan.
4. Bila body menyentuh `comboStrategy` /
   `comboStickyRoundRobinLimit` (BUKAN fallbackStrategy /
   stickyRoundRobinLimit akun): `resetComboRotation()`
   tanpa argumen = kosongkan semua state rotasi combo +
   sticky session smart.
5. Respons 200 `decorateFeatureFlags(safeSettings)`:
   `featureFlags` ternormalisasi, `featureFlagEnv` peta
   env-locked, `featureFlagsEffective` env menang atas
   settings (sudah dicerminkan batch API #2/#2-mutasi).

Konsumen `fallbackStrategy`/`stickyRoundRobinLimit`
(auth.js) dan `comboStrategy` (chat/fetch/image/tts/search)
membaca `getSettings()` segar per request: DB kebenaran
bersama, tidak ada cache nilai yang perlu diinvalidasi
selain efek 3+4.

## Klasifikasi kontrak (api-contract-testing)
Provider: PATCH /api/settings di belakang dashboardGuard,
konsumen dashboard profil (toggle flag, routing strategy).
Klasifikasi: **bukan perubahan wire**. Perluasan subset
provider Rust di belakang flag tulis yang sama; bentuk di
luar subset aman tetap provider Node lama (fallback sebelum
tulis) sehingga kontrak longgar JS (simpan string strategi
apa pun, buang flag asing) tidak berubah untuk klien mana
pun. Kontrak internal invalidasi tetap `v:1`; `fields`
allowlist meluas 21 → 26 dan Node menurunkan efek samping
dari `fields` (di bawah) — Rust+Node satu versi launcher;
Node lama menolak fields baru 400 = notify gagal fail-open
tercatat (mutasi commit, cache basi sampai getSettings
berikutnya), bukan korup. Rollback = matikan
`YUR_API_RUST_WRITE`.

## Kanal invalidasi (perluasan, pola batch #2)
Payload v1 sama persis; `fields` unik subset 26 kunci.
`applySettingsInvalidate` urutan:
1. `getSettings()` — baca DB hasil commit, segarkan cache
   flag (termasuk gerbang audit securityLog).
2. Audit bila fields non-kosong.
3. `comboStrategy`/`comboStickyRoundRobinLimit` ∈ fields →
   `resetComboRotation()` (sinkron, sebelum respons
   invalidasi; cermin reset sinkron route sebelum respons
   PATCH — di jalur Rust reset terjadi sesudah COMMIT
   sebelum respons klien karena notify mendahului respons).
4. `featureFlags` ∈ fields → `ensureAlertScanner(settings)`
   fire-and-forget persis route (dynamic import di route
   internal dengan specifier sama `@/lib/yur/alertScannerRuntime.js`,
   error warn saja, tidak menggagalkan invalidasi).
Dedupe eventId ring 1000 sama: kiriman ulang tidak
mengulang audit/reset/scanner. Deps baru opsional
(`resetComboRotation`, `ensureAlertScanner`) supaya unit
lama tetap jalan; route internal wajib memasangnya —
`resetComboRotation` diimpor specifier sama seperti route
settings (`open-sse/services/combo.js`) agar Map rotasi
instance-nya sama.
Dampak terburuk pemegang token meluas jujur: audit settings
palsu + refresh cache flag + reset rotasi combo + picu
ensure scanner — tetap bukan baca/tulis DB, bukan mengubah
nilai settings/flag.
Notify gagal sesudah COMMIT = respons sukses tetap, log
stderr tanpa token; sisa jujur: cache flag basi, audit
hilang, rotasi tidak ter-reset, timer scanner tidak
mengikuti, sampai PATCH/getSettings Node berikutnya.

## Golden + matriks kontrak
Perluas `golden-api.mjs` (mock invalidasi sama; env sidecar
sudah `YUR_FEATURE_PERSONA=0` +
`NEXT_PUBLIC_YUR_FEATURE_MITM=1` terkunci):
- Sukses: featureFlags campuran (urutan body acak →
  tersimpan urutan FEATURE_FLAGS, persona+mitm env-locked
  terhapus dari DB, respons featureFlags/featureFlagEnv/
  featureFlagsEffective persis referensi JS hidup),
  featureFlags `{}` mengosongkan, tiap enum comboStrategy
  (12) + fallbackStrategy (3) tersimpan, batas sticky
  1 dan 100, campuran lima kunci + kunci batch #2 dalam
  satu PATCH (fields notify urutan body persis).
- Fallback (DB utuh, nol notify): featureFlags flag asing /
  nilai non-boolean / null / array / string, comboStrategy
  tak dikenal / `smart-ladder` / bukan string,
  fallbackStrategy tak dikenal, sticky 0/-1/101/1.5/"3",
  campuran kunci baru + `comboStrategies`.
- Allowlist hidup 26 kunci (ekstraksi settingsInvalidate.js).
Unit JS `settings-invalidate.test.js`: fields baru lolos,
urutan getSettings→audit→reset→scanner, reset hanya untuk
dua kunci combo, scanner hanya featureFlags, dedupe tidak
mengulang efek, allowlist 26.
Unit Rust settings_mut: klasifikasi enum/batas/featureFlags
ketat, normalisasi+env-locked deletion di decide (termasuk
NEXT_PUBLIC menang, nilai env tak dikenal = tidak terkunci),
respons effective, payload fields baru.

## Di luar batch
Kunci settings lain (comboStrategies/providerStrategies/
persona/fairshare/alert/webhook/password/OIDC/proxy/dll),
mutasi API lain, aktivasi produksi, push/CI, tes HP,
single binary final.
