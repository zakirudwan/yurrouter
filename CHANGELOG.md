# Unreleased
- Fix Rust sidecar: `has_overflow_exponent` hanya memindai literal angka di luar string JSON, sehingga teks di dalam string (ciphertext base64, API key, URL) yang kebetulan memuat pola seperti `1e309` tidak lagi memicu fallback Node acak — akar kegagalan golden `GET /api/providers` (`Cannot read properties of undefined (reading 'find')`). Regression test di `models_read` dan `pricing`.
- Rust sidecar Batch #60 (GET `/api/combos/health`, flag opt-in `YUR_API_RUST`): `GET /api/combos/health` mencerminkan `src/app/api/combos/health/route.js` GET + `src/lib/yur/healthCollector.js` (`getHealthMatrix({range:"24h"})`, `aggregateRollupRows`, `classifyModelHealth`, `sinceBucketHourOf`) + `src/sse/services/model.js` (`getComboExpansion`) + `src/sse/services/comboSteps.js` (`normalizeStep`, `expandComboSteps`, `expandComboByName`, `canonicalProviderId`, batas kedalaman 3, 50 anggota, timeout 5000 ms) + `src/lib/yur/quotaPool.js` (`resolveQuotaSharedMembers`) + `src/lib/yur/scanGuard.js` (`isQuarantinedValue`, `isMaskingBlockedRow`, `maskingRowFor`, `filterMaskedModelStrings`) + `open-sse/services/model.js` (`parseModel`, `MEDIA_ONLY_ALIASES`) + `combosRepo.js`/`apiKeysRepo.js`/`freePoolRepo.js`/`usageRepo.js`. Respons `{today:{requests,tokens,cost}, activeKeys, totalCombos, troubledCount, combos:[{name,status,members:[{model,status,requests,successes,successRate}],requests24h,successes24h,successRate,worstMember}]}`. Combo LLM mencakup combo-ref case-insensitive (siklus dilewati, target virtual dilewati), alias provider dikanonikkan (`ag` → `antigravity`), dedupe case-insensitive, pool `quotaShared-*` (prefix lowercase tanpa slash; katalog aktif+routable, masking palsu/quarantined dibuang), dan `worstMember` error lalu degraded. Fallback Node utuh untuk non-GET/HEAD, varian path kapital/trailing slash/subpath/persen-encode, header sensitif ganda/non-UTF8, langkah `wildcard`, tabrakan kunci health, BLOB/non-UTF8/unsafe integer/REAL non-finite, duplikat kunci masking, dan tabel health hilang/error (route JS 500). `.catch` JS dipertahankan: usageHistory/combos/apiKeys/freeCatalog/yurMaskingStatus hilang/error → nol/kosong. Guard middleware deny-by-default `/api/*`: anon 401 `{"error":"Unauthorized"}` + `Vary: Origin`, CLI token/sesi MFA-aware, `requireLogin=false` lokal murni, mode publik `YUR_PUBLIC_MODE=1` + `x-yur-public: 1` → 404 `{"error":"Not found"}`. `list_api_key_rows` tidak membaca `keyHash`; golden memindai secret fixture (`sk-combo-secret-60`, `hash:aaa`/`bbb`/`ccc`) di respons Rust dan referensi JS. Golden API naik ke 4703/4703 (debug + release); bench 27 Des (5 run interleaved, warmup 50, N=1000 c=1 / N=1500 c=8, HTTP hop penuh, respons 15.490 B byte-identik sha256 `f286e0f4816c7e114a24a7cbff11e389ac55a5ce8d2c04593d08272fc0a1167f`, PID Node 2856706 port 20510 / Rust 2856708 port 20511): combos-health c=1 2,29x rps, c=8 7,72x rps; p95 0,55x / 0,21x; p99 0,45x / 0,21x; CPU/req 0,34x / 0,34x; RSS median 34,1–38,0 MB vs 574,1–577,0 MB. Spec: `docs/rust-batch60-combos-health.md`.
- Rust sidecar Batch #59 (GET `/api/yur/free-rankings`, flag opt-in `YUR_API_RUST`): `GET /api/yur/free-rankings` mencerminkan `src/app/api/yur/free-rankings/route.js` GET + `src/lib/yur/freeRankings.js` (`normalizeFreeRankingKey`, `normalizePoolKey`, `round`, `getFreeRankings`, `buildFreeRankings`) + `src/lib/yur/freeScore.js` (`WEIGHTS` s 0.35/l 0.2/a 0.2/q 0.15/c 0.1, `PRIOR` 0.5, `CONFIDENCE_K` 10, `MIN_SAMPLES` 20, `INSUFFICIENT_LABEL` `data belum cukup`, `WILSON_Z` 1.96, `LATENCY_REF_MS` 500, `LATENCY_MAX_MS` 20000, 6 bucket latensi, `mapAuthenticityVerdict`, `estimateP95FromBuckets`, `aggregateDecayedRollupRows`, `scoreFreeModel`) + fallback JS `src/lib/yur/native.js` + `quotaSummary` (`src/lib/yur/strategies.js`) + `getPoolReservedMap` (`src/lib/yur/quotaPool.js`) + `deactivatedProviderIds`/`listFreeNoAuthLlmProviders` (`src/lib/yur/freeNoAuth.js`) + `ALIAS_TO_ID`/`canonicalProviderId` + `isFreeProvider`. Query `range` (`1h|24h|7d|30d`, default `24h`, nilai pertama; kunci warisan `Object.prototype` fallback). Enam query read-only: `yurHealthRollup` (`bucketHour >= since`, `ORDER BY bucketHour ASC`), `freeCatalog`, `yurMaskingStatus` (`ORDER BY lastScanAt DESC`), `freeQuota` (`ORDER BY provider, modelId`), `yurQuotaReservations` aktif (`expiresAt > now`, `SUM(tokens)` per `poolKey`), `providerConnections` (hanya untuk deaktivasi provider no-auth). Universe: katalog active + model ber-rollup `source != 'chaos'` pada provider free kanonik + model statis provider free no-auth LLM (92 model; provider dengan ≥1 koneksi dan semuanya nonaktif tersingkir). Peluruhan `0.5^(umur/12 jam)` (umur ≤0 → bobot 1), baris `chaos` dilewati; S = Wilson LB traffic, L = `clamp01(1 - ln(p95/500)/ln(20000/500))`, A = Wilson LB probe, Q = `asli 1`/`lolos-ringan 0.75`/`curiga 0.5`/`palsu` gerbang keluar/default 0.5; komponen null dibuang lalu bobot dinormalisasi; `confidence = n/(n+10)`; `score = 100*(confidence*raw + (1-confidence)*0.5)`; `ranked = !gated && raw != null && n >= 20`; item `palsu` masuk `excluded` sebagai `{...item, gateReason: "palsu"}`; urutan ranked `(score desc, key localeCompare)` lalu non-ranked `(n desc, score desc, key localeCompare)`. Respons `{checkedAt, range, summary{total, rankedCount, insufficientCount, excludedCount}, rankings, excluded}` urutan kunci JS. Non-GET/HEAD, varian path kapital/trailing slash/subpath/persen-encode, header sensitif ganda/non-UTF8, BLOB, teks non-UTF8, integer di luar safe JS, REAL non-finite, angka non-numerik di kolom numerik yang dibaca, kunci non-ASCII/non-printable (sort ICU), kunci warisan, DB hilang/error → fallback Node utuh; traversal `%2e%2e`/`%5c` ditolak 404 tanpa proxy; mode publik 404 `{"error":"Not found"}`. Guard middleware deny-by-default `/api/*`: anon 401 `{"error":"Unauthorized"}` + `Vary: Origin`, CLI token/sesi MFA-aware, `requireLogin=false` lokal murni, mode publik 404. Locale runtime non-en-US/C/POSIX/tidak diset (mis. `tr_TR`, `lt_LT`, `az_AZ`, `da_DK`, `th_TH`, `fr_FR`, variant `@euro`, non-UTF8) → fallback Node utuh karena `localeCompare` ICU bergantung locale; `models` di `provider_catalog.json` hanya disematkan untuk provider free no-auth. Golden API naik ke 4635/4635; setiap respons dipindai eksplisit terhadap 2 nilai secret fixture. Bench 27 Des (5 run interleaved, N=1000 c=1 / N=1500 c=8, warmup 50, HTTP hop penuh, respons byte-identik raw sha256 diverifikasi ulang tiap run, target Rust dipastikan bukan fallback Node, PID Node 2671434 port 20500 / Rust 2671433 port 20501): rankings-default c=1 0,81x / c=8 3,54x rps; rankings-1h 0,89x / 3,68x; rankings-7d 0,87x / 3,63x; rankings-30d 0,83x / 3,68x; p95 ratio c=8 0,42–0,44x, p99 c=8 0,35–0,41x, CPU/req c=1 0,99–1,10x; c=8 1,23–1,29x lebih hemat; RSS median 72,6–75,6 MB vs 584,6–585,2 MB (rasio median 7,73–8,05x). Spec: `docs/rust-batch59-free-rankings.md`.
- Rust sidecar Batch #58 (GET `/api/providers/client`, flag opt-in `YUR_API_RUST`): `GET /api/providers/client` mencerminkan `src/app/api/providers/client/route.js` GET + `src/lib/db/repos/connectionsRepo.js` (`rowToConn`, `getProviderConnections` sort stabil `(a.priority || 999) - (b.priority || 999)`) + `src/lib/oauth/providers/index.js` (`backfillCodexEmails`) + `src/lib/yur/connCrypto.js` (dekripsi lewat `api::row_to_conn`) + `src/shared/constants/providers.js` (`USAGE_SUPPORTED_PROVIDERS` 34 id, `USAGE_APIKEY_PROVIDERS` 22 id dari codegen `features.usage`/`features.usageApikey`) + `open-sse/services/minimaxCodeLease.js` (`isLeaseConnection` `authType === "mcode-lease"`). Koneksi `codex`/`oauth` ber-`idToken` yang email atau `providerSpecificData.chatgptAccountId`-nya kosong memicu `backfillCodexEmails` (mutasi DB) → fallback Node utuh. Filter usage-eligible, `providerOptions` unik terurut, query `provider`/`accountStatus`/`sort` default `all`/`all`/`priority`, `page` default 1, `pageSize` default 20 maks 500 (`parsePositiveInt` `parseInt` basis 10 JS); filter provider lalu accountStatus (`isActive ?? true`); sort `provider` urut `USAGE_SUPPORTED_PROVIDERS` lalu `localeCompare`, default `priority ?? MAX_SAFE_INTEGER` lalu `provider.localeCompare`; pagination `totalPages = max(1, ceil(total/pageSize))`, `currentPage = min(page, totalPages)`; `sanitize` hanya `SAFE_FIELDS` 19 field urut persis, `name` panjang UTF-16 >16 ber-run `[a-zA-Z0-9_-]{32,}` di-mask 8 unit UTF-16 + `***` (potong surrogate → fallback), `providerSpecificData` truthy hanya 22 `SAFE_PSD_FIELDS` urut persis (objek kosong tetap ada), `encryptionState`/`encryptionError` tidak pernah keluar; respons berurutan kunci JS `{connections, providerOptions, pagination{page,pageSize,total,totalPages}, totals{eligibleConnections, providerFilteredConnections}}`. Guard middleware: anon 401 `{"error":"Unauthorized"}` + `Vary: Origin`, CLI token/sesi MFA-aware, `requireLogin=false` lokal murni (termasuk anon saat MFA aktif, sama JS), mode publik 404. Non-GET/HEAD, varian path kapital/trailing slash/subpath/persen-encode, header sensitif ganda/non-UTF8, BLOB, teks non-UTF8, JSON JS-valid/serde-invalid, angka di luar safe JS, REAL format beda JS, decrypt fallback → fallback Node utuh; traversal `%2e%2e`/`%5c` ditolak 404 tanpa proxy. Golden API naik ke 4558/4558; setiap respons dipindai eksplisit terhadap 9 nilai secret fixture. Data TEXT non-UTF8 di-fallback tanpa panic (`yur-db::list_provider_connections` memakai `ValueRef` + validasi UTF-8). Bench 27 Des (5 run interleaved, N=1000/1500, warmup 50, HTTP hop penuh, respons byte-identik raw sha256 diverifikasi ulang tiap run, target Rust dipastikan bukan fallback Node): client-default c=1 1,58x / c=8 7,22x rps, client-provider c=1 1,82x / c=8 7,11x, client-sort-all c=1 1,42x / c=8 6,49x, client-inactive c=1 1,67x / c=8 7,70x; p95 ratio 1,19–5,14x, CPU/req 1,75–2,90x, RSS median 29,4–30,4 MB vs 558,7–559,2 MB. Spec: `docs/rust-batch58-providers-client.md`.
- Rust sidecar Batch #57 (GET `/api/yur/savings`, GET `/api/combos/[id]`, flag opt-in `YUR_API_RUST`): `GET /api/yur/savings` mencerminkan `src/app/api/yur/savings/route.js` GET + `src/lib/yur/savings.js` (`periodRange`, `getSavingsSettings`, `getMostExpensivePricing`, `getModelPricing`, `priceTokensMicroUsd`, `computeSavings`) + jalur kurs manual/cache segar `src/lib/yur/fxRate.js` (`FX_TTL_MS` 6 jam, `rate > 0`, live/stale/tak diketahui fallback Node) + `src/lib/db/repos/pricingRepo.js`/`open-sse/providers/pricing.js` — `period` default `30d` (`7d`=7 hari, `30d`/lainnya=30 hari, `all`=rentang 30 hari label `"Semua"`), kunci warisan `Object.prototype` -> 500 `{"error":"Invalid time value"}`; settings kv `yur`: `savingsDefaultModel` (string truthy) dan `compareBudgetMicroUsd` (number > 0, default `500000`); ledger `yurCostLedger` filter `timestamp >= startIso AND timestamp <= endIso AND includeInSavings = 1 ORDER BY id ASC`, baris `costMicroUsd NULL` dihitung unknown, respons urut kunci JS lengkap (`period` … `estimated`, lalu `settings`; `fxDate` hilang bila undefined); `POST`/non-GET tetap Node. `GET /api/combos/[id]` mencerminkan `src/app/api/combos/[id]/route.js` GET + `src/lib/db/repos/combosRepo.js` (`rowToCombo`, `parseJson` fallback `[]`) -> `{id,name,kind,models,createdAt,updatedAt}`, 404 `{"error":"Combo not found"}`; `PUT`/`DELETE`, subroute statis (`presets`/`preview`/`health`), id kontrol/traversal/surrogate/BLOB fallback Node. Golden diferensial `4445/4445` pass. Spesifikasi lengkap `docs/rust-batch57-savings-combo-get.md`.
- Rust sidecar Batch #56 (GET `/api/providers/[id]/overrides`, GET `/api/metrics` jalur flag `prometheus` mati, flag opt-in `YUR_API_RUST`): `/api/providers/[id]/overrides` mencerminkan `src/app/api/providers/[id]/overrides/route.js` GET — alias provider di-resolve persis `resolveProviderAlias` (`MEDIA_ONLY_ALIASES` lalu `id`, `alias`, `aliases[]` urut registry; alias yang kalah tabrakan seperti `mmf => mmf` tidak menang; nama properti warisan `Object.prototype` seperti `constructor`/`__proto__`/`toString` ambigu → fallback Node) dan respons `{headers,builtinHeaders}` dengan `headers = settings.providerOverrides?.[canonical]?.headers || {}` serta `builtinHeaders = PROVIDERS[canonical]?.headers || {}` dari snapshot `provider_catalog.json` (kini memuat `aliases` dan `transportHeaders`); `PUT`/non-GET tetap Node. `/api/metrics` hanya mencerminkan jalur flag `"prometheus"` mati (`isEnabled` featureFlags.js: env `NEXT_PUBLIC_YUR_FEATURE_PROMETHEUS` lalu `YUR_FEATURE_PROMETHEUS` menang atas `settings.featureFlags`, parsing `1/true/on/yes` vs `0/false/off/no`, default OFF) → 503 `metrics disabled\n` dengan `content-type: text/plain; charset=utf-8`, `cache-control: no-store`, `vary: Origin`; flag menyala → fallback Node (`renderMetrics()` live). Auth/mode publik mengikuti `dashboardGuard` (anon 401 `{"error":"Unauthorized"}`, CLI token/sesi MFA-aware, `requireLogin=false` hanya lokal, mode publik 404). Non-GET, varian path/case/trailing slash, escape `%` rusak/non-UTF8, header sensitif ganda/non-UTF8, settings JSON yang sah di JS tetapi ditolak serde (surrogate tunggal, nesting dalam, overflow exponent), dan bentuk settings/override ambigu atau nilai unsafe `JSON.stringify` fallback Node utuh (JSON rusak di kedua sisi tetap default `{}`); traversal `%2e%2e`/`%5c` ditolak 404 tanpa proxy. Golden API naik ke 4286/4286; bench 27 Des (5 run interleaved, N=1000/1500, warmup 50, HTTP hop penuh, respons byte-identik sha256): overrides-openai c=1 4,56x / c=8 15,26x rps, overrides-anthropic c=1 4,16x / c=8 11,26x, overrides-alias-cc c=1 4,46x / c=8 12,99x, overrides-unknown c=1 4,56x / c=8 14,57x, metrics-disabled c=1 4,28x / c=8 10,31x; p95 ratio 3,21–11,74x, CPU/req 5,70–8,80x, RSS median 18,4 MB vs 626,1–639,4 MB. Spec: `docs/rust-batch56-provider-overrides-metrics.md`.
- Rust sidecar Batch #55 (GET `/api/yur/traffic`, GET `/api/yur/traffic/[id]`, flag opt-in `YUR_API_RUST`): port Traffic Inspector list + detail ke sidecar Rust yang mencerminkan `src/app/api/yur/traffic/route.js`, `src/app/api/yur/traffic/[id]/route.js`, dan `src/lib/yur/trafficInspector.js` — gate route `authorizeTrafficInspector` (`route_session_full`; 401 `Unauthorized`, 403 `MFA diperlukan: selesaikan verifikasi TOTP dulu`) setelah guard middleware, mode publik 404, SQLite read-only tanpa menulis file/direktori. List memvalidasi `parseTrafficParams` (page/pageSize default 1/20 maks 100, filter provider/model/connectionId/status, tanggal hanya ISO kanonik), membaca `usageHistory` dengan urutan/kolom sama `getUsageHistoryPage`, hanya mengeluarkan `apiKeyMasked` (raw `apiKey` tidak pernah keluar), memetakan `tokens` `parseJson(_, {})`, lalu 100 keputusan `yurRoutingLog` difilter provider/model/status dan dipetakan `toTrafficRouting` menjadi `{requests, routing, pagination}`. Detail: `usage-<n>` + kandidat routing ±2 menit (model sama, urut jarak naik stabil), `details-<id>` dengan payload `{detail}` yang `request`/`providerRequest`/`providerResponse`/`response`-nya selalu `{"redacted":true}`, dan `routing-<n>` `{routing}`; `GET /api/yur/traffic/stream` (SSE) tetap Node. Non-GET/HEAD, varian path statis, escape `%` rusak/`%FF`/UTF-8 overlong, header ganda/non-UTF8, BLOB, integer di luar safe JS, REAL non-finite/format beda JS, teks non-UTF8, surrogate, JSON non-serde, dan tanggal ambigu fallback Node utuh; encoding di segmen `id` dinamis dilayani Rust (sama Next) dan backslash ditolak 404 tanpa proxy. `auth_token_cookie` mencerminkan `RequestCookies` Next (decodeURIComponent, pasangan terakhir menang, tanpa trim/kutip) dan decoder signature JWT mencerminkan forgiving-base64 jose. Golden API naik ke 4155/4155; bench 27 Des (5 run interleaved, N=1000/1500, warmup 50, HTTP hop penuh, respons byte-identik sha256): traffic-list c=1 0,82x / c=8 3,34x rps, traffic-list-filter c=1 1,30x / c=8 5,53x, traffic-list-page5 c=1 0,85x / c=8 3,38x, traffic-detail-usage c=1 1,64x / c=8 7,41x, traffic-detail-details c=1 4,64x / c=8 10,55x, traffic-detail-routing c=1 4,37x / c=8 11,27x; p95 ratio 0,68–9,06x, CPU/req 0,90–6,61x, RSS median ~46,0–48,5 MB vs ~683,6–687,1 MB. Spec: `docs/rust-batch55-traffic-inspector.md`.
- Rust sidecar Batch #54 (GET `/api/usage/export`, GET `/api/auth/saml/metadata`, GET `/api/providers/web-login`, GET `/api/yur/fx-rate`, flag opt-in `YUR_API_RUST`): `/api/usage/export` mencerminkan route export + `logExport.js` — gate sesi penuh MFA-aware `authorizeTrafficInspector` (401/403), validasi query urutan JS (`source → format → limit → filter → tanggal`), default `usage`/`csv`/limit 10.000, 3 sumber (`usage`, `routing`, `request-details`), halaman 500 baris maks 10.000, CSV formula escape, JSON urut kolom, usage hanya `apiKeyMasked` (raw `apiKey` tidak pernah keluar), request-details payload `{"redacted":true}`, header `Content-Type`/`Content-Disposition`/`Cache-Control: no-store`/`X-Export-Limit`/`Vary: Origin`; BLOB/unsafe integer/REAL non-finite/data >4MiB/filter >4000 UTF-16 atau `%FF`/tanggal ambigu fallback Node. `/api/auth/saml/metadata` publik tetapi hanya 404 XML `saml_not_configured` yang di-port (terkonfigurasi tetap Node); `/api/providers/web-login` tanpa `?provider` mengembalikan `{providers, profiles}` (profil browser `.sort()` UTF-16, `resolve_writable_data_dir` read-only tanpa `mkdir`); `/api/yur/fx-rate` hanya override manual atau cache kv segar <6 jam (fetch live/basi tetap Node); `PUT`/non-GET tetap Node. Golden API naik ke 3928/3928; bench 26 Des (5 run interleaved, N=1000/1500, HTTP hop penuh, respons byte-identik sha256): export 0,75–1,13x c=1 dan 3,06–4,24x c=8, saml 4,55x/11,67x, web-login 3,26x/10,84x, fx-rate 3,82x/11,50x; p95 ratio 0,10–1,96x, CPU/req 0,11–1,30x, RSS median ~33,8–35,4 MB vs ~609,4–616,1 MB. Spec: `docs/rust-batch54-usage-export-auth-web-login-spec.md`.
- Rust sidecar Batch #53 (GET `/api/providers/model-sync`, GET `/api/yur/webhooks/test`, GET `/api/yur/security/rate-limit`, GET `/api/yur/security`, flag opt-in `YUR_API_RUST`): `/api/providers/model-sync?providerId=` mencerminkan `getProviderModelSyncSettings` (`{providerId, settings}`, 400 `providerId is required`, kunci warisan `Object.prototype` fallback). `/api/yur/webhooks/test` mencerminkan config webhook aman (`{enabled, url, secretConfigured, events, allEvents, eventLabels}`, tanpa secret) dengan gate sesi penuh MFA-aware (401/403). `/api/yur/security/rate-limit` mengembalikan `{defaults, keys, recentHits}` (5 field key tanpa `key`/`keyHash`, 20 hit terbaru); `/api/yur/security` mengembalikan `{encryption, defaultPasswordInUse, masterSecret, rateLimit, tailscale}` (status saja, tanpa menulis file/direktori). Read-only GET; non-GET, varian path, header ganda, dan nilai tak tercerminkan (BLOB, unsafe integer, REAL non-finite/format beda JS, non-ASCII, non-UTF8) fallback Node utuh. Golden API naik ke 3745/3745; bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik sha256): model-sync c=1 3,97x / c=8 12,58x rps, webhook-test c=1 4,23x / c=8 12,44x, rate-limit c=1 1,76x / c=8 6,81x, security c=1 2,17x / c=8 9,29x; p95 0,09–0,81x, CPU/req 0,15–0,48x, RSS median ~20,9–21,5 MB vs ~649,8–660,1 MB. Spec: `docs/rust-batch53-security-ops-spec.md`.
- Rust sidecar Batch #52 (GET `/api/cli-tools/antigravity-mitm/alias`, GET `/api/auth/mfa/status`, GET `/api/free-pool/quota`, flag opt-in `YUR_API_RUST`): `/api/cli-tools/antigravity-mitm/alias` mencerminkan route + `aliasRepo`/`kvStore` (`getMitmAlias(searchParams.get("tool") || undefined)` -> `{aliases}`, `?tool=` kosong/tanpa tool -> `getAll` dari kv scope `mitmAlias` dengan `parseJson` default `null`, urutan kunci integer-like seperti JS, kunci warisan `Object.prototype` fallback Node, NUL di-strip), guard LOCAL_ONLY (anon/non-lokal tanpa CLI token 403 `Local only: CLI token required`, sesi lokal/CLI token lolos, mode publik 404), PUT tetap Node. `/api/auth/mfa/status` mencerminkan `getMfaState` (`{enabled, backupCodesRemaining, enabledAt}`, `Cache-Control: no-store`, `secretEnc` tidak pernah dikembalikan, state rusak/non-objek -> default). `/api/free-pool/quota` mencerminkan `getFreePoolQuotaView` untuk semua entry `freeCatalog` yang di-join dengan `freeQuota` (`rollWindows`, `effectiveLimit` learned > catalog > null, `isExhausted` cooldown/rpm/rpd/tpm/tpd, `resetAtMs`, `used`/`learned`/`limits`) dan koneksi aktif (`isActive = 1`, sort prioritas): urutan kunci entry persis, `total = rows.length`, error 500 `{error:"Failed to load free-pool quota"}`. Read-only, deny-by-default `/api/*`; nilai tak tercerminkan (BLOB, unsafe integer, REAL non-finite, format float serde beda JS, JSON non-serde), non-GET/HEAD, varian path, header ganda fallback Node utuh. Golden API naik ke 3525/3525; bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik sha256): mitm-alias-all c=1 3,24x / c=8 10,02x rps, mitm-alias-tool c=1 4,76x / c=8 14,25x, mfa-status c=1 4,07x / c=8 13,87x, quota c=1 0,90x / c=8 3,00x; p95 0,08–1,53x, CPU/req 0,13–0,97x, RSS median ~40,7–46,0 MB vs ~713,3–713,9 MB.
- Rust sidecar Batch #51 (GET `/api/yur/routing/labels` + GET `/api/yur/routing/jobs`, flag opt-in `YUR_API_RUST`): `/api/yur/routing/labels` mencerminkan `src/app/api/yur/routing/labels/route.js` — daftar `{labels}` dari tabel `yurCapabilityLabels` (filter `provider`/`model`, `ORDER BY provider, model, capability`, `details = parseJson(details, {})`, kolom tambahan `SELECT *` ikut), atau bila `provider`+`model` dan baris sudah ada: label per model `{provider, model, capability, level, details, source}` (tanpa menulis; bila belum ada baris JS menurunkan + menyimpan label sehingga fallback Node). `/api/yur/routing/jobs` mencerminkan route jobs + `jobs.js`: `?id=` -> `{job}` (manifest + `manifestPath` + `code` dari `code.tsx` bila `artifacts.code` truthy, id invalid/tidak ada 404), tanpa id -> `{jobs}` `listJobs(50)` terurut `createdAt` desc (`localeCompare`; Rust hanya melayani ISO kanonik `new Date().toISOString()` `YYYY-MM-DDTHH:MM:SS.sssZ`, bentuk lain fallback Node). Read-only, deny-by-default `/api/*` (anon 401, sesi/CLI token, `requireLogin=false` lokal, mode publik 404); non-GET/HEAD/varian path/header ganda, nilai DB/JSON/DATA_DIR/manifest yang tidak bisa dicerminkan persis (BLOB, unsafe integer, REAL non-finite atau `1.0`, JSON non-serde, id/capability aneh, `createdAt` kembar/non-kanonik, non-UTF8) fallback Node utuh. Golden API naik ke 3396/3396; bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik): labels-all c=1 0,84x / c=8 2,48x rps, labels-provider c=1 2,81x / c=8 8,51x, labels-model c=1 3,62x / c=8 12,38x, jobs-list c=1 1,35x / c=8 4,59x, jobs-get c=1 3,26x / c=8 11,49x; RSS median ~66,5–69,3 MB vs ~676,8–692,5 MB.
- Rust sidecar Batch #50 (GET `/api/free-pool/catalog` + GET `/api/free-pool/sync`, flag opt-in `YUR_API_RUST`): `/api/free-pool/catalog` mencerminkan `src/app/api/free-pool/catalog/route.js` — `?summary=1` mengembalikan `{providers, totalProviders, totalEntries}` (rollup per provider `{provider, total, active, routable}`, sort `active` desc lalu `provider.localeCompare`), mode biasa memfilter `provider`/`status` dan mengembalikan `{entries, total, byStatus}` dengan entry 28 field urut `rowToEntry` (`parseJson` untuk `capabilities`/`overrideJson`, `routable` 1/0, `consecutiveFailures || 0`); `/api/free-pool/sync` mencerminkan `getFreePoolStatus` — `{entries, byStatus, snapshot, live, seed}` dari `COUNT(*)`, status semua entry, dan kv scope `freePool` (`parseJson(value, null)`). Keduanya read-only, deny-by-default `/api/*` (anon 401, sesi/CLI token, `requireLogin=false` lokal, mode publik 404); non-GET/HEAD/varian path/header ganda serta nilai ambiguous (BLOB/unsafe integer/non-finite REAL, parse JSON non-serde, provider non-ASCII/kunci warisan prototype) fallback Node utuh. Golden API naik ke 3269/3269; bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik): catalog 42.753 B sha256 `228fe56be7b0a7a68c3d8d4fae4aed37767a724c613bc61807b7bd35b54b6d61` c=1 0,94x rps, c=8 2,84x rps; catalog-summary 504 B sha256 `11d2334045072910a1809cbf16e1f2e88ceeb07281af7d79b335792e3acec214` c=1 3,92x rps, c=8 12,84x rps; sync 360 B sha256 `055869d716a6cb655bc5e316c4f04fc565317b370b558feffb5c9b5e8812451f` c=1 3,90x rps, c=8 13,90x rps; p95 0,09–1,38x, CPU/req 0,15–0,89x, RSS median ~29,9–35,9 MB vs ~635,1–640,8 MB.
- Rust sidecar Batch #49 (GET `/api/init` + GET `/api/yur/onboarding`, flag opt-in `YUR_API_RUST`): `/api/init` = teks statis 200 `Initialized` (`text/plain;charset=UTF-8`, `Vary: Origin`) tanpa auth, tetapi 404 di mode publik `x-yur-public: 1` (jalur publik hanya health/version); `/api/yur/onboarding` = gate route `authorizeTrafficInspector` (cookie sesi penuh; MFA aktif menolak cookie plain), flag `sidebarPresets` (503 `Onboarding nonaktif (flag sidebarPresets)`), lalu baca SQLite read-only dengan respons berurutan `hasConnection, activeConns, hasKey, activeKeys, hasCombo, combos, loginRequired, passwordIsDefault, complete`; predikat password awal `INITIAL_PASSWORD`/SSO dan hitungan aktif persis route JS; field SSO non-string, settings/baris DB ambigu, env non-UTF8, non-GET/varian path/HEAD/header ganda fallback Node utuh. Golden API naik ke 3163/3163; bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, body byte-identik sha256 `974c71cd9d1fb70191785e223866b5715b5c7c7f467ae68b54c038a25dbcc455` untuk init 11 B dan `304c9be39be91cc63373c5b8d34be0a1773ee7b60c2865c0b2627162ff2deab8` untuk onboarding 157 B): init c=1 8,49x rps, c=8 15,95x rps; onboarding c=1 3,74x rps, c=8 12,11x rps; p95 0,07–0,28x, CPU/req 0,03–0,18x, RSS median ~14,0–14,1 MB vs ~663,8–671,1 MB.
- Rust sidecar Batch #48 (GET `/api/translator/load`, flag opt-in `YUR_API_RUST`): port read-only route log translator yang mencerminkan persis `src/app/api/translator/load/route.js` — query `file` (nilai pertama, `%XX`/`+` decode, fragmen `#` diabaikan), allowlist 8 nama persis (`1_req_client.json`, `2_req_source.json`, `3_req_openai.json`, `4_req_target.json`, `5_res_provider.txt`, `6_res_openai.txt`, `7_res_client.txt`, `7_res_client.json`), baca `<cwd>/logs/translator/<file>`; 400 `File parameter required`/`Invalid file name`, 404 `File not found`, 200 `{success:true, content}`; fallback Node utuh untuk cwd gagal/non-UTF8, direktori/non-regular, error baca, non-UTF8, serta non-GET/varian path/HEAD/header publik ganda. Guard di bawah `PROTECTED_API_PATHS` `/api/translator` (anon 401, CLI token, sesi non-lokal 200, `requireLogin=false` lokal murni 200/Origin asing 401, mode publik 404), bukan local-only. Golden API naik ke 3074/3074; bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik 225 B sha256 `56e9cfc3e887d5c2142298b93b40cd1e71202717b9f24ec62866593a0fac31dd`): c=1 4,33x rps, c=8 15,81x rps; p95 0,08–0,23x, CPU/req 0,11x, RSS median ~12,3 MB vs ~527,7–599,2 MB.
- Rust sidecar Batch #47 (GET `/api/cli-tools/all-statuses`, flag opt-in `YUR_API_RUST`): port read-only endpoint komposit yang menggabungkan 19 status CLI tool dalam urutan persis `STATUS_GETTERS` (`claude`, `codex`, `opencode`, `droid`, `openclaw`, `hermes`, `cowork`, `cline`, `kilo`, `deepseek-tui`, `jcode`, `grok-build`, `devin`, `pi`, `omp`, `crush`, `forge`, `smelt`, `codewhale`) dengan memakai ulang 19 wrapper Rust yang sudah ada tanpa argumen request; bila satu sub-handler mengembalikan `None` (nilai tak tercerminkan seperti tanggal TOML jcode, direktori config, HOME/XDG relatif), seluruh route fallback Node utuh (tidak pernah parsial atau `null` tebakan); `serde_json` `preserve_order` menjaga urutan kunci. Guard/auth di bawah `PROTECTED_API_PATHS` `/api/cli-tools` (anon 401, sesi dashboard/CLI token, `requireLogin=false` lokal murni, mode publik 404); POST/DELETE/varian path/HEAD/header publik ganda fallback Node. Golden API naik ke 3006/3006; bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik 7.954 B sha256 `8cebae80b64b6db78b53d9800222f142d08e34a809a97ab88383921e5964f61e`): c=1 3,76x rps, c=8 16,15x rps; p95 0,06–0,27x, CPU/req 0,04–0,05x, RSS median ~16,1–16,7 MB vs ~371,9–372,2 MB, finalStats puncak ~17,7 MB vs ~487,2 MB.
- Rust sidecar Batch #46 (GET `/api/cli-tools/codewhale-settings`, `forge-settings`, `jcode-settings`, flag opt-in `YUR_API_RUST`): port read-only config TOML (`~/.codewhale/config.toml`, `~/.forge/config.toml`, `~/.jcode/config.toml`) dengan parser subset TOML Rust murni (`toml_settings.rs`) yang mencocokkan `confbox` 0.2.4 `parseTOML` tanpa dependency baru; deteksi `which <bin>`/file, `hasYurRouter` substring `managed by YurRouter`/`localhost:20129` (codewhale/forge) atau `providers.yurrouter`/`base_url` mengandung `localhost:20129` (jcode); guard/auth di bawah `PROTECTED_API_PATHS` `/api/cli-tools` (anon 401, sesi dashboard, CLI token, `requireLogin=false` lokal murni, mode publik 404); nilai tak tercerminkan (tanggal/waktu TOML termasuk `HH:MM` tanpa detik, surrogate tunggal, `inf`/`nan`, float format serde beda JS (`1e20`, `0.000001`), >1 MiB, non-UTF8, direktori, HOME relatif, bentuk yang membuat JS TypeError) fallback Node utuh; POST/DELETE tetap Node. Golden API naik ke 2967/2967; bench 26 Des (5 run interleaved, HTTP hop penuh, respons byte-identik 510 B sha256 `2d1a2c29a6de71cdaabc6bd01bd74daafafec64e624bcbb577c74727d2808990`, 290 B sha256 `085b82b1c0e9ca523b684ba4f349e881a2c28dc3f3d8b323a8938adcf642d297`, 18.115 B sha256 `8bca1cf84603bc8ac06818e508ccc3c61a061f82451b4cd2d253e9d2f16b7e52`): codewhale-settings c=1 6,29x rps c=8 24,81x; forge-settings c=1 6,51x rps c=8 27,46x; jcode-settings c=1 5,49x rps c=8 18,37x; p95 0,04–0,20x, CPU/req 0,04–0,15x, RSS median ~19–23 MB vs ~680 MB, finalStats puncak ~23,4 MB vs ~681,9 MB.
- Rust sidecar Batch #45 (GET `/api/cli-tools/cowork-settings`, flag opt-in `YUR_API_RUST`): port read-only status Claude Desktop (Cowork) dengan gate `LOCAL_ONLY` dashboardGuard (CLI token lolos di mana pun; sesi dashboard/`requireLogin=false` hanya dari lokal murni, non-lokal/anon 403 `Local only: CLI token required`) dari `~/.config/Claude-3p`/`~/.config/Claude` (`configLibrary/_meta.json` + `<appliedId>.json` via JSONC trailing comma regex JS), respons lengkap `installed`/`config`/`hasYurRouter`/`configPath`/`cowork` (`appliedId`, `baseUrl`, `models`, `provider`, `plugins`, `localPlugins`, `customPlugins`) + `defaultPlugins`/`localStdioPlugins`, urutan kunci JS termasuk integer-first, guard/auth/mode publik sama. Nilai tak tercerminkan (>1 MiB/non-UTF8/direktori/angka format serde beda JS seperti `1.0`/`-0`/appliedId non-string truthy atau slash/NUL/toolPolicy non-objek/elemen `managedMcpServers` null yang membuat JS TypeError/platform non-Linux/HOME relatif) fallback Node utuh; POST/DELETE tetap Node. Golden API naik ke 2813/2813; bench 25 Des (5 run interleaved, HTTP hop penuh, respons byte-identik 48.455 B sha256 `40928dea6b902623c6f18f941b2518b83f11c864d65b4df60548cfb933b314d1`): c=1 1,03x rps, c=8 3,16x rps; p95 0,41–1,20x, CPU/req 0,72–0,75x, RSS median ~38–39 MB vs ~390–399 MB, finalStats puncak ~41,3 MB vs ~479,7 MB.
- Rust sidecar Batch #44 (GET `/api/cli-tools/hermes-settings`, flag opt-in `YUR_API_RUST`): port read-only status Hermes Agent (`~/.hermes/config.yaml` atau `~/.hermes/profiles/<name>/config.yaml` via `?profile=`; deteksi `which hermes`/file; validasi nama profil 400, profil tidak ada 404, parser regex `hermesYaml.js` untuk `model`/`delegation`/`auxiliary`/`stt`, `hasYurRouter` dan `hasYurRouterStt`, urutan kunci JS termasuk integer-first `auxiliary`; error baca selain ENOENT -> 500 JS), guard/auth/mode publik sama, nilai tak tercerminkan (>1 MiB/non-UTF8/direktori/error baca selain ENOENT/lone CR/U+2028/U+2029/HOME relatif) fallback Node utuh, POST/DELETE tetap Node. Golden API naik ke 2771/2771; bench 25 Des (5 run interleaved, HTTP hop penuh, respons byte-identik 867 B sha256 `6d57a08eb389e454440e5172b15cdf10d11b4cd54890270adad7cc34344c574d`): c=1 4,90x rps, c=8 15,42x rps; p95 0,07–0,17x, CPU/req 0,08x, RSS median ~16 MB vs ~572 MB, finalStats puncak ~16,2 MB vs ~572,1 MB.
- Rust sidecar Batch #43 (GET `/api/cli-tools/grok-build-settings`, flag opt-in `YUR_API_RUST`): port read-only status Grok Build (`~/.grok/config.toml` parser regex JS `parseGrokBuildConfig` — `sectionRegExp` flag `m`, `getSectionField`, `getSectionNumber`, `parseModelSection`; deteksi `which grok`/`~/.grok/bin/grok`/`~/.grok/config.toml`; `hasYurRouter` dari `Boolean(settings?.model?.base_url)`; output `settings.model`, `settings.default`, `subagentModels`/`subagentMappings` untuk general-purpose/explore/plan; urutan kunci persis; error baca selain ENOENT -> 500 JS), guard/auth/mode publik sama, nilai tak tercerminkan (>1 MiB/non-UTF8/direktori/lone CR/U+2028/U+2029/context_window 1e20 yang format serde beda JS/HOME relatif) fallback Node utuh, POST/DELETE tetap Node. Golden API naik ke 2710/2710; bench 25 Des (5 run interleaved, HTTP hop penuh, respons byte-identik sha256 `c512da3f2dfdcf3de450f10ba3e87d328f731e2adcee72505aacb3b67c79e58e`): c=1 5,26x rps, c=8 20,73x rps; p95 0,05–0,18x, CPU/req 0,06–0,07x, RSS median ~14,8 MB vs ~576,2 MB, finalStats puncak ~15,4 MB vs ~614,7 MB.
- Rust sidecar Batch #42 (GET `/api/cli-tools/codex-settings` + GET `/api/cli-tools/deepseek-tui-settings`, flag opt-in `YUR_API_RUST`): port read-only status Codex CLI (`~/.codex/config.toml` dibaca mentah sebagai string tanpa parse TOML, `which codex`/file, `hasYurRouter` substring `model_provider = "yurrouter"` atau `[model_providers.yurrouter]`, config kosong falsy) dan DeepSeek TUI (`~/.deepseek/config.toml` parser TOML line-based JS `[section]`/`key = "value"`/`key = value`, `which deepseek`/file, `hasYurRouter` `provider === "openai"` dan `providers.openai.base_url` cocok `/localhost|127\.0\.0\.1|0\.0\.0\.0/`, urutan kunci JS), guard/auth/mode publik sama, nilai tak tercerminkan (>1 MiB/non-UTF8/direktori/error baca selain ENOENT/key `__proto__`/section nama `Object.prototype`/lone CR/U+2028/U+2029/section string truthy lalu assignment/HOME relatif) fallback Node utuh, POST/DELETE tetap Node. Golden API naik ke 2646/2646; bench 25 Des (5 run interleaved, HTTP hop penuh, respons byte-identik sha256): codex-settings c=1 5,78x rps, c=8 20,66x rps; deepseek-tui-settings c=1 3,73x rps, c=8 13,37x rps; p95 0,05–0,25x, CPU/req 0,05–0,19x, RSS puncak ~27,4 MB vs ~599,6 MB.
- Rust sidecar Batch #41 (GET `/api/cli-tools/devin-settings` + GET `/api/cli-tools/openclaw-settings`, flag opt-in `YUR_API_RUST`): port read-only status Devin CLI (deteksi `which devin` lalu 6 kandidat path POSIX, versi dari `devin --version` baris pertama setelah trim atau `null`, stdout/stderr >1 MiB di-kill seperti `execAsync` Node; tanpa file config) dan Open Claw (`~/.openclaw/openclaw.json` JSONC trailing comma, `which openclaw`/file, `hasYurRouter` dari `models.providers.yurrouter`, `agents.list` diperkaya `model` ternormalisasi dan `currentModel` dari `models.json` per-agent), guard/auth/mode publik sama, nilai tak tercerminkan (>1 MiB/non-UTF8/direktori/`1e999`/number out of range (`9e308`, integer 310 digit)/angka format serde beda JS (`1.0`, `1e20`, `-0`)/integer tak aman/surrogate/kedalaman >100/list agent truthy non-array/elemen agent non-object/agentDir relatif atau tidak ternormalisasi/HOME relatif) fallback Node utuh, POST/DELETE tetap Node. Golden API naik ke 2539/2539; bench 25 Des (5 run interleaved, HTTP hop penuh, respons byte-identik sha256): devin-settings c=1 8,25x rps, c=8 25,82x rps; openclaw-settings c=1 4,45x rps, c=8 17,84x rps; p95 0,04–0,22x, CPU/req 0,05–0,18x, RSS puncak ~31,2 MB vs ~591,3 MB.
- Rust sidecar Batch #40 (GET `/api/cli-tools/crush-settings` + GET `/api/cli-tools/pi-settings`, flag opt-in `YUR_API_RUST`): port read-only status settings Crush (`($XDG_CONFIG_HOME || ~/.config)/crush/crush.json` JSON polos, `which crush`/file, `hasYurRouter` dari `providers.yurrouter.base_url` atau `Object.values(providers)` berisi `base_url` string mengandung `20129`) dan Pi (`~/.pi/agent/models.json` fallback `~/.pi/models.json` JSON polos, `which pi`/file, `hasYurRouter` sama memakai `baseUrl`), guard/auth/mode publik sama, nilai tak tercerminkan (>1 MiB/non-UTF8/direktori/`1e999`/number out of range (`9e308`, integer 310 digit)/angka format serde beda JS (`1.0`, `1e20`, `-0`)/integer tak aman/surrogate/kedalaman >100/provider `null`/truthy non-string base URL/XDG relatif atau tidak ternormalisasi/HOME relatif) fallback Node utuh, POST/DELETE tetap Node. Golden API naik ke 2417/2417; bench 25 Des (5 run interleaved, HTTP hop penuh, respons byte-identik sha256): 5,04x–19,81x rps vs Node, p95 0,05–0,20x, CPU/req 0,11–0,14x, RSS puncak ~22,5 MB vs ~628,2 MB.
- Rust sidecar Batch #39 (GET `/api/cli-tools/omp-settings` + GET `/api/cli-tools/smelt-settings`, flag opt-in `YUR_API_RUST`): port read-only status settings Oh My Pi (`~/.omp/agent/models.yml`, `which omp`/`agent.db`/`models.yml`, `hasYurRouter` dari substring `yurrouter:` atau `localhost:20129`) dan Smelt (`~/.smelt/config.json` JSON polos, `which smelt`/file, `hasYurRouter` dari `_managedBy === "yurrouter"` atau `baseUrl` string non-kosong mengandung `20129`), guard/auth/mode publik sama, nilai tak tercerminkan (>1 MiB/non-UTF8/direktori/`1e999`/number out of range (`9e308`, integer 310 digit)/angka format serde beda JS (`1.0`, `1e20`, `-0`)/integer tak aman/surrogate/kedalaman >100/HOME relatif) fallback Node utuh, POST/DELETE tetap Node. Golden API naik ke 2288/2288; bench 25 Des (5 run interleaved, HTTP hop penuh, respons byte-identik sha256): 4,80x–21,89x rps vs Node, p95 0,05–0,21x, CPU/req 0,05–0,11x, RSS puncak ~16,4 MB vs ~609,3 MB.
- Rust sidecar Batch #38 (GET `/api/cli-tools/copilot-settings`, flag opt-in `YUR_API_RUST`): port read-only isi `~/.config/Code/User/chatLanguageModels.json` (darwin `~/Library/Application Support/Code/User/chatLanguageModels.json`), selalu `installed:true`, JSONC trailing comma sama seperti route JS, `hasYurRouter` dari array `entry.name === "YurRouter"`, `currentModel`/`currentUrl` = `entry?.models?.[0]?.id|url || null`, guard/auth/mode publik sama, nilai tak tercerminkan (>1 MiB/non-UTF8/direktori/`1e999`/angka format serde beda JS (`1.0`, `1e20`)/integer tak aman/surrogate/kedalaman >100/elemen array `null` sebelum entri cocok/HOME relatif) fallback Node utuh, POST/DELETE tetap Node. Golden API naik ke 2207/2207; bench 25 Des (5 run interleaved, HTTP hop penuh, respons byte-identik sha256): 1,86x–5,11x rps vs Node, p95 0,25–0,41x, CPU/req 0,40–0,44x, RSS puncak ~28,0 MB vs ~639,8 MB.
- Rust sidecar Batch #37 (GET `/api/cli-tools/droid-settings` + GET `/api/cli-tools/opencode-settings`, flag opt-in `YUR_API_RUST`): port read-only status settings Factory Droid (`~/.factory/settings.json`, `hasYurRouter` dari `customModels.some(m => m.id?.startsWith("custom:YurRouter"))`) dan OpenCode (`~/.config/opencode/opencode.json`, `{models, activeModel, baseURL}` dari `provider.yurrouter`, `hasYurRouter`), deteksi `which`/`fs.access`, JSONC trailing comma sama seperti route JS, guard/auth/mode publik sama, nilai tak tercerminkan (>1 MiB/non-UTF8/direktori/`1e999`/angka format serde beda JS (`1.0`, `1e20`)/integer tak aman/surrogate/kedalaman >100/`customModels` non-array atau elemen/id TypeError/`config.model` truthy non-string/HOME relatif) fallback Node utuh, POST/DELETE tetap Node. Golden API naik ke 2154/2154; bench 25 Des (5 run interleaved, HTTP hop penuh, respons byte-identik sha256): 5,46x–20,11x rps vs Node, p95 0,06–0,17x, CPU/req 0,07–0,10x, RSS puncak ~18,5 MB vs ~589,3 MB.
- Rust sidecar Batch #36 (GET `/api/cli-tools/kilo-settings` + GET `/api/cli-tools/cline-settings`, flag opt-in `YUR_API_RUST`): port read-only status settings Kilo (`~/.local/share/kilo/auth.json`, `Object.keys(auth)`, `hasYurRouter`) dan Cline (`~/.cline/data/globalState.json`, 4 field `settings`, `null` dipertahankan/`undefined` dihilangkan, `hasYurRouter`), deteksi `which`/`fs.access`, JSONC trailing comma sama seperti route JS, guard/auth/mode publik sama, nilai tak tercerminkan (>1 MiB/non-UTF8/direktori/`1e999`/angka format serde beda JS (`1.0`, `1e20`)/integer tak aman/surrogate/kedalaman >100/`baseUrl` truthy non-string atau array/HOME relatif) fallback Node utuh, POST/DELETE tetap Node. Golden API naik ke 2050/2050; bench 25 Des (5 run interleaved, HTTP hop penuh, respons byte-identik sha256): 4,95x–17,80x rps vs Node, p95 0,06–0,19x, CPU/req 0,07–0,09x, RSS puncak ~15,6 MB vs ~565,1 MB.
- Rust sidecar Batch #35 (GET `/api/yur/routing/autopromote`, flag opt-in `YUR_API_RUST`): port read-only status auto-promote + prune promosi kedaluwarsa dari `routing:config` (mirror `autoPromote.js` + route GET; POST tetap Node), guard/auth/mode publik sama seperti route `/api/yur/*` lain, config rusak/non-objek/array default, primitif `powerOverridesAuto` menjadi `{}`, nilai tak tercerminkan (BLOB/angka tak aman/`promotedAt` non-ISO/TTL non-numerik/array) fallback Node utuh, dan cache hasil merge config per teks mentah (SELECT tetap tiap request). Golden API naik ke 1972/1972; bench 25 Des (5 run interleaved, 300 entri `powerOverridesAuto`, HTTP hop penuh, respons byte-identik sha256): 1,78x rps c=1, 6,41x rps c=8 vs Node, p95 0,17–0,71x, CPU/req 0,32–0,45x, RSS puncak ~24,4 MB vs ~636,1 MB.
- Rust sidecar Batch #34 (GET `/api/yur/routing/autotune`, flag opt-in `YUR_API_RUST`): port read-only analisis auto-tune 30 hari dari 5000 keputusan live `yurRoutingLog` + riwayat `autotune:history` (mirror `autoTune.js` + route GET; POST `apply:true` tetap Node), guard/auth/mode publik sama seperti route `/api/yur/*` lain, nilai tak tercerminkan (BLOB/angka di luar safe JS/REAL/teks non-UTF8) fallback Node utuh, error baca mengikuti `.catch` JS. Golden API naik ke 1932/1932; bench 25 Des (5 run interleaved, fixture 5000 baris, HTTP hop penuh, respons byte-identik sha256): 4,24x rps c=1, 9,46x rps c=8 vs Node, p95 0,08–0,31x, CPU/req 0,21–0,37x, RSS puncak ~81,1 MB vs ~558,7 MB.
- Rust sidecar Batch #33 (GET `/api/yur/route-explain?id=`, flag opt-in `YUR_API_RUST`): port read-only penjelasan keputusan routing (`yurRoutingLog` + health 24h `yurHealthRollup`, mirror `routeExplain.js` + `healthCollector.js`), guard/auth/mode publik sama seperti route `/api/yur/*` lain, kasus tak tercerminkan fallback Node utuh. Golden API naik ke 1894/1894; bench 25 Des (5 run interleaved, fixture SQLite sama, HTTP hop penuh, respons byte-identik sha256): 3,61x rps c=1, 10,35x rps c=8, 4,07x rps 404 c=1 vs Node, p95 0,11–0,35x, CPU/req 0,14–0,18x, RSS puncak ~14,6–14,8 MB vs ~608–611 MB.
- Rust sidecar Batch #32 (GET `/api/yur/routing/decisions` + `/api/yur/chat`, flag opt-in `YUR_API_RUST`): koneksi SQLite read-only dipakai ulang per thread (kunci path+dev+ino), prepared-statement cache, hitungan total/live/shadow dalam satu query agregat, dan pengurutan kunci JSON in-place tanpa clone/validasi ganda. Bench ulang 25 Des (5 run interleaved, fixture sama): Rust lebih cepat dari Node di semua 5 skenario (1,24x–5,22x rps), CPU/req 0,17–0,85x, RSS puncak 52–54 MB vs 669 MB; respons tetap byte-identik (sha256 sama).
- Translator OpenAI → Claude streaming: delta `tool_calls` tanpa `id` (gaya lama llama.cpp/new-api yang hanya mengirim `{index, function:{name}}`) kini mendaftarkan blok `tool_use` dengan id yang dibangkitkan (`fallbackToolCallId`), sehingga argumen tidak lagi hilang saat flush `finish_reason`. Delta arguments-only untuk index yang belum terdaftar tetap dibuang; `tc.id` upstream dipertahankan. Spec: `docs/idless-tool-call-delta-spec.md`.
- Diagnostik target combo yang dilewati sebelum dispatch (skipped targets): `open-sse/services/comboDecisionTrace.js` (jejak keputusan combo in-memory ber-TTL/cap, allowlist `COMBO_SKIP_REASONS` termasuk `availability`, `key_rule`, `masking_quarantine`, dan alasan OmniRoute) + `sanitizeComboDiagnostics` / `errorResponseWithComboDiagnostics` / `attachComboDiagnostics` di `open-sse/utils/error.js`. Error terminal combo kini membawa field `diagnostics` (`comboName`, `strategy`, `poolSize`, `attempted`, `attemptOrder`, `terminalReason`, `skippedTargets` terkelompok per alasan) apa pun terminal reason-nya (bukan hanya saat semua target di-skip), tanpa prompt/header/kredensial/id akun/stack trace. Wiring di `src/sse/handlers/chat.js` (combo utama dan nested) + `open-sse/services/combo.js`. Spec: `docs/combo-skip-diagnostics-spec.md`.
- Katalog live Kiro per plan: `ListAvailableModels` mengikuti seluruh halaman `nextToken` (maks 10 halaman), memilih region dari profile ARN lalu `providerSpecificData.region` valid lalu fallback `us-east-1`, memakai default profile ARN hanya untuk OAuth/sosial (auth account-bound `api_key`/`idc`/`external_idp` tidak meminjamnya), mengirim header `TokenType` untuk API key/External IdP, dan memisahkan cache per `connectionId`+`authMethod`+egress. `contextLength` hanya diisi dari `tokenLimits` upstream (bukan default `200_000`), `outputTokenLimit` dan `promptCaching` dinormalisasi dan diteruskan ke `GET /api/providers/[id]/models`, dan `?refresh=true` memaksa baca ulang katalog. Spec: `docs/kiro-plan-catalog-spec.md`.
- System One redirect refusal now carries the structured error code `redirect_refused` through `handleSystemoneCore` and the `/v1/systemone` error body (502, `nonRetryable`, no account lock/fallback).
- Proxy pool health sweeper opt-in (`PROXY_HEALTH_SWEEPER`, default OFF; `PROXY_HEALTH_INTERVAL` default `30m`; `PROXY_HEALTH_THRESHOLD` default `3`): probes active proxy pools in the background (8 workers, 12s timeout), uses GET on standard probes and the relay protocol for relay pools, resets failures on success, increments `healthFailures` on failure, and disables a pool at the threshold. Skips stale in-flight results, masks secrets in `lastError`, and logs only counts/pool id.

# v1.13.6 (2026-12-19)
- Keamanan: secret bersarang di-strip rekursif (respons koneksi + backup), export/import DB re-auth tidak bisa dilewati header CLI sampah, fetch baseUrl/relay/executor redirect manual + kredensial dicabut cross-origin + downgrade https diblokir, PXPIPE settings/health/logs local-only.
- Scan: bukti tipis tidak lagi vonis ASLI/PALSU, PALSU tidak ditimpa verdict lemah, karantina payload eksplisit + pin akun, model modal hanya provider terpilih, manual tersembunyi default.
- Token Saver/RTK: picker 55 filter legacy+v2, RTK mati dipertahankan saat simpan filter, maxLines cap keras, persona stacking opt-out/legacy/keyword, header bypass mematikan semua token saver.
- CI: publish ter-gate CI commit tag yang sama, anotasi FAIL + tail log saat crash, golden hermetik tanpa proxy env bocor.
- RTK autodetect: read-numbered/smart-truncate hidup lagi; dedup hanya untuk duplikat berurutan nyata (terpisah baris kosong bukan duplikat); smart-truncate mempertahankan baris error di tengah; build-output masuk registry filter.
- RTK mesin per-tool: cap ukuran/baris + match window kepala anti-ReDoS (termasuk evil 900 baris spasi vitest/jest), budget total per panggilan, cap command/argumen 8KB sebelum regex/JSON.parse, JSON nesting dalam dijaga tanpa parse penuh.
- RTK: command tool-call diteruskan ke filter secara sekuensial (hasil hanya memakai tool_call sebelumnya, id duplikat tidak menimpa); hasil error (semua varian is_error/status) dilewatkan utuh; error di ekor tidak diganti pesan sukses match-output.
- Header bypass `x-yurrouter-token-saver: off` (alias lama `X-9Router-Token-Saver`, trim/case-insensitive) mematikan SEMUA token saver: RTK kedua mesin, Headroom, GCF, kompresi konteks, Caveman, Ponytail, custom prompt, REA allow, PXPIPE. Persona/guardrails/cache/breaker bukan token saver, tidak terpengaruh.
- REA allow default mati; header bypass di atas juga mematikannya per-request.
- API katalog `GET /api/yur/rtk/filters`; query filters/categories tak dikenal = 400, trim+lowercase+alias konsisten dengan settings; whitelist RTK divalidasi (`[]` = tidak ada filter aktif).
- Persona `exclusive` tidak hilang saat simpan kartu; label Aktif/Eksklusif terlihat + clickable di kedua UI dengan hint Eksklusif perlu stacking ON.
- pxpipe install/start/restart/stop local-only menyamai headroom (tes behavioral 403/allow).
- Rust: golden dedup/normalize native dikunci + total golden-api persis 1488.
- Belum ada modul 9router-rs yang diadopsi (tabel registry adopsi kosong; izin personal via Telegram, bukan MIT).

# v1.13.5 (2026-12-18)
- Scan lebih simple di HP (langkah provider/akun/model), fix Inferway 401 probe internal, Token Saver v2 kompres pesan user + Install Headroom.
- Codex antre keepalive tidak menghabiskan cap peek, overload failover ke akun berikutnya.
- Rust API batch25-27 read-only flag default mati (pxpipe/headroom/tunnel/tags/search/presets), golden 1488/1488.

# v1.13.4 (2026-12-17)
- Restorasi Token Saver (Ponytail/custom prompt/REA/Headroom install+compress user), Scan satu tombol provider tersimpan, menu Basic Chat.
- Fix PXPIPE hormati header bypass, RTK per-combo filter array allowlist AND kategori, Headroom extras local-only, probe tolak baseUrl placeholder.
- Rust tahap1-4: native opt-in, yur-core, sidecar Axum flag, executor golden.

# v1.13.3 (2026-12-17)

- Fix error di body HTTP 200 non-streaming (Inferway late-commit): body JSON 200 berisi `error` tanpa completion kini ditolak dengan status upstream (status/statusCode/code numerik 400-599, selain itu 502), bukan sukses kosong palsu. Completion sah (choices/content/output/candidates/message) yang membawa error tetap lolos.
- Batch selektif OmniRoute HEAD: workflow CI install+test antrean terlindungi (queue max, tidak saling cancel) + cek hidden-content unicode (bidi/zero-width, ZWNJ Persia sah), env flag eksplisit kini menang atas localStorage dan PATCH settings tidak menyimpan flag terkunci env, redaksi payload gambar base64 (b64_json/data URL) di request-detail sebelum truncate — log cukup metadata.
- 9router-go exp v1.9.20-exp.2 / 9RouterX v1.9.0 / 9Router v0.6.3: tidak ada port fungsional batch ini (exp bukan stable; Cursor/backup sudah ada; google-ai-plan tunggu stable).

# v1.13.2 (2026-12-15)

- Fix "Uji semua model" vonis palsu 0/63 (Gemini): model TTS kini dites lewat /audio/speech dengan kind dari metadata (sebelumnya chat completions selalu 400), timeout probe jadi inconclusive "belum dapat dinilai" bukan gagal, tally UI memisah sibuk/timeout dari gagal dan tidak menimpa vonis tersimpan/auto-hide model sehat yang lambat.

# v1.13.1 (2026-12-15)

- Fix batch audit keamanan (lesson 429): tunnel via-proxy dari Host non-loopback/cf-connecting-ip, Devin CLI default summarizer+ask (bypass hanya CLI_DEVIN_ALLOW_FULL_AGENT=1, env secret distrip), headroom strip x-9r-*/cookie/authorization, relay deploy secret per-deploy + blokir target privat, SSRF guard PUT providers + proxy-pools remote, CSRF Origin/Sec-Fetch-Site mutasi, cap body per-route 32MB chat, guardrails outbound enforce tolak stream, search baseUrl klien tidak menerima kredensial provider, getJob anti-traversal, atribusi quota x-goog-api-key/?key=.

- Fix Kiro reasoning kosong: reasoning inline `<thinking>...</thinking>` dari jalur legacy thinking_mode kini diteruskan sebagai `reasoning_content` (sebelumnya dibuang executor, jadi `reasoning_effort: high` menghasilkan 0 reasoning_content). Jalur CreateResponse (/v1/responses) tidak lagi mengirim `reasoning.type: adaptive`/`summary: summarized` yang tidak valid di Responses API — dipetakan ke `summary: auto` agar upstream tidak membuang konfigurasi reasoning.

# v1.13.0 (2026-12-14)

- OmniRoute W22: 6 provider OpenAI-compatible baru registry-only berbayar BYOK (PipeLLM, Genesis/MatrixOrigin, JieKou AI, TokenFactory, TokenPlus, TokenFlux; hasFree false, notice Bahasa Indonesia soal credits/CNY/verifikasi identitas/larangan resale).
- 9router-go v1.9.19 selektif: combo picker (ModelSelectModal) kini zIndex 60 di atas modal induk lewat prop zIndex baru di Modal; /v1/models mengembalikan tools:false eksplisit saat upstream menyatakan tidak support tools. MiniMax-M4 dilewati (id belum terverifikasi live); autoclaw/Azure/free-pi bersyarat tidak diambil.
- 9RouterX #274 adaptasi eligible turns (diff upstream tidak dibaca, bukan port persis): turn gagal tidak lagi mengonsumsi jendela sticky — hitungan consecutiveUseCount akun dikembalikan saat akun dikunci karena gagal, dan rotasi combo round-robin memulihkan state pra-seleksi bila kandidat pertama tidak melayani (fallback menang/semua gagal), dengan guard anti-timpa request konkuren. Rotasi akun sudah persisten DB; state combo tetap in-memory (persist settings ditolak: API sinkron + write per request).
- 9router-pro: HEAD masih pro.35, tidak ada baru.

# v1.12.0 (2026-12-14)

- 9RouterX #269-273 selektif: isolasi kegagalan model dari shared key (klasifikasi scope account vs model — refusal akun mengunci semua model, refusal model tidak menandai koneksi unavailable; auth/quota health tidak lagi mem-poison model selamanya, jendela transien 30 menit), default routing round-robin sticky 5 untuk provider yang belum diset eksplisit (fill-first eksplisit dihormati), preview diff sync model (action preview: new/missing) + nama custom model dipertahankan saat sync, batas konkurensi test-models 6, grouping koneksi provider sekali per refresh di dashboard.
- OmniRoute 053b89ed: 5 provider OpenAI-compatible baru registry-only berbayar BYOK (Nadir, Vispark, Herogpu, Darkbloom, CLF AI Gateway; hasFree false, notice ToS/privasi). Auth state-mutating /v1 dan persist lockout dicek: gate middleware YurRouter sudah wajib API key untuk remote di semua /v1 dan modelLock sudah persisten langsung ke DB, jadi tidak diport ulang.
- 9router-pro: HEAD masih pro.35, tidak ada baru; antrean pro.35 audit diimplementasikan selektif — audit log kini mencatat mutasi API key/combo/provider connection/provider node/settings (nama field saja) + login sukses/gagal, tetap flag-gated securityLog dengan redaksi secret. Menu admin key-IP/combo budgets/autodetect belum diport (risiko lockout/SSRF).

# v1.11.0 (2026-12-14)

- OCR media baru (OmniRoute HEAD 69746b0d, belum rilis): POST /v1/ocr gaya Mistral, 5 provider BYOK ocr-space/llamaparse/datalab/unstructured/nutrient (nutrient digabung entry existing), async job polling same-origin + redirect manual, cap dokumen 10MB + cap body stream + cap respons upstream, free quota native-unit, datalab/unstructured tosAvoid. Fallback akun hanya untuk error kredensial (401/403/429), job berbayar tidak di-resubmit.
- Keamanan 9RouterX #263-268 selektif: semua GitHub Actions di-pin SHA + dependabot github-actions, cloudflared di-pin 2026.12.0 + verifikasi SHA-256 per aset (marker pin darwin, aset tak dikenal ditolak), fix rotation settings kehapus di ConnectionsCard (#268), verdict model re-check inconclusive saat slot busy 429/503-bersinyal (#266, record ok tidak ditimpa), authHint muse-web selaras hatch_sess saja (#264). #267 vision adapter & musat-web sudah ada; supertoken/custom-model modal belum (butuh data upstream).
- 9router-pro pro.35: guard secret termasking GLM/ZCode copy endpoint ditolak sebelum simpan. Menu audit/admin key-IP/combo budgets pro.35 belum diport.

# v1.10.0 (2026-12-14)

- Provider baru OmniRoute (belum rilis stable): Apito (Claude format), Lightning AI (manual-only), TeamoRouter, Uncensored Chat — passthrough models + katalog live; Apito/TeamoRouter/Uncensored ditandai tosAvoid.
- Keamanan 9RouterX #257-262 selektif: insecure TLS retry jadi opt-in (default strict), restore backup menaikkan floor revocation sesi tanpa syarat, rotasi password/TOTP mencabut semua sesi lama, sample JWT_SECRET ditolak, gate SSRF PUT provider-node + import baseUrl (paritas POST), predikat IP kanonis (NAT64/6to4/doc/TEST-NET), CSV formula whitespace, cache key field shaping baru, dispatcher eksplisit dihormati proxyFetch.
- 9router-pro: HEAD masih v0.5.109-pro.34, tidak ada update baru.

# v1.9.1 (2026-12-13)

- Fix reviewer: MITM decode cap zip-bomb via maxOutputLength zlib; Antigravity onboarding timeout 10 detik per fetch, break 4xx, akun berproject cukup sekali.

# v1.9.0 (2026-12-13)

- Upstream 9Router v0.6.2: Antigravity onboard akun tanpa Cloud Code project, Ollama UTF-8 stream, Kimi platform API key ke endpoint Moonshot, Codex GPT 6.3 Astra + identity 0.177.1, MiniMax-M3.1-Flash (CN). Kiro reasoning + Codex queued failover sudah superset; provider baru google-ai-plan/chatgpt-plan/Cursor proxy belum diport.
- n9router v0.4.70: MITM decode body terkompresi (gzip/br/deflate, cap 32MiB, fail-open) sebelum model extraction/Token Rotate; Antigravity plan dahulukan paidTier.
- Keamanan 9RouterX #255/#256: caller-image uc-web/muse-web lewat fetch pinned+capped+magic (SSRF), Kiro region katalog divalidasi ketat, cap body h2c replay 32MiB.
- 9router-pro: HEAD masih v0.5.109-pro.34, tidak ada update baru; fitur pro sudah terimplementasi di 1.8.0.

# v1.8.0 (2026-12-13)

- Prompt injection lengkap: scope global, per-API-key, per-combo, per-provider, per-model, masing-masing on/off sendiri-sendiri, toggle tumpuk (OFF = satu prioritas tertinggi combo > provider > model > API key > global, ON = semua scope aktif berurutan), prepend/append, wire-aware OpenAI/Claude/Gemini/Responses, idempotent saat retry/failover, identitas Claude Code tetap system[0]. Preset tetap diisi operator, tanpa pustaka jailbreak bawaan.
- Cap kuota per API key: harian + bulanan token, USD, dan Rupiah, diatur per key (kosong = tanpa batas), key habis ditolak 429 insufficient_quota sampai reset 00:00 WIB, kurs Rp dari fxRate + override manual.
- Keamanan kredensial: cakupan enkripsi AES-256-GCM diperluas, router key baru hashed SHA-256 di DB (tampil sekali), key lama dual-read lalu migrasi + wajib rotasi, sesi bisa dicabut (logout/logout-all), log ter-redact.
- Fix prioritas 9Router v0.6.1: security deps, lock 429 dilepas saat kuota balik, Token Saver identity-block-first, Codex empty-200/Responses SSE macet jadi 504 routable, OpenCode Go omit stop.
- Performa Rust: parser JSON native O(n²) difix jadi O(n), bench translator naik ~32-37x di body 100 pesan.

# v1.7.0 (2026-12-10)

- Relay Probe di halaman Scan: 84 pemeriksaan standar + 2 opsional (identitas model, token, prompt injection, rantai pasok, streaming) buat deteksi masking/penggantian model; mode ringan screening, komplek baterai penuh, mismatch-kuat hanya bila ≥3 sinyal kuat konsisten gagal. Kunci API uji tidak disimpan/dilog.
- Keamanan: security headers + X-Powered-By hilang, require-login tidak lagi membocorkan tunnel/tailscale URL, SSRF guard caller remote (proxy-test, GitLab, Mimo, provider validate), OIDC anti-downgrade skema, requireLogin=false hanya lokal, changelog XSS escape, preflight CORS eksplisit, cookie Secure + CLI token constant-time, padding konten HP.

# v1.6.5 (2026-12-05)

- OpenCode Free: ganti model contributor yang sudah dicabut upstream dengan katalog free live (Big Pickle, MiMo Flash, DeepSeek Flash, dll).
- Free Pool: `auto/free` selalu punya fallback provider no-auth, jadi tidak lagi gagal "Invalid model format" saat belum ada provider berkoneksi.

# v1.6.4 (2026-12-05)

- Fix OpenCode Free di Android/Termux: binding native wreq-js sesuai platform kini dipasang otomatis ke runtime YurRouter saat install/start.
- Chat: pilihan **Combo / Free Pool (auto/free)** kini muncul langsung di dropdown provider dan otomatis memilih `auto/free`.

# v1.6.3 (2026-12-05)

- Dashboard Svelte diperbarui dari 5.59.2 ke 5.60.2.
- Keamanan JWT dashboard: tidak ada fallback secret hardcoded; secret persisten kosong/terlalu pendek kini diganti secret acak 64 karakter hex dengan permission 600, `JWT_SECRET` di bawah 32 karakter ditolak, dan verifikasi token dikunci ke HS256.
- Fix ikon subset GSUB, layout mobile, performa maskot/service worker, gate kapital path, dan validasi redirect SSRF dari batch sebelumnya ikut dirilis.

# v1.6.2 (2026-12-04)

- Rilis kode pasca-1.6.1: provider free di semua tempat, Rust R6 lewat 5%, Go edge, Svelte/CSS, subset font ikon, audit versi/docs.
- Fix ikon tampil sebagai teks mentah: subset font Material Symbols kini mengambil nama ikon valid dari ligature GSUB font penuh (bukan `index.d.ts` paket, yang tidak sama dengan font-nya) dan ikut memindai ikon registry provider, sehingga 62 ikon terpakai yang hilang dari subset lama (termasuk `expand_more`/`expand_less`) kembali; script gagal keras tanpa menyentuh font lama bila ada ikon tanpa ligature/glyph. Nama ikon registry yang tidak valid diperbaiki (LM Studio, Openference, Openference API, OpenVecta, UnoRouter).
- Guard ikon i18n runtime kini mencocokkan prefix class `material-symbols`/`material-icons` (semua varian sah dilewati, tidak diterjemahkan), ikon diberi pertahanan layout CSS (lebar 1em, tidak melebar/menyusut sebelum font termuat), ikon Svelte disembunyikan dari teknologi bantu, dan regresinya dijaga tes subset font + guard prefix.
- Layout mobile diperbaiki: deskripsi retry-delay dan header Available Models menumpuk rapi di layar sempit, label model Basic Chat terpotong ellipsis (tombol History/Clear tidak lagi keluar layar), grid form Scan satu kolom di HP, tabel Svelte usage/routing bisa scroll horizontal di dalam kartunya.
- Lebih ringan: maskot PNG 239 KB → WebP 7,5 KB (lazy di dashboard), Google Analytics hanya di /landing (dashboard/login bebas gtag), chart PXPIPE dimuat dinamis dengan placeholder anti-CLS, service worker kini benar-benar diregistrasi (cache aset statis saja) dan aset `/_next/static` ber-hash di-cache immutable setahun.
- Keamanan: gate auth tidak lagi bisa dilewati variasi kapital path (`/V1`, `/API/...` kini 401 untuk remote tanpa key, `Vary: Origin` ditambahkan); probe validate provider-node dan cowork MCP memvalidasi ulang setiap redirect (SSRF redirect ke alamat privat diblokir), hanya skema http/https, dan kredensial tidak ikut terkirim saat redirect cross-origin.
- Docs: link FAQ/README `blob/main` → `blob/master`, CONTRIBUTING.md ditambahkan.

# v1.6.1 (2026-12-03)

- Fix restart router balapan supervisor CLI, layout ikon Bahasa/Routing, centang tes model TTL 8 detik, persona inline model/provider/combo.
- Provider free no-auth muncul di semua tempat, Rust R3-R6 lewat 5% bahasa repo, Go edge, Svelte komponen, subset font ikon.

# v1.6.0 (2026-12-03)

- Persona per model/provider/combo, terjemahan Indonesia menyeluruh, konsolidasi duplikat, docs preview interaktif + penjelasan per menu.

# v1.5.0 (2026-12-03)

- PXPIPE aktif, tombol restart router, prompt update CLI.

# v1.4.3 (2026-12-03)

- Fix menu Harga/Pricing keluar dari sidebar: halaman dipindah ke grup rute (dashboard) supaya dapat layout dashboard; rollback legacy /v2/pricing menunjuk /dashboard/settings/pricing.
- Fix klik menu Combo tidak pindah: drawer mobile tertutup kini inert+visibility hidden (link tersembunyi tidak lagi menangkap klik), tombol pin sidebar tidak menelan klik baris nav.
- Fix MITM trust cert di Termux ("env: exec -S"): deteksi Termux, sudo wrapper rusak tidak dianggap tersedia, cert ditulis langsung ke $PREFIX/etc/ca-certificates tanpa sudo, update-ca-certificates dijalankan lewat interpreter eksplisit, shell NSS tidak lagi /bin/bash. Status MITM kini probe endpoint health (server dari instance sebelumnya terdeteksi jalan).

# v1.4.2 (2026-12-02)

- Cli-tools Svelte: konfigurasi manual + panduan per-tool + combo Cowork setara legacy.
- Profile Svelte: impor DB plaintext + bahasa; quota parser semua provider port verbatim legacy.
- ModelPicker: urutan provider = registry, cache reload saat model custom berubah.
- Fix audit D1/D3/D4/D5/D6: non-streaming Kiro/Cursor ke Claude/Responses, [DONE] translate, normalisasi alias free-rankings, SSRF IPv6, checklist Radar.

# v1.4.1 (2026-12-02)

- Svelte /v2: pemilih model proper (modal bersama port ModelSelectModal legacy) di combos/evals/mitm; menu MITM/PXPIPE/Pricing.
- Svelte /v2: cli-tools apply/reset 18 tool; profile SSO SAML/OIDC + alert multi-target + ekspor DB.
- Svelte /v2: quota parser Antigravity + modal jadwal auto-ping; translator editor Monaco lazy-load CDN sama seperti legacy.
- Test: 8 gagal tersisa beres (gemini tool-results ekspektasi basi; NO_PROXY loopback di setup + dispatcher eksplisit relay proxyFetch).

# v1.4.0 (2026-12-02)

- Svelte /v2 parity: 17 halaman baru (combos, quota, traffic, evals, chat+basic-chat, translator, console-log, cli-tools, free-pool, gamifikasi, profile, skills, mitm, proxy-pools, pxpipe, token-saver, pricing) + nav terhubung.
- Test drift: 58 gagal -> 8 gagal (6.473 lolos); fix bug usageRepo hash kunci API, alias nous, translator collapse, cursor dynamic import, proxyFetch seam.

# v1.3.1 (2026-12-02)

## Fixes
- **OmniRoute provenance (original systems, MIT)**: replaced re-implemented copies with OmniRoute cc595e50 originals — the backup-code generator (30-char alphabet without 0/O/1/I/L/U, unbiased byte sampling, bcrypt-only storage), the gamification XP/level engine (`floor(100 * n^1.5)` curve, titles/tiers/rewards; level now shown on the Gamifikasi page), the test-all-models tally (`{ok} of {total} models working`, skipped outcomes with first skip reason), and provider health classification (locked > idle > error > degraded below 95% success > healthy). Attribution recorded in `NOTICE` and file headers; covered by `tests/unit/provenance-omni.test.js`.

# v1.3.0 (2026-12-02)

## Features
- **Test-all-models summary notification**: server-side summary of a provider test-all run, surfaced as a toast in the dashboard.
- **Feature-flag UI**: all 21 pipeline flags are now configurable from the profile page, together with alert webhook targets and a background alert scanner runtime.
- **Dashboard v2 (Svelte)**: notification bell, compact sidebar mode, bulk add-key, and a fuller routing page.
- **Rust native**: `estimateTokens` joins the optional native module (identical JS fallback retained).
- **npm auto-publish workflow**: `.github/workflows/publish-npm.yml` publishes the `yurrouter` package on version tags / GitHub Releases (trusted publishing OIDC or `NPM_TOKEN` fallback; one-time setup documented in the README). `repository`/`homepage`/`bugs` are now permanent fields in `cli/package.json`.

## Fixes
- **SAML metadata (D2)**: `GET /api/auth/saml/metadata` no longer serves SP metadata containing the dummy fallback certificate when SAML is not configured — it returns 404 `saml_not_configured` (gated on `isSamlConfigured`, with the same refusal inside `generateSamlMetadata`).
- **Bundle size**: lazy loading trims the dashboard bundle by ~9.6%.

# v1.2.2 (2026-12-02)

## Features
- **CLI alias**: `yur` now works as a short alias for the `yurrouter` command.

# v1.2.1 (2026-12-02)

## Fixes
- **`yurrouter update`**: new command checks the latest version from the GitHub repo, downloads the release tarball to a temp file, and installs it with `npm install -g <local file>` (works on Termux, whose npm blocks remote tarball URLs). The startup update check now also reads GitHub instead of the npm registry, where YurRouter is not published.

# v1.2.0 (2026-12-02)

## Features
- **Dashboard v2 (Svelte)**: new `/v2` dashboard served from the same origin with the same session gate and per-page `?ui=legacy` rollback — API Keys (with mutations), Usage, Routing, Providers + provider detail (add API key/cookie, enable/disable/test/delete, live models), Endpoint, Settings, Scan, Radar, Free Rankings, and Security Log. Remaining legacy-only flows: provider OAuth/import/bulk-add and SSO/TOTP/webhook/backup settings.
- **Provider catalog**: 402 providers shown (401 registry entries plus web-cookie providers), empty-provider cards with connect/manual-key actions, single + bulk (`nama|apiKey`) add-key modal, and a test-all-models summary notification.
- **Chat pipeline (flag-gated, default OFF)**: per-combo response cache (exact-match), guardrails, RTK compression, Persona rules, GCF encoding, Web Executors, per-API-key fairshare, circuit breaker, Prometheus metrics (`GET /api/metrics`), Telegram/Discord/Slack/generic alerts, MCP tools (`POST /api/mcp`, fail-closed), A2A read-only, and TLS stealth via wreq-js (JA3 fingerprint verified locally; falls back to plain fetch when wreq-js is absent). Flags default OFF and guardrails/fairshare default to shadow mode.
- **Rust native (optional)**: napi-rs crate with tokenizer fingerprint + token estimate, cache hash, percentiles, GCF/RTK cores, and catalog sort, each with an identical JS fallback; not yet proven on Termux/Android arm64.
- **Mobile UI**: notification panel fits the viewport, Free Rankings table scrolls horizontally, Usage grid is a real 2-column layout on phones, compact sidebar mode works on mobile.

## Fixes
- **Packaging**: `jwt-secret`, `machine-id`, and SQLite databases can no longer leak into the release tarball (allowlist negation + pack-time assertion).
- **Tray**: self-heal/postinstall tray no longer runs on Termux/headless hosts.
- **API Keys**: unusable keys show a clear warning with a one-tap fix that previews the allow-list diff before applying.

# v0.5.123 (2026-11-22)

## Features
- **Antigravity**: add Gemini 4 Hydrogen in low/medium/high/xhigh tiers plus a bare alias resolving to high, and track the tiers in the usage quota list; run CONTINUATION hops so a `max_tokens` above 64K can reach 1M output in one turn. Hydrogen is the only Gemini 4 model with an xhigh thinking level, so `xhigh` is advertised for Hydrogen only and downgrades to `high` on Carbon/Argon.
- **Antigravity**: lead every generation request with the official 2.33.0 agent identity inside `systemInstruction`, keeping the client's own prompt after it and skipping the block when the prompt already carries it, so AG MITM traffic is not duplicated.
- **Kiro**: fall back to CreateResponse (`/v1/responses`) when `/generateAssistantResponse` answers 429 `USER_REQUEST_RATE_EXCEEDED` — conversation state, tool results, images, tool specs and thinking config are converted, and both streaming and non-streaming clients keep working (`NINEROUTER_KIRO_CREATE_RESPONSE=auto|always|off`). The bearer token only follows the connection region when it is a Kiro-served runtime region.
- **OpenDesign Go / DeepRelay**: add OpenDesign Go (OpenAI, Anthropic and Responses lanes over one `sk-amr` key, credits parsed as BigInt, quota read through a control key that is stripped from API responses) and DeepRelay (wallet balance, hourly burn rate and best-effort spend history) with quota tracking; Synthetic quota now also reports the subscription, hourly search and weekly pool from `/v2/quotas`.
- **Codex**: add GPT 6.2 Sol and Astra with their `[1m]` variants.
- **ElevenLabs**: offer the current TTS models (v4, v4_turbo, flash v2/v2.5, multilingual v2, v3) and `scribe_v3` for STT, load the TTS list live from `/v1/models` with a 24h per-key cache, honor the OpenAI-style `voice` field, and pass `response_format`, `language`, `voice_settings`, `seed`, text normalization and pronunciation dictionaries through. ElevenLabs 400/404/422 answers stay request-scoped instead of locking the account.
- **NVIDIA NIM**: register the 8 live embedding models and support `input_type` (`query`/`passage`) for the asymmetric ones, with a dashboard select rendered only for models that declare it.
- **Token Saver**: add the REA allow prompt toggle — strips the built-in security-policy paragraphs from CLI system prompts and appends shared REA guidance for every wire format (claude/openai/responses/gemini/kiro); fail-open, idempotent and off by default.

## Fixes
- **Kiro**: identify as Kiro IDE 1.4.154 on inference, token refresh, model catalog, usage, profile lookup and API-key validation — Kiro's client-version gate rejected the old `kiro-ide/1.0.0` / `KiroIDE-0.10.32` identities with "This version of Kiro is no longer supported" (#5613). All callers now share one identity builder, so they cannot drift apart again.
- **Antigravity**: correct the model ids and thinking tiers — Carbon, Argon and Hydrogen default to high and Claude 5.5 to medium, Sonnet/Opus 5.5 gain their `max` tiers, the Gemini 4 Neon family is added, and quota lookups, MITM slots and CLI menus follow the new ids.
- **Antigravity**: align the client identity with the live Hub (2.33.0) and keep the incoming User-Agent shape, so `antigravity/hub/<version>` keeps its `hub/` segment and platform suffix; streaming calls carry `Accept: text/event-stream` again.
- **Antigravity**: stop the fake 429s — remove the seven Hermes Agent prompt lines and rewrite the OpenClaw header that make the backend answer a request-scoped 429 with quota available, classify a bare 429 as a request-scoped 400 instead of quota exhaustion, read upstream error bodies once on the DNS-bypass path, and retry a refused prompt with its system text moved into the first user turn.
- **Antigravity**: resolve the dashboard model list from the per-account `v1internal:fetchAvailableModels` catalog with the Hub fingerprint headers, falling back to the static registry rows.
- **Cloudflare AI**: drop the Workers AI models retired on 2026-11-20 (HTTP 410) plus the ids that never existed in the live catalog, and add the recommended replacements (`deepseek-v4.1-flash-1017`, `gemma-4-26b-a4b-it`, `qwen3.8-27b`, `glm-5.3`, `gpt-oss-120b/20b`, `llama-4-scout-17b-16e-instruct`); add the `clef`, `clef-omni` and `clairic` System One models with a custom `upstreamModelId`.
- **System One**: unwrap Cloudflare's `result` envelope so answers reach clients and usage is recorded for Cloudflare models.
- **Translator**: strip the per-turn `x-anthropic-billing-header` line from system text before it is merged into the cached Claude prompt, so a session's prompt cache is no longer split in two (#5739).
- **Alibaba Token Plan**: add claude/openai transports for `alitp-intl` and `qwencloud` to skip translation, handle the cache accounting pattern in `mergeUsage`, canonicalize usage in `formatDoneLine`, and add 10 models (`qwen4-max`, `glm-5.3`, the deepseek variants) with provider-specific capabilities.
- **NVIDIA NIM**: advertise tools and the 1M window for hosted Nemotron 3 Ultra, which accepts a 1M prompt and completes tool-calling rounds.
- **Kimi**: recognize the `k3.1-pro` and `k3.1-pro-highspeed` Code ids with the K3.1 Pro profile (1,048,576 context, 131,072 output, thinking, vision and video input).
- **Mistral**: emit a string `text_delta` for array content chunks and route thinking parts to `thinking_delta`, so Claude-format clients stop receiving arrays and leaked reasoning; advertise the 1M window for the native Large 4 ids.
- **OpenCode Go**: send `x-opencode-session` on the key-validation probe, derived from the key with SHA-256 and never logged, so wrong keys no longer look valid.
- **Qoder**: sign image uploads over the ASCII multipart length while the body-integrity headers keep describing the binary body, so uploads no longer return 403.
- **Models**: strip a trailing thinking-level override like `(max)` from combo seats before the capability lookup, and add the missing OpenCode free models with a live resolver for their catalog windows.
- **Usage**: format billion and trillion token counts with K/M/B/T units and boundary promotion, so labels no longer overflow the chart axis (#5670).
- **Proxy Pools**: upload the Cloudflare worker as a hand-built multipart body with an explicit boundary and Content-Type, instead of a `FormData` the patched fetch serialized as `[object FormData]` (415); add the missing id on the status filter select.
- **CLI Tools**: configure Pi model input, reasoning and thinking-level maps from `/api/models` caps while leaving unsupported levels unset; offer commandcode and claude live catalogs in the Combo and CLI-tool pickers from one shared provider list.
- **i18n**: translate the leftover Vietnamese quota labels, status messages and auth hints to English.

# v0.5.119 (2026-11-11)

## Features
- **Synthetic**: add Synthetic (`syn`) — OpenAI-compatible upstream on `api.synthetic.new` with the always-on `hf:` models as a static fallback, model passthrough, live model discovery, and a usage tracker reading `GET /v2/quotas`
- **Claude**: add Claude Fable 5.2 ($8/$40) as the Fable flagship and `claude-haiku-5-5` ($0.10/$0.50, 1M/128K); the advertised Claude Code version now auto-tracks the latest npm release (floor 2.1.322, pin with `CLAUDE_CLI_VERSION`), and the dashboard lists live models through the OAuth bearer
- **Antigravity**: add Gemini 4 Carbon in low/medium/high tiers plus a bare alias resolving to medium, and track the tiers in the usage quota list
- **CommandCode**: add `google/gemini-4-carbon` and `claude-fable-5-2`, and resolve the model list from the CLI's live catalog (`GET /provider/v1/models?view=client`) in the dashboard and `GET /v1/models`
- **ClinePass**: add a quota tracker mapping the five-hour/weekly/monthly plan windows into the usage-limits dashboard
- **Proxy Pools**: All/Enabled/Disabled status filter and Shift+click range selection; bulk actions and Select All now target only visible rows
- **Models**: `/v1/models` publishes `thinking_levels`, and opencode settings derive the effort variants from the same source

## Fixes
- **Transport**: keep undici on 7.30.2 — undici 8 requires Node 22.19+, so 0.5.116 crashed every outbound `fetch` on older runtimes (`createZstdDecompress.bind` is undefined below Node 22.15). 7.30.2 carries the same security fixes and the stale-socket/happy-eyeballs transport work.
- **Node floor**: declare `engines.node >= 20.18.1` in both packages (the root manifest had none, the CLI claimed `>=18`).
- **SenseNova**: add `sensenova-intl` provider on `token.sensenova.ai` for international keys (the `.cn` host returns 401 Forbidden for them)
- **Claude**: retire Fable 5.1 from the claude, GitHub Copilot and OpenCode Zen catalogs now that 5.2 replaces it; the capabilities and pricing rows stay so an existing `claude-fable-5-1` config still translates and bills correctly
- **Claude**: rename `tool_reference` blocks when cloaking tools, so tool search stays enabled instead of 400-ing and resending every definition each turn
- **Pricing**: bill gemini-4 models at their real rate ($2/$10 instead of the generic `gemini-*` $0.50/$3.00) across commandcode, antigravity and vertex ids
- **Stream**: emit a single framed `[DONE]` sentinel in passthrough streams instead of `data: [DONE]data: [DONE]` (strict SSE clients errored out)
- **OpenCode**: keep the selected Proxy Pool on the wreq-js transport, with the session cache keyed by proxy so rotation takes effect; retry the free-lane "overloaded" 429 with backoff and drop rejected session ids
- **Qoder**: keep catalog entries marked `enable:false` (still usable in the IDE) and sync upstream display names
- **Codex Image**: send GPT Image edits to the native `images/edits` endpoint, and fall back to `gpt-5.6-terra` when the account rejects `gpt-6-sol` before it locks the model
- **Codex**: advertise Codex CLI 0.167.1 — the backend rejects `0.159.0` identities with 400
- **STT**: build multipart bodies with undici's `FormData` so fetch serializes the file and model fields instead of sending `[object FormData]`
- **Muse Web**: accept Cookie-Editor JSON exports for credentials, normalized on read
- **Fal**: validate new API keys through the model catalog instead of failing with "Provider validation not supported"
- **NVIDIA NIM**: strip the params NIM 400s on, enable `dropClientMetadata`, cap the connect timeout, add the current catalogue, and cool down degraded clusters for 15m
- **Compatibility**: advertise zstd only when the runtime can decode it (Node < 22.15 returns raw compressed bytes)
- **Translator**: always emit `tool_result.is_error` for the Zed Anthropic wire, which 400s without it
- **Translator**: show SearXNG in the combo Web Search model picker by deriving the no-auth list from the full registry
- **Antigravity**: drop `~optional` from tool schemas (400 Unknown name)
- **Quota**: catch a Claude reset missed between auto-ping ticks and retry it after the failure cooldown
- **Routing**: route bare `claude-*` ids to Claude OAuth when no anthropic connection is active
- **Usage**: display Claude `output_tokens` in request details instead of 0
- **Synthetic**: validate keys through `/v2/quotas` (the public `/openai/v1/models` answers 200 for any Bearer value, so a revoked key was stored as valid) and route the Test button through `validateUrl` instead of answering "Provider test not supported"
- **Xiaomi Token Plan**: replace the retired catalog (`mimo-v2.5-pro/flash`, `mimo-v2-pro`, `mimo-v2-omni`, `mimo-v2-tts` and the `mimo-v2.5-pro-claude` alias) with `mimo-v2.6-pro`, `mimo-v2.6-flash`, `mimo-v2.5-asr` and the three TTS variants, whose ids resolve upstream
- **Usage**: show usage for a MiniMax Code desktop lease connection (`authType: "mcode-lease"`) in Provider Limits and the usage route, and forward `authType` through the dispatch so lease mode is detected instead of answering "Usage API not implemented"
- **Dashboard**: replace the custom model capability toggle with an explicit Model type selector (Chat / LLM by default) — enabling Speech to text no longer flips a chat model to STT and drops it from Available Models (#5602)
- **UI**: link explicit input ids to their labels

# v0.5.116 (2026-11-08)

## Features
- **CommandCode**: align data bridge with official CLI v1.88.5 and add credential auto-import
- **Antigravity**: track and display a separate Gemini 4 Argon weekly/session quota
- **Codex Image**: add GPT Image 2.6 models (`gpt-image-2.6-flare`, `gpt-image-2.6-sunburst`)
- **SenseNova**: add `sensenova-6.8-flash` and `glm-5.3`

## Fixes
- **Transport**: claude provider survives DPI-shaped networks (happy-eyeballs, undici 8, configurable TLS curve)
- **Lazy Runtime**: fix lost named exports when loading CJS deps from the runtime dir
- **OpenCode Go**: send Claude reasoning on the Messages transport
- **Codex Image**: use native OAuth image generation safely
- **Thinking**: keep thinking config on OpenAI tool-result turns (#5171)
- **OpenCode Free**: alias "terminal" tool names the free tier 429-rejects (#5319)
- **TTS**: list public voices without dashboard self-fetch auth (#1551)
- **Translator**: retain Claude cache markers for DashScope targets (#2069)
- **CLI**: launcher startup ~2.5x faster via PID-file process handling
- **Gemini**: send concrete MIME for remote images instead of `image/*`
- **Translator**: keep all Gemini tool results and follow-up parts (#2393)
- **Codex Image**: drop `reasoning.effort` on tool requests, surface real upstream errors
- **CLI**: ship `deepseek-pow-hash.js` next to the PoW worker (#5460)
- **Web Fetch**: forward the selected output format to Jina and Tavily (#2239)
- **Kiro**: stop splicing unserved regions into service hostnames; add `KIRO_INTEGRITY_GATE=off`
- **Thinking**: preserve explicit DeepSeek thinking budgets on compat nodes (#5108)
- **Tray**: report a tray that never started instead of claiming success
- **Fetch**: stop reusing dead keep-alive sockets silently dropped by upstream edges
- **CodeBuddy**: preserve client system prompts and sanitize CLI agent identity (intl WAF)
- **OpenCode Go**: use current inference endpoints (`/zen/go/v1` retired)
- **CLI Tools**: Add All Active Models now includes no-auth, alias and custom models (#5449)
- **Runtime**: pass `--global=false` so npm hooks can't create stray global installs (#5443)
- **Dedupe**: drop `tool_reference` blocks naming tools stripped by MCP dedupe (z.ai 400)

# v0.5.112 (2026-10-28)

## Features
- **MiniMax Code**: add lease auth mode that rides the desktop app's sign-in through a named-pipe/unix-socket broker (length-prefixed JSON protocol, broker-owned token refresh — no refresh token held locally since MiniMax tokens are single-use), with a dashboard lease button and usage attribution
- **Nace Drex**: add the `nace` provider to the System One lane with `drex`, `drex-v2.0` and `drex-max`
- **CommandCode**: align request headers with the official CLI 1.88.0 through a shared `commandCodeHeaders` service
- **Codex**: add `gpt-6.1-terra` (responses-lite lane, GPT-6-Lite thinking levels)

## Fixes
- **NVIDIA NIM**: normalize assistant `reasoning` aliases to `reasoning_content` before forwarding, avoiding NIM's duplicate-field 400 when clients send both.
- **Lazy Runtime**: make the on-demand wreq-js/playwright-core installer work inside published builds — fetch `createRequire` at runtime instead of the bundler-stubbed static import, mark the runtime-dir `import()` calls `webpackIgnore` so file URLs are not captured as bundle chunks, anchor npm to the runtime dir with a minimal `package.json`, and wipe + reinstall once when npm exits 0 on a partially-extracted package (#5245)
- **Docker**: bake `wreq-js` and `playwright-core` into the runner image's `node_modules` (builder-stage isolated install) so OpenCode Free resolves without runtime downloads (#5245)
- **Chat**: surface upstream SSE `error` frames in non-streaming responses — answer with the upstream status (4xx/5xx) and message instead of swallowing them into a generic 502
- **Translator**: enforce Gemini protobuf type predicates on schema `items` and `properties` instead of forwarding shapes the upstream would silently mistype
- **Providers**: keep full `LLM|id|secret` (Muse) key strings opaque in bulk-add instead of splitting on the first pipe into name/key, auto-naming them LLM 1, LLM 2, …
- **DeepSeek**: replace the vendored PoW hash implementation with a noble-hashes keccak port (DeepSeekHashV1, SHA3-256 with round 0 skipped), shrinking `deepseek-pow-hash.js` by ~430 lines
- **GitHub Copilot**: apply Claude 5.5 thinking rules to Copilot's dotted model ids (`claude-opus-5.5*`, `claude-sonnet-5.5`) and make `claude-haiku-5.5` adaptive-only on its Anthropic-native shim, whose budget-shaped thinking comes back 400

# v0.5.111 (2026-10-26)

## Features
- **Ollama**: add `ollama-local` TTS provider serving the Phonon family (15 tags, 38 preset voices), normalizing the requested format to wav/pcm, falling back to an installed tag and the `default` voice, and wrapping raw PCM in a WAV header so the dashboard can preview it
- **Ollama**: add `ollama-local` embedding adapter for `/v1/embeddings`, normalizing a saved host that carries a `/v1` or `/v1/embeddings` suffix and sending a bearer token only when an API key is configured; catalog the 14 embedding model families with their dimensions
- **Providers**: add Runcrate (`rc`) — OpenAI-compatible upstream serving DeepSeek, GLM, Qwen and gpt-oss models, validated through `GET /api/v1/billing/balance` because the public `/v1/models` answers 200 for any key
- **CommandCode**: add Kimi K3.1 Pro to the catalog with the upstream id kept verbatim, riding the existing NDJSON `/alpha/generate` lane
- **OpenCode Go**: add Kimi K3.1 Pro on the chat lane with vision/video input, 1,048,576 context, 131,072 max output and dedicated K3 pricing

## Fixes
- **CLI Tools**: stop the Pi card from resetting every `contextWindow`/`maxTokens` in `~/.pi/agent/models.json` on Apply, add per-model context-window and max-output selectors, and sanitize corrupt cap values instead of writing them back
- **CLI Tools**: treat `name === id` as unset on Apply so a hand-edited Pi model label is no longer overwritten
- **OpenCode**: normalize a caller tool that collides with the OpenCode fingerprint in place (keeping the caller's name and adopting the fingerprint schema) instead of aliasing it to `<name>_client` and restoring it on the response (#4971, #5011)
- **OpenCode Free**: restore the free tier by sending the TLS ClientHello the upstream accepts (via optional `wreq-js`, fail-open to native fetch), minting session ids from the current time instead of a sha256 digest, and always pairing the CLI `<env>` system marker with a declared tool list
- **OpenCode Free**: cap the published context window of `oc/deepseek-v4.1-flash-free` at 330k so clients compact before the backend's limit (#5097)
- **Translator**: convert `image_url` parts inside `role:"tool"` messages to Claude image blocks instead of forwarding them verbatim and failing with a 400 (#5125)
- **Headroom**: compress only text leaves and copy them back into the original fields, preserving native Claude documents, tool-use ids/inputs, tool results, signed thinking, citations and cache controls (#4670)
- **DeepSeek**: send `deepseek-flash` upstream for `deepseek-v4.1-flash`, whose catalog id the API rejects (#4940)
- **Claude**: keep adaptive thinking for Haiku 5.5 and downgrade to `enabled/10000` only below major version 5 (#5183)
- **Thinking**: keep `reasoning_effort: max` for GPT-5.6 / GPT-6 served through OpenAI Compatible nodes instead of clamping it to `xhigh` (#5186)
- **Codex Image**: drive the `image_generation` tool call from `gpt-6-sol` instead of the legacy `gpt-5.6-terra` host, and add `cx/gpt-6-sol-image`; drop the `gpt-5.6-{sol,terra,luna}-image` aliases they supersede
- **Capabilities**: match `*gpt-6*image*` before the generic `gpt-6` family pattern so `gpt-6-sol-image` resolves as an image model instead of inheriting the chat caps (vision/reasoning/1.05M window) and losing `imageOutput`

# v0.5.109 (2026-10-23)

## Features
- **Combos**: add Smart Router (System One) evaluation with adaptive session stickiness (Smart Switch, Strict Lock, Per-Turn) to retain prompt cache; introduce SmartPolicyModal and System One router picker in dashboard (#4975)
- **Combos**: add search box for combo list with case-insensitive filtering by name and model IDs, filtered count, clear action, and selective bulk actions (#9b4ea9e)
- **Image & MITM**: support reference image inputs (base64 and data URIs) for Gemini and Antigravity image generation; ensure MITM directory is auto-created on startup (#4981)
- **Web Providers**: add web provider executors (`deepseek-web`, `gemini-web`, `muse-web`, `chatgpt-web`, `uc-web`, `veoaifree-web`), shared browser pool (`browserPool`), TLS impersonation via `wreq-js` for `grok-web`, lazy runtime installer for Playwright/wreq-js, and browser session cookie capture (#38a0c44)
- **Providers**: add SenseNova provider support (`sensenova-6.8-flash-lite`, U1.5 image models) with image configuration options and connection validation (#5079)
- **Ollama**: support System One decision models (`clef`, `clef-flash`) with host path normalization (#4731)
- **RTK**: support user-authored custom system prompt injected across OpenAI, Responses, Claude, Gemini, and Kiro request shapes (#8a84204)
- **STT**: add Codex OAuth transcription provider (`cx/transcribe`), reusing existing Codex OAuth chat connections with 24 kHz PCM16 WAV conversion and bounded private temp files (#5074)

## Fixes
- **CodeBuddy**: send the plugin's request/conversation id headers (`X-Request-ID`, `X-Conversation-ID`, `X-Conversation-Request-ID`, `X-Conversation-Message-ID`) on CN and intl chat requests — without them the gateway's channel check rejects every call with `400 / 11128 "request illegal"`
- **CodeBuddy**: align the `#5024` backoff tests with the current request-scoped contract — `checkFallbackError` reports `requestScoped: true` for unclassified 4xx, and a combo now advances past a malformed CodeBuddy body instead of stopping on the first member
- **Combos**: advance past request-scoped 4xx rejections (validation, unsupported parameter, context overflow) instead of terminating combo (#5057)
- **Combos**: fall through to next member when streaming response returns HTTP 200 but produces zero content frames (#ca7b540)
- **Combos**: try next model when provider returns HTTP 400 for insufficient credits or balance too low (#4713)
- **Antigravity**: dynamically resolve unadorned models to tiered variants from client `reasoning_effort` (#82aeb90)
- **Antigravity**: update User-Agent to `hub/2.24.0` resolving HTTP 404 on Gemini 4 Argon; add `gemini-4-argon-medium` and `gemini-4-argon-low` tiers, including them in quota tracking (#4816)
- **OpenCode**: send `reasoning_effort` instead of `thinking` object for `glm-5.3-flash-free` to prevent upstream 400 rejection (#32c5f30)
- **OpenCode Free**: honor `low|high|max` reasoning efforts for `oc/deepseek-v4.1-flash-free` instead of collapsing `low` to `high` (#313559f)
- **OpenCode Free**: full reasoning support for `oc/mimo-v2.6-flash-free` across plain OpenAI `reasoning_effort` enum and SSE aggregation / translators (#b833128)
- **Transports**: allow transports to declare thinking format; nest `reasoning:{effort,summary}` for OpenCode Go and Muse on `/responses` routes (#3014)
- **Streaming**: synthesize missing `id` on streamed tool-call fragments so strict OpenAI clients do not abort (#4992)
- **Streaming**: restore original caller tool names on OpenAI passthrough path when renamed by OpenCode fingerprinting (#4986, #4994)
- **DB**: strip NUL bytes from bound strings across all SQLite drivers to prevent write errors or truncation on raw binary values (#5055, #4917)
- **Usage**: support `/api/balance` for Ollama Cloud quota tracking (session 5h, weekly 7d resets, allowance/credits) (#5026)
- **CommandCode**: resolve short plan IDs (`go`, `individual-go-v1`) with 10-credit cap, colored percentages, and dedicated `/alpha/whoami` connection probe (#4a76b8d)
- **CodeBuddy**: back off and advance combo on international connection errors (HTTP 400 "request illegal" / "conversation id missing") (#5024)
- **Codex**: skip ChatGPT Free accounts for image generation and use Go-compatible `gpt-5.6-terra` main model (#b08f12d)
- **Qoder**: treat 10605 queue capacity signals as transient rather than billing blocks; add static model config for Sonus/Cantus; restore `PROVIDER_CAPABILITIES` table (#2720cd2)
- **Capabilities**: advertise 500k context window for Grok 4.7 matching upstream limit (#b065531)
- **GitHub**: refresh Copilot fallback model catalog with current models and set default fallback to `gpt-5-mini` (#dbdbb64)
- **OpenAI**: strip and rename `max_tokens` to `max_completion_tokens` to prevent 400 rejections on modern models (#7c42d8f)
- **Kiro**: normalize Anthropic model IDs and snapshot dates to Kiro-accepted upstream aliases; fix MiniMax casing to `minimax-m2.5` (#3ce2b82)
- **Headroom**: compress native Gemini, Antigravity, and Responses tool output text (#4070)
- **Headroom**: support native CommandCode requests stored under `params.messages` (#4552)
- **Security**: bump `undici` to 7.30.1 and bind Headroom port to `127.0.0.1` in docker-compose.yml (#08ef047)
- **Docker**: pin `node:22.23.4-alpine` and `.nvmrc` to address October 2026 security CVEs (CVE-2026-111497) (#32a064e)
- **Dependencies**: upgrade Monaco editor to 0.57.0 (DOMPurify 3.4.15) and pin CDN loader copy (#5883110)
- **Dashboard**: clarify API Key Created modal guidance that keys can be viewed or copied later from the list (#a3ca2f9)
- **Media Providers**: keep connection card for OAuth providers with API-key media lanes (#00dd3df)
- **Search**: reset regex state between model matches in search filters (#5853a88)
- **Pi Settings**: declare `existingProvider` before use in POST handler to prevent ReferenceError 500 (#342ecb0)
- **Tests**: triage master test suite (GLM-5.2 effort, gpt-6.1-sol codex capabilities, image SSRF mocks, refresh known-fails) (#b6a9ca4)

# v0.5.104 (2026-10-15)

## Features
- **Gemini**: add Gemini 4 Argon (`gemini`/`vertex`, plus a `high` tier on Antigravity) — non-dismissible gemini-level thinking, 1M context, Vertex defaults to `global` location
- **Usage**: Cursor IDE quota via DashboardService (spend + request buckets) (#4689)
- **Cursor**: resolve Auto (Server Picks) to the account's default agent model (#4692)
- **Quota**: anchored auto-ping schedule at fixed local times with timezone/DST support and schedule modal (#4848); unify mode selection into a 3-way toggle, default timezone to local, bring schedule config to the quota page
- **Providers**: add Nous Research OAuth + free-tier provider
- **UI**: model picker regex/negation search, Select/Deselect All, provider filtering, and per-provider wildcards

## Fixes
- **Streaming**: fill a missing `id` on streamed tool-call fragments so strict OpenAI-compatible clients stop aborting the turn with "Expected 'id' to be a string" (#4992)
- **OpenCode**: restore the caller's tool name on the openai→openai passthrough path, so a fingerprint-renamed tool (`read` → `read_client`) no longer reaches the client as a tool it never declared (#4986, #4994)
- **Nous**: add missing attribution tags to API-key requests through compatible Chat Completions connections, preserving caller tags and identities (#4745)
- **Cursor**: recover long sessions from empty AgentService turns (#4690); hold strictProxy on the AgentService h2 path (#4696)
- **OpenCode**: encode inverted timestamp in translated session IDs so non-OpenCode clients pass Zen free-tier checks (#4780); inject `reasoning_content` placeholder for Zen multi-turn chats (#4805); move free tier to `/inference/v1` with the v2 client fingerprint (#4842)
- **OpenCode Zen**: use attested free-tier identity for `-free` models on keyed lane (#4784)
- **OpenCode Go**: route `claude-haiku-5-5` to `/messages` with adaptive thinking (#4727); drop `response_format` for the deepseek family (relay rejects with a bare 400)
- **Capabilities**: add missing OpenCode Free reasoning entries (space-bunny & co) so `reasoning_effort` stops being silently stripped; advertise PDF input for current Claude models (#4761)
- **Combos**: fallback when a model returns HTTP 200 with zero usable content (#4750)
- **Qoder**: surface add-on (free-credit promo) quota in the quota tracker (#4758)
- **Translator**: return Claude messages for forced SSE JSON responses (#4789)
- **Vertex**: honor API-key project/location for Gemini 4 Argon (#4821)
- **GitHub**: route Copilot embeddings to `api.githubcopilot.com` (#4793)
- **Codex**: drop retired gpt-5.5 from registry, image, and auto-ping; CLI preset default to `gpt-6.1-sol`
- **Gemini**: drop sampling params and order functionResponse-last for Gemini 4 (#4802)
- **Models**: expose no-auth free providers in `/v1/models`; prune custom models on node deletion
- **Usage**: token fallback for `input_tokens` rows in 24h/today stats; stable key masking
- **Dashboard**: unclip proxy dropdown and tooltips via body portal

# v0.5.99 (2026-10-08)

## Features
- **Antigravity**: refresh model catalog with Gemini 3.8 Flash (High/Medium/Low), Gemini 3.6 Flash, and Gemini 3.1 Pro High; remove deprecated 3.5/3-flash models; update MITM default to `gemini-3.8-flash-medium`
- **Antigravity**: add Claude Sonnet 5.5 and Opus 5.5 support with reasoning effort variants, pricing, and family quota routing
- **Bedrock**: add Amazon Bedrock (`bedrock` and `bedrock-xai`) provider with static keys, AWS SSO profiles, native SigV4 signer, and shared EventStream decoder (#4157)
- **Hermes**: per-profile configuration across API, Dashboard card, and CLI menu with bulk apply, scoped reset, and auxiliary roles (#4660)
- **Hermes**: audio transcription via 9router — an "Audio STT" toggle in the card points the profile's `stt.openai.base_url` at `/v1/audio/transcriptions` with an STT-kind model picker (#4763)
- **API Keys**: per-API-key access control — restrict keys to allowed combos and models via interactive modal
- **ElevenLabs**: add Scribe speech-to-text support (#4537)
- **Proxy Pools**: add Netlify serverless relay proxy pool with digest-deploy API and dashboard management modal
- **Providers**: add MiniMax Code (`mcode`) credits provider
- **System One**: support Cloudflare AI `clef-flash` endpoint
- **Codebuddy CN**: sync catalog with 2026-09-30 server config
- **Dashboard**: open 9Remote sidebar item directly to website

## Fixes
- Avoid Headroom compression warnings caused by large unchanged tool schemas (#4809).
- **Dashboard**: fix mobile layouts for API Keys card (alignment, code wrap), header breadcrumbs (overflow collision), model chips (full width, break-all), and Claude CLI settings
- **Gemini**: do not treat properties map as schema node when tool parameter is named `properties` (#4620); rename `$ref` keys in `functionResponse` payloads
- **Translator**: uniquify duplicate `tool_call_ids` for Gemini (#4532)
- **Capabilities**: mark GLM-5.3 as unable to disable thinking (#4656); correct GLM-5.2/5.3 context window to 1M (#4544)
- **Combos**: show compatible node models in picker without an active connection (#4659)
- **CLI**: take `connect` models from server; add `show`, `--save`, Pi and Oh My Pi; store full model IDs in TUI combos
- **Kimi**: route Responses clients to Kimi Code `/responses` endpoint
- **Cursor**: forward reasoning effort to AgentService Run; reject empty turns without successful stop
- **Codex**: preserve explicit tool strict flags; track exact image token usage
- **Ollama**: report `prompt_eval_cached_count` as cached tokens in usage tracking
- **Muse**: route Responses-only models to declared transport and nest reasoning effort
- **TTS**: accept server model and voice in self-hosted example

# v0.5.95 (2026-10-01)

## Features
- **Hermes**: sync the auxiliary role picker with Hermes 0.21.5 (`hermes_cli/config_defaults.py`) — add TTS Audio Tags, Triage Specifier, Kanban Decomposer, Profile Describer, Review and Goal Judge; drop Web Extract, which stopped calling an LLM
- **CLI**: Hermes profile selection in the settings menu — per-profile status header, Quick Setup and Reset scoped to the picked profile, plus "Apply to All Profiles"
- **Dashboard**: per-profile Hermes config — profile selector with status dots and run command, Apply/Reset scoped to the selected profile, per-profile Manual Config paths, and an "Apply to All Profiles" action
- **Hermes**: profile-aware settings API — target a profile with `?profile=`/body, list them via `GET /api/cli-tools/hermes-profiles`, and apply endpoint + API key to every profile in one call (`applyToAll`)
- **Providers**: add Meta Muse provider with OAuth login and model catalog; add v1m System One provider
- **GLM**: add Z.ai OAuth login to GLM Coding (dual-auth)
- **Codex**: add GPT-6.1 Sol; expose 1M context variants for GPT-6 and GPT-5.6; add gpt-daybreak/reserve models and route bare `gpt-5.x`/`gpt-6.x` slugs to codex
- **Claude**: add Claude Sonnet 5.5 (plus `claude-opus-5.5` models in the Kiro registry)
- **CLI**: add `connect` command for remote 9Router servers
- **Providers**: per-provider custom header overrides from the registry
- **Agnes**: seed the 2.5/3.0 model ids in the registry
- **Usage**: sync `?provider=` URL param with provider filter for bookmarkable deep links (#4395)
- **Dashboard**: drop NEW badges in sidebar, mark 9Remote as HOT

## Fixes
- **Hermes**: stop breaking the config write when an earlier save left the `model: ""` sentinel behind (duplicate-key handling in `config.yaml`)
- **Claude**: preserve intentional prefill from non-messages[] source formats; keep a trailing user turn so cleanup never yields assistant prefill
- **Claude**: cache a tool loop's final tool results with the 4th breakpoint
- **Claude**: resolve Sonnet 5.x to adaptive thinking so no forged thinking placeholders are sent; inject unsigned thinking placeholders for opencode-go DeepSeek `/messages` (#4436)
- **Thinking**: add `xhigh` to claude-adaptive thinking levels
- **Claude**: keep a user turn whose only block is `container_upload`
- **Capabilities**: publish real GPT-6/GPT-5.4+ context windows and combo token limits
- **Responses**: wait for real usage before emitting `response.completed`, bounded by a 3s watchdog
- **Codex**: stop refresh-token reuse that logs accounts out on auto-ping; preserve hosted web search on GPT-6 Sol/Luna; remove ghost models
- **Grok CLI**: send Grok CLI 1.0.44 so proxy stops returning HTTP 426
- **Proxy**: auto-fallback to insecure TLS on self-signed cert errors; hold strictProxy when no proxy resolves
- **Translator**: strip `errorMessage` and other non-standard schema keywords from Gemini tool schemas; dedupe same-name tools for DeepSeek models (#3333)
- **Codebuddy**: parse the 6004 rate limit error and extract `resetsAtMs`; forward `recurring` for codebuddy-intl quota packs (#4422)
- **CLI Tools**: replace `sk_9router` placeholder with first active dashboard API key
- **Dashboard**: exclude hidden providers from usage stats provider list
- **Capabilities**: add deepseek-v4-1-flash vision alias; add zed to live catalog providers

# v0.5.91 (2026-09-26)

## Features
- **Web Search & Fetch**: add TinyFish Search and Fetch with one API-key connection, normalized results, and official provider icon
- **Providers**: add Token Harbor provider and four OpenAI-compatible aggregator providers (dahl, atria, agnes, bai)
- **Claude**: forward `x-claude-code-session-id` on OAuth requests; merge client `anthropic-beta` flags and forward rate-limit headers; return thinking text to OpenAI-format clients
- **Codex**: add GPT-6 Sol and Luna support
- **CLI Tools**: support multiple model profiles for Codex CLI
- **Hermes**: multi-role model config (delegation + auxiliary slots)
- **OpenCode Go**: complete the Go catalog (40 models) with auto-fetch + family endpoint regex
- **Usage**: show and redeem free limit resets for cc accounts
- **Cline**: expose the `cline-free/*` tier and price it at zero
- **Combos**: display vision adapter models in an ordered table view

## Fixes
- **Claude**: decloak tool names when `toolNameMap` misses (#4342); update spoofed cli version to 2.1.280 to support Opus 5.5
- **Providers API**: make POST `/api/providers` O(1) and refuse silent key overwrite (#4350)
- **Capabilities**: stop caching the catalog source per module copy (#4351)
- **OAuth**: stop Zed paste-token crash and add IDE auto-import (#4359)
- **Dashboard**: resolve combo limits with the server's capabilities (#4360); lazy-load charts and `marked`, preload in background on idle
- **Responses**: carry the streamed output items in `response.completed` (#4307)
- **STT**: dispatch live-API-only Gemini models over the Live WebSocket transport (#4006)
- **Gemini**: guard terminal model turns and unresponded functionCalls in `normalizeGeminiContents`
- **Command Code**: replay raw byte chunks to preserve all NDJSON lines
- **Translator**: stop emitting empty `<think>` markers into OpenAI content
- **CLI Tools**: refresh Codex settings after apply (#4347); keep existing `ANTHROPIC_AUTH_TOKEN` when applying Claude settings
- **Tray**: native arm64 macOS menubar binary, no Rosetta required
- **CLI**: filter model selector by active connections and noAuth providers
- **Usage**: key live byApiKey stats by full api key to prevent team-key collision and preserve API key usage attribution
- **Tailscale**: cap enable-flow health wait at 20s

# v0.5.86 (2026-09-23)

## Features
- **Xiaomi MiMo**: server-assisted desktop login for headless/Docker deployments, five account clusters (cn/sgp/ams/ru/in), and v2.6 pro/flash/pro-ultraspeed models with dual-route (account service vs. cloud API)
- **Claude**: add Claude Opus 5.5 support
- **i18n**: translate React text rewrites via characterData mutation observer

## Fixes
- **Proxy Pools**: keep request headers intact through Vercel/Cloudflare/Deno relays (spreading a `Headers` instance yielded `{}`, dropping auth and content-type)
- **Xiaomi MiMo login**: keep the session in the httpOnly cookie only, require dashboard auth on the proxy branch, and stop forwarding authorization headers upstream

# v0.5.85 (2026-09-22)

## Features
- **System One**: add `/v1/systemone` decision endpoint for Jev models (OpenCode Zen and OpenRouter lanes), wire into sidebar and Media Providers page with interactive probe testing
- **CLI Tools**: add dynamic configuration, settings APIs, and official logos for Pi, OMP, Crush, ForgeCode, Smelt, and CodeWhale
- **Analytics & Usage**: add Requests mode, provider/model breakdown charts, All Time period filter, and refined overview cards
- **Combos**: add Cursor/Claude Default presets; support bulk select/delete and bulk strategy changes (Fallback / Round Robin / Fusion)
- **Model Capabilities**: expose model capability metadata on `/v1/models` and aggregate capabilities across combo targets
- **OpenCode Zen & MiMo**: add OpenCode Zen (`opencode-zen`) provider with free-tier fingerprint; switch default vision fallback to MiMo V2.6 Flash Free
- **Qoder CN**: add `qoder-cn` provider for qoder.com.cn with OAuth flow, COSY protocol, and CN gateway routing

## Fixes
- **Translator**: map Claude `refusal` stop_reason to `content_filter` and surface explanation; strip replayed reasoning fields for Groq, Mistral, and Cerebras (#4220)
- **Antigravity**: drop requestType `agent` to avoid false 429 `RESOURCE_EXHAUSTED`; separate weekly and short-window (5-hour) quotas and deduplicate dashboard rows
- **Responses API**: report usage on `response.completed` so clients can auto-compact (#3432)
- **Hugging Face**: migrate to Inference Providers router (`router.huggingface.co`), expand image models catalog, and add STT route
- **Qoder**: prevent signed request replay (`403/103 Duplicate request`), handle code 110 billing blocks, and preserve upstream SSE error status
- **Performance**: bound usage `lastUsed` scan to a 2-day window; map large budget tokens to `max` reasoning tier
- **Docker**: publish verified multi-platform images (linux/amd64 and linux/arm64) with configurable apk build mirrors

# v0.5.81 (2026-09-18)

## Features
- **Xiaomi MiMo**: merge MiMo Desktop support into `xiaomi-mimo` with dual auth (API key + Desktop/OAuth session), Preview models support, and encrypted-callback OAuth flow
- **Claude Code**: add 1M-context toggle (`[1m]` marker) and drive `CLAUDE_CODE_AUTO_COMPACT_WINDOW` directly from the dashboard
- **Models**: add DeepSeek-V4.1-Flash to DeepSeek provider, CodeBuddy-Intl, and Ollama (`deepseek-v4.1-flash:cloud`); enable `low`..`max` reasoning effort levels and vision capability for DeepSeek-V4.*
- **i18n**: integrate Persian (fa) translation

## Fixes
- **Cursor**: stop AgentService empty turns (`OUT 0`) and silent hangs — fold system prompts instead of `custom_system_prompt`, send `ModelDetails`, read Composer/Grok `thinking_delta`, ack request-context without echoing MCP tools, and reject IDE execs so the model can continue
- **RTK**: for Cursor, compress source-format `tool_result` / `role:tool` **before** translation — its translator rewrites those shapes, so post-translate compression missed them. Other providers keep the post-translate pass unchanged
- **OpenCode / OpenCode Go**: resolve 403 `FreeTierError` and 429 rate limits with canonical session format, valid User-Agent, and stable upstream session reuse; force stream and declare `forceStream` for free-tier SSE aggregation; cloak decoy tools, normalize Muse Free tool choice, and strip prior reasoning items on Responses models; route Union Alpha via Messages API
- **Kiro**: preserve underscores in tool names (`mcp__server__tool`) and restore client tool names in responses; use neutral placeholder for tool-result-only turns; forward tool-result images
- **Stream**: report aborts after HTTP 200 in-band (per-format error frames) instead of closing silently
- **Command Code**: preserve images and `reasoning_effort` on `/alpha/generate`; retry transient stream errors and avoid fake stop chunks; add Quota Tracker support
- **Zed**: harden OAuth lifecycle (preserve `systemId`, renew proxy timeout), support live model resolution, and lower display priority in OAuth list
- **Antigravity**: scope cached thought signatures to model family; strip Claude Code billing headers from system prompts; sanitize Hermes system identity
- **Codex**: route bare `codex-auto-review` requests to the Codex provider (#4135)
- **Auth**: do not cool down an account for request-scoped 4xx errors
- **Usage**: improve DeepSeek credit balance display as currency credit instead of 0/total quota bar
- **Model Catalog**: scope synced catalog to gateways and declare vision capabilities for DeepSeek V4.1-Flash IDs

# v0.5.75 (2026-09-10)

## Features
- **Video**: add OpenRouter and Vertex AI (Veo) video generation on `/v1/videos/*` via a provider adapter layer; poll requests resolve their provider from `x-connection-id` or `?provider=`
- **Antigravity**: add weekly quota tracking (Gemini weekly / Claude & GPT weekly) and free-tier handling from `retrieveUserQuotaSummary` (#3892)
- **Codex**: add GPT Image 2.5, Flare and Sunburst image models with multi-image support; add the same ids to the OpenAI catalog
- **Qoder**: surface usage to all clients and stop inlining large attachments — images upload through `/api/v2/image/upload` like qodercli, oversized file blocks become stubs, context tier auto-escalates
- **OpenCode Go**: add newly published models (glm-5.3, kimi-k3, deepseek-flash, longcat-2.0, hy4-preview, hy3 on chat/completions; qwen3.8-max, qwen3.8-flash on `/messages`; grok-4.6, gpt-5.6-luna on Responses) and list `deepseek-v4.1-flash` first in the catalog
- **CLI tools**: group the model selector by provider with full-text search and manual custom model ID entry
- **CodeBuddy-CN**: replace `deepseek-v4-flash` with `deepseek-v4.1-flash`

## Fixes
- **Tools**: scope Claude tool type defaulting to gateways declaring `requireClaudeToolType` — the global default broke Anthropic-compatible endpoints that only accept the legacy typeless tool shape (#3905)
- **Claude**: cap re-anchored `cache_control` at the 4-marker budget so a spent budget no longer 400s and triggers a full combo failover; wrap bare single-object content turns before the mid-conversation-system fold
- **Cline / Airforce**: unwrap the `{"success":true,"data":…}` envelope on non-stream chat completions (#3644); add the live Cline/ClinePass model catalog and refresh Airforce free models
- **Cline**: stop `workos:`-prefixing ClinePass API keys (401 on every request, #2333) and add clinepass token refresh
- **Kiro**: never send a top-level `systemPrompt` (`400 REQUEST_BODY_INVALID`); route requests through current runtime surfaces (#3776)
- **Codex**: strip Unicode-property tool schema patterns the validator rejects (#3922); restore the `Version` header and single-source the CLI version
- **DeepSeek**: keep Anthropic-only tool types when forwarding to `/anthropic/v1/messages`
- **Qoder**: drop the Responses usage plumbing from shared translator/handler code, which changed token accounting for every provider, not just Qoder
- **Antigravity**: normalize contents and handle intermediate tool responses; protect the OAuth token-refresh path from Google anti-abuse rate limits (#3813)
- **Providers**: clear stale connection health state (`modelLock_*`, `backoffLevel`, `rateLimitedUntil`, `errorCode`) when a connection is re-validated (#3810, #3830); remove the duplicate `qwen` provider that shadowed `alims-intl`
- **Video / Vertex**: reject job ids and model ids that would escape the request URL path (SSRF)
- **Usage**: parse the Fable weekly limit from `limits[]` instead of fabricating a row (#3847)
- **Auth**: set a 24h `maxAge` on the dashboard session cookie

# v0.5.69 (2026-09-05)

## Features
- **Codex**: add GPT 6.0 Astra (`gpt-6-astra`) with vision, thinking and search capabilities
- **Usage**: add Claude Fable quota tracker support with weekly window normalization (`weekly fable (7d)`)
- **Dashboard**: group Antigravity Gemini and Claude quotas in Quota Tracker, prune stale hidden keys
- **OpenCode Go**: add `muse-spark-1.3-contributor` model and support parallel tool calls on Responses path (#3819)
- **Providers & Models**: align CodeBuddy-CN catalog/capabilities with server config; add GPT-5.6 Sol, Terra, Luna image aliases on Codex (#3806); refresh Qoder catalog with capability mapping and image pass-through
- **CLI tools**: replace Copilot MITM with VS Code extension setup guide
- **Gemini**: persist and replay `thoughtSignature` scoped by session namespace

## Fixes
- **Claude**: normalize adaptive auto effort (`output_config.effort`) (#3792)
- **Antigravity**: prevent Google anti-abuse rate limits during multi-account refresh (#3813)
- **Anthropic-compatible**: forward Claude beta flags to nodes fronting Anthropic (#3797)
- **Dashboard**: dynamic mode label for local/remote detection (#3801)
- **Codex**: format reset credit API errors cleanly (#3778)
- **Security**: guard cowork MCP tools probe against SSRF (#3783)
- **OpenCode Go**: track OpenCode Go quota (#3791) and send stable session headers (#3800)
- **Logger**: suppress noisy background token refresh logs
- **CLI**: export packed `.tgz` directly into workspace root instead of parent directory

# v0.5.65 (2026-09-03)

## Features
- **Fetch**: add Ollama Cloud web fetch provider
- **Gemini / Antigravity**: add Gemini 3.8 Flash support and bump IDE fingerprint to 2.11.0
- **Claude**: add Claude Fable 5.1 support (adaptive thinking with `output_config.effort`), bump Claude Code fingerprint to 2.1.258 for new-model access
- **Providers**: add client-side status filter (All / Active / Inactive / No connection) on the Providers dashboard; add max height and scroll for connection list
- **Providers & Models**: streamline tokenrouter model catalog down to 22 flagship/newest models and add missing provider icons; refresh Codebuddy-CN catalog (add hy4-preview/hy3/glm-5.3/kimi-k3-1, drop EOL glm-5.0/glm-4.7)
- **Models**: capability toggles (vision, reasoning) when adding custom models with upsert and live caps refresh
- **CLI tools**: support saving and managing custom API key presets
- **Quota**: add usage and rate-limit tracking for Groq via `x-ratelimit-*` headers
- **i18n**: complete Indonesian translation (1391 keys)

## Fixes
- **Security**: close SSRF guard bypasses in `ssrfGuard.js` (alternate IPv6 encodings, hostname trailing dots, wildcard DNS resolution check, safe redirect handling) (#3714)
- **Model markers**: strip the `[1m]` context marker Claude Code appends to model names (`claude-opus-5[1m]`) preventing model resolution failures (#3690)
- **Claude**: drop `server_tool_use` blocks carrying foreign IDs to avoid Anthropic 400 rejections; never anchor cache breakpoints on `defer_loading` tools (#3567)
- **Antigravity**: strike-break optimistic quota readings that keep 429ing by blocking the connection+model pair for 15m after 3 strikes (#3681); preserve client identity on model catalog requests (#3414)
- **Auth**: protect root `/responses` rewrite requiring API key validation in dashboardGuard
- **Chat & Docker**: return 503 Service Unavailable when all credentials are rate-limited; explicitly bundle `node-machine-id` into standalone Docker runtime image
- **OpenCode**: route Muse Spark models to `/zen/v1/responses` and declare vision support; filter inactive free model
- **Kiro**: preserve inline images as OpenAI-compatible `image_url` parts in OpenAI MITM; remove redundant top-level `systemPrompt` from payload
- **Usage**: read Responses-shape `cached_tokens` in `extractUsageFromResponse` for non-streaming traffic
- **Models**: support single model lookup with provider-prefixed IDs (e.g. `cc/claude-sonnet-5`)
- **Translator**: route Gemini thinking through `reasoning_effort` on OpenAI-compatible wire; convert `prefixItems` and ensure array items in Gemini schema sanitizer
- **UI**: apply persisted theme before first paint to prevent flash on reload; translate combo vision adapter label

# v0.5.59 (2026-08-29)

## Features
- **Search**: new web search providers — Antigravity (Google Search grounding
  on the existing OAuth account pool, citations keyed and merged by URL) and
  Xquik (X search with `x-api-key` auth, cursor pagination, credit-based
  usage), both on `POST /v1/search`. Based on #3437 by @Nautilaceae
- **Search**: ollama-search and zai-search borrow a chat provider's API key
  instead of requiring their own connection, driven by a new
  `credentialFallback` registry field. zai-search later folded into the `glm`
  provider itself so the web search page shows the shared connection
- **Models**: daily background sync of model capabilities from models.dev —
  modalities keyed by model id (majority of sources must declare one),
  context/output limits keyed by provider + model, strictly additive and
  sitting below the hand-written tables. ETag + mtime cache, 60s startup
  delay, `MODEL_CATALOG_SYNC=off` to disable
- **Models**: add GLM-5.3-Flash (1M context, natively multimodal), DeepSeek
  V4 Vision, Grok 4.5/4.6 (500k context); correct glm-4.6v/4.5v video input
  and output limits, backfill glm-4.6v on glm-cn
- **Usage**: show the Zed plan quota on the dashboard — plan, edit
  predictions, hosted model requests and billing-cycle reset; unlimited rows
  render as "N used · Unlimited"
- **Usage**: track GPT-5.3-Codex-Spark quota windows (spark_session /
  spark_weekly) from the Codex usage response (#3431)
- **Antigravity**: quota-aware routing — on 409/429 fetch live quota for the
  exact per-model resetAt and skip only the exhausted account/model pair;
  report the earliest reset when every account is blocked (#3561)
- **Antigravity**: map image `size` to the aspect-ratio model suffix (-WxH);
  add the Gemini 3.7 Flash tiers to MITM defaultModels so they show up in
  the dashboard model-mapping table
- **Dashboard**: bulk import Grok CLI accounts from JSON — paste an array or
  drag-drop multiple .json files, all OAuth connections created in a single
  call, mirroring the codex flow
- **CLI tools**: endpoint presets shared across every tool card through one
  live-resyncing store, instead of per-card localStorage copies that never
  saw each other's saved endpoints
- **Token Saver**: configurable compression timeout (`headroomTimeoutMs`) —
  the fixed 3000 ms made busy machines time out and send inconsistently
  compressed bodies, hurting prompt caching
- **i18n**: pt-BR expanded to 1132 terms

## Fixes
- **Claude Code**: add Claude Fable 5.1 and advertise Claude Code 2.1.258 in
  both the request header and billing identity; use its permanent adaptive-thinking
  mode with `output_config.effort`
- **Stream**: record usage when a client closes on the terminal event — the
  Responses API has no [DONE] sentinel, so codex closed the socket on
  `response.completed` and cancelled the reader before flush() ran its usage
  side effects; the tail now lives in a once-guarded finalizeStream(). Also
  stop logging a disconnect for every completed Responses call
- **Stream**: parse the trailing NDJSON line an Ollama stream leaves behind
  without a closing newline — the final chunk carrying `done_reason` and the
  token counts was dropped
- **Session**: read the Claude Code session id from the
  `x-claude-code-session-id` header — `metadata.user_id` is dropped by
  Responses translation, splitting one conversation across several
  `prompt_cache_key` values and missing the upstream prefix cache
- **Usage**: preserve nested `cached_tokens` — the top-level-only read
  persisted `cached_tokens: 0` for every Responses-format provider (codex,
  grok-cli, …), billing cache hits at the full input rate
- **Usage**: GLM quotas accept CREDIT_LIMIT plans and multi-interval windows
  (5h session / 7d weekly) instead of overwriting a single "session" key
- **Models**: the catalog sync no longer erases its own output — deltas were
  measured against the previous run's writes (the second run cut `providers`
  from 20 entries to 5); one vote per provider in the modality tally, ETag
  restored from file on startup, and the worker thread dropped after the
  bundler rewrote its path into a module-not-found error
- **Executor**: CommandCode returns errors as a `type:"error"` event inside
  an HTTP 200 NDJSON stream — peek the first events before committing, abort
  and return a real 4xx/5xx so combo/account fallback triggers instead of
  streaming the error text as content
- **Search**: scope failure locks on the credential-fallback path — a failing
  search locked `modelLock___all` and took the shared glm key offline for
  chat as well; locks are now attributed to the connection's owner and
  scoped to `websearch:<provider>`
- **Providers**: connection tests get a 15s AbortSignal timeout instead of
  hanging and exhausting the browser socket pool; guard undefined provider
  names on the providers page
- **Antigravity**: sanitize competing-client branding via a config-driven
  rule table (Zed's Claude-agent prompt, opencode → antigravity) — upstream
  answers 429 Quota Exhausted. Applied in the executor so the shared
  openai-to-gemini translator leaves gemini/vertex/zed untouched
- **MiniMax**: preserve images on the sourceFormat-matched OpenAI transport
  — MiniMax-M3 resolved a Claude-shaped body posted to the OpenAI endpoint,
  silently dropping `image_url` blocks (#3418)
- **Claude**: decloak tool names in same-format streaming passthrough —
  OAuth-cloaked names (CLAUDE_TOOL_SUFFIX) leaked to the client and every
  tool call was rejected as unknown
- **Tools**: default a missing `tools[].type` to "custom" on Claude-format
  requests — strict Anthropic-compatible gateways (MiniMax) reject the
  request with 400 otherwise
- **Translator**: zai thinkingFormat sends the top-level `reasoning_effort`
  object GLM-5.2+ requires — every GLM-5.x request ran at the model default
  (max); gated on GLM-5.2+ since older GLM does not read it (#2721)
- **RTK**: system prompt injection matches each target wire format
  (Chat/Responses/Claude/Gemini/Kiro) and is exact-idempotent across retries,
  so distinct prompts sharing a long prefix are no longer collapsed (#3202).
  Also set the diagnostic before the silent null return on Responses
  translation failure so the panel is no longer blank
- **OpenCode**: route muse-spark through /zen/v1/responses (it 500s on
  chat/completions), normalizing the Chat fields the Responses API rejects
  and clamping max/ultra effort to xhigh
- **CLI**: install better-sqlite3 without build tools on Node 22+ (N-API
  13.0.3 ships per-platform prebuilds, `--ignore-scripts` skips the implicit
  node-gyp build); Node < 22 stays on 12.6.2, working installs untouched
- **CLI tools**: send the API key Codex actually reads —
  `[model_providers.9router.http_headers]` instead of auth.json (which left
  every request 401 and clobbered an existing ChatGPT login); subagent model
  moved to `agents.default_subagent_model`
- **OAuth**: refresh Cline tokens with the extension JSON contract
- **Dashboard**: clamp the API key mask length — keys shorter than 8 chars
  threw RangeError and crashed the media-provider detail page
- **UI**: wait for the Material Symbols font itself before revealing icons —
  `document.fonts.ready` resolved before the 4MB woff2 even started loading,
  leaving icons blank until a second load

# v0.5.55 (2026-08-14)

## Features
- **Auth**: native SAML 2.0 SSO alongside OIDC — AuthnRequest generation, ACS
  assertion handling, SP metadata export, admin config test, replay-protected
  via a `saml_state` cookie matched against `InResponseTo`
- **Providers**: add Alibaba Token Plan (`token-plan.ap-southeast-1`) — the
  fourth Alibaba key type, Singapore-only and OpenAI-compatible transport only
- **Providers**: add `glm-5.3` to GLM Coding and GLM (China)
- **Providers**: Kimchi accepts API keys as well as OAuth (dual auth), with a
  working Test Connection for both modes
- **Antigravity**: add Gemini 3.7 Flash and its tiered high/medium/low variants
  (also in the Gemini registry) with pricing and quota tracking
- **TTS**: add Fish Audio — model id travels in an HTTP `model` header, voice
  is a `reference_id` (preset or cloned voice model)
- **OpenCode-Go**: route by request format via declared transports instead of
  forcing every client into `/messages` — Codex/OpenAI clients no longer pay a
  lossy Responses→OpenAI→Claude double translation. Per-model `supportedFormats`
  guard; the bespoke executor is gone (its shared `_lastModel` cache could cross
  auth headers between concurrent requests)
- **Usage**: dedup + cache Claude quota calls (120s TTL keyed by access token,
  in-flight promise dedup, last-good read on soft failure) to stop multiple
  tabs tripping 429; manual refresh (↻) sends `force=1` to bypass the cache

## Fixes
- **Docker**: ship `sql.js` in the image so the pure-JS DB fallback can start —
  file tracing carried the package's JS without `dist/sql-wasm.wasm`, so a
  container with no native driver aborted with ENOENT and never got a database
  (#3248)
- **Usage**: read Gemini `usageMetadata` out of the antigravity `{ response }`
  envelope — every non-streaming antigravity request logged `IN 0 | OUT 0`
  (#3260)
- **Claude**: re-anchor passthrough cache breakpoints — the client's own
  `cache_control` markers point at pre-normalization offsets, so the tail was
  re-cached every request. Last system block and last tool pinned at 1h TTL,
  last assistant turn at 5m, mid-conversation system messages folded into the
  neighbouring user turn instead of hoisted into `body.system`
- **Combos**: detect images from Hermes and attachment payloads (`images[]`,
  `experimental_attachments`, message-level `image_url`/`audio_url`, inline
  `data:` URIs) so the Vision Adapter auto-switch fires for Hermes/Ollama/
  Vercel AI SDK shapes
- **Kiro**: intercept chat via `x-amz-target` — Kiro IDE 1.0.228+ moved
  `GenerateAssistantResponse` to `POST /` + header, bypassing MITM. Also emit
  the now-mandatory initial-response frame and map the `auto` model slot
- **Kiro**: report real output tokens and stop discarding usable turns
- **Qoder**: detect billing blocks at stream start and return a synthetic 403
  so combo/account fallback triggers instead of leaking the error into chat
- **Antigravity**: strip competitive system prompts (Zed IDE's Claude-agent
  prompt) that Antigravity flags with a 429 Quota Exhausted
- **OpenCode**: send the official client fingerprint on free-tier requests so
  the Console stops classifying traffic as unidentified and rate-limiting it;
  session id resolves conversation-stable to preserve prompt caching
- **Responses**: don't close the message on an empty `tool_calls` array — some
  providers attach one to every chunk, and the truthy check ended the message
  on the first content token (#3234)
- **Translator**: preserve `prompt_cache_key` when converting chat to responses
- **Models**: expose snake_case token limits on `/v1/models`
- **Combos**: strip `stream_options` from the Fusion panel fan-out to avoid a
  DeepSeek 400 (#3024); raise the dashboard model-test probe budget to 1024 and
  soft-pass reasoning-only responses (#3010)
- **Headroom**: the toggle reflects the `headroomEnabled` setting even when the
  proxy is down — it previously showed OFF while the engine kept calling
  `/v1/compress`; proxy status stays visible via the status chip
- **Hermes**: add the `api_key` parameter to the model block in YAML config
- **Providers**: add llm7 to provider test support

## Docs
- **i18n**: add Spanish, French, and Brazilian Portuguese README translations

## Security
- **Real IP**: `x-9r-real-ip` and the Host fallback were trusted from
  client-controlled headers whenever `custom-server.js` was not in the request
  path (`npm run start`, `start:bun`), letting a remote caller pose as local to
  skip API key auth and reach `LOCAL_ONLY_PATHS` (`/api/mcp/*`,
  `/api/tunnel/enable`, `/api/auth/reset-password`). The server now stamps a
  per-process `x-9r-peer-token` on every request it sanitizes and only trusts
  `x-9r-real-ip` behind it — falling back to Host in development and failing
  closed in production (GHSA-pjm4-8fpg-f9p6). Also fixes IPv6 loopback
  detection (`::1`, `::ffff:127.0.0.1`) and routes `npm run start` /
  `start:bun` through `custom-server.js`
- **Search**: `resolveBaseUrl()` rejects client-supplied non-public baseUrls
  (SSRF guard on `/v1/search`)
- **Login**: fresh-install remote login with the default password returns 403
  without issuing a JWT
- **Usage**: `/api/usage/request-details` redacts request/response payloads

# v0.5.50 (2026-08-05)

## Features
- **Providers**: add TokenRouter (300+ models via OpenAI-compatible gateway) with
  exact per-model pricing for 110 models and `reasoning_effort` thinking config
- **Providers**: add Self-hosted STT / TTS / Embedding — point 9Router at your own
  OpenAI-compatible speech and embedding servers (whisper.cpp, faster-whisper,
  Kokoro-FastAPI, llama-server, vLLM, Infinity). Unlike the named cloud providers
  these read `baseUrl` per connection, so one provider can front several machines
- **Combos**: default-enable vision/audio capacity adapter (auto-routes to a
  vision/audio-capable model when the target lacks that capability, falling back
  to `oc/mimo-v2.5-free`), wired into chat handler routing
- **Endpoint**: auto-provision a "Default Key" for first-time users so `/v1`
  works without a manual dashboard step
- **Codex**: support GPT-5.6 Max/Ultra reasoning-level overrides (cx/ routes only)
- **Qoder**: support PAT (Personal Access Token) connections end-to-end, alongside
  OAuth device flow
- **CLI tools**: add OpenDesign (manalkaff/opendesign) support
- **Headroom**: report effective payload savings (tool schema/history bytes broken
  out, byte-savings % reflects actual outbound reduction)
- **Ollama**: Cloud quota tracker (session + weekly) + proactive background OAuth
  token refresh scheduler for all providers

## Fixes
- **Providers**: remove Qwen (OAuth flow stopped working reliably)
- **Passthrough**: detect codex-tui/Codex Desktop as native Codex client — they
  were falling through to the translator and losing fields like `reasoning.summary`
- **OAuth**: scope antigravity header fixes to loadCodeAssist/onboardUser only
- **OAuth**: keep `open` external in the build so xAI/Grok token refresh works on
  Windows
- **OAuth**: declare missing `searchParams` in register-session handler (was a
  500 instead of JSON on error)
- **DB**: `ENABLE_REQUEST_LOGS` env var now overrides the UI setting correctly;
  observability defaults to off (opt-in)
- **Translator**: preserve Codex Responses Lite tool use across chat-native
  OpenAI-compatible providers
- **Translator**: don't drop image-only user messages in `prepareClaudeRequest`
- **Translator**: drop JSON Schema keywords Gemini rejects (`uniqueItems`,
  `contains`, `multipleOf`, `unevaluatedProperties`, `unevaluatedItems`,
  `contentSchema`)
- **Claude**: remove global header cache that leaked one client's identity
  headers onto another client/account sharing the server; gate `anthropic-beta`
  by model instead
- **Antigravity**: drop retired Gemini 3.0 quota tiers, show Gemini 3.6 Flash
  usage bars
- **Cloudflare AI**: declare API key authentication (dashboard showed "No
  connections" despite an active key)
- **GitHub Copilot**: hold monthly-exhausted accounts until UTC month reset
  instead of only cooling down 120s
- **CodeBuddy**: dodge Tencent CN content filter, add usage tracking, normalize
  codebuddy-intl messages
- **Usage**: stop losing cached prompt tokens in the forced-SSE→JSON path
- **Grok CLI**: display the public subscription tier from the OAuth token claim
- **Providers**: count apikey connections for Ollama free-tier card; free-tier/
  apikey providers without `authModes` now default to apikey (were treated
  oauth-only)
- **Build**: include static/public assets in standalone output (login page hung
  on 404s when run via PM2)
- **Server**: support IntelliJ IDEA OpenAI-compatible clients over HTTP (h2c
  upgrade handling)
- **Auth**: redirect already-logged-in sessions away from `/login`
- **CLI tools**: enable Apply button for dynamic OpenAI/Anthropic-compatible
  provider connections
- **CLI**: include complete API artifacts in the CLI package
- **TTS**: a bare self-hosted model name is the MODEL, not the voice — `kokoro`
  was parsed as a voice against a default model, 404ing or synthesising with the
  wrong one
- **Embeddings**: self-hosted embeddings no longer fall back to `api.openai.com`
  when a connection has no `baseUrl` — that silently sent the input text and API
  key to OpenAI under a provider named "Self-hosted"
- **Embeddings**: an adapter that rejects a misconfigured connection now returns
  400 with the reason instead of escaping the handler uncaught
- **Embeddings**: bound the upstream fetch with `FETCH_CONNECT_TIMEOUT_MS` — an
  endpoint that drops packets never returns headers, so the request previously
  hung indefinitely

## Docs
- **i18n**: fix port typo, add RTK Token Saver feature descriptions

# v0.5.45 (2026-07-30)

## Features
- **TTS**: add Xiaomi MiMo text-to-speech (preset voices 冰糖/茉莉/苏打/白桦/Mia/Chloe/Milo/Dean, style control, language hint dropdown with Auto-detect, i18n for Style label/placeholder)
- **Providers**: add Poolside (OpenAI-compatible)
- **Providers**: add api-airforce, baidu, bazaarlink, bluesminds, kilo-gateway, llm7, morph, sambanova, tencent
- **OAuth**: zed / trae / windsurf providers + harden callback proxies
- **CLI tools**: set Claude Code max context tokens
- **Qoder**: PAT auth + refresh model list
- **Gemini**: Gemini 3.6 Flash tier routing + Gemini 3.5 Flash Lite
- **Claude**: bump default Opus to `claude-opus-5`
- **Kiro**: add Claude Opus 5 models
- **Usage**: Kimi and DeepSeek usage handlers
- **Usage**: SuperGrok weekly pool via gRPC-web

## Fixes
- **Refresh**: rotate `refresh_token` between retry attempts
- **Kiro**: canonicalize tool history and route API keys correctly
- **Kiro**: normalize dashboard thinking intensity models
- **Cursor**: stop leaking agent tool errors as text
- **Gemini**: fill empty tool schemas after `$ref` strip
- **Antigravity**: strip `stream_options` from non-stream requests
- **Jina-reader**: recover after transient errors, use JSON POST API
- **Usage**: record exact embedding tokens
- **Tunnel**: preserve successor cloudflared PID
- **Console-log**: initialize capture at server boot + prevent SSE proxy buffering
- **Dashboard**: count dual-auth, free-tier OAuth and API-key connections correctly
- **Dashboard**: flex quota rows, thin global scrollbars, no hidden-row overflow

## Docs
- **i18n**: expand pt-BR translation to 986 terms
- README: Indonesian translation

# v0.5.40 (2026-07-20)

## Features
- **i18n**: add Khmer (km) translations
- **CLI tools**: configure Grok Build subagent models
- **Kimi**: merge OAuth into dual-auth provider, add K3 / K2.7 models
- **Dashboard**: ProviderTopology flow animation

## Fixes
- **DB**: resolve better-sqlite3 parameter binding crash
- **Translator**: pass `service_tier` through OpenAI → Responses conversion
- **Kiro**: map GPT-5.6 reasoning effort fields
- **Kiro**: validate terminal streams before emitting output
- **Kiro**: map GPT reasoning effort fields
- **Codex**: current `client_version` + refresh-aware model sync
- **Alicode-intl**: split into Coding Plan + Model Studio providers
- **Cursor**: HTTP/2 AgentService support + version bump 3.12.17
- **Dashboard**: cut duplicate API/icon spam, lazy-load provider assets


# v0.5.35 (2026-07-16)

## Features
- **xAI**: Grok Imagine video generation (`/v1/videos`) + CLI
- **CLI tools**: Grok Build setup — choose separate main/general-purpose/explore/plan models and preserve each model's context window
- **GitHub Copilot**: route Claude models through Copilot's native `/v1/messages`
- **Kiro**: add GPT-5.6 model family (#2596)
- **RTK**: `X-9Router-Token-Saver` header to bypass token savers per request
- **Providers**: quota visibility settings
- **Translator**: drop temperature for all Claude models
- **i18n**: Thai (th) + Persian (fa) translations / README

## Fixes
- **Providers**: bulk-add API keys no longer overwrite existing keys (gap-fill `Key N`)
- **Anthropic**: lowercase `anthropic-version` header to prevent duplication on `/v1/messages`
- **Alicode-intl**: use DashScope compatible-mode endpoint so standard keys work
- **Grok CLI**: align Grok Build with current subscription protocol (#2590)
- **Grok CLI**: surface `expiresAt` so proactive token refresh fires (#2546)
- **Kiro**: improve direct session cache reuse
- **Models**: populate capabilities for live-catalog LLM models
- **Models**: list compatible provider models in `/v1/models`
- **Thinking**: send explicit `thinking:{type:adaptive}` alongside `output_config.effort`
- **Translator**: strip `client_metadata` when converting openai-responses → openai

## Improvements
- **Perf**: skip inactive background services on startup

## Docs
- README: Persian YouTube tutorial

# v0.5.30 (2026-07-10)

## Features
- **Perplexity**: add Agent API provider (#2492)
- **Grok CLI**: add Grok CLI / Grok Build provider with OAuth device-code flow (#2502)
- **Featherless**: add OpenAI-compatible provider presets
- **SearXNG**: configure endpoint via SEARXNG_URL env (#2499)
- **Providers**: add max thinking level for gpt-5.6-sol (#2500)
- **Headroom**: add extras detection and install UI (#2403)
- **Headroom**: activate/uninstall extras + fix interpreter detection
- **PXPipe**: PXPIPE token saver — multimodal prompt compression (#2465)
- **Proxy-Pools**: auto-rotate strategy for no-auth providers (#2409)

## Fixes
- **Cloudflare-AI**: support accountId in bulk key import (#2449)
- **DB**: backup on schema change, MCP child cleanup, codex models, usage providers OOM
- **Codex**: avoid bare-email OAuth dedup (#2477)
- **CLI**: allow staged app bundle builds (#2479)
- **Headroom**: compress Kiro conversation state (#2488)
- **Gemini-CLI**: raise output floor for thinking and add validated toolConfig (#2486)
- **GitHub**: label Copilot profiles by account identity (#2498)
- **OpenAI-to-Claude**: unwrap bare {function:{…}} tools without parent type (#2473)
- **Translator**: clamp thinking effort max->xhigh for OpenAI format (#2466)
- **RTK/find**: detect and group Windows backslash-style find output (#2448)
- **Codex**: handle fast tier and capacity SSE (#2452)
- **Volcengine-ark**: clamp Kimi max_tokens to 32768 endpoint cap
- **Antigravity**: align provider fingerprint with IDE Desktop 2.1.1 (#2389)
- **Pricing**: update Claude/Codex model rates and add new models

## Improvements
- **i18n(zh-CN)**: complete Chinese translations for all UI strings (#2436)
- **API**: caching for tunnel and version status endpoints
- **Perf**: faster dev startup and lighter bundle

# v0.5.20 (2026-07-07)

## Features
- **Thinking**: per-model thinking level picker on provider page — appends `(level)` suffix to copied model names for forced reasoning effort across all formats (openai, claude, gemini, deepseek, kimi, qwen, zai, minimax, hunyuan, step)
- **RTK**: add JS-native git-log filter (#2423)
- **Caveman**: add targeted upstream-aligned style rules (#2424)
- **i18n**: add Farsi (fa) language support (#2385)

## Fixes
- **Thinking**: strip `(level)` suffix from upstream `body.model` so providers no longer reject requests
- **Translator**: preserve developer instructions in openai-responses conversion (#2434)
- **count_tokens**: count structured Anthropic blocks (#2419)
- **Volcengine-ark**: clamp GLM-5 max_tokens to model output ceiling (#2428)
- **Kimi**: normalize reasoning_effort to backend enum (#2427)
- **Claude**: reconcile max_tokens vs thinking budget and lift per-model ceiling (#2381)
- **Kiro**: deliver system prompt natively, add Opus 4.5/4.7/4.8, tolerate dash version ids (#2366)
- **Headroom**: proxy dashboard through app (#2372)
- **MITM**: recover from stale lock file on server start

# v0.5.18 (2026-07-03)

## Features
- **Usage**: track cached tokens + correct input/output/cache cost (#2209) — hodtien
- **Codex**: show reset credit expiry details (#2290) — Rafli Ahmad Zulfikar
- **NVIDIA**: add new models and capabilities — decolua
- **ClinePass**: add provider support — sternelee

## Fixes
- **Usage**: dedupe streaming request-details log entries — Qin Li
- **Claude**: drop foreign thinking signatures in passthrough — decolua
- Prevent non-SSE stream pipe crash and cross-IdP account overwrites (#2244) — KunN-21
- **Kiro**: route IdC auth to regional CodeWhisperer surface (#2297) — Volodymyr Saakian
- **Kiro**: add Claude Sonnet 5 model support (#2264) — Edison42
- **Xiaomi-tokenplan**: region selector, key validation, multi-connection (#2251) — MiQieR
- **Translator**: strict Anthropic content block compliance (#2225) — Sahrul Ramadhan Hardiansyah
- **Kimchi**: strip reasoning_content echo to bound multi-turn input tokens — KunN-21
- **Kimchi**: bump User-Agent to kimchi/0.1.40 (#2256) — Ansh7473
- **Codebuddy-cn**: strip empty tool_calls arrays to preserve reasoning — zmf
- **Antigravity**: preserve Claude tool delta index (#2223) — Sutarto Jordan Chrisfivo
- **MITM**: generate root CA on server startup (#2228) — Sutarto Jordan Chrisfivo

# v0.5.15 (2026-06-29)

## Features
- Add Kimchi OAuth provider — Nant361
- Refine Qwen vision/video + thinking model patterns — decolua
- Opt-in Codex auto-ping quota keep-alive — Emirhan

## Fixes
- **Responses**: handle response.done terminal events (#2142) — rifuki
- **Headroom**: skip unsafe responses tool history (#2132) — Sutarto Jordan Chrisfivo
- **Translator**: map mid-conversation system message to user (claude→openai) — decolua
- **Gemini**: normalize contents to prevent 400 invalid_argument (#2192) — warelik
- **Gemini**: backfill thoughtSignature + suppress stream done sentinel — WARELIK
- **Alicode**: preserve cache_control for DashScope providers (#2069) — Rex
- **Antigravity**: strip deprecated/readOnly/writeOnly from tool schemas — iletai, Yudhistira-Official
- **CodeBuddy CN**: show bonus packs as one-time, not monthly-replenishing — whale9820
- **Kiro**: strip leaked <thinking> tags from content stream (#2158) — hamsa0x7
- **Tray**: make Windows context menu DPI-aware — Emirhan
- **Kilocode**: expose full gateway catalog in combo model picker — jellylarper
- **OpenCode**: fix Go GLM — decolua

# v0.5.12 (2026-06-26)

## Features
- Add token-saver dashboard page — decolua
- Add bulk delete for provider connections — teddytkz
- Resolve GitHub Copilot model catalog from upstream — caiqinzhou
- Add Venice AI provider — Brokenc0de
- Add Kiro external_idp import for Microsoft SSO (CLIProxyAPI) — Stevanus Pangau
- Overhaul Blackbox provider catalog + WebUI test support — suryacagur

## Fixes
- Provider thinking compatibility (DeepSeek/Gemini) — Mink Nguyen
- Stop double-counting streaming usage at source — decolua
- Usage logging dedupe to reduce stats churn — Mink Nguyen
- Prevent non-JSON SSE lines / duplicate [DONE] from breaking clients (PR #2046) — qianze
- Resolve Gemini TTS models from catalog — nguyenha935
- Support Kiro IDC (organization) token import — quanturbo
- Preserve forced streaming for JSON clients (#2031) — Joseph Yaksich
- Preserve Responses text format (Codex) — tenglong
- Support Gemini native TTS generateContent endpoint — nguyenha935
- Add missing zh-CN endpoint key label (i18n) — weimaozhen
- CodeBuddy: only send reasoning params when client requests reasoning (#2071) — Rex
- CodeBuddy CN: show one-shot bonus packs as expiring, not monthly-replenishing
- Show custom provider models in combo picker — Sapto
- Docker: add docker-compose.yml with headroom enabled by default — nitsuahlabs
- Clarify token diagnostics vs provider billing (headroom, #1998) — Sutarto Jordan Chrisfivo
- Translate openai-responses input through OpenAI for compression (#1998) — Ankit
- Kiro: report 1M context window for claude-opus-4.8 — EdisonPVE
- Avoid stale redirects after auth changes (#2100) — Emirhan
- Mark Claude Opus 4.7 (dashed id) as 1M context — Brokenc0de
- Preserve reasoning effort through Codex translations — ntdung6868
- Token-saver: full width card layout — decolua
- Antigravity: retry transient upstream failures — Sutarto Jordan Chrisfivo
- Param-support: handle strip rules without match/drop (#1960) — Joseph Yaksich
- Translator: resolve custom provider prefix in debug endpoint (#1083) — hamsa0x7

# v0.5.8 (2026-06-21)

## Features
- **Antigravity**: native image generation support (image models tagged kind:image, shown in the media-providers UI)
- **CodeBuddy CN**: API key auth + credit quota tracker
- **CodeBuddy CN**: short model prefix alias "cbcn"

## Fixes
- **MiniMax-M3**: enable vision capability
- **Headroom**: support Docker sidecar proxy
- **Antigravity**: image executor fixes
- **mimo-free**: Chrome User-Agent rotation to bypass anti-abuse gate
- **cloudflare-ai**: flatten content-part arrays to string to avoid oneOf 400 (#1926)
- **Translator**: normalize tools to Anthropic-native shape for non-Anthropic providers
- **CLI**: handle Next.js 16 nested standalone output path (#1940)
- **Codex**: preserve custom tools during request normalization
- **next.config**: add new route for responses endpoint to API

# v0.5.6 (2026-06-20)

## Features
- **Ponytail**: minimalist code generation feature
- **Headroom**: proxy lifecycle management + dashboard UI (one-click start/stop, install detection, status probing, token saver, claude↔openai shape conversion)
- **CodeBuddy CN**: new OAuth provider (copilot.tencent.com) — 15-model catalog, /v2 inference, forced streaming, OpenAI-style reasoning
- **OpenCode-Go**: align models with official endpoints; route Qwen 3.7 MiniMax via /v1/messages, GLM/Kimi/DeepSeek/MiMo via /chat/completions

## Fixes
- **Anthropic-compatible validation**: use POST /v1/messages (GET /models not spec, false "invalid" for valid keys)
- **CLI tools**: tolerate JSONC configs in all 8 settings routes (opencode, openclaw, kilo, droid, cowork, copilot, claude, cline)
- **Gemini/Antigravity**: preserve 'pattern' in tool schema translation (glob/grep)
- **Combo/Fusion**: flatten Anthropic-style tool messages in panel calls (prevent 503)
- **Models**: store provider custom models by provider scope
- **Perplexity**: use /v1/models endpoint for key validation

# v0.5.4 (2026-06-18)

## Fixes
- **Kiro**: honor thinking effort budgets
- **AG/Kiro/Xiaomi**: provider fixes
- **Combo/Fusion**: flatten tool history in panel calls to prevent 503
- **LLM selector**: show custom vision models in selector and model list
- **Image**: prevent compatible nodes from shadowing provider aliases

# v0.5.2 (2026-06-17)

## Features
- **Combo Fusion strategy** — fans the prompt out to all member models in parallel, then a configurable judge model synthesizes one final answer (quorum-grace, anonymized sources, graceful degradation)
- **Per-combo strategy selector** — pick `fallback` / `round-robin` / `fusion` / `capacity` per combo (replaces the old round-robin toggle), with a judge picker for fusion
- **Capacity auto-switch** — reorders models per request so images/PDFs route to capable models first
- **Kiro headless API-key auth** (`ksk_`) + direct `claude↔kiro` route that avoids the lossy OpenAI two-hop pivot
- **Claude auto-ping** — warms the 5h quota window right after reset so a fresh window starts immediately (per-connection toggle)

## Fixes
- **Claude 429**: stop hammering the OAuth usage endpoint — cache resetAt, throttle quota refresh to 3 min, cool down after a 429 (chat unaffected)
- **Usage logs always empty**: missing `await` on `getAdapter()` in `getRecentLogs` made `/api/usage/logs` & `/api/usage/request-logs` return nothing
- **Executors**: strip params unsupported by the provider/model (drops deprecated `temperature` for claude-opus-4 → Anthropic 400)
- **Translator**: derive deterministic tool_call ids for gemini/antigravity → OpenAI so function call/response pair correctly (fixes tool-pairing 400s)
- **Antigravity**: strip `optional` from tool schemas before sending to Gemini
- **Claude-to-OpenAI**: handle OpenAI-format responses in the non-streaming path (e.g. xiaomi-tokenplan)
- **Usage views**: show edited connection names consistently across Providers & Quota Tracker
- **Security**: hardened reverse-proxy local-access trust
- **Security**: SSRF hardening on web fetch

## Internal
- Large **open-sse / translator refactor** (~40 commits): unified provider/model registry (LiteLLM-style `models[]` + `kind` field, 100 co-located registry files), single-sourced media/OAuth/refresh/token URLs, registry-based dispatch for usage & token-refresh, DRY translator concerns (buildUsage, encodeDataUri, finishReasonMap, chunkBuilder, reasoningDelta…), ESM-safe registry init, large-file splits, dead-code removal, and golden/no-regression test gates

# v0.4.80 (2026-06-13)

## Features
- Vercel AI Gateway: support embeddings, images and credit usage (#1183)
- Add MiMo Free no-auth provider (#1789)
- Vertex: support ADC `authorized_user` credential
- Cowork: re-enable Claude Cowork with preset-only stdio MCP
- Codex: bulk add accounts via JSON (#1719)
- Kiro: enable multi-endpoint failover for GenerateAssistantResponse (#1722)

## Fixes
- Security: re-auth on DB export/import + SSRF guard on web fetch
- Auth: real client IP rate-limiting + remote default-password guard
- Cerebras/Mistral: strip unsupported `client_metadata` from downstream requests (#1742)
- SiliconFlow: update baseUrl `.cn` -> `.com` + curate verified model list (#1760)
- Gemini-to-OpenAI: route unsigned thought parts to `reasoning_content` (#1752)
- Claude-to-OpenAI: strip Anthropic billing header from system prompt (#1765)
- Anthropic-compatible: send Bearer auth for third-party gateways (#1795)
- Usage-stats: avoid partial stats on initial SSE race (#1767)
- Proxy: use `export default` in proxy.js for Next.js 16 middleware detection
- Claude passthrough: add body normalization
- GitHub Copilot: refresh missing/expired token on models discovery (#1727) + add mappable gpt-5-mini/gpt-5.4-nano slots for Copilot MITM (#1653)
- Kiro: auto-resolve profileArn to prevent 403 on IDC login, enhance profile ARN resolution, update endpoint to `runtime.us-east-1.kiro.dev` (#1713)
- Tunnel: detect system-installed Tailscale via dual-socket probe (#1723) + non-blocking probes to prevent UI freeze
- CommandCode: force `stream=true` in transformRequest (#1706)
- Qoder: increase timeouts for reasoning models and improve stream handling
- Dashboard: show provider node name instead of connection name in topology (#1770) + show explicit `kind="llm"` combos on combos page (#1684)

## Docs
- README: add Indonesian 9Router tutorial video (#1709)
