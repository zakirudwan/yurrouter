# Batch #53: GET /api/providers/model-sync + GET /api/yur/webhooks/test + GET /api/yur/security/rate-limit + GET /api/yur/security (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; every other
method stays on Node through the existing fallback. Batch ini menambah empat
route API read-only ke sidecar Rust.

## Konteks + pilihan batch

Keempat route hanya membaca data lokal (SQLite `settings`, `kv`, `apiKeys`,
`yurRateLimitHits`, `providerConnections` + status file master secret), tanpa
fetch eksternal, tanpa timer, dan tanpa state in-memory di respons. Di bawah
`dashboardGuard` keempatnya route `/api/*` biasa (deny-by-default, tidak ada
di `PUBLIC_API_PATHS`/`PROTECTED_API_PATHS`/`LOCAL_ONLY_PATHS`):

- Anon → 401 `{"error":"Unauthorized"}`.
- Sesi penuh (token valid + `totpVerified` bila MFA aktif), CLI token valid,
  atau `requireLogin=false` di request lokal murni → dilayani.
- `GET /api/yur/webhooks/test` menambah gate route
  `authorizeTrafficInspector` (`src/lib/yur/trafficInspector.js:72-80`):
  sesi tidak valid → 401 `{"error":"Unauthorized"}`; sesi valid tapi bukan sesi
  penuh saat MFA aktif → 403
  `{"error":"MFA diperlukan: selesaikan verifikasi TOTP dulu"}`.

Di sidecar keempatnya terdaftar di:

- route axum `rust/yur-sidecar/src/main.rs:223-225` dan `:248`
  (`any(api_route)`),
- `API_BATCH_PATHS` `rust/yur-sidecar/src/main.rs:513,558-560`,
- subpath `is_api_batch_path` `rust/yur-sidecar/src/main.rs:654-655`
  (`/api/providers/*` sudah ada di `:630`),
- `API_BATCH2_PATHS` `rust/yur-sidecar/src/main.rs:1101,1145-1147`,
- pengecekan header ganda / non-UTF8
  `rust/yur-sidecar/src/main.rs:5837-5840`,
- dispatch `api_batch2` `rust/yur-sidecar/src/main.rs:1620-1724`.

Karena route lain (kapital, trailing slash, subpath, `%xx`, method selain
GET, HEAD, header ganda) tidak cocok path persis, request tersebut diproxy ke
Node apa adanya.

## 1. `GET /api/providers/model-sync?providerId=`

Referensi: `src/app/api/providers/model-sync/route.js:15-24` (GET),
`getProviderModelSyncSettings` `src/lib/yur/providerModelSync.js:103-106`.

1. `providerId = new URL(request.url).searchParams.get("providerId") || ""`.
   Nilai pertama bila query diulang; `+`/`%20` didekode sebagai spasi; NUL
   `%00` ikut menjadi karakter NUL.
2. `providerId` falsy (tidak ada, kosong) → 400
   `{"error":"providerId is required"}`.
3. `settings = (settings.providerModelSync || {})[providerId] || {}`
   (`settings` hasil merge `DEFAULT_SETTINGS` + baris `settings`).
   `providerModelSync` falsy → `{}`; nilai `providerModelSync[providerId]`
   falsy → `{}`; nilai truthy dikembalikan apa adanya (urutan kunci
   integer-like dulu, seperti `JSON.stringify`).
4. Respons 200 `{"providerId": <string asli>, "settings": <objek>}`.
5. Fallback `None` ke Node (respons utuh Node, bukan 500):
   - `providerId` kunci warisan `Object.prototype` (`__proto__`,
     `constructor`, `toString`, `valueOf`, `hasOwnProperty`, …).
   - `providerModelSync` truthy non-objek (array, string, angka, `true`).
   - Nilai `settings` yang tidak bisa dicerminkan persis (BLOB, integer di
     luar safe JS, REAL non-finite atau REAL format serde beda JS seperti
     `1.0`, `1e20`, JSON non-serde).
   - `settings` mentah bukan objek / DB error / tabel hilang.
6. Implementasi: `model_sync_response` di
   `rust/yur-sidecar/src/security_ops.rs:96`; handler di
   `rust/yur-sidecar/src/main.rs:1620-1634`; `query_param` di
   `rust/yur-sidecar/src/main.rs:1266`.
7. `POST /api/providers/model-sync` (settings update / import / sync /
   preview) TIDAK dicerminkan: non-GET diproxy ke Node.

## 2. `GET /api/yur/webhooks/test`

Referensi: `src/app/api/yur/webhooks/test/route.js:89-100` (GET),
`getWebhookConfig` `src/lib/yur/webhookBus.js:105-115`, `WEBHOOK_EVENTS`
`:20-30`, `WEBHOOK_EVENT_LABELS` `:33-43`, `authorizeTrafficInspector`
`src/lib/yur/trafficInspector.js:72-80`.

1. Gate route sesi penuh (MFA-aware): Rust `route_session_full`
   (`rust/yur-sidecar/src/main.rs:1398`) → 401 `Unauthorized` / 403
   `MFA diperlukan: selesaikan verifikasi TOTP dulu`; mode publik
   `x-yur-public: 1` → 404 `Not found` sebelum guard.
2. Config:
   - `enabled: settings.webhookEnabled === true`
   - `url: String(settings.webhookUrl || "")` (nilai falsy → `""`; angka →
     representasi string JS; selain itu non-string di-fallback)
   - `secretConfigured: Boolean(settings.webhookSecret)` — **nilai secret
     tidak pernah dikembalikan**
   - `events: Array.isArray(settings.webhookEvents) && settings.webhookEvents.length > 0
     ? settings.webhookEvents : [...WEBHOOK_EVENTS]`
   - `allEvents: WEBHOOK_EVENTS` (9 event: `model.dead`,
     `model.quota_exhausted`, `model.rate_limited`, `model.auth_failed`,
     `model.error`, `model.recovered`, `model.masking`, `combo.troubled`,
     `webhook.test`)
   - `eventLabels: WEBHOOK_EVENT_LABELS` (urutan label persis:
     `"Model mati (404)"`, `"Kuota habis"`, `"Kena rate limit"`,
     `"Auth gagal"`, `"Error model"`, `"Model pulih"`,
     `"Masking terdeteksi (sampling)"`,
     `"Combo bermasalah (semua anggota tidak sehat)"`, `"Uji webhook"`)
3. Respons 200 urutan kunci persis: `enabled, url, secretConfigured, events,
   allEvents, eventLabels`.
4. Fallback `None` ke Node: `webhookUrl` objek/array/angka REAL dengan format
   serde beda JS (`1.0`), `settings` mentah bukan objek / DB error, JSON
   tidak tercerminkan.
5. Implementasi: `webhook_test_response` di
   `rust/yur-sidecar/src/security_ops.rs:142`; handler di
   `rust/yur-sidecar/src/main.rs:1635-1652`.
6. `POST /api/yur/webhooks/test` (kirim webhook uji + rate limiter
   in-memory) TIDAK dicerminkan: non-GET diproxy ke Node.

## 3. `GET /api/yur/security/rate-limit`

Referensi: `src/app/api/yur/security/rate-limit/route.js:20-41` (GET),
`getRateLimitDefaults` `src/lib/yur/rateLimit.js:43-59`,
`rowToKey` `src/lib/db/repos/apiKeysRepo.js:41-61` + `getApiKeys`
`:63-67`, `listRateLimitHits` `src/lib/db/repos/yurRepo.js:559-562`, schema
`src/lib/db/schema.js:527-540`.

1. `defaults` dari kv scope `yur` key `rateLimit:defaults`:
   - `rpm = Number.isFinite(stored?.rpm) && stored?.rpm > 0 ? Math.floor(stored.rpm) : 120`
   - `tpm = Number.isFinite(stored?.tpm) && stored?.tpm > 0 ? Math.floor(stored.tpm) : 200000`
   - `enabled = stored?.enabled !== false`
   - urutan kunci `rpm, tpm, enabled`.
   - JSON rusak / NULL / bukan objek → default. JS punya cache 60 detik
     in-memory; Rust membaca DB setiap request (selama DB sama nilainya sama).
2. `keys`: `SELECT * FROM apiKeys ORDER BY createdAt ASC`, tiap key dipetakan
   ke 5 field urutan persis `id, name, isActive, rpmLimit, tpmLimit`:
   - `isActive: row.isActive === 1 || row.isActive === true`
   - `rpmLimit: row.rpmLimit ?? null`, `tpmLimit: row.tpmLimit ?? null`
   - **`key`, `keyHash`, dan kolom rahasia lain tidak pernah dikembalikan**.
3. `recentHits`: `SELECT * FROM yurRateLimitHits ORDER BY id DESC LIMIT 20`
   (semua kolom sesuai urutan kolom aktual: `id, createdAt, apiKeyHash,
   apiKeyName, endpoint, kind, limitValue, retryAfterSec`; `apiKeyHash` adalah
   hash sha256 key, bukan key mentah).
4. Respons 200 urutan kunci `defaults, keys, recentHits`.
5. Fallback `None` ke Node:
   - kv BLOB / angka tidak terwakili / JSON non-serde; tabel/DB error.
   - Baris `apiKeys` atau `yurRateLimitHits` mengandung BLOB, integer di luar
     safe JS (`|n| > 9007199254740991`), REAL non-finite atau REAL format
     serde beda JS (`1.0`, `1e20`, `1e-6`).
6. Implementasi: `rate_limit_defaults` di
   `rust/yur-sidecar/src/security_ops.rs:178`, `rate_limit_response` di `:228`;
   `YurDb::list_rate_limit_hits` di `rust/yur-db/src/lib.rs:906`; handler di
   `rust/yur-sidecar/src/main.rs:1653-1675`.
7. `PUT /api/yur/security/rate-limit` TIDAK dicerminkan: non-GET diproxy ke
   Node.

## 4. `GET /api/yur/security`

Referensi: `src/app/api/yur/security/route.js:18-41` (GET),
`getConnectionEncryptionStatus` `src/lib/db/repos/connectionsRepo.js:397-417`,
`getConnectionSecretsState` `src/lib/yur/connCrypto.js:262-266`,
`decryptConnectionData` `:244-259`, `masterSecretExists` `:269-275`,
`TAILSCALE_LINUX_MANUAL_STEPS`
`src/lib/tunnel/tailscale/tailscale.js:297-301`.

1. `encryption`:
   `SELECT id, provider, data FROM providerConnections`; hasil
   `{total, encrypted, plaintext, none, error, plaintextIds}` urutan persis.
   Per baris:
   - `raw = parseJson(row.data, {})` (NULL/rusak → `{}`).
   - `state = getConnectionSecretsState(raw)`:
     - tidak ada / bukan objek → `none`;
     - ada `_yurEnc` objek → sisa field tanpa `_yurEnc`; punya rahasia
       plaintext → `plaintext`, selain itu `encrypted`;
     - selain itu punya rahasia plaintext → `plaintext`, selain itu `none`.
   - `encrypted` → `decryptConnectionData(raw, row.id)`; hasil `error` (master
     secret hilang/beda atau envelope rusak) → `error++`, selain itu
     `encrypted++`.
   - `plaintext` → `plaintext++`, `plaintextIds.push(row.id)`.
   - `none` → `none++`.
2. `defaultPasswordInUse`: `!settings?.password` (boolean).
3. `masterSecret`: `{exists, fromEnv}` — env `YUR_MASTER_SECRET` truthy →
   `{exists:true, fromEnv:true}`; selain itu `{exists: fs.existsSync(
   <DATA_DIR>/yur-master-secret), fromEnv:false}`. Rust membaca status TANPA
   membuat file/direktori (`master_secret_status` di
   `rust/yur-sidecar/src/security_ops.rs:303`), dan env non-UTF8 → fallback.
4. `rateLimit`: `{defaults, recentHits}` dengan `defaults` sama seperti route
   #3 dan `recentHits = listRateLimitHits(10)` (10 terbaru, urutan id DESC).
5. `tailscale`: `{linuxAutoInstall: "disabled-manual-only", reason:
   "install.sh Tailscale tidak punya checksum resmi; instalasi otomatis Linux
   dihapus, ganti instruksi manual.", linuxManualSteps:
   TAILSCALE_LINUX_MANUAL_STEPS}` (3 langkah persis).
6. Respons 200 urutan kunci top-level persis: `encryption,
   defaultPasswordInUse, masterSecret, rateLimit, tailscale`.
7. Fallback `None` ke Node: BLOB/integer raksasa/REAL non-finite atau format
   serde beda JS di tabel mana pun yang dibaca; kunci objek non-ASCII di
   `data` koneksi (folding case regex JS tidak dicerminkan); JSON `data` yang
   membuat decrypt tidak tercerminkan; DB/tabel hilang; env master secret
   non-UTF8.
8. **Divergensi sengaja (didokumentasikan)**: bila ada baris envelope
   `encrypted` tetapi file master secret hilang dan env kosong, JS
   `loadMasterSecret()` membuat file secret acak baru (sehingga
   `masterSecretExists()` setelahnya menjadi `true` dan `error` tetap 1 per
   envelope); Rust tidak pernah menulis file, jadi
   `encryption.error` dihitung dan `masterSecret: {exists:false,
   fromEnv:false}`. Kontrak read-only Rust (sama seperti GET `/api/providers`)
   mengalahkan efek samping tulis Node. Golden test menyiapkan file/env
   master secret untuk kasus normal dan menguji kontrak Rust ini terpisah.
9. Implementasi: `connection_secrets_state` di
   `rust/yur-db/src/conn_crypto.rs:256`, `encryption_status` di
   `rust/yur-sidecar/src/security_ops.rs:255`, `security_response` di `:313`,
   `YurDb::list_connection_encryption_rows` di `rust/yur-db/src/lib.rs:918`;
   handler di `rust/yur-sidecar/src/main.rs:1676-1724`.
10. `POST /api/yur/security` (`{action:"migrate"}`) TIDAK dicerminkan: non-GET
    diproxy ke Node.

## Verifikasi

- Golden differential: `rust/yur-sidecar/scripts/golden-api.mjs`, blok
  `// ===== Batch API #53` (~baris 22869), total corpus dikunci
  `EXPECTED_GOLDEN_TOTAL = 3745` (naik dari 3525). Referensi memakai route
  asli via jiti + `resetRateLimitState()` tiap panggilan.
- Unit test Rust: `rust/yur-sidecar/src/security_ops.rs` (7 test: model-sync
  urutan/falsy, webhook default/kustom/fallback, rate-limit defaults kv, keys
  + hits tanpa secret, encryption state tanpa envelope, envelope rusak/
  non-ASCII fallback, urutan kunci security + master secret).
- Bench A/B: `rust/yur-sidecar/scripts/bench-batch53.mjs` + fixture
  `bench-batch53-fixture.mjs`, hasil JSON
  `rust/yur-sidecar/scripts/bench-batch53-results-20261226.json`.
