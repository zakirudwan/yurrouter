# Batch #60: GET `/api/combos/health` Rust sidecar

Status: opt-in `YUR_API_RUST`, default off. Read-only GET only; mutasi dan
semua jalur yang tidak bisa dicerminkan persis tetap Node lewat fallback utuh.
Batch ini menambah satu route API read-only ke sidecar Rust.

## Konteks + pilihan batch

`GET /api/combos/health` hanya membaca SQLite lokal (agregat health 24 jam,
usage hari ini, combo, key aktif, katalog gratis/masking untuk pool
`quotaShared-*`), tidak membutuhkan jaringan, tidak menulis file/direktori,
dan tidak memutasi database. Route mengembalikan ringkasan kesehatan semua
combo LLM beserta anggota hasil ekspansi combo. Dipilih dari
`docs/rust-parity-ledger.md` sebagai route GET read-only berikutnya yang belum
di-port ke sidecar Rust.

### `GET /api/combos/health`

Mencerminkan:

- `src/app/api/combos/health/route.js` (`GET`, `dynamic = "force-dynamic"`,
  tanpa cek auth di route — dijaga middleware `dashboardGuard`).
- `src/lib/yur/healthCollector.js` (`getHealthMatrix({range:"24h"})`,
  `aggregateRollupRows`, `classifyModelHealth`, `sinceBucketHourOf`).
- `src/sse/services/model.js` (`getComboExpansion`) dan
  `src/sse/services/comboSteps.js` (`comboSteps`, `normalizeStep`,
  `expandComboSteps`, `expandComboByName`, `canonicalProviderId`,
  `COMBO_MAX_DEPTH = 3`, `COMBO_MAX_MEMBERS = 50`,
  `COMBO_EXPAND_TIMEOUT_MS = 5000`).
- `src/lib/yur/quotaPool.js` (`resolveQuotaSharedMembers`).
- `src/lib/yur/scanGuard.js` (`isQuarantinedValue`, `isMaskingBlockedRow`,
  `maskingRowFor`, `filterMaskedModelStrings`) + `open-sse/services/model.js`
  (`parseModel`, `MEDIA_ONLY_ALIASES`).
- `src/lib/db/repos/combosRepo.js` (`rowToCombo`, `getCombos` urut
  `createdAt ASC`), `apiKeysRepo.js` (`rowToKey` hanya `isActive`),
  `freePoolRepo.js` (`rowToEntry`), `usageRepo.js`
  (`getUsageStats("today")` total empat field).

Respons berurutan kunci persis route JS:

`{today:{requests,tokens,cost}, activeKeys, totalCombos, troubledCount,
combos:[{name,status,members:[{model,status,requests,successes,successRate}],
requests24h,successes24h,successRate,worstMember}]}`.

### Kode Rust

- `rust/yur-db/src/lib.rs`:
  - `list_combos_checked` (baris 702): `SELECT id, name, kind, models,
    createdAt, updatedAt FROM combos ORDER BY createdAt ASC`.
  - `list_api_key_rows` (baris 976): kolom `apiKeys` tanpa `keyHash`;
    kolom `key` tetap di-SELECT (`hash:<sha256>` atau plaintext legacy),
    tetapi tidak pernah dikembalikan route.
  - `usage_stats_live_rows` (baris 1473): `usageHistory` dengan
    `timestamp >= ?1`, limit 1.000.000 baris.
  - `health_rollup_rows` (baris 1593): baris `yurHealthRollup` sejak
    `bucketHour >= since`.
  - `list_free_catalog_entries` (baris 2163) dan `list_masking_status_rows`
    (baris 2286): hanya di-query bila ada combo LLM bernama `quotaShared-*`
    tanpa slash.
- `rust/yur-sidecar/src/health.rs`: `ModelHealthSummary` (baris 402) dan
  `model_health_summaries` (baris 415) — agregasi per `provider/model`
  memakai `aggregate` + `classify_model_health` yang sama dengan
  `getHealthMatrix`.
- `rust/yur-sidecar/src/usage_stats.rs`: `TodayTotals` (baris 508) dan
  `today_totals` (baris 518) — mencerminkan loop live `getUsageStats("today")`:
  `requests` = jumlah baris, `tokens = prompt + completion` (dengan fallback
  `prompt_tokens`/`input_tokens` dan `completion_tokens`/`output_tokens` dari
  kolom JSON `tokens`), `cost = SUM(cost || 0)`. Kunci warisan `Object.prototype`
  pada provider / model-key / connectionId ditolak (fallback Node) seperti
  fallback `stats_response`.
- `rust/yur-sidecar/src/batch60.rs` (1.016 baris):
  - konstanta `COMBO_MAX_DEPTH = 3`, `COMBO_MAX_MEMBERS = 50`,
    `COMBO_EXPAND_TIMEOUT_MS = 5000` (baris 39–41) dan tabel
    `MEDIA_ONLY_ALIASES` (baris 45).
  - `ValueRows` (baris 56) membedakan error query (JS `.catch` → kosong/tanpa
    masking) dari bentuk tak tercerminkan (`Fallback` → fallback Node).
  - `combo_status` (baris 74): `idle` bila semua anggota idle; `down` bila
    semua anggota ber-data `error`; `degraded` bila ada `error`/`degraded`;
    selain itu `healthy`.
  - `parse_models_col` (baris 123): `parseJson(row.models, [])`.
  - `normalize_step` (baris 157): string dipotong trim, `{type:"model",
    model}` dipotong trim, array/objek tak dikenal dilewati, `combo-ref` dan
    `wildcard` dikenali.
  - `walk_steps` (baris 214): dedupe case-insensitive, `combo-ref` lookup
    case-insensitive, cek siklus `path.contains(&tkey)`, batas kedalaman
    `depth + 1 > 3`, target combo virtual (`kind` truthy selain `"llm"`)
    dilewati. **Langkah `wildcard` mengembalikan `None` → fallback Node**
    karena butuh universe live.
  - `masking_lookup` (baris 303): `maskingMap.get(modelStr)` lalu
    `parseModel` (alias `MEDIA_ONLY_ALIASES` / `canonical_provider_id`) →
    `maskingMap.get("provider/model")`; kunci warisan provider → fallback.
  - `resolve_quota_shared_members` (baris 346): filter katalog `provider`
    TEXT sama, `status === "active"`, `routable === 1 || true`, filter
    `modelId` bila slug `provider/model`; lalu buang anggota yang
    `is_masking_blocked` (`verdict === "palsu"` atau `quarantined` `1`/`"1"`/
    `true`); duplikat kunci masking → fallback Node.
  - `combo_expansion` (baris 426): `quotaShared-*` tanpa slash → pool
    kuota; nama ber-slash → kosong; selain itu lookup combo persis
    case-sensitive (urutan `createdAt ASC`) lalu ekspansi.
  - `combos_health_response` (baris 461): health map 24h (tabrakan kunci
    `${provider}/${model}` → fallback), pemetaan anggota ke health
    (kanonik lalu raw, nama tidak dikenal → `idle`/0/0/`null`), agregat
    `requests24h`/`successes24h`/`successRate`, `worstMember` (error dulu,
    lalu degraded, string kosong → null), `activeKeys` (`isActive` 1 atau
    true pada `rowToKey`), `today`, `totalCombos` hanya combo LLM, dan
    `troubledCount` = jumlah combo `degraded`/`down`.

### Wiring (`rust/yur-sidecar/src/main.rs`)

- `mod batch60;` (baris 25); route `.route("/api/combos/health",
  any(api_route))` (baris 239–240) sebelum `/api/combos/{id}`.
- Path terdaftar di `API_BATCH2_PATHS` (baris 1273) dan daftar header-guard
  `api_route` (baris 6619).
- Cabang dispatch `api_batch2` (baris 2257–2337): hitung
  `since_bucket_hour(86_400_000, now_ms)`, baca `health_rollup_rows`,
  `list_combos_checked`, `list_api_key_rows`, `stats_plan("today", ...,
  now_ms)` + `usage_stats_live_rows`; katalog/masking hanya dibaca bila
  `needs_quota_shared` (combo LLM bernama `quotaShared-` tanpa slash).
  `Some` → `Batch2::Allow(v, false)`, selain itu `Batch2::Fallback`.
- Test `is_proxy_path` (baris 7165–7175): `/api/combos/health` dan traversal
  `/api/combos/health/%2e%2e/settings` tercakup; `/api/combos/health/extra`,
  `/api/combos-health`, dan `/api/combos/health\..\settings` bukan proxy path.

### Semantik error / fallback

- Health rollup query error/parse gagal → fallback (route JS mengembalikan
  `500` bila `getHealthMatrix` melempar; respons Node diproksikan persis).
- `usageHistory` hilang/error → `today` nol (`getUsageStats("today").catch(() =>
  null)`); bentuk tak tercerminkan (`Ok(None)`) atau timestamp invalid → fallback.
- `combos`/`apiKeys` hilang/error → daftar kosong (`.catch` JS); bentuk tak
  tercerminkan → fallback.
- `freeCatalog`/`yurMaskingStatus` hilang/error → tanpa katalog / tanpa masking
  (`.catch` JS); bentuk tak tercerminkan atau duplikat kunci masking →
  fallback.
- Nilai DB yang tidak bisa dicerminkan persis (BLOB, TEXT non-UTF8, integer di
  luar safe JS, REAL non-finite) → `rows_as_json_checked` mengembalikan `None`
  → fallback Node utuh.
- Non-GET/HEAD, varian path kapital/trailing slash/subpath/persen-encode,
  header sensitif ganda (`cookie`, `x-yur-public`, `x-9r-cli-token`, `host`,
  `origin`) atau non-UTF8 → fallback Node.

## Yang TIDAK di-port

- `wildcard` step pada ekspansi combo (butuh resolusi universe live).
- Tabrakan kunci `${provider}/${model}` pada health map (urutan pemenang di
  JS bergantung sort skor).

## Auth + security

- Guard middleware sidecar berlaku sebelum handler: `dashboardGuard`
  deny-by-default untuk `/api/*`. Tanpa kredensial → `401`
  `{"error":"Unauthorized"}` + `Vary: Origin`; CLI token `x-9r-cli-token`
  valid atau cookie sesi `auth_token` MFA-aware (cookie plain ditolak saat MFA
  aktif) → lanjut; `requireLogin=false` hanya mengizinkan request lokal murni;
  mode publik `YUR_PUBLIC_MODE=1` + `x-yur-public: 1` → `404`
  `{"error":"Not found"}` sebelum auth. Route ini tidak punya cek auth tambahan
  di level route (seperti JS).
- **Auth / token storage**: route tidak menulis, tidak me-refresh, dan tidak
  mengembalikan token. Verifikasi memakai mekanisme guard existing
  (`jwt-secret`, `auth/cli-secret` di `DATA_DIR`). `list_api_key_rows` tidak
  me-SELECT `keyHash`; route juga tidak mengembalikan `key`, `keyPrefix`, nama
  key, atau field apiKeys lain.
- **Credential/token leaks**: respons hanya memuat nama model, angka
  health/usage, jumlah key aktif, nama/status combo, dan `worstMember`.
  `lastError` rollup tidak pernah keluar. Golden memindai eksplisit nilai
  secret fixture (`sk-combo-secret-60`, `hash:aaa`, `hash:bbb`, `hash:ccc`) di
  respons Rust dan referensi JS, ditutup check `batch60 tidak ada rahasia
  bocor`.
- **Header manipulation**: respons Rust memasang `Vary: Origin`; header
  sensitif ganda atau non-UTF8 → fallback Node utuh. `X-Forwarded-For` tidak
  dipercaya di handler (warisan `custom-server.js` / guard sidecar).
- **SSRF**: handler tidak melakukan request keluar sama sekali; hanya membaca
  SQLite lokal. Tidak ada URL/baseUrl yang di-fetch.
- **Read-only**: SQLite dibuka read-only, query hanya `SELECT`; tidak ada
  `mkdir`, tulis file, atau mutasi DB oleh handler. (SQLite WAL dapat membuat
  file side-car `-shm`/`-wal` bila belum ada di direktori writable; isi DB
  tidak berubah.)

## Golden diferensial

- File: `rust/yur-sidecar/scripts/golden-api.mjs`, blok Batch #60 (`@@B60@@`),
  total terkunci `EXPECTED_GOLDEN_TOTAL = 4703` (naik 68 dari 4635).
- Hasil: **4703/4703 pass** (0 fail), exit 0, baik binary debug maupun release.
- Referensi JS: child process `jiti` mengimpor
  `src/app/api/combos/health/route.js` asli dengan `DATA_DIR` khusus dan
  environment dibersihkan (`INITIAL_PASSWORD`, `DATA_DIR`, `JWT_SECRET`,
  `YUR_MASTER_SECRET`, `YUR_PUBLIC_MODE`, `YUR_FEATURE_*`,
  `NEXT_PUBLIC_YUR_FEATURE_*` dihapus).
- Fixture `data60`: providerConnections berisi secret `sk-combo-secret-60`;
  apiKeys aktif/nonaktif/aneh (`isActive` 1/true/0/2); combo LLM, virtual,
  combo-ref case-insensitive, siklus, `quotaShared-groq`/`gemini/other`/
  `unknown`/`ag`; health rollup 24h (traffic/probe/chaos, lama vs baru,
  `lastError` berisi secret); usageHistory hari ini vs kemarin (termasuk
  `tokens` JSON `prompt_tokens`/`completion_tokens` dan `input_tokens`/
  `output_tokens`); freeCatalog aktif/inaktif/non-routable + alias `ag`;
  yurMaskingStatus asli/palsu/quarantined/curiga.
- Cakupan: guard auth anon/CLI salah/cookie expired/garbage/wrongSv/MFA
  pending (401), CLI valid, cookie plain MFA off/on, TOTP, `requireLogin=false`
  lokal anon/plain + remote anon 401; ringkasan utama
  `{today:{requests:3,tokens:170,cost:0.875}, activeKeys:1, totalCombos:10,
  troubledCount:4}`; urutan combo, status combo, masking pool
  quotaShared, canonical provider `ag`, dedupe case-insensitive, trim step
  model; fallback untuk wildcard, BLOB `models`/`lastError`/`verdict`/
  `displayName`/`tokens`/`isActive`, REAL non-finite, timestamp invalid,
  provider warisan, duplikat kunci masking; pemulihan setelah fallback; tabel
  usageHistory/combos/apiKeys/freeCatalog/yurMaskingStatus hilang →
  semantik `.catch` JS; yurHealthRollup hilang → fallback (dan referensi JS
  500); semua method non-GET + HEAD tanpa body; `x-yur-public` ganda, `cookie`
  ganda, header non-UTF8 fallback; varian path kapital/trailing slash/subpath/
  persen-encode fallback; traversal 404 tanpa proxy; pemindaian secret; flag off
  fallback; mode publik 404, `x-yur-public` ganda fallback, dan mode publik
  tanpa header normal byte-identik dengan referensi.

## Bench Node vs Rust real

Script:
- `rust/yur-sidecar/scripts/bench-batch60-fixture.mjs`
- `rust/yur-sidecar/scripts/bench-batch60.mjs`
- Hasil mentah: `rust/yur-sidecar/scripts/bench-batch60-results-20261227.json`.

Pengukuran: 5 round interleaved (urutan Node/Rust berganti tiap round),
warmup 50 per skenario, N=1000 untuk c=1 dan N=1500 untuk c=8, HTTP hop penuh
(klien → Next production server `custom-server.js` atau `yur-sidecar` →
SQLite), fixture SQLite sama. PID nyata (final): Node `2856706` port `20510`,
Rust `2856708` port `20511`.

Fixture (`bench-batch60-fixture.mjs /home/boxd/bench60/data`): 8 apiKeys (6
aktif), 25 combo (12 combo umum + combo-ref/nested/cycle + 2 virtual + 5
`quotaShared-*` + kosong/bare), 53 baris `freeCatalog`, 8 baris
`yurMaskingStatus`, 86 baris `yurHealthRollup`, 41 baris `usageHistory`.
Node boot menambahkan combo `auto/image` dan `auto/tts`; keduanya dibaca sama
oleh Node dan Rust sehingga respons tetap identik byte-per-byte (15.490 B).

Perintah utama:

```bash
# migrasi DB sekali
DATA_DIR=/home/boxd/bench60/data HOSTNAME=127.0.0.1 PORT=20510 \
  FREEPOOL_SYNC=off MODEL_CATALOG_SYNC=off \
  node .next/standalone/custom-server.js --port 20510

node rust/yur-sidecar/scripts/bench-batch60-fixture.mjs /home/boxd/bench60/data

# Node target
DATA_DIR=/home/boxd/bench60/data HOSTNAME=127.0.0.1 PORT=20510 \
  FREEPOOL_SYNC=off MODEL_CATALOG_SYNC=off \
  node .next/standalone/custom-server.js --port 20510

# Rust target
YUR_SIDECAR=1 YUR_SIDECAR_PORT=20511 \
  YUR_NODE_UPSTREAM=http://127.0.0.1:20510 YUR_API_RUST=1 \
  DATA_DIR=/home/boxd/bench60/data YUR_VERSION=1.13.4 \
  rust/yur-sidecar/target/release/yur-sidecar

node rust/yur-sidecar/scripts/bench-batch60.mjs \
  --node-port 20510 --node-pid 2856706 \
  --sidecar-port 20511 --sidecar-pid 2856708 \
  --token-file /home/boxd/bench60/data/bench60-cookie.txt \
  --rounds 5 \
  --out rust/yur-sidecar/scripts/bench-batch60-results-20261227.json
```

Parity respons diverifikasi sebelum timing dan setiap sampel/warmup dicek
bukan fallback Node (header `vary` persis `Origin`, tanpa header keamanan
Next); semua run byte-identik tanpa normalisasi:

- `combos-health` (`/api/combos/health`, 15490 B):
  sha256 `f286e0f4816c7e114a24a7cbff11e389ac55a5ce8d2c04593d08272fc0a1167f`.

Median 5 run (rps, p50/p95/p99 ms, CPU/req ms, RSS MB):

| Skenario | c | Target | rps | p50 | p95 | p99 | CPU/req | RSS |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| combos-health | 1 | Node | 269.3 | 3.50 | 5.14 | 7.14 | 4.430 | 574.1 |
| combos-health | 1 | Rust | 615.8 | 1.41 | 2.84 | 3.21 | 1.490 | 34.1 |
| combos-health | 8 | Node | 298.6 | 26.39 | 30.18 | 39.45 | 3.647 | 577.0 |
| combos-health | 8 | Rust | 2303.8 | 2.99 | 6.42 | 8.47 | 1.253 | 38.0 |

Ringkasan rasio (Rust/Node dari median di tabel):

- `c=1`: rps **2.29x**; p50 0.40x; p95 0.55x; p99 0.45x; CPU/req 0.34x;
  RSS Node/Rust **16.85x**.
- `c=8`: rps **7.72x**; p50 0.11x; p95 0.21x; p99 0.21x; CPU/req 0.34x;
  RSS Node/Rust **15.17x**.
- Rentang per-round: Rust c=1 rps 500.6–662.4 vs Node 183.1–275.7; Rust c=8
  2197.0–2450.5 vs Node 258.8–307.9.
- `finalStats` (`--node-pid 2856706`, `--sidecar-pid 2856708`): Node ticks
  5602 / RSS 631280 KB / HWM 638816 KB; Rust ticks 1765 / RSS 41948 KB / HWM
  41948 KB.

## Reviewer gate independen

Subagent reviewer independen read-only (sesi
`ses_d47fa996fffeYkYXjRVaBZUBpN`) memberi verdict **PASS**: 0 temuan
P0/P1/P2, 0 blocker keamanan, 1 P3 dokumentasi. Temuan P3 diperbaiki dan
diverifikasi ulang (golden 4703/4703 tetap hijau).

| # | Severity | Temuan | Perbaikan |
|---|---|---|---|
| P3-1 | P3 | Klaim doc "hash secret tidak pernah dibaca / masuk memori" menyesatkan: `list_api_key_rows` tidak me-SELECT `keyHash`, tetapi kolom `key` (`hash:<sha256>` atau plaintext legacy) tetap di-SELECT. | `docs/rust-batch60-combos-health.md` diperbaiki: menyatakan `keyHash` tidak di-SELECT, kolom `key` tetap di-SELECT namun tidak pernah dikembalikan route; catatan keamanan pada bagian Auth + security sudah akurat. |

## Bukti verifikasi

- `cargo fmt --check` untuk `yur-sidecar`: exit 0.
- `cargo clippy --offline --locked --all-targets --manifest-path
  rust/yur-sidecar/Cargo.toml -- -D warnings`: exit 0.
- `cargo clippy --offline --locked --all-targets --manifest-path
  rust/yur-db/Cargo.toml -- -D warnings`: exit 0.
- `cargo test --offline --locked --manifest-path
  rust/yur-sidecar/Cargo.toml`: 322 passed, 0 failed.
- `cargo test --offline --locked --manifest-path rust/yur-db/Cargo.toml`:
  48 + 5 passed, 0 failed.
- `node rust/yur-sidecar/scripts/golden-api.mjs
  rust/yur-sidecar/target/debug/yur-sidecar`: `golden-api: 4703/4703 pass`,
  exit 0.
- `node rust/yur-sidecar/scripts/golden-api.mjs
  rust/yur-sidecar/target/release/yur-sidecar`: `golden-api: 4703/4703 pass`,
  exit 0.
- `npx eslint` untuk `golden-api.mjs`, `bench-batch60.mjs`,
  `bench-batch60-fixture.mjs`: exit 0.
- Stress final binary release: 8 worker × 80 iterasi × 10 GET = 6400 GET,
  `stress ok=6400 bad=0 uniqueSha256=1`, exit 0, semua ditangani Rust
  (`vary: Origin`, tanpa header keamanan Next).
- `git diff --check`: exit 0.
