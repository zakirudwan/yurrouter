# Batch #52: GET /api/cli-tools/antigravity-mitm/alias + GET /api/auth/mfa/status + GET /api/free-pool/quota (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; every other
method stays on Node through the existing fallback. Batch ini menambah tiga
route API read-only ke sidecar Rust.

## Konteks + pilihan batch

Ketiga route hanya membaca data lokal (SQLite `kv` untuk alias MITM dan state
MFA, `freeCatalog` + `freeQuota` + `providerConnections` untuk kuota free
pool) tanpa fetch eksternal, tanpa timer, dan tanpa state in-memory. Di bawah
`dashboardGuard` ketiganya route `/api/*` biasa (deny-by-default):

- `GET /api/cli-tools/antigravity-mitm/alias` cocok prefix
  `LOCAL_ONLY_PATHS` `/api/cli-tools/antigravity-mitm`
  (`src/dashboardGuard.js:188-190`, dicek di
  `src/dashboardGuard.js:412-416`) → gate LOCAL_ONLY: CLI token valid, atau
  request lokal murni (`isLocalRequest`) + terautentikasi (sesi penuh atau
  `requireLogin=false`). Selain itu 403
  `{"error":"Local only: CLI token required"}`.
- `GET /api/auth/mfa/status`
  (`src/app/api/auth/mfa/status/route.js:6-17`) dan
  `GET /api/free-pool/quota`
  (`src/app/api/free-pool/quota/route.js:12-18`) tidak ada di
  `PUBLIC_API_PATHS`/`PROTECTED_API_PATHS`/`LOCAL_ONLY_PATHS` → wajib sesi
  penuh (token valid + klaim `totpVerified` bila MFA aktif), CLI token, atau
  `requireLogin=false` di request lokal. Selain itu 401
  `{"error":"Unauthorized"}`.

Di sidecar ketiganya terdaftar di:

- route axum `rust/yur-sidecar/src/main.rs:212-218` (`any(api_route)`),
- `API_BATCH_PATHS` `rust/yur-sidecar/src/main.rs:549,560-561` dan prefix
  subpath `is_api_batch_path` `rust/yur-sidecar/src/main.rs:642-644`,
- `API_BATCH2_PATHS` `rust/yur-sidecar/src/main.rs:1130,1141-1142`,
- pengecekan header ganda / non-UTF8 `rust/yur-sidecar/src/main.rs:5677-5679`,
- dispatch `api_batch2` `rust/yur-sidecar/src/main.rs:1600-1673`.

Karena route lain (kapital, trailing slash, subpath, `%xx`, method selain
GET, HEAD, header ganda) tidak cocok path persis, request tersebut diproxy ke
Node apa adanya.

## 1. `GET /api/cli-tools/antigravity-mitm/alias`

Referensi: `src/app/api/cli-tools/antigravity-mitm/alias/route.js:9-20` (GET),
`getMitmAlias` `src/lib/db/repos/aliasRepo.js:79-85`, `makeKv`
`src/lib/db/helpers/kvStore.js:4-57`, `parseJson`
`src/lib/db/helpers/jsonCol.js:1-5`.

1. `toolName = searchParams.get("tool")`; route memanggil
   `getMitmAlias(toolName || undefined)`.
2. Bila `toolName` truthy (`?tool=` non-kosong):
   - `mitmKv.get(toolName)` → `SELECT value FROM kv WHERE scope = 'mitmAlias'
     AND key = ?`; parameter di-bind setelah `withNullByteSafeParams`
     menghapus NUL (`src/lib/db/driver.js`), sama seperti
     `strip_nul` di Rust.
   - `return v || {}`: nilai falsy (NULL, `false`, `0`, `""`, `null`) → `{}`;
     nilai truthy lain (objek, array, angka, string, `true`) dikembalikan apa
     adanya. JSON rusak di-parse jadi `null` lalu `{}`.
   - Respons 200 `{ aliases }` (urutan kunci JS: integer-like naik dulu, lalu
     sisanya).
3. Tanpa `tool` (termasuk `?tool=` kosong): `mitmKv.getAll()` →
   `SELECT key, value FROM kv WHERE scope = 'mitmAlias'` tanpa `ORDER BY`.
   Untuk tiap baris `out[r.key] = parseJson(r.value)` lalu respons 200
   `{ aliases: out }`:
   - JSON valid → nilai parsed (objek, array, string, angka, `true`, `null`).
   - JSON rusak → `parseJson` default `null`, sehingga kunci TETAP ada dengan
     nilai `null`.
   - Urutan kunci: kunci integer-like naik lebih dulu, kunci lain sesuai urutan
     baris query (seperti `JSON.stringify` objek JS); urutan itu berlaku
     rekursif untuk objek di dalam nilai (mis. kunci `"2"` sebelum `"claude"`
     di dalam objek alias).
4. Guard LOCAL_ONLY:
   - `x-9r-cli-token` valid (selalu boleh, di mana pun peer) → dilayani.
   - Request lokal murni (peer loopback, tanpa header forwarding, Host/Origin
     loopback) + cookie sesi penuh (atau `requireLogin=false`) → dilayani.
   - Sesi valid tapi request non-lokal (mis. ada `x-forwarded-for`) → 403
     `{"error":"Local only: CLI token required"}` dengan `Vary: Origin`.
   - Tanpa sesi/token → 403 `{"error":"Local only: CLI token required"}`.
5. `PUT /api/cli-tools/antigravity-mitm/alias` (menulis alias lewat
   `setMitmAliasAll` + `writeAliasForTool`,
   `src/app/api/cli-tools/antigravity-mitm/alias/route.js:22-49`) TIDAK
   dicerminkan: non-GET diproxy ke Node.
6. Fallback `None` ke Node (respons utuh Node, bukan 500):
   - BLOB, integer di luar safe JS (`|n| > 9007199254740991`), REAL non-finite
     atau REAL yang format JSON.stringify-nya beda dari serde (mis. `1e-6`) di
     nilai kv.
   - JSON yang mungkin sah di JS tapi tidak dicerminkan serde (overflow
     eksponen, surrogate tunggal, terlalu dalam).
   - `?tool=` getAll dengan kunci warisan `Object.prototype` (`__proto__`,
     `constructor`, `toString`, `valueOf`, `hasOwnProperty`, …) — assignment
     `out[key]` di JS tidak menghasilkan own property untuk `__proto__` /
     mengubah hasil untuk kunci warisan lain; fallback konservatif.
   - DB error / tabel hilang / nilai kv bukan TEXT pada `getAll`
     (`kv_scope_rows_js_order` mengembalikan `None`).
7. Implementasi: `mitm_alias_tool_response` dan `mitm_alias_all_response` di
   `rust/yur-sidecar/src/mitm_mfa_freepool.rs:85` dan `:110`; handler di
   `rust/yur-sidecar/src/main.rs:1600-1626`.

## 2. `GET /api/auth/mfa/status`

Referensi: `src/app/api/auth/mfa/status/route.js:6-17`, `getMfaState`
`src/lib/auth/mfaState.js:31-33` (`MFA_SCOPE = "dashboardMfa"`,
`MFA_STATE_KEY = "state"`), `makeKv` (`kvStore.js:4-57`), `parseJson`
(`jsonCol.js:1-5`).

1. Membaca `kv` scope `dashboardMfa` key `state` lewat
   `getMfaKv().get("state", null)` → `parseJson(value, null)`.
   `kv` tidak ada / NULL / JSON rusak / JSON `null` → `state = null`.
2. Respons 200:
   ```json
   {
     "enabled": !!state?.enabled,
     "backupCodesRemaining": Array.isArray(state?.backupCodeHashes) ? state.backupCodeHashes.length : 0,
     "enabledAt": state?.enabledAt || null
   }
   ```
   - `enabled` memakai truthiness JS: `true`, string non-kosong, angka non-nol,
     objek, array → `true`; `false`, `0`, `""`, `null`, tidak ada → `false`.
   - `backupCodesRemaining`: hanya array; selain array → `0`.
   - `enabledAt`: nilai truthy apa adanya; falsy → `null`.
   - State non-objek (string, angka, boolean, array) → ketiga default
     (`false`, `0`, `null`) karena property access JS `undefined`.
3. Header `Cache-Control: no-store` (route `:10-14`); sidecar memakai
   `Batch2::Allow(v, true)` (`rust/yur-sidecar/src/main.rs:1636`) yang menambah
   `cache-control: no-store`; semua respons Batch2 juga `Vary: Origin`.
4. **Keamanan**: respons hanya membawa tiga field status; `secretEnc` atau
   isi `backupCodeHashes` tidak pernah keluar dari Rust.
5. Fallback `None` ke Node:
   - BLOB, integer di luar safe JS, REAL non-finite / format beda di nilai kv.
   - `enabledAt` (atau nilai lain yang ikut dikembalikan) mengandung angka yang
     tidak aman diformat (`1.0`, `1e-6`, `-0`), JSON tak tercerminkan.
   - DB error / tabel `kv` hilang.
6. Guard: sesi penuh (token valid + `totpVerified` bila MFA aktif), CLI token,
   atau `requireLogin=false` lokal; anon / token tanpa `totpVerified` saat MFA
   aktif → 401 `{"error":"Unauthorized"}`.
7. Implementasi: `mfa_status_response` di
   `rust/yur-sidecar/src/mitm_mfa_freepool.rs:145`; handler di
   `rust/yur-sidecar/src/main.rs:1628-1640`.

## 3. `GET /api/free-pool/quota`

Referensi: `src/app/api/free-pool/quota/route.js:12-18`,
`getFreePoolQuotaView` `open-sse/services/freePool/service.js:339-381`,
`activeConnectionsByProvider` `:120-130`, `rowToEntry`
`src/lib/db/repos/freePoolRepo.js:14-46`, `listFreeQuotaStates` `:142-149`,
`getProviderConnections` `src/lib/db/repos/connectionsRepo.js:114-125`,
`rowToConn` `:46-69`, dan mesin kuota
`open-sse/services/freePool/quota.js:39-112,265-272`.

### Query + join

1. `rows = listFreeCatalogEntries({})` → `SELECT * FROM freeCatalog ORDER BY
   provider ASC, modelId ASC`, lalu tiap baris `rowToEntry`.
2. `quotaRows = listFreeQuotaStates()` → `SELECT * FROM freeQuota ORDER BY
   provider ASC, modelId ASC`; `Map` key `` `${provider}|${modelId}` `` → baris
   terakhir menang bila ada duplikat.
3. `byProvider = activeConnectionsByProvider()` →
   `getProviderConnections({isActive: true})` = `SELECT * FROM
   providerConnections WHERE isActive = ?` (`1`), `rowToConn` lalu sort stabil
   `(a.priority || 999) - (b.priority || 999)`; koneksi pertama per provider.
   Hanya `id` dan `provider` yang memengaruhi output.
4. `nowMs = Date.now()` SEKALI per request; untuk tiap entri katalog bergantian:
   - `connectionId = byProvider.get(e.provider)?.id || null`; `connected =
     !!connectionId`.
   - `state = row ? deserializeState(row) : createQuotaState()`.
   - `limits = { rpm: e.rpmLimit, rpd: e.rpdLimit, tpm: e.tpmLimit, tpd:
     e.tpdLimit }`; `display = { ...state }`; `check = isExhausted(display,
     limits, nowMs)`.

### State + window (`quota.js`)

- 14 field state: `rpmUsed/rpmWindowStart`, `rpdUsed/rpdWindowStart`,
  `tpmUsed/tpmWindowStart`, `tpdUsed/tpdWindowStart`, `learnedRpm/Rpd/Tpm/Tpd`,
  `exhaustedUntil`, `last429At` (`last429At` tidak memengaruhi output
  `getFreePoolQuotaView`, jadi Rust tidak menyimpannya).
- `deserializeState` hanya menyalin field ke state baru bila
  `typeof v === "number" && Number.isFinite(v)`; selain itu default
  (`0` untuk used/windowStart, `null` untuk learned/exhaustedUntil).
- `rollWindows(state, nowMs)`:
  - `MINUTE_MS = 60000`: bila `!rpmWindowStart || nowMs - rpmWindowStart >=
    MINUTE_MS` → reset `rpmWindowStart = nowMs`, `rpmUsed = 0`,
    `tpmWindowStart = nowMs`, `tpmUsed = 0`.
  - `DAY_MS = 86400000`, `dayStart = utcDayStart(nowMs)` (tengah malam UTC): bila
    `!rpdWindowStart || rpdWindowStart < dayStart` → reset `rpdWindowStart =
    dayStart`, `rpdUsed = 0`, `tpdWindowStart = dayStart`, `tpdUsed = 0`.
- `effectiveLimit(learned, catalog)`: `learned` number > 0 menang; lalu
  `catalog` number > 0; selain itu `null` (unknown, TIDAK dianggap 0).
- `isExhausted(state, limits, nowMs)`:
  1. `rollWindows` dulu.
  2. `state.exhaustedUntil` truthy dan `nowMs < exhaustedUntil` →
     `{exhausted: true, reason: "cooldown", resetAtMs: exhaustedUntil}`.
  3. Cek urut `rpm`, `rpd`, `tpm`, `tpd`; kondisi `limit !== null && used >=
     limit`. `resetAtMs`: `rpmWindowStart + MINUTE_MS` (rpm),
     `utcDayStart(nowMs) + DAY_MS` (rpd), `tpmWindowStart + MINUTE_MS` (tpm),
     `utcDayStart(nowMs) + DAY_MS` (tpd).
  4. Selain itu `{exhausted: false, reason: null, resetAtMs: null}`.
- Karena `display = { ...state }` disalin sebelum `isExhausted`, `used` di
  respons adalah state SETELAH roll (window kedaluwarsa → 0), sedangkan
  `learned` adalah state asli (tidak diubah `rollWindows`).

### Bentuk respons

Untuk tiap katalog (urutan `provider`, `modelId`), urutan kunci persis:

`provider`, `modelId`, `displayName`, `status`, `source`,
`routable` (`e.routable === 1 || e.routable === true`, boolean),
`connected`, `connectionId`,
`limits {rpm,rpd,tpm,tpd}` (`?? null`),
`learned {rpm,rpd,tpm,tpd}` (`state.learned* ?? null`),
`used {rpm,rpd,tpm,tpd}` (`display.*Used` setelah roll),
`exhausted`, `exhaustedReason`, `resetAtMs`,
`contextWindow` (`?? null`),
`capabilities` (`parseJson(row.capabilities, ["chat"])` lalu `|| ["chat"]`),
`power` (`?? null`),
`fetchedAt`, `verifiedAt`, `observedModelId`, `observedAt`,
`consecutiveFailures` (`|| 0`), `lastError`, `lastSeenAt`.

Respons akhir 200 `{ rows, total: rows.length }`. Error route JS → 500
`{"error":"Failed to load free-pool quota"}`; di sidecar, DB/parse error
→ fallback Node sehingga handler JS yang menghasilkan 500.

### Fallback `None` ke Node

- Ada BLOB / integer di luar safe JS / REAL non-finite di baris
  `freeCatalog`, `freeQuota`, atau `providerConnections`.
- `capabilities` (katalog) JSON yang tidak tercerminkan atau angka format beda
  → fallback.
- `priority` koneksi aktif bukan angka (`state` selain number/null) → fallback.
- `provider`/`modelId` katalog atau kuota bukan string; `provider` koneksi
  bukan string.
- Angka `used`/`learned`/`resetAtMs`/`consecutiveFailures`/`total` yang format
  JSON.stringify-nya beda dari serde (`1.0`, `1e-6`, `-0`).
- Tabel/kolom hilang atau error SQLite.
- `isActive` koneksi tidak lolos filter ulang `rowToConn` (`=== 1 || === true`)
  → baris diabaikan seperti JS.

### Keamanan

- Read-only murni: tidak ada `INSERT`/`UPDATE`/`DELETE`; DB dibuka read-only.
- Nilai `data` koneksi (yang bisa memuat secret terenkripsi) tidak pernah
  dibaca/di-dekripsi untuk output; hanya `id`/`provider`/`priority`/`isActive`
  yang dipakai.
- Hasil `rows` hanya data katalog/kuota lokal, tanpa memanggil jaringan.
- Non-GET (termasuk mutasi free-pool) dan varian path tetap ke Node.

Implementasi: `quota_response` beserta `QuotaState`/`roll_windows`/
`effective_limit`/`check_exhausted` di
`rust/yur-sidecar/src/mitm_mfa_freepool.rs:179-554`; query DB
`list_free_quota_rows` dan `list_active_provider_connections` di
`rust/yur-db/src/lib.rs:1911-1937` (memakai `list_free_catalog_entries` di
`:1832-1856`); handler di `rust/yur-sidecar/src/main.rs:1642-1673`.

## Golden differential (`rust/yur-sidecar/scripts/golden-api.mjs`)

Blok Batch #52 (setelah blok Batch #51) memakai route.js asli lewat jiti di
child process dengan `DATA_DIR` khusus, lalu membandingkan status, body byte
identik, `Vary`, `Cache-Control`, dan urutan kunci untuk:

- MITM alias: `?tool=` valid (objek dengan kunci integer), tanpa tool (getAll
  urut kunci JS, JSON rusak → null, JSON null, JSON string), tool kosong, tool
  tidak ada, tool NUL dan plus, tool duplikat (pertama menang), tool query
  asing; fallback Node untuk BLOB / `1.0` / JSON rusak-tak-tercerminkan /
  kunci warisan / integer raksasa; guard LOCAL_ONLY (anon 403, sesi lokal 200,
  sesi non-lokal 403, CLI token non-lokal 200, `requireLogin=false` lokal 200
  + origin asing/non-lokal 403); PUT dan method lain + varian path/HEAD/header
  ganda fallback Node; mode publik 404 (`x-yur-public: 1`) sebelum guard dan
  200 tanpa header.
- MFA status: state lengkap (tanpa `secretEnc`), state non-objek, JSON rusak,
  `enabled` falsy/truthy, `backupCodeHashes` bukan array, `enabledAt` falsy,
  tidak ada baris; header `cache-control: no-store`; fallback Node BLOB /
  `1.0`; saat MFA aktif token tanpa `totpVerified` → 401, token `totpVerified`
  → 200; method/path/header varian fallback; mode publik 404.
- Free-pool quota: seed `freeCatalog`, `freeQuota`, `providerConnections`
  (aktif/non-aktif, prioritas beda, duplikat provider); kasus join, roll window
  menit (used reset), roll window hari, exhausted rpm/rpd/tpm/tpd/cooldown,
  learned menang atas catalog, learned 0 jatuh ke catalog, capabilities JSON
  rusak / null / integer-like, routable 0/1, tanpa quota (default state),
  koneksi tidak ada (`connected:false`, `connectionId:null`), katalog kosong;
  fallback Node BLOB displayName, unsafe integer, REAL `1.0`, prioritas
  string, capabilities format beda; method/path/header varian fallback; mode
  publik 404. `EXPECTED_GOLDEN_TOTAL` dinaikkan sesuai jumlah check baru.

## Bench (`rust/yur-sidecar/scripts/bench-batch52.mjs`)

Fixture `bench-batch52-fixture.mjs` membuat dataDir dengan DB hasil migrasi
Node lalu mengisi kv `mitmAlias`, `dashboardMfa/state`, `freeCatalog`,
`freeQuota`, dan `providerConnections`. Bench mengukur 3 route (+ varian
query MITM, mfa, quota) dengan c=1 dan c=8 melalui HTTP penuh: Node
(`custom-server.js`) vs sidecar Rust (`YUR_API_RUST=1`), body parity sha256
diverifikasi sebelum pengukuran, skenario interleaved per round, hasil JSON
disimpan di `rust/yur-sidecar/scripts/bench-batch52-results-*.json`.
