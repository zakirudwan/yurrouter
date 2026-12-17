# Spec batch mutasi API Rust #2 — settings PATCH allowlist aman (18 Des 2026)

## Konteks + pilihan batch
Sesudah mutasi combos (`e1c7c945`) + kanal invalidasi
(`2cfd1582`, golden 217/217), batch mutasi berikutnya adalah
`PATCH /api/settings` — tetapi hanya subset paling aman.
Route JS (`src/app/api/settings/route.js`) permukaan besar:
password bcrypt + revoke sesi + cookie, validasi OIDC,
webhook/alertTargets/featureFlags normalisasi, providerStrategies/
providerModelSync/comboStrategies/fairshare/persona normalisasi,
`applyOutboundProxyEnv`, `resetComboRotation`, scheduler
autoPing + alertScanner. Semua itu TIDAK di-port batch ini:
body yang menyentuh kunci di luar allowlist jatuh ke Node
sebelum tulis apa pun (fallback), Node menjalankan semantik
JS-nya utuh.

Allowlist = 21 kunci skalar token-saver/headroom/pxpipe/
observability yang di route JS tidak punya cabang khusus dan
tidak memicu efek samping route; konsumennya membaca
`getSettings()` segar per request (chat handler), jadi DB
adalah kebenaran bersama. Bertipe ketat (salah tipe = fallback,
bukan koersi):

- boolean: `rtkEnabled`, `headroomEnabled`,
  `headroomCompressUserMessages`, `cavemanEnabled`,
  `ponytailEnabled`, `customPromptEnabled`, `reaAllowEnabled`,
  `pxpipeEnabled`, `pxpipeAutoInstall`, `enableObservability`
- string: `headroomUrl`, `cavemanLevel`, `ponytailLevel`,
  `customPrompt` (non-ASCII boleh; escape surrogate = fallback)
- integer aman (|n| ≤ 2^53−1): `headroomTimeoutMs`,
  `pxpipeMinChars`, `pxpipeTimeoutMs`, `observabilityMaxRecords`,
  `observabilityBatchSize`, `observabilityFlushIntervalMs`,
  `observabilityMaxJsonSize`

Sengaja di luar: `piiMaskingEnabled` (masking keamanan),
`requireLogin`/`requireApiKey` (auth), tunnel/cloud/mitm/dns,
`stickyRoundRobinLimit`/`fallbackStrategy`/`combo*` (rotation),
objek/array apa pun, kunci tak dikenal/`__proto__`, body bukan
objek polos, JSON rusak (catch JS mengembalikan pesan
SyntaxError V8 apa adanya — tidak dicerminkan, Node yang
menjawab), body > 1 MiB ber-Content-Length (chunked > 1 MiB =
413, deviasi wire yang sama dengan batch combos).
Body `{}` ditangani: JS tetap menulis + menyegarkan cache flag
tanpa audit; Rust sama.

Flag: `YUR_API_RUST_WRITE=1` di atas `YUR_API_RUST=1` di atas
`YUR_SIDECAR=1` (flag yang sama dengan mutasi combos, default
mati = PATCH proxy Node utuh). Tanpa token invalidasi sah atau
upstream bukan loopback http = fallback Node sebelum tulis,
persis combos. Branding tetap, budget-per-key tetap mati,
Keybit/xiangchipi/Kei tetap mati, pale-tide tidak disentuh,
tidak menyalin 9router-rs. Kuota 15+15 tidak terpenuhi (satu
agent, review adversarial sendiri).

Skill: `rust-anything` (record = perilaku JS hidup di bawah,
port satu unit, diff = golden differential, gate = cargo
test + clippy `-D warnings` + fmt; CLI rust-anything tidak
terpasang di VM ini) dan `api-contract-testing` (klasifikasi +
matriks di bawah).

## Perilaku JS yang dicerminkan (record)
- Guard `dashboardGuard`: CSRF (PATCH termasuk) → mode publik
  404 → auth (CLI token / sesi penuh TOTP / requireLogin=false
  lokal murni) 401. Urutan + pesan persis batch combos.
- `validateOidcSettingsPatch(body, stored)` selalu jalan walau
  body tidak menyentuh OIDC: bila mode tersimpan OIDC-saja
  (`authMode="oidc"`, atau `"sso"` + `ssoType="oidc"` dengan
  semantik `??` JS) dan config belum lengkap/issuer rusak →
  400. Rust tidak mencerminkan pesan itu: keadaan OIDC-saja
  tersimpan = fallback Node sebelum tulis.
- `updateSettings(body)`: transaksi baca-merge-tulis atas raw
  tersimpan (`{...current, ...updates}`, bukan defaults —
  kunci tak dikenal/secrets tersimpan dipertahankan, urutan
  kunci JS termasuk kunci integer duluan), upsert baris id=1
  (baris hilang dibuat), raw JSON rusak = `current {}`
  (parseJson fallback), raw valid bukan objek = spread JS
  (tidak dicerminkan → fallback), `data` bukan TEXT → fallback.
  Sesudah tulis: `setSettingsFlags(merged.featureFlags)`, lalu
  audit `settings.updated` detail `{fields: Object.keys(body)}`
  (urutan kunci body; kosong = tanpa audit).
- Respons 200: `decorateFeatureFlags(safeSettings)` — bentuk
  GET settings TANPA `enableRequestLogs`/`enableTranslator`/
  `hasPassword`, secret (`password`/`oidcClientSecret`/
  `webhookSecret`/token alertTargets) tidak keluar, header
  `Cache-Control: no-store` + `Vary: Origin`.

## Klasifikasi kontrak (api-contract-testing)
Provider: route PATCH settings + `settingsRepo.updateSettings`
di belakang `dashboardGuard` (`/api/settings` PROTECTED, bukan
LOCAL_ONLY, bukan jalur publik). Konsumen: dashboard Next
(token-saver/pxpipe/profile) membaca objek settings ter-dekorasi,
envelope error `{error}`.
Klasifikasi: **bukan perubahan wire**. Migrasi provider
bertahap di belakang flag tulis yang sama: status, bentuk,
urutan kunci persis JS untuk allowlist; di luar itu provider
Node lama (fallback sebelum tulis). Kontrak internal baru
berversi `v:1` untuk invalidasi (di bawah). Rollback = matikan
`YUR_API_RUST_WRITE`.

## Kanal invalidasi settings (baru, pola combos)
Efek samping Node dari `updateSettings` yang tidak bisa
dicerminkan Rust: cache flag lapis-settings
(`setSettingsFlags`) + audit ring buffer securityLog.
- `POST /api/yur/internal/settings-invalidate`, token
  per-proses yang sama (`YUR_INTERNAL_INVALIDATE_TOKEN` dari
  launcher, header `x-yur-internal-token`, loopback http saja),
  body ≤ 16 KiB, payload ketat:
  `{"v":1,"eventId":"<uuid>","type":"settings.updated","fields":[...]}`
  — `fields` unik subset allowlist 21 kunci, urutan = urutan
  kunci body klien; kunci ekstra/kurang/tipe salah → 400 tanpa
  efek samping, token salah → 403, body besar → 413.
- Terapkan urutan JS: `getSettings()` (membaca DB hasil commit,
  menyegarkan `setSettingsFlags` dari merged — instance modul
  sama lewat specifier `@/lib/localDb` seperti route settings),
  lalu audit bila `fields` non-kosong. Dedupe eventId ring
  1000, kiriman ulang → `{ok:true,deduped:true}` tanpa audit
  dobel. Flag `securityLog` mati = audit no-op persis JS,
  refresh flag tetap jalan.
- Guard: pengecualian sempit yang sama seperti combo-invalidate
  (POST path persis + token valid, sesudah CSRF + mode publik);
  route memeriksa token lagi. Klien lewat sidecar tidak bisa
  mencapai endpoint ini (bukan proxy path → 404).
- Rust: guard → auth → bentuk body → transaksi COMMIT →
  notify satu percobaan timeout 2 dtk → respons. Notify gagal
  = mutasi sudah commit, respons sukses tetap, log stderr
  tanpa token; sisa jujur untuk mutasi itu: cache flag basi
  sampai `getSettings()` Node berikutnya, audit hilang bila
  flag nyala. COMMIT ambigu = 500 generik
  `{error:"Failed to update settings"}` tanpa notify dan tanpa
  fallback (fallback bisa menggandakan tulis; pesan generik
  ini hanya muncul di jalur COMMIT ambigu yang di JS pun
  bergantung error SQLite). Dampak terburuk pemegang token:
  audit settings palsu + refresh cache flag — bukan baca/tulis
  DB, bukan mengubah nilai settings.

## Writer transaksional (yur-db)
`settings_writer` pola `combos_writer`: buka READ_WRITE tanpa
CREATE, `journal_mode` wajib `wal`, PRAGMA cermin schema.js,
satu `BEGIN IMMEDIATE`: baca baris id=1 di dalam transaksi
(keadaan terkunci — dua PATCH kunci beda bersamaan tidak
saling menimpa, sama seperti transaksi Node), keputusan
pemanggil, satu upsert, `changes == 1`, COMMIT. Kolom tabel
wajib persis `[id, data]`. Fallback/rollback sebelum tulis;
COMMIT ambigu tidak pernah fallback.

## Golden + matriks kontrak
Perluas `golden-api.mjs`: mock mencatat notify settings
terpisah; referensi respons PATCH dari ekstraksi
DEFAULT_SETTINGS/FEATURE_FLAGS hidup yang sama dengan GET
(minus tiga kunci GET).
- Sukses: campuran bool/string/int (non-ASCII customPrompt),
  `{}` tanpa audit, tiap kunci allowlist bertipe benar,
  urutan kunci respons + DB raw mempertahankan kunci asing/
  secret, notify tepat satu payload persis sebelum respons.
- Fallback (DB utuh, nol notify): kunci di luar allowlist
  (password/newPassword/requireLogin/featureFlags/
  comboStrategy/outboundProxyUrl/webhookUrl/tak dikenal/
  `__proto__`), salah tipe, float, body array, JSON rusak,
  escape surrogate, keadaan OIDC-saja tersimpan, raw bukan
  objek, kapital/trailing-slash, flag tulis mati, token absen.
- Guard: CSRF cross-site/Origin beda sebelum auth, anon 401,
  CLI token lolos, requireLogin=false lokal lolos, mode
  publik 404 (CSRF tetap duluan).
- Konkurensi dua PATCH kunci beda → keduanya ada di DB.
- Endpoint internal via sidecar 404; notify gagal → respons
  tetap 200 + baris DB berubah + tepat satu percobaan.
Unit JS `settings-invalidate.test.js` (validasi/token/urutan
refresh-lalu-audit/dedupe/fields kosong) + guard test endpoint
baru. Unit Rust: klasifikasi allowlist/tipe, keputusan
merge/urutan kunci/OIDC-saja fallback/raw rusak, payload
invalidasi, writer upsert/rollback/bukan-WAL.

## Di luar batch
Kunci settings lain (password/OIDC/webhook/alert/featureFlags/
proxy/combo/persona/fairshare/autoPing/dll), mutasi API lain,
aktivasi produksi, push/CI, tes HP, single binary final.
