# YurRouter rewrite Rust — rencana bertahap (17 Des 2026)

Referensi: zakirkun/9router-rs @574a0e4 (9 commit, dibuat 16 Des 2026).
Single binary Axum+Tokio, rusqlite bundled, reqwest rustls, serde_json
preserve_order, rust-embed SvelteKit dashboard, forbid(unsafe_code),
154 file Rust / ~101.600 baris, golden 92 kasus JS-vs-Rust.
Cargo.toml menyatakan license MIT tapi repo TIDAK punya file LICENSE —
jangan salin kode sebelum lisensi/atribusi jelas; pakai sebagai
referensi arsitektur saja, tulis sendiri.

## Posisi YurRouter sekarang
Next.js dashboard (tetap TS) + open-sse JS (5,6 MB) + yur-native
napi-rs R1-R5 ter-wire dengan fallback JS identik, plus modul R6+
(sse 5.846 baris, translator 4.061, usage 4.544, config_fallback
5.476) sudah ter-port + tes korpus tapi belum ter-wire ke hot path.
cargo test 141/141, native-sse vitest 33/33 (17 Des 2026).

## Tahapan (dashboard tetap TS, branding tetap)
1. Wire modul R6+ yang sudah ada (SSE -> translator -> usage ->
   config fallback) lewat native.js, gate fallback JS identik,
   bench tiap unit, hanya lanjut bila menang / paritas terbukti.
   Bench awal SSE JS fallback: ~195.000 event/dtk (VM, 100ev/chunk).
   Bench Rust eksternal terhalang simbol napi — bench lewat .node
   sesudah wiring, bukan klaim menang sebelum itu.
2. Crate yur-core murni (tanpa napi): routing/combo/credential
   selector/backoff, golden differential lawan JS.
3. Sidecar Axum: proxy /v1/* streaming (reqwest rustls, SSE
   backpressure cap, stall watchdog, disconnect cancel) di belakang
   flag, Node tetap fallback; ukur RSS/latency/TTFT lawan Node.
4. Provider executor + translator pivot OpenAI per keluarga format,
   golden fixtures per format sebelum switch.
5. DB SQLite rusqlite byte-compatible + auth (HMAC key, JWT,
   bcrypt) — terakhir, sesudah paritas API terbukti.
6. Single binary + embed dashboard TS hasil build; Node dilepas
   hanya sesudah tes HP/Termux + pale-tide + hermes-orkut lolos.

Gate tiap tahap: spec dulu, korpus/golden, bench, reviewer
independen, CI hijau, fallback bisa dimatikan per unit.
Jangan tabrakan batch berjalan: file nonStreamingHandler.js +
nonstream-sse-error.test.js sedang diubah batch lain.

## Revisi reviewer 17 Des 2026 (REVISE -> ditutup)
- Gate: native/flag per-unit bisa dimatikan -> kembali fallback JS
  (bukan sebaliknya); wajib flag per-unit + throw native -> fallback
  konsisten, dibuktikan tes sebelum wiring.
- Bench SEBELUM wiring lewat .node yang sudah ekspor fungsi SSE:
  JS ~211.050 ev/s vs Rust napi ~322.400 ev/s (~1,5x, VM, 100ev/chunk,
  parseSseText). Unit pertama terbukti menang di bench ini.
- Urutan tahap 1 dibalik: config/usage -> translator -> SSE terakhir.
- Sidecar tahap 3: kredensial/routing via IPC ke Node selama transisi,
  Node satu-satunya penulis usage/DB (anti double-write); SQLite
  schema/WAL-compatible, bukan byte-compatible.
- Dashboard: src/ JS (bukan TS), Next API routes tidak bisa embed
  statis; pilihan eksplisit tahap 6: port API routes ke Rust atau
  embed svelte-dashboard statis. Branding tetap.

## Tahap 2+3 dikerjakan 17 Des 2026 malam
- rust/yur-core (nol dependensi): backoff/checkFallbackError/classifyErrorScope,
  combo rotation round-robin+sticky, credential filter/model-lock.
  Golden differential lawan JS hidup 44/44, unit 5/5.
  Bench: check_fallback Rust 9,7jt ops/s vs JS 2,4jt (~4x);
  rotated_models Rust 2,0jt vs JS 4,4jt (alokasi String, jujur kalah).
- rust/yur-sidecar (Axum): proxy streaming /v1/* saja di belakang
  YUR_SIDECAR=1, bind 127.0.0.1:20130, upstream Node 20129,
  Node satu-satunya penulis DB/auth. Smoke mock: health/models/SSE/
  non-v1 404/flag-off lulus.
- Reviewer REVISE -> difix: path traversal /v1/../ ditolak sesudah
  percent-decode, redirect tidak diikuti, hop-by-hop + trust-header
  dibuang, XFF peer selalu distempel (klien sidecar tidak pernah
  terlihat lokal oleh Node), Set-Cookie append, timeout header 210s,
  classify scope diperluas (JSON field + subject combos).
- Belum: wire start.sh/CLI, tes integrasi guard Node asli, bench
  RSS/TTFT, golden diperluas + CI. Jangan aktivasi produksi dulu.

## Tahap 3 wiring + tahap 4 unit pertama 17 Des 2026 malam
- Sidecar ter-wire custom-server.js lewat scripts/sidecar-launcher.cjs,
  hanya YUR_SIDECAR=1, binary YUR_SIDECAR_BIN/target release, fail-open
  ke Node bila binary hilang/gagal. Tes launcher 4/4.
- Integrasi+bench scripts/sidecar-integration-bench.mjs lawan upstream
  Node mock guard: SSE/XFF peer/trust-header stripped/auth kept/
  traversal 404 semua true. Bench median direct 22,25ms vs sidecar
  24,17ms (mock delay 20ms), RSS sidecar 5,4MB. Jujur: sidecar nambah
  ~2ms hop, menangnya di RSS/isolation, bukan latency lawan mock.
- CI job rust: cargo test yur-core + yur-executor, cargo check sidecar.
- rust/yur-executor unit pertama: plan OpenAI-compatible murni
  (chat_url, auth/custom header, classify status), golden 4/4.
  Berikutnya executor_plan DefaultExecutor build_url/build_headers
  lawan golden-url-header fixture JSON (spec helper), lalu
  transformRequest murni, retry decision, spesialis kecil terakhir.
- Belum: aktivasi produksi sidecar, golden fixture massal executor,
  bench lawan Node asli beban nyata, DB/auth, single binary.

## Packaging rilis: fail-open eksplisit (disengaja, bukan bug)

Pipeline publish (`.github/workflows/publish-npm.yml`) **tidak**
membangun binary Rust apa pun, dan itu keputusan sadar untuk
sekarang — jangan "diperbaiki" diam-diam, dan jangan dianggap
rilis rusak. Konsekuensinya eksplisit:

- Paket npm hasil rilis bisa terbit **tanpa** binary `yur-sidecar`
  dan **tanpa** addon `yur-native.<triple>.node`. Packaging
  (`cli/scripts/build-cli.js`, `scripts/copy-standalone-assets.mjs`)
  hanya menyalin binary sidecar **bila** file release-nya sudah ada
  di `rust/yur-sidecar/target/release/` saat packaging; kalau tidak
  ada, hanya log, packaging tetap sukses.
- Tanpa binary sidecar: `YUR_SIDECAR=1` hanya log "binary tidak
  ditemukan, lanjut Node saja (fail-open)" dan Node melayani semua
  jalur sendiri. Boot Node tidak pernah gagal gara-gara sidecar
  hilang/gagal start/port sudah dipegang proses lain.
- Tanpa addon `.node`: loader `src/lib/yur/native.js` jatuh ke
  fallback JS identik. Addon tidak pernah wajib; perilaku sama,
  hanya unit yang ter-port tidak jalan di Rust.
- Jadi rilis resmi saat ini = Node/JS murni secara perilaku, walau
  kode Rust-nya ada di repo. Mengaktifkan Rust di rilis butuh
  keputusan + kerja terpisah: build per-platform di pipeline
  (sidecar) dan/atau paket `optionalDependencies`
  `@yurrouter/yur-native-<triple>` (rancangan di
  `rust/yur-native/README.md`), dibuktikan di HP/Termux +
  pale-tide + hermes-orkut dulu. Sampai itu dikerjakan, fail-open
  di atas adalah kontrak rilisnya.

## Tahap 5 (DB/auth) + tahap 6 langkah pertama + packaging, 17 Des 2026 malam

- `rust/yur-db` (rusqlite bundled, sha2/hmac, bcrypt): baca DB Node
  read-only (`SQLITE_OPEN_READ_ONLY` + query_only) — Node tetap
  satu-satunya penulis, dual-write mustahil konstruksi. Schema/WAL
  compatible (SCHEMA_VERSION 9), schema_report kolom minimum.
  Auth cermin JS: hash API key `sk-yur-` SHA-256 hex, lookup legacy
  plaintext ditandai `needs_migration` (JS menulis migrasi, Rust
  tidak), validate + hash16, sesi JWT HS256 (authenticated+jti+sv
  vs kv sessionVersion/revokedSessions, MFA-pending ditolak),
  password bcrypt settings + fallback INITIAL_PASSWORD.
  Golden differential lawan JS hidup (DB dibuat node:sqlite WAL,
  JWT ditandatangani node:crypto, penulis Node masih terbuka saat
  Rust membaca): 6 key + 8 token semua keputusan sama.
  cargo test yur-db 4/4. Belum di-wire ke sidecar/produksi.
- Keputusan single binary: **embed dashboard statis, bukan port API
  routes dulu.** Alasan: svelte-dashboard sudah adapter-static
  ssr=false base /v2 (build 1,3 MB/123 file) sehingga bisa ditanam
  apa adanya; API ada 235 route.js Next yang tidak bisa embed dan
  port-nya kerja per-route berbulan-bulan. Embed memberi binary
  nyata sekarang tanpa mengubah perilaku API (Node tetap /api/*).
  Implementasi: `rust/yur-sidecar/build.rs` menanam
  svelte-dashboard/build + aset branding public (logo Y #2F6BFF,
  mascot hime) via include_bytes; tanpa build dashboard, placeholder
  berbranding (Y biru + hairpin pink #FFA8C5), bukan gagal compile.
  Rute GET /v2/* + /logo-y.svg dll, SPA fallback tanpa ekstensi,
  aset hilang 404, traversal ditolak, immutable cache _app.
  Smoke lokal: /v2 200 HTML asli, /v2/chat 200, aset immutable 200,
  hilang/traversal 404, binary release 6,9 MB (dashboard ter-embed).
  Single binary FINAL tetap butuh port /api/* + executor penuh +
  switch penulis DB; ini langkah pertama, bukan final.
- Packaging: CI job dashboard-build sekali + matrix rust-binaries
  (linux-x64/arm64, darwin-arm64, win32-x64) build sidecar release
  ber-embed, smoke /v2 bukan placeholder (non-Windows), artifact
  per platform. Publish npm sekarang membangun sidecar sesudah
  build:v2 dan verifikasi tarball WAJIB berisi
  package/app/yur-sidecar + yur-sidecar.target — build gagal =
  publish gagal. Tarball membawa binary linux-x64 saja (runner
  publish); marker platform membuat launcher melewatinya bersih di
  platform lain (fail-open Node/JS), artifact CI untuk platform
  lain. Ini menggantikan kontrak "rilis tanpa binary" di bawah
  untuk sidecar; addon yur-native tetap opsional fallback JS.
  Belum terbukti: run CI/publish sungguhan, HP/Termux, pale-tide,
  hermes-orkut. Jangan publish sebelum CI hijau terbaca.

## Batch API routes #1, 18 Des 2026
Spec docs/rust-api-batch1-spec.md. 4 route publik read-only
(health/version/settings-require-login/auth-status) di sidecar
di belakang YUR_API_RUST=1, settings+sesi dari yur-db read-only
per request, fallback proxy Node untuk flag mati/method lain/
DB-secret-versi tidak tersedia/tipe settings aneh. Launcher hanya
meneruskan DATA_DIR/JWT_SECRET/YUR_VERSION bila flag nyala.
Golden lawan JS hidup 39/39 (3 varian settings x 9 token + health/
version/fallback flag-off/DB-hilang/POST), sidecar unit 10/10,
yur-db 4/4 + golden lama 6 key/8 token, launcher vitest 8/8,
fmt+clippy -D warnings bersih, CI golden-api ditambah.
Belum: route berauth/mutasi, executor/translator penuh, switch
penulis DB, single binary final, tes HP, aktivasi produksi.

## Batch API routes #2, 18 Des 2026
Spec docs/rust-api-batch2-spec.md. Route berauth read-only
GET /api/settings + /api/combos + /api/provider-nodes +
/api/proxy-pools di sidecar belakang YUR_API_RUST=1, guard
dashboardGuard dicerminkan (CLI token file machine-id/cli-secret,
sesi penuh isFullDashboardSession incl. TOTP kv dashboardMfa,
requireLogin=false hanya lokal murni tanpa forwarding/Host
publik/Origin asing, mode publik x-yur-public -> 404 termasuk
batch#1 auth/status+require-login, Vary: Origin). Settings =
merge default penuh + strip secret + alert mask + feature flags
env/settings; pools mask relay_secret + filter/usage (envelope
connCrypto -> fallback Node). Keys ditunda (quotaUsage+fxRate,
budget-per-key mati), providers ditunda (envelope+catalog).
Golden lawan JS hidup 76/76 (referensi default/flags diekstrak
dari source JS), sidecar unit 12/12, yur-db 4/4, launcher
vitest, fmt+clippy bersih. Belum: keys/providers, mutasi,
LOCAL_ONLY, executor/translator penuh, switch penulis DB,
single binary final, tes HP, aktivasi produksi, push/CI.

## Batch API routes #3, 18 Des 2026
Spec docs/rust-api-batch3-spec.md. Dekripsi envelope connCrypto
read-only di yur-db (master secret env/file tidak pernah dibuat
Rust, KEK scrypt N=2^17 cache per proses, HKDF per koneksi,
AES-256-GCM; state encrypted/plaintext/none/error + pesan persis
JS, segmen __proto__/indeks raksasa/nesting dalam/kunci non-ASCII
-> fallback Node) + GET /api/providers di sidecar belakang
YUR_API_RUST=1 dengan guard batch #2 (catalog=1 fallback Node,
katalog registry belum di-port; strip response persis JS termasuk
sempitnya sessionToken; nama kompatibel dari node/psd/provider;
urutan kunci JSON.stringify). proxy-pools includeUsage sekarang
menghitung koneksi terenkripsi, tidak lagi fallback envelope.
Launcher meneruskan YUR_MASTER_SECRET hanya saat flag nyala.
Golden lawan JS hidup 96/96 (envelope dibuat node:crypto persis
connCrypto, master hilang tidak dibuat ulang, env override/pendek),
sidecar unit 13/13, yur-db 3+4, launcher vitest 8/8, fmt+clippy
-D warnings bersih. Belum: catalog, keys (budget-per-key mati),
enkripsi/migrasi, mutasi, LOCAL_ONLY, executor/translator penuh,
switch penulis DB, single binary final, tes HP, aktivasi produksi,
push/CI. Kuota 15+15 tidak terpenuhi (satu agent).

## Batch API routes #4, 18 Des 2026
Spec docs/rust-api-batch4-spec.md. Katalog registry
`GET /api/providers?catalog=1` di sidecar belakang YUR_API_RUST=1:
field mentah 430 entri registry di-codegen dari JS hidup
(scripts/gen-provider-catalog.mjs -> src/provider_catalog.json
ter-embed), logika getProviderMetadata di-port di catalog.rs
(urutan field, truthiness/nullish, Set serviceKinds + turunan
MEDIA_KIND_FROM_CONFIG, label kategori, isLocal/isFree ketat/
tosAvoid/excludedFromAuto, alias undefined hilang). Guard batch
#2/#3 sekarang memutuskan catalog=1 juga (dulu fallback sebelum
guard); query nilai pertama/%31/duplikat persis URLSearchParams;
nilai selain "1" tanpa kunci catalog; flag mati/POST/kapital/
bentuk koneksi tak tercerminkan fallback Node. Anti-drift: golden
membangun katalog referensi dari REGISTRY+providerMetadata JS
hidup dan membandingkan urutan-kunci penuh — registry/logika
berubah tanpa codegen/port ulang = golden merah.
Golden lawan JS hidup 112/112, sidecar unit 17/17, fmt+clippy
-D warnings bersih, codegen deterministik (hash sama dua run).
Belum: keys (budget-per-key mati), enkripsi/migrasi, mutasi,
LOCAL_ONLY, executor/translator penuh, switch penulis DB, single
binary final, tes HP, aktivasi produksi, push/CI. Kuota 15+15
tidak terpenuhi (satu agent).

## Batch API routes #5, 18 Des 2026
Spec docs/rust-api-batch5-spec.md. `GET /api/keys` read-only di
sidecar belakang YUR_API_RUST=1 dengan guard batch #2-#4:
rowToKey persis (access normalize, routingRules parseJson +
urutan kunci integer, cap quota apa adanya, keyPrefix derivasi
legacy; kolom keyHash tidak pernah di-SELECT Rust jadi hash
secret tidak bisa keluar), quotaUsage counter tersimpan saja
(periodKey/reset WIB, default nol tanpa updatedAt) TANPA
menghidupkan budget-per-key (tanpa enforcement/penghitungan/
reset/tulis), fxRate hanya jalur pasti-tanpa-jaringan (override
manual kv / cache kv segar <6 jam) — cache basi/hilang/bentuk
aneh fallback Node yang fetch/tulis cache/stale/unknown.
POST/PUT/DELETE keys, kapital/trailing-slash/ter-encode/HEAD,
flag mati, BLOB, tabel/kolom usage beda schema fallback Node.
Golden lawan JS hidup 142/142, sidecar unit 20/20, yur-db 3+4 +
golden lama 6 key/8 token, launcher vitest 8/8, fmt+clippy
-D warnings bersih. Belum: mutasi keys, fetch/tulis fx di Rust,
enkripsi/migrasi, LOCAL_ONLY, executor/translator penuh, switch
penulis DB, single binary final, tes HP, aktivasi produksi,
push/CI. Kuota 15+15 tidak terpenuhi (satu agent).

## Batch executor/translator #1, 18 Des 2026
Spec docs/rust-executor-batch1-spec.md. `executor_plan` Rust
(DefaultExecutor format OpenAI/Claude/Gemini + AntigravityExecutor:
buildUrl -> transformRequest -> buildHeaders, termasuk hook
codebuddy/kimi/minimax/muse/cline/kilocode, Nous attribution,
json_schema fallback, stripUnsupportedParams, injectReasoningContent,
schema/contents Antigravity) diperluas golden differential lawan JS
hidup 106 -> 224 kasus (openai 106, claude 35, gemini 14,
antigravity 69; jumlah dikunci tests/golden.rs; regenerasi
deterministik, projectId acak dinormalisasi ke entropy tetap).
Divergensi adversarial difix di Rust mencerminkan JS persis
(String(number) ECMAScript, spread/trim/Number() JS, error V8,
auth descriptor aneh, anthropic-compatible, session Antigravity
UTF-16, dsb); dua bentuk tak tercerminkan (config baseUrl hilang,
body.model array Antigravity) menjawab sinyal yur-fallback.
Flag nyata: napi `executorPlan` di yur-native + wrapper
src/lib/yur/executorNative.js opt-in YUR_NATIVE_EXECUTOR=1 persis,
default/addon hilang/input tak aman-JSON/provider spesialis selain
antigravity-agy/functionCall Antigravity tanpa thoughtSignature/
sesi nondeterministik -> fallback JS hidup; error JS dicerminkan
sebagai throw. Vitest native-executor 8/8 (paritas 4 format flag
mati+nyala, spesialis codex fallback, tanpa mutasi jalur native),
executor unit 8/8 + golden 224/224, yur-native 141/141, fmt+clippy
-D warnings bersih untuk yur-executor (yur-native belum
rustfmt-clean lama, tidak diformat massal). Belum: switch hot path
BaseExecutor.execute (produksi tidak berubah), executor spesialis
di luar Default/Antigravity, translator pivot penuh per format,
refresh OAuth/execute/retry/parseError tetap JS, budget-per-key
tetap mati, tes HP, aktivasi produksi, push/CI. Kuota 15+15 tidak
terpenuhi (satu agent).

## Batch executor/translator #2, 18 Des 2026
Spec docs/rust-executor-batch2-spec.md. Switch hot path
BaseExecutor.execute ke plan Rust per attempt di belakang
YUR_NATIVE_EXECUTOR=1 persis (default mati = JS persis; produksi
tidak berubah sampai flag dinyalakan sengaja). Inti planner pindah
ke open-sse/executors/nativePlan.js (memecah sirkular
base->executorNative->index->default/antigravity->base),
src/lib/yur/executorNative.js jadi adapter provider->executor
dengan API ekspor sama. Kelayakan = kelas persis
Default/Antigravity via penanda new.target; subkelas spesialis
(azure/codebuddy/kimchi/minimax-code/ollama-local/opencode-go/zen/
xiaomi-*/codex/…) selalu plan JS mereka sendiri. Provider plan =
executor.provider (agy tetap "antigravity"). Fallback fail-open
total: flag mati/addon hilang/kelas tak layak/input di luar
kontrak/addon melempar/envelope error apa pun (termasuk error
cerminan accountId + sinyal yur-fallback/nondeterministic) ->
plan JS hidup sekali, error JS yang diteruskan (menggeser
keputusan batch #1 soal throw cerminan). Kontrak input
diperketat: lone-surrogate/-0/frozen/getter/non-enumerable/
symbol/array sparse-atau-ekstra/referensi berulang -> fallback.
Kredensial diproyeksikan ke field yang dibaca plan (bentuk
produksi getProviderCredentials membawa undefined + _connection;
tanpa proyeksi native tidak pernah jalan). _lastSessionId
Antigravity diisi jalur native. Capabilities hanya dihitung
untuk clamp volcengine-ark + cap long-decode Antigravity
(getCapabilitiesForModel ~0,4ms/panggilan). Retry/fallback URL/
computeRetryDelay/abort/proxyFetch/directFetch/providerOverrides/
refresh/long-decode/prompt-rejection tetap JS.
Bukti: vitest native-executor-hotpath 26/26 (paritas execute
flag mati vs nyala 9 kasus format incl. agy/volcengine-clamp,
saksi native metode JS melempar, kredensial bentuk produksi,
runtimeTransport, retry 502/network+forceFreshSocket, fallback
URL 429 antigravity, abort/override/directFetch, re-execute
sesudah kredensial berganti, long-decode gemini 2 hop + cap
antigravity, prompt-rejection retry, fallback subkelas/codex/
input aneh/frozen/accountId/signature/sesi/addon hilang) +
native-executor 8/8 + base-executor-retry/gemini-long-decode/
antigravity-prompt-rejection/antigravity-retry-hook (total
85/85 di 6 file), cargo yur-executor unit 8/8 + golden 224/224
(Rust tidak berubah). Bench plan (VM, deepseek): kecil 2 msg
JS 0,008ms vs native 0,101ms/plan; besar 200 msg JS 0,87ms vs
native 2,50ms/plan — native MASIH LEBIH LAMBAT (envelope JSON
napi + jsonSafe), flag opt-in bukan klaim menang; aktivasi
produksi butuh keputusan bench tersendiri. Belum: translator
pivot penuh per format, executor spesialis di luar
Default/Antigravity, refresh OAuth/parseError tetap JS,
budget-per-key tetap mati, tes HP, aktivasi produksi
(pale-tide/hermes-orkut tidak disentuh), push/CI. Kuota 15+15
tidak terpenuhi (satu agent).

## Batch translator pivot #1, 18 Des 2026
Spec docs/rust-translator-pivot-batch1-spec.md. Pivot request
OpenAI -> Claude/Gemini(+CLI base+envelope)/Antigravity (termasuk
cabang Claude) di-port ke Rust di rust/yur-native/src/translator.rs
(reuse helper format yang sudah ter-port) dan di-switch di fungsi
pivot JS-nya sendiri di belakang flag yang sudah ada
YUR_NATIVE_TRANSLATOR=1 persis (default mati = JS persis; produksi
tidak berubah). Entropi/state tetap JS dan dipasok eksplisit:
ceiling model, CLAUDE_SYSTEM_PROMPT, signature default, cached
thought signature per id (sesi persis jalur JS, termasuk bug
credentials tidak diteruskan ke base CLI/antigravity-gemini), dan
project/request/session envelope yang sudah di-resolve JS;
kelayakan input ketat (lone-surrogate/-0/getter/frozen/aliasing/
dsb) dicek sebelum resolve supaya input tak layak tanpa
side-effect. _toolNameMap direkonstruksi sebagai Map JS.
Fallback fail-open total: flag mati/addon hilang/input di luar
kontrak/Rust menolak bentuk tak tercerminkan (tool tanpa nama,
image_url tanpa url, pesan null) -> JS asli utuh.
Golden differential lawan JS hidup 83/83 (claude 33, gemini 27,
gemini-cli-base 2, gemini-cli 3, antigravity 18; regenerasi
deterministik, hash sama dua run), cargo yur-native 142/142,
vitest native-translator-pivot 12/12 + native-translator/
request-normalization/billing/golden-request terkait (total
49/49 di 6 file), clippy tanpa warning baru dari kode pivot
(yur-native lama belum bersih, tidak diformat massal).
Bench pivot (VM): kecil 2 msg JS 0,061-0,244ms vs native
0,205-0,384ms; besar 200 msg JS 0,134-0,360ms vs native
1,857-2,544ms — native MASIH LEBIH LAMBAT di semua target
(envelope JSON napi + parser/kloning sendiri), flag opt-in bukan
klaim menang; aktivasi produksi butuh keputusan bench tersendiri
sama seperti executor. Belum: response pivot, request pivot lain
(kiro/cursor/ollama/commandcode/vertex/responses, ->openai),
translateRequest (thinking/prepareClaude/cloaking tetap JS),
budget-per-key tetap mati, tes HP, aktivasi produksi (pale-tide/
hermes-orkut tidak disentuh), push/CI. Kuota 15+15 tidak
terpenuhi (satu agent).

## Batch translator pivot #2 (response), 18 Des 2026
Spec docs/rust-translator-response-pivot-batch2-spec.md. Pivot
response Claude/Gemini/Antigravity -> OpenAI di-port ke Rust di
rust/yur-native/src/translator.rs dan di-switch di fungsi response
JS-nya sendiri di belakang flag yang sudah ada
YUR_NATIVE_TRANSLATOR=1 persis (default mati = JS persis; produksi
tidak berubah). Antigravity -> OpenAI adalah fungsi Gemini yang
sama (wrapper {response:{...}}); vertex:openai ikut ter-switch
bila flag nyala karena fungsi sama, dicatat apa adanya. Fungsi
stateful per chunk: Rust mengembalikan result + patch assignment
state berurutan + operasi Map toolCalls + efek
storeGeminiThoughtSignature; wrapper memproyeksikan field state
yang dibaca, lookup toolNameMap hanya nama di chunk ini, dan
size/entri toolCalls untuk chunk.index saja (nilai arguments
tidak menyeberang, op appendArgs menjalankan += partial persis
JS, anti-kuadratik), memasok satu nowMs, memvalidasi envelope
utuh baru menerapkan. Rust menolak bentuk tak tercerminkan
(model/id/nama tool undefined di hasil, index NaN, part null,
parts non-iterable, entri toolCalls asing yang disentuh) ->
fallback JS utuh atas state belum tersentuh, termasuk throw dan
efek parsialnya; tidak ada efek signature ganda. Perbedaan
disengaja: identitas objek (entri toolCalls/finalChunk.usage
salinan JSON, aliasing JS tidak direproduksi) dan satu nowMs per
chunk upstream.
Golden differential lawan JS hidup 82/82 (claude 41, gemini 41;
result + state sesudah + toolCalls sesudah + effects terverifikasi
ke store asli; regenerasi deterministik, hash sama dua run),
cargo yur-native 143/143, vitest native-translator-response-pivot
9/9 + native-translator(-pivot)/refusal/thinking-boundaries/
thought-signature/stream-tool-call-id terkait (total 57/57 di 7
file; 26/26 di 4 file stream juga hijau dengan flag nyala), fuzz
differential 600 sekuens x 12 chunk flag mati vs nyala identik,
clippy tanpa warning baru dari kode pivot (error clippy lama di
free_score.rs test tidak disentuh).
Bench pivot response (VM): claude text-delta kecil JS 0,0013ms vs
native 0,0217ms/chunk; input-json-delta arguments lama 10KB JS
0,0008 vs native 0,0252; text 32KB JS 0,0005 vs native 0,5196;
gemini text kecil JS 0,0008 vs native 0,0210; 100 parts JS 0,0150
vs native 0,7677; functionCall+signature JS 0,0230 vs native
0,0546 — native MASIH LEBIH LAMBAT di semua kasus per chunk
(envelope JSON napi + pivotJsonSafe), flag opt-in bukan klaim
menang; aktivasi produksi butuh keputusan bench tersendiri sama
seperti batch sebelumnya. Belum: response pivot lain (openai ->
claude/antigravity/responses, kiro/cursor/ollama/commandcode ->
openai), request pivot lain (kiro/cursor/ollama/commandcode/
vertex/responses, ->openai), translateRequest/translateResponse
(thinking/prepareClaude/cloaking/restoreToolNames tetap JS),
budget-per-key tetap mati, tes HP, aktivasi produksi (pale-tide/
hermes-orkut tidak disentuh), push/CI. Kuota 15+15 tidak
terpenuhi (satu agent).

## Batch mutasi API #4 (provider-nodes/proxy-pools create), 18 Des 2026
Spec docs/rust-nodes-pools-mutation-spec.md, di atas batch
mutasi #1 combos + #2/#3 settings (c01f3618, golden
323/323). Create paling aman saja: POST /api/provider-nodes
+ POST /api/proxy-pools di sidecar belakang
YUR_API_RUST_WRITE=1 (CSRF -> mode publik -> auth sama,
writer WAL IMMEDIATE nodes_pools_writer, fallback Node
sebelum tulis untuk bentuk di luar subset). Node: tiga
type, default/sanitasi baseUrl persis JS, baseUrl terisi
non-lokal fallback (DNS SSRF assertPublicUrlResolved tetap
JS), lokal hanya URL http/https bentuk ketat (WHATWG lain
fallback), audit provider_node.created lewat kanal
invalidasi baru /api/yur/internal/provider-node-invalidate
(token per-proses sama, dedupe, dampak terburuk audit
palsu). Pool: lokal saja selebihnya fallback SSRF Node,
normalize/mask relay_secret persis regex JS, tanpa notify
(create pool JS tanpa audit/cache; konsumen baca DB
segar). PUT/DELETE keduanya tetap Node (koneksi/enkripsi/
bound-count). Temuan adversarial: mask GET proxy-pools
Rust lama bukan *** persis JS + kemunculan pertama kosong
membocorkan kemunculan kedua; diperbaiki reuse mask POST,
golden referensi regex JS hidup. Golden lawan JS hidup
396/396 (konstanta prefix/default/type diekstrak source),
sidecar unit 36/36, yur-db 13+4, vitest invalidate
combo/settings/node + launcher 29/29 (test invalidate
baru masuk daftar CI), fmt+clippy -D warnings bersih.
Belum: PUT/DELETE node/pool, mutasi keys/providers,
enkripsi/migrasi, aktivasi produksi (pale-tide/hermes-orkut
tidak disentuh), push/CI, tes HP, single binary final.
Kuota 15+15 tidak terpenuhi (satu agent).

## Batch mutasi API #5 (keys create name-only), 18 Des 2026
Spec docs/rust-keys-mutation-spec.md, di atas batch
mutasi #4 nodes/pools create (b105b410, golden 396/396).
Create paling aman saja: POST /api/keys body {name}
persis di sidecar belakang YUR_API_RUST_WRITE=1
(CSRF -> mode publik -> auth sama, writer WAL IMMEDIATE
keys_writer kolom apiKeys persis skema 22, fallback Node
sebelum tulis untuk bentuk di luar subset). Budget-per-
key TIDAK dihidupkan: field kuota/grup/templat/aturan/
access/rpm/tpm/reset = kunci asing fallback Node, baris
Rust kuota NULL, tanpa enforcement baru. Nama verbatim
tanpa trim (whitespace sah), absen/null/"" 400, tipe
lain fallback. Key sk-yur- + 32 byte getrandom OS
base64url, hash sha256 hanya di DB (key=hash:<hex>),
plaintext hanya respons 201 no-store (deviasi hardening
tercatat), tidak dilog/tidak di invalidasi; audit
api_key.created lewat kanal invalidasi baru
/api/yur/internal/api-key-invalidate (token per-proses
sama, dedupe, payload tanpa key/hash, dampak terburuk
audit palsu). Temuan adversarial: launcher belum
meneruskan MACHINE_ID_SALT sehingga salt kustom operator
membuat machineId Rust menyimpang dari Node — kini
diteruskan hanya saat flag tulis nyala + tes; file
machine-id hilang/kosong fallback Node (Rust tidak
membuat file); entropi gagal fallback tanpa cadangan
lemah. Golden lawan JS hidup 447/447 (konstanta prefix/
byte/kolom INSERT/salt diekstrak source, hash diperiksa
boolean tanpa mencetak secret), sidecar unit 42/42,
yur-db 16+4, vitest invalidate combo/settings/node/key
+ launcher + dashboard-guard 75/75 (test invalidate
baru masuk daftar CI), fmt+clippy -D warnings bersih.
Belum: PUT/DELETE/GET-by-id keys, create berpatch,
enforcement budget-per-key, mutasi providers,
enkripsi/migrasi, aktivasi produksi (pale-tide/
hermes-orkut tidak disentuh), push/CI, tes HP, single
binary final. Kuota 15+15 tidak terpenuhi (satu agent).

## Batch mutasi API #6 (providers create apikey), 18 Des 2026
Spec docs/rust-providers-mutation-spec.md, di atas batch
mutasi #5 keys create (d17401b9, golden 447/447).
Create paling aman saja: POST /api/providers koneksi
apikey subset dashboard (provider id persis kategori
apikey/freeTier/authModes apikey dari katalog ter-embed,
apiKey+name+priority+testStatus, proxyPoolId null,
PSD kosong) di sidecar belakang YUR_API_RUST_WRITE=1
(CSRF -> mode publik -> auth sama, writer WAL IMMEDIATE
providers_writer kolom providerConnections persis
skema 10, fallback Node sebelum tulis untuk bentuk di
luar subset). Di luar subset tetap Node: kompatibel/
webCookie/oauth/ollama-local/bedrock(-xai)/PSD tak
kosong/proxy/pool terisi/displayName/defaultModel/
overwrite/PUT/DELETE/subroute. Konflik nama
provider+apikey+name = 409 PROVIDER_NAME_CONFLICT
persis JS sebelum master secret disentuh, bukan
menimpa apiKey orang. Enkripsi connCrypto kini di Rust
subset apiKey (scrypt KEK cache + HKDF per koneksi +
AES-256-GCM envelope v1 salt16/iv12 getrandom OS,
data DB persis connToRow termasuk connectionProxyUrl
kosong terhapus deleteSecrets; PSD respons utuh);
master hilang/kosong/env pendek/entropi gagal =
fallback Node, Rust tidak membuat file master.
Secret tidak keluar: apiKey hanya envelope DB, tidak
di respons/GET/invalidasi/log/Debug; audit
connection.saved lewat kanal invalidasi baru
/api/yur/internal/connection-invalidate (token
per-proses sama, dedupe, payload tanpa secret/nama,
dampak terburuk audit palsu). Temuan adversarial:
webCookie dikunci eksplisit di luar subset walau suatu
hari registry memberinya authModes apikey (authType JS
selalu cookie), query string POST diabaikan persis
route JS. Golden lawan JS hidup 518/518 (konstanta
error/audit/konflik/envelope diekstrak source, secret
diperiksa boolean dekripsi), sidecar unit 46/46,
yur-db 23+4, vitest invalidate
combo/settings/node/key/connection + launcher +
dashboard-guard 81/81 (test invalidate baru masuk
daftar CI), fmt+clippy -D warnings bersih. Belum:
PUT/DELETE/GET-by-id providers, OAuth/cookie/import/
validate/test, kompatibel node connection, PSD/proxy,
migrasi plaintext, aktivasi produksi (pale-tide/
hermes-orkut tidak disentuh), push/CI, tes HP, single
binary final. Kuota 15+15 tidak terpenuhi (satu agent).

## Batch API #7 (models alias/disabled), 18 Des 2026
Spec docs/rust-models-alias-disabled-spec.md, di atas
batch mutasi #6 providers create (d538e858, golden
518/518). Inventaris: 240 route.js = 235 asli + 5
internal invalidasi; 10 path sudah ter-port sebagian,
batch ini menambah 2 path (12 total). GET+PUT+DELETE
/api/models/alias + GET+POST+DELETE
/api/models/disabled di sidecar (GET YUR_API_RUST,
mutasi YUR_API_RUST_WRITE, CSRF -> mode publik ->
auth sama, writer WAL IMMEDIATE models_kv_writer kv
scope modelAliases/disabledModels, fallback Node
sebelum tulis untuk bentuk di luar subset). Tanpa
kanal invalidasi + tanpa syarat token: route/repo JS
tanpa audit/cache, konsumen membaca DB segar;
golden membuktikan nol notify + token absen tetap
Rust. Jebakan JS dicerminkan/difallback-kan: urutan
kunci integer-like, __proto__, properti warisan
Object.prototype pada query providerAlias, falsy
400 urutan route, Set dedupe merge, ids kosong tetap
upsert baris [], value kv aneh fallback. Golden lawan
JS hidup 603/603, sidecar unit 51/51, yur-db 26+4,
fmt+clippy -D warnings bersih. Belum: models
custom/availability/catalog-sync/test, key-templates,
PUT/DELETE keys/providers/nodes/pools, OAuth/auth
mutasi, cli-tools/tunnel/headroom/pxpipe, usage,
executor/translator penuh, switch penulis DB,
single binary final, tes HP, aktivasi produksi
(pale-tide/hermes-orkut tidak disentuh), push/CI.
Kuota 15+15 tidak terpenuhi (satu agent).

## Batch API #8 (usage read-only aman), 18 Des 2026
Spec docs/rust-usage-readonly-spec.md, di atas batch
#7 models alias/disabled (9261a9d0, golden 603/603;
228 route asli sisa). Tiga route usage paling aman:
GET /api/usage/logs + /api/usage/request-logs
(getRecentLogs(200) identik) + GET /api/usage/providers
(DISTINCT provider + nama node/katalog) di sidecar
belakang YUR_API_RUST=1, guard batch berauth sama,
tanpa invalidasi (tanpa audit/cache Node, golden nol
notify). Sengaja tetap Node: usage [connectionId]
(jaringan+refresh menulis), stats/history/chart/stream
(state in-memory pending/active/errorProvider),
export (gate khusus+streaming), request-details
(payload teredaksi). Kolom secret tidak di-SELECT:
usageHistory tanpa apiKey/endpoint/cost/meta, nama
akun dari id/name/email koneksi saja (data envelope
tidak dibaca/didekripsi, master tidak disentuh —
wire identik karena kolom menimpa dekripsi di
rowToConn), providers id/name node saja. Tanggal log
waktu lokal dicerminkan parser TZif v1-v3 + POSIX
offset-tetap sendiri (tanpa crate tanggal); launcher
meneruskan TZ Node hanya saat flag nyala (termasuk
kosong=UTC); DST POSIX beraturan tanpa file zoneinfo,
nama localtime, timestamp format bebas, provider
non-ASCII, kunci warisan/__proto__ tanpa own, slice
surrogate, tokens null/objek/surrogate, BLOB/integer
raksasa, tabel hilang = fallback Node. Nama provider
persis AI_PROVIDERS (urutan kategori free/freeTier/
oauth/apikey/webCookie, alias uiAlias||alias,
display.name) dari katalog ter-embed; golden
membangun referensi dari REGISTRY JS hidup.
Golden lawan JS hidup 648/648 (603+45: zona
Jakarta/New_York DST/UTC0/WIB-7/kosong/tanpa-TZ,
cap 200, apiKey tidak keluar, fallback persis),
sidecar unit 57/57, yur-db 26+4, launcher vitest 9/9,
fmt+clippy -D warnings bersih. Belum: usage lain 9
route, models custom/availability/catalog-sync/test,
key-templates, PUT/DELETE keys/providers/nodes/pools,
OAuth/auth mutasi, cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB, single
binary final, tes HP, aktivasi produksi
(pale-tide/hermes-orkut tidak disentuh), push/CI.
Sisa 225 route asli belum tersentuh. Kuota 15+15
tidak terpenuhi (satu agent).

## Batch API #9 (models custom/availability read-only), 18 Des 2026
Spec docs/rust-models-custom-availability-spec.md, di
atas batch #8 usage read-only (247d281f, golden
648/648; 225 route asli sisa). Dua GET paling aman
kelompok models: GET /api/models/custom
(Object.values kv customModels) + GET
/api/models/availability (lock cooldown +
unavailable koneksi) di sidecar belakang
YUR_API_RUST=1, guard batch berauth sama, tanpa
invalidasi (tanpa audit/cache Node, golden nol
notify + DB utuh). Mutasi POST/DELETE custom + POST
availability clearCooldown tetap Node utuh termasuk
flag tulis nyala. Sengaja tetap Node: GET/PUT
/api/models (cache in-memory 30 detik +
capabilities 1.808 model), catalog-sync/test
(jaringan), pricing-summary. Custom: kunci
integer-like Object.values menaik duluan, isi objek
urutan JSON.stringify rekursif, __proto__ kunci/
value bukan objek/rusak/integer raksasa/-0.0/
overflow/surrogate/BLOB fallback. Availability:
kolom id/provider/name/email/priority/data saja,
dekripsi envelope batch #3 wajib karena kunci
modelLock_<model bernama token/secret/dst> cocok
regex isSecretField JS dan ikut terenkripsi (secret
tidak keluar, master tidak dibuat Rust, state error
tetap jawab lock plaintext/unavailable persis JS);
data rusak/array/skalar tanpa entri persis JS,
lock falsy dilewati, lock truthy bukan string/
tanggal bebas/priority teks/kolom BLOB fallback,
sort stabil priority||999. Pengetatan
rows_as_json_checked: REAL non-finite kini fallback
(pemakai lama keys/quota ikut aman).
Golden lawan JS hidup 695/695 (648+47: baseline
koneksi rusak/array lama, envelope lock token-model,
master beda, fallback persis, tabel hilang dibuat
ulang), sidecar unit 61/61, yur-db 26+4,
fmt+clippy -D warnings bersih. Belum: models
catalog-sync/test/pricing-summary + GET/PUT
/api/models, usage lain 9 route, key-templates,
PUT/DELETE keys/providers/nodes/pools, OAuth/auth
mutasi, cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB,
single binary final, tes HP, aktivasi produksi
(pale-tide/hermes-orkut tidak disentuh), push/CI.
Sisa 223 route asli belum tersentuh. Kuota 15+15
tidak terpenuhi (satu agent).

## Batch API #10 (models pricing-summary read-only), 18 Des 2026
Spec docs/rust-models-pricing-summary-spec.md, di
atas batch #9 models custom/availability
(5b008283, golden 695/695; 223 route asli sisa).
Satu route POST read-only paling aman kelompok
pricing/models: POST /api/models/pricing-summary
di sidecar belakang YUR_API_RUST=1 saja (bukan
flag tulis, tanpa token invalidasi/notify/tulis
DB), guard CSRF -> mode publik -> auth persis
dashboardGuard, fallback replay body. Sengaja
tetap Node: GET/PATCH/DELETE /api/pricing (cache
in-memory 5 detik + pasangan mutasi), GET/PUT
/api/models (cache 30 detik), catalog-sync/test
(jaringan). Tabel konstanta pricing.js ter-embed
codegen gen-pricing-tables.mjs (134 MODEL_PRICING
+ 112 provider-model + 53 PATTERN_PRICING);
golden mengimpor fungsi pricing.js asli dan
meminta semua kunci, jadi lupa codegen = merah.
Resolusi: kv pricing user truthy -> PROVIDER_
PRICING -> cline-free zero -> MODEL_PRICING
base/model -> pola glob pertama (.* tidak
menyeberang newline, ASCII case-insensitive);
free = zero/cline-free alias/:free. Fallback:
entri truthy bukan string, id/provider/base
warisan Object.prototype atau non-ASCII, kv
__proto__/value bukan objek/harga truthy bukan
objek/field harga truthy bukan angka/angka tak
aman/surrogate/overflow/BLOB, header guard/auth
non-UTF8, body >1MiB deklarasi proxy (chunked
413 deviasi sama mutasi). Body rusak = {} dan
body null = 500 persis JS; GET/HEAD/method lain
tetap Node (golden menangkap GET sempat jatuh ke
handler batch #1, difix eksplisit). Golden lawan
JS hidup 745/745 (695+50), sidecar unit 66/66,
yur-db 26+4, fmt+clippy -D warnings bersih.
Belum: GET/PATCH/DELETE /api/pricing, models
catalog-sync/test + GET/PUT /api/models, usage
lain 9 route, key-templates, PUT/DELETE
keys/providers/nodes/pools, OAuth/auth mutasi,
cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB,
single binary final, tes HP, aktivasi produksi
(pale-tide/hermes-orkut tidak disentuh), push/CI.
Sisa 222 route asli belum tersentuh. Kuota 15+15
tidak terpenuhi (satu agent).

## Batch API #11 (keys PUT isActive + DELETE), 18 Des 2026
Spec docs/rust-keys-put-delete-spec.md, di atas batch
#10 pricing-summary (25f76671, golden 745/745; 222
route asli sisa). Dua route mutasi keys tersisa dari
create batch mutasi #5: PUT /api/keys/:id subset
{isActive: boolean} saja (payload toggle dashboard) +
DELETE /api/keys/:id, di sidecar belakang
YUR_API_RUST_WRITE=1, guard CSRF -> mode publik ->
auth persis dashboardGuard, fallback replay body.
Budget-per-key tidak disentuh: kunci kuota/access/
grup/templat/aturan/reset/rpm/tpm di body fallback
Node; UPDATE Rust satu kolom isActive saja (kolom
kuota terpasang utuh byte-per-byte); DELETE hanya
bila nol baris apiKeyQuotaUsage (usage ada/yatim/
tabel hilang fallback Node yang menghapus counter).
PUT JS menulis ulang banyak kolom dari rowToKey lossy,
jadi Rust hanya baris kanonis (penulisan-ulang JS
identik kecuali isActive: access ter-normalize,
routingRules JSON.stringify identik + integer aman,
kuota/rpm/tpm integer aman/null, keyPrefix terisi
supaya secret key/keyHash tidak pernah di-SELECT);
non-kanonis fallback. Audit api_key.updated
{id, fields:["isActive"]} + api_key.deleted {id} via
perluasan kanal invalidasi api-key v1 (validator
fields dikunci subset, type warisan prototype
ditolak). Trigger apiKeys/usage, id duplikat, id
>400, header non-UTF8 fallback; traversal backslash
segmen id ditolak sidecar (sekalian combos), id
ter-encode %2F diteruskan Node. Golden lawan JS
hidup 807/807 (745+62), sidecar unit 70/70, yur-db
28+4, unit invalidasi JS 7/7, fmt+clippy -D warnings
bersih. Belum: GET by id keys + PUT access/grup/
templat/aturan/kuota/reset, GET/PATCH/DELETE
/api/pricing, models catalog-sync/test + GET/PUT
/api/models, usage lain 9 route, key-templates,
PUT/DELETE providers/nodes/pools, OAuth/auth mutasi,
cli-tools/tunnel/headroom/pxpipe, executor/translator
penuh, switch penulis DB, single binary final, tes
HP, aktivasi produksi (pale-tide/hermes-orkut tidak
disentuh), push/CI.
Sisa 220 route asli belum tersentuh. Kuota 15+15
tidak terpenuhi (satu agent).

## Batch API #12 (providers PUT isActive + DELETE), 18 Des 2026
Spec docs/rust-providers-put-delete-spec.md, di atas
batch #11 keys PUT/DELETE (e19fd5a8, golden 807/807;
220 route asli sisa). Dua route mutasi providers
tersisa dari create batch mutasi #6: PUT
/api/providers/:id subset {isActive: boolean} saja
(payload toggle dashboard) + DELETE
/api/providers/:id, di sidecar belakang
YUR_API_RUST_WRITE=1, guard CSRF -> mode publik ->
auth persis dashboardGuard, fallback replay body.
PUT Rust hanya UPDATE isActive+updatedAt, kolom data/
envelope tidak disentuh byte-per-byte; hanya baris
kanonis (data JSON.stringify identik, state encrypted/
none, secret string hanya empat field strip respons,
PSD objek polos tanpa sessionToken/opendesign) —
plaintext (JS migrasi), error (JS membuang envelope),
envelope tanpa secret, secret bersarang/PSD proxy,
priority/name/apiKey/PSD/proxyPoolId di body fallback
Node. PUT JS tanpa audit = nol notify. DELETE
mencerminkan reorderInTx (sibling id/priority/
updatedAt saja tanpa SELECT data, sort stabil
priority||0 naik + updatedAt turun, tie/null/epoch
persis), audit connection.deleted {id} via perluasan
kanal invalidasi connection v1 (type warisan
prototype ditolak hasOwn); subroute statis
validate/import/dll tetap Node, traversal backslash
ditolak, id DELETE >400 fallback (PUT tanpa audit
tetap Rust). Golden lawan JS hidup 879/879 (807+72),
sidecar unit 75/75, yur-db 31+4, unit invalidasi JS
7/7, fmt+clippy -D warnings bersih. Belum: GET by id
providers + PUT priority/name/apiKey/PSD/proxy/pool,
GET by id keys + PUT access/grup/templat/aturan/
kuota/reset, GET/PATCH/DELETE /api/pricing, models
catalog-sync/test + GET/PUT /api/models, usage lain
9 route, key-templates, PUT/DELETE nodes/pools,
OAuth/auth mutasi, cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB, single
binary final, tes HP, aktivasi produksi
(pale-tide/hermes-orkut tidak disentuh), push/CI.
Sisa 218 route asli belum tersentuh. Kuota 15+15
tidak terpenuhi (satu agent).

## Batch API #13 (provider-nodes + proxy-pools PUT/DELETE), 18 Des 2026
Spec docs/rust-nodes-pools-put-delete-spec.md, di atas
batch #12 providers PUT/DELETE (7fd0e23a, golden
879/879; 218 route asli sisa). Empat route mutasi
tersisa nodes/pools: PUT/DELETE /api/provider-nodes/:id
+ PUT/DELETE /api/proxy-pools/:id subset aman di
sidecar belakang YUR_API_RUST_WRITE=1, guard CSRF ->
mode publik -> auth persis dashboardGuard, fallback
replay body. Node PUT hanya baris kanonis tiga type
(data persis {prefix,apiType?,baseUrl}) + NOL koneksi
provider=id (ada koneksi = PSD re-enkripsi envelope
tetap Node), lokal + URL ketat saja (SSRF/WHATWG JS),
audit provider_node.updated fields terkunci via
perluasan kanal invalidasi node v1. Node DELETE:
koneksi provider + kv customModels LIKE '<id>|%'
persis SQL JS + baris node satu transaksi, audit
deleted {id,name}; id wildcard %/_ fallback (bug LIKE
JS tidak ditiru). Pool PUT parsial persis
normalizeProxyPoolUpdate atas baris kanonis (extra
kanonis utuh, secret extra fallback), urutan merge
JS, mask relay_secret; relay_secret=*** restore +
proxyUrl non-lokal SSRF fallback; 404 mendahului
parse body persis JS; tanpa audit = nol notify. Pool
DELETE: 409 hitungan terikat dari scan json_extract
SQL tanpa dekripsi/SELECT secret (proxyPoolId bukan
field secret), envelope _yurEnc/escape \u/kunci ganda/
data rusak koneksi = fallback Node. Subroute statis
validate/deploy + GET pool by id tetap Node, traversal
backslash ditolak, trigger (termasuk kapitalisasi
tabel beda)/skema tak persis/id duplikat fallback.
Golden lawan JS hidup 930/930 (879+51), sidecar unit
79/79, yur-db 32+4, unit invalidasi JS 7/7, fmt+clippy
-D warnings bersih. Belum: GET by id pool/providers/
keys + PUT providers priority/name/apiKey/PSD/proxy +
PUT keys access/grup/templat/aturan/kuota/reset,
GET/PATCH/DELETE /api/pricing, models catalog-sync/
test + GET/PUT /api/models, usage lain 9 route,
key-templates, OAuth/auth mutasi, cli-tools/tunnel/
headroom/pxpipe, executor/translator penuh, switch
penulis DB, single binary final, tes HP, aktivasi
produksi (pale-tide/hermes-orkut tidak disentuh),
push/CI. Sisa 214 route asli belum tersentuh. Kuota
15+15 tidak terpenuhi (satu agent).

## Batch API #14 (GET by id keys/providers/proxy-pools read-only), 18 Des 2026
Spec docs/rust-get-by-id-keys-providers-pool-spec.md, di
atas batch #13 nodes/pools PUT/DELETE (18eba6f1, golden
930/930; 214 route-method asli sisa). Tiga GET by id
yang ditinggal batch #11/#12/#13: GET /api/keys/:id,
GET /api/providers/:id, GET /api/proxy-pools/:id
read-only di sidecar belakang YUR_API_RUST=1 saja
(bukan flag tulis, tanpa token invalidasi/notify/tulis
DB; flag tulis hidup/mati sama), guard mode publik ->
auth persis dashboardGuard GET (tanpa CSRF, auth
mendahului 404), fallback proxy request utuh. Beda
list dipertahankan persis: key tanpa quotaUsage/fxRate
(budget-per-key tetap mati, keyHash tidak di-SELECT),
provider tanpa enrich nama kompatibel/katalog dan
tanpa baca providerNodes (strip toProviderConnection-
Response sempitnya persis, envelope connCrypto state
error master salah tanpa secret), pool tanpa bound-
ConnectionCount/sort (mask relay_secret, updatedAt
sampah lolos). Subroute statis providers/pool tetap
Node semua method (baris ber-id sama tidak diambil),
kapital/trailing/subpath/method lain fallback,
backslash/dot traversal 404 sidecar existing, header
ganda/non-UTF8 fallback, duplikat id/tabel hilang/
BLOB/integer raksasa/surrogate/overflow/deep fallback.
Golden lawan JS hidup 959/959 (930-3 ekspektasi lama
GET-fallback dicabut + kasus batch ini), sidecar unit
80/80, yur-db 32+5, fmt+clippy -D warnings bersih.
Belum: PUT providers priority/name/apiKey/PSD/proxy +
PUT keys access/grup/templat/aturan/kuota/reset,
GET/PATCH/DELETE /api/pricing, models catalog-sync/
test + GET/PUT /api/models, usage lain 9 route,
key-templates, OAuth/auth mutasi, cli-tools/tunnel/
headroom/pxpipe, executor/translator penuh, switch
penulis DB, single binary final, tes HP, aktivasi
produksi (pale-tide/hermes-orkut tidak disentuh),
push/CI. Sisa 211 route-method asli belum tersentuh.
Kuota 15+15 tidak terpenuhi (satu agent).

## Batch API #15 (key-templates), 18 Des 2026
Spec docs/rust-key-templates-spec.md, di atas batch
#14 GET by id (2b2fa289, golden 959/959; 211
route-method asli sisa). Seluruh keluarga
key-templates (5 route-method): GET list + GET
/:name read-only flag YUR_API_RUST, POST/PUT/DELETE
flag tulis, TANPA token invalidasi/notify (route+
repo JS tanpa audit/cache, konsumen baca DB segar,
pola batch #7). Guard CSRF -> publik -> auth persis
dashboardGuard deny-by-default, auth mendahului
404/400, PUT 404 mendahului parse body.
validateRoutingRules dicerminkan penuh (trim
himpunan whitespace JS persis, dedup, maxPower
range-sebelum-floor 10.9 ditolak, koersi Number
non-angka fallback, field budget/kuota dibuang —
budget-per-key tetap mati, tabel kuota/secret key
tidak disentuh, cek in-use hanya apiKeys.keyTemplate).
Bug JS dipertahankan lewat fallback, tidak
dikodifikasi/diperbaiki: DELETE in-use 409 tidak
pernah jalan (repo boolean vs route res.ok), jadi
Rust hanya menghapus templat tak terpakai, in-use
fallback Node yang menjalankan JS apa adanya.
Nama ber-% fallback (double-decode decodeURIComponent
atas param Next), rename tidak cascade ke key
(yatim persis JS), PUT patch-kosong menulis ulang
rules ternormalisasi, overflow body 1e999 fallback
bukan 500, writer WAL IMMEDIATE kolom persis + nol
trigger + indeks UNIQUE nama terverifikasi,
duplikat/BLOB/huge/surrogate/overflow/deep/header
ganda fallback, backslash/dot 404 sidecar existing.
Golden lawan JS hidup 1000/1000 (959+41), sidecar
unit 85/85, yur-db 35+5, fmt+clippy -D warnings
bersih. Belum: PUT providers priority/name/apiKey/
PSD/proxy + PUT keys access/grup/templat/aturan/
kuota/reset, GET/PATCH/DELETE /api/pricing, models
catalog-sync/test + GET/PUT /api/models, usage lain
9 route, OAuth/auth mutasi, cli-tools/tunnel/
headroom/pxpipe, executor/translator penuh, switch
penulis DB, single binary final, tes HP, aktivasi
produksi (pale-tide/hermes-orkut tidak disentuh),
push/CI. Sisa 206 route-method asli belum tersentuh.
Kuota 15+15 tidak terpenuhi (satu agent).

## Batch API #16 (pricing GET/PATCH/DELETE), 18 Des 2026
Spec docs/rust-pricing-spec.md, di atas batch #15
key-templates (7f40c646, golden 1000/1000; 206
route-method asli sisa). Seluruh keluarga pricing (3
route-method): GET merged PROVIDER_PRICING + user flag
YUR_API_RUST segar DB (cache Node 5 detik tidak ditiru,
deviasi terarah aman dinyatakan di spec: lebih segar,
tidak pernah lebih basi dari commit), PATCH/DELETE flag
tulis + token invalidasi + upstream loopback, guard
CSRF -> publik -> auth persis dashboardGuard. Kanal
invalidasi baru pricing-invalidate (payload v1
pricing.updated kunci persis, dedupe, guard pengecualian
sempit, route internal impor invalidatePricingCache dari
pricingRepo file yang sama) membersihkan cache
getPricing Node sesudah COMMIT persis invalidate() JS,
termasuk PATCH {} / DELETE kosong; tanpa token mutasi
fallback Node sebelum tulis. PATCH respons user saja,
DELETE respons merged, model-saja tanpa provider reset
SEMUA persis JS, ganti model utuh bukan merge field,
validasi 400 urutan Object.entries + body rusak 500,
Infinity/huge/[1e-6,1e-5) fallback, -0 normalisasi.
Bug JS lewat fallback, tidak dikodifikasi: provider/model
__proto__/warisan (hilang/pollusi prototype), null/rusak
di provider default (Object.entries(null) throw 500,
golden menangkapnya dari referensi), array entri indeks.
Writer WAL kv kolom persis + nol trigger + UNIQUE
(scope,key), baca SQL identik getAll JS (urutan provider
query plan sama), respons dari baca-ulang dalam transaksi
(tidak tercerminkan = rollback fallback). Golden lawan
JS hidup 1043/1043 (1000+43), sidecar unit 89/89,
yur-db 38+5, unit invalidasi JS 5/5 (semua kanal 41/41),
fmt+clippy -D warnings bersih. Belum: PUT providers
priority/name/apiKey/PSD/proxy + PUT keys access/grup/
templat/aturan/kuota/reset, models catalog-sync/test +
GET/PUT /api/models, usage lain 9 route, OAuth/auth
mutasi, cli-tools/tunnel/headroom/pxpipe, executor/
translator penuh, switch penulis DB, single binary
final, tes HP, aktivasi produksi (pale-tide/hermes-orkut
tidak disentuh), push/CI. Sisa 203 route-method asli
belum tersentuh. Kuota 15+15 tidak terpenuhi (satu
agent).

## Batch API #17 (PUT providers priority/name), 18 Des 2026
Spec docs/rust-providers-priority-name-spec.md, di atas
batch #16 pricing (9b5d8db7, golden 1043/1043; 203
route-method asli sisa). Bukan route-method baru:
subset PUT /api/providers/:id diperluas dari
{isActive} menjadi {isActive?, priority?, name?}
minimal satu kunci, flag YUR_API_RUST_WRITE yang sama,
guard CSRF -> publik -> auth, token invalidasi +
upstream loopback gerbang masuk jalur tulis, fallback
replay body. Priority memicu reorderInTx pool persis
JS (target priority diminta + updatedAt now, sibling
id/priority/updatedAt saja tanpa SELECT data, sort
stabil priority||0 naik + updatedAt turun, tie
masa-depan/null/epoch persis; respons priority =
diminta walau DB ternormalisasi 1..N, provider NULL
verbatim tanpa reorder; tie penuh target-vs-sibling
fallback karena posisi rowid target tidak dibaca
writer). Name string tanpa kontrol/null/kosong/
duplikat persis JS tanpa cek unik. PUT tanpa audit/
cache JS = nol notify, kanal invalidasi tidak
diperluas. Baris target kanonis batch #12 (data/
envelope utuh byte-per-byte, secret strip empat
field); isActive absen di patch mewajibkan kolom lama
0/1 (upsert JS menormalisasi), kolom tertimpa patch
tidak perlu kanonis; sibling junk hanya menghalangi
priority, name saja tetap sukses; overflow 1e999
fallback bukan 500, notasi 2.0/1e2/-0 = integer JS
yang sama. Writer UpdatePatch: UPDATE kolom patch +
updatedAt lalu UPDATE priority reorder tervalidasi
(id dikenal target/sibling, target 1..=pool unik)
sebelum tulis, COMMIT ambigu retry idempoten.
Golden lawan JS hidup 1087/1087 (1043-2 kasus fallback
lama yang dibalik jadi sukses +46 kasus batch ini),
sidecar unit 91/91, yur-db 39+5, fmt+clippy
-D warnings bersih. Belum: PUT providers
apiKey/PSD/proxy/pool/globalPriority/defaultModel/
testStatus/lastError + PUT keys
access/grup/templat/aturan/kuota/reset, models
catalog-sync/test + GET/PUT /api/models, usage lain
9 route, OAuth/auth mutasi, cli-tools/tunnel/
headroom/pxpipe, executor/translator penuh, switch
penulis DB, single binary final, tes HP, aktivasi
produksi (pale-tide/hermes-orkut tidak disentuh),
push/CI. Sisa 203 route-method asli belum tersentuh
(batch ini memperluas subset route yang sudah ada).
Kuota 15+15 tidak terpenuhi (satu agent).

## Batch API #18 (PUT keys access/grup/templat/aturan), 18 Des 2026
Spec docs/rust-keys-access-group-template-rules-spec.md,
di atas batch #17 providers priority/name (1a1b1fb9,
golden 1087/1087; 203 route-method asli sisa). Bukan
route-method baru: subset PUT /api/keys/:id diperluas
dari {isActive} menjadi {isActive?, access?, keyGroup?,
keyTemplate?, routingRules?} minimal satu kunci, flag
YUR_API_RUST_WRITE yang sama, guard CSRF -> publik ->
auth, token invalidasi gerbang jalur tulis, fallback
replay body. Budget-per-key tetap mati: kuota/reset/
rpm/tpm/name/kunci asing fallback Node, kolom kuota/
rpm/tpm + tabel usage tidak disentuh, kunci budget di
routingRules dibuang validateRoutingRules persis JS.
Urutan JS: parse 500 -> 404 id mendahului validasi ->
access 400 (validateKeyAccessInput persis: kunci
ekstra urutan Object.keys integer-like, restricted,
allow tipe/>200/entri trim >256 UTF-16, normalize
trim/dedupe case-insensitive, unrestricted allow
dibuang tersimpan "[]"; entri non-ASCII/kontrol
fallback) -> keyGroup 400/trim/null ("" 400) ->
keyTemplate 400/404 templat tidak ada ("" lepas,
tanpa trim, cek keberadaan dalam transaksi IMMEDIATE
yang sama, tabel hilang/kolom beda fallback) ->
routingRules validate_rules batch #15 (null/{} hapus,
allowCombos [] dipertahankan, koersi maxPower +
kontrol fallback). Baris kanonis hanya kolom di luar
patch; junk kolom yang ditimpa patch sukses, isActive
absen mewajibkan kolom lama 0/1. Audit api_key.updated
fields subhimpunan terurut rute via perluasan kanal
invalidasi api-key (validator Node menolak kosong/
duplikat/asing/urutan salah; payload tanpa nilai
field/secret, key/keyHash tidak di-SELECT). Writer
UpdatePatch allowlist enam kolom tervalidasi sebelum
tulis (kuota/secret tidak bisa masuk), trigger
kapital lower(tbl_name) fallback, COMMIT ambigu retry
idempoten. Golden lawan JS hidup 1146/1146 (1087-3
kasus fallback lama yang dibalik jadi sukses +62
kasus batch ini), sidecar unit 93/93, yur-db 40+5,
unit invalidasi JS 7/7, fmt+clippy -D warnings
bersih. Belum: PUT providers
apiKey/PSD/proxy/pool/globalPriority/defaultModel/
testStatus/lastError + PUT keys kuota/reset/rpm/tpm,
models catalog-sync/test + GET/PUT /api/models, usage
lain 9 route, OAuth/auth mutasi, cli-tools/tunnel/
headroom/pxpipe, executor/translator penuh, switch
penulis DB, single binary final, tes HP, aktivasi
produksi (pale-tide/hermes-orkut tidak disentuh),
push/CI. Sisa 203 route-method asli belum tersentuh
(batch ini memperluas subset route yang sudah ada).
Kuota 15+15 tidak terpenuhi (satu agent).

## Batch API #19 (usage chart read-only), 18 Des 2026
Spec docs/rust-usage-chart-spec.md, di atas batch #18
PUT keys access/grup/templat/aturan (9073cad8, golden
1146/1146; 203 route-method asli sisa). Koreksi catatan
batch #8: chart bukan state in-memory — getChartData
murni baca DB, jadi usage route aman berikutnya. Satu
route-method baru GET /api/usage/chart period
today/24h/7d/30d/60d/all (default/kosong 7d, nilai
pertama menang) flag YUR_API_RUST saja (bukan flag
tulis, nol notify termasuk flag tulis nyala), guard
publik -> auth -> validasi period 400 Invalid period
sebelum zona/DB usage (anon invalid 401, publik 404,
tabel usage hilang/TZ rusak invalid tetap 400), header
ganda/non-UTF8 fallback sebelum publik. today/24h:
24 bucket jam absolut dari usageHistory (SELECT hanya
timestamp/prompt/completion/cost, apiKey tidak pernah
di-SELECT), label en-US hour12:false lokal TZ Node
(parser TZif/POSIX batch #8, tengah malam hilang/
berulang DST fallback), akumulasi f64 urutan query JS.
7d/30d/60d/all: usageDaily loadDaysInRange persis,
label Dec 17, all earliest kanonis diffDays <=3662
(kosong [], masa depan 1 bucket). Subset fallback
Node: timestamp bebas/BLOB, teks-angka/BLOB/Inf/
integer raksasa (koersi string + beda driver),
daily __proto__/duplikat/BLOB, field string/true/
objek/1e999/depth/surrogate, cap 1jt history/20rb
daily, tabel hilang (500 JS tetap milik Node).
Budget-per-key mati, branding tetap,
Keybit/xiangchipi/Kei mati. Golden lawan JS hidup
1208/1208, sidecar unit 96/96, yur-db 40+5, fmt+clippy
-D warnings bersih. Belum: usage lain 8 route
(stats/history/stream in-memory, export/
request-details payload, [connectionId] jaringan+
refresh menulis), models catalog-sync/test + GET/PUT
/api/models, PUT providers/keys sisa, OAuth/auth
mutasi, cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB, single
binary final, tes HP, aktivasi produksi
(pale-tide/hermes-orkut tidak disentuh), push/CI.
Sisa 202 route-method asli belum tersentuh. Kuota
15+15 tidak terpenuhi (satu agent).

## Batch API #20 (models test GET read-only), 18 Des 2026
Spec docs/rust-models-test-spec.md, di atas batch #19
usage chart (a7077fc3, golden 1208/1208; 202
route-method asli sisa). Pilihan kandidat dibedah:
catalog-sync GET/POST tidak aman (state in-memory
sync + fetch models.dev + tulis file + invalidasi
wildcard), models/test POST tidak aman (ping jaringan
+ pin koneksi + tulis record) — ketiganya tetap Node
utuh, catalog-sync tidak didaftarkan sidecar. Yang
di-port satu route-method GET /api/models/test
(providerAlias absen/kosong = semua, terisi = filter
prefix alias+"/" persis, nilai pertama menang) flag
YUR_API_RUST saja (bukan flag tulis, nol notify
termasuk flag tulis nyala, POST ping tetap fallback),
guard publik -> auth, header ganda/non-UTF8 fallback
sebelum publik. getAll kv modelTestResults SQL
identik JS tanpa ORDER BY (urutan query plan sama),
cap 20rb baris iterasi malas, parseJson invalid ->
null dicerminkan, value bukan objek/duplikat kunci
JSON/__proto__ bersarang persis JS, urutan kunci
integer-like dulu. Subset fallback Node: kunci
__proto__/duplikat (mengubah objek all sebelum
filter), kunci/value non-TEXT (BLOB/NULL), value
1e999/integer raksasa/-0/surrogate/deep >100/>64KiB
di dalam filter (isi aneh luar prefix tidak
menghalangi filter, persis JS), kunci/alias >4000
UTF-16, tabel kv hilang (500 JS milik Node).
Budget-per-key mati, branding tetap,
Keybit/xiangchipi/Kei mati. Golden lawan JS hidup
1242/1242, sidecar unit 98/98, yur-db 41+5, fmt+clippy
-D warnings bersih. Belum: catalog-sync GET/POST +
models/test POST, usage lain 8 route (stats/history/
stream in-memory, export/request-details payload,
[connectionId] jaringan+refresh menulis), GET/PUT
/api/models, PUT providers/keys sisa, OAuth/auth
mutasi, cli-tools/tunnel/headroom/pxpipe, executor/
translator penuh, switch penulis DB, single binary
final, tes HP, aktivasi produksi (pale-tide/
hermes-orkut tidak disentuh), push/CI. Sisa 201
route-method asli belum tersentuh. Kuota 15+15 tidak
terpenuhi (satu agent).

## Batch API #21 (usage request-details read-only), 18 Des 2026
Spec docs/rust-usage-request-details-spec.md, di atas
batch #20 models test GET (a150ecb9, golden
1242/1242; 201 route-method asli sisa). Satu
route-method baru GET /api/usage/request-details
(baca DB murni: writeBuffer belum ter-flush memang
tidak terlihat JS maupun Rust; payload
request/providerRequest/providerResponse/response
diredaksi {redacted:true} persis route JS, posisi
kunci dipertahankan, kunci absen tidak ditambah,
kolom selain data tidak di-SELECT) flag YUR_API_RUST
saja (bukan flag tulis, nol notify termasuk flag
tulis nyala, export tetap Node tidak didaftarkan),
guard publik -> auth -> validasi page/pageSize 400
sebelum DB (anon invalid 401, publik 404, tabel
hilang invalid tetap 400), header ganda/non-UTF8
fallback sebelum publik. parseInt tanpa radix
dicerminkan (whitespace/tanda/0x/prefix digit,
NaN->1/20), filter provider/model/connectionId/
status kesetaraan SQL identik repo (COUNT + SELECT
data ORDER BY timestamp DESC LIMIT/OFFSET, tie =
query plan sama), start/endDate hanya kanonis
(date-only UTC, datetime berzona Z/±HH:mm) hasil
toISOString persis. parseJson(data,{}) invalid->{}
dan spread bukan-objek (array/string BMP indeks,
angka/bool/null {}) dicerminkan, urutan kunci
integer-like + __proto__ own. Subset fallback Node:
tanggal longgar/rollover/tanpa-zona/invalid (500 JS
milik Node), page >1jt/digit signifikan raksasa,
filter >4000 UTF-16/U+FFFD, data BLOB/>1MiB,
1e999/integer raksasa/-0/surrogate/deep/string
astral (termasuk di subtree payload teredaksi),
tabel hilang. Budget-per-key mati, branding tetap,
Keybit/xiangchipi/Kei mati. Golden lawan JS hidup
1282/1282, sidecar unit 101/101, yur-db 41+5, fmt+
clippy -D warnings bersih. Belum: usage lain 7 route
(stats/history/stream in-memory, export payload,
[connectionId] jaringan+refresh menulis),
catalog-sync GET/POST + models/test POST, GET/PUT
/api/models, PUT providers/keys sisa, OAuth/auth
mutasi, cli-tools/tunnel/headroom/pxpipe,
executor/translator penuh, switch penulis DB,
single binary final, tes HP, aktivasi produksi
(pale-tide/hermes-orkut tidak disentuh), push/CI.
Sisa 200 route-method asli belum tersentuh. Kuota
15+15 tidak terpenuhi (satu agent).

## Batch API #22 (GET/PUT /api/models), 18 Des 2026
Spec docs/rust-models-list-spec.md, di atas batch #21
usage request-details (f7ca557c, golden 1282/1282;
200 route-method asli sisa). Dua route-method baru:
GET daftar model + PUT alias. GET flag YUR_API_RUST
saja: katalog statis 3006 entri (AI_MODELS +
providerAlias + caps 8 field + thinking_levels)
ter-embed codegen gen-models-catalog.mjs dari JS
hidup, saring disabled (rantai || alias->provider,
[] truthy menang, falsy lanjut, invalid=[]) + alias
fullModel dari DB segar per request (cache Node 30
detik tidak ditiru, deviasi lebih segar pola
pricing), query diabaikan, guard publik->auth header
ganda fallback sebelum publik. Subset fallback Node:
file model-catalog.json ada di DATA_DIR/home bawaan
(caps dinamis catalog-sync), custom model mungkin
selamat (caps/thinking heuristik arbitrer; yang
pasti terbuang id falsy/kind bukan llm/shadow
full-routed daftar tersaring tidak menghalangi),
__proto__ scope mana pun, bentuk relevan aneh
(alias truthy bukan string, disabled truthy bukan
array, escape surrogate/deep/overflow), baris asing
aneh tidak menghalangi, cap 20rb/scope, tabel
hilang. PUT flag tulis + token invalidasi + upstream
loopback: CSRF->publik->auth, subset {model,alias}
missing/falsy 400 + rusak 500 deterministik sebelum
DB, cek duplikat alias Object.entries dalam
transaksi IMMEDIATE (baris __proto__ dilewati,
model __proto__/asing/angka fallback), upsert
key=model value=alias (kebalikan route alias),
notify kanal baru models-invalidate sesudah COMMIT
hanya tulis sukses membersihkan cache 30 detik Node
(cache dipindah modul bersama modelsListCache,
guard pengecualian sempit, payload v1 dedupe,
400 tanpa notify, COMMIT ambigu 500 tanpa notify).
Writer kv diperluas mutate_scope baca-scope-dalam-
transaksi cap+TEXT. Budget-per-key mati, branding
tetap, Keybit/xiangchipi/Kei mati. Golden lawan JS
hidup 1320/1320 (referensi modul katalog/caps/
thinking hidup), sidecar unit 105/105, yur-db 42+5,
unit invalidasi JS 6/6, fmt+clippy -D warnings
bersih, eslint bersih. Belum: usage lain 7 route
(stats/history/stream in-memory, export payload,
[connectionId] jaringan+refresh menulis),
catalog-sync GET/POST + models/test POST, PUT
providers/keys sisa, OAuth/auth mutasi,
cli-tools/tunnel/headroom/pxpipe, executor/
translator penuh, switch penulis DB, single binary
final, tes HP, aktivasi produksi (pale-tide/
hermes-orkut tidak disentuh), push/CI. Sisa 198
route-method asli belum tersentuh. Kuota 15+15 tidak
terpenuhi (satu agent).

## Batch API #23 (usage stats/history via kanal state Node), 18 Des 2026
Spec docs/rust-usage-stats-history-spec.md, di atas
batch #22 GET/PUT /api/models (e8982a23, golden
1320/1320; 198 route-method asli sisa). Dua
route-method baru GET /api/usage/stats (period
today/24h/7d/30d/60d/all default 7d) + GET
/api/usage/history (=all, query diabaikan), flag
YUR_API_RUST saja nol notify/audit/tulis. State
in-memory Node pending/errorProvider lewat kanal
state read-only baru GET /api/yur/internal/usage-state
token per-proses YUR_INTERNAL_STATE_TOKEN terpisah
dari token invalidasi (launcher hanya saat flag API
nyala; guard pengecualian GET+token sesudah mode
publik, route cek lagi; klien via sidecar 404).
Urutan Rust: header ganda fallback -> publik -> auth
-> period 400 -> fetch state (loopback saja, timeout
5 dtk, cap 1 MiB) -> agregasi DB read-only; gagal/
bentuk aneh = fallback utuh, anon/publik/invalid
tidak memicu fetch. Agregasi persis getUsageStats:
recent dedupe, last10Minutes, cabang harian
usageDaily + overlay lastUsed, cabang live today/24h,
byProvider/byModel/byAccount/byApiKey (bucket hash,
mask, lokal gabung)/byEndpoint, urutan integer-like,
trim/mask/slice UTF-16. apiKeys tidak disentuh
(rowToKey key:null -> apiKeyMap JS selalu kosong),
data koneksi/node tidak di-SELECT. Subset fallback:
state aneh/warisan, BLOB/teks-angka/Inf/raksasa,
meta aneh, dateKey non-kanonis, timestamp longgar,
kunci stats warisan, cap baris, TZ rusak (all/
history/24h tetap Rust). Budget-per-key mati,
branding tetap, Keybit/xiangchipi/Kei mati. Golden
lawan JS hidup 1373/1373, sidecar unit 108/108,
unit JS state/launcher/guard 58/58, fmt+clippy
-D warnings bersih, eslint bersih. Belum: usage lain
5 route (stream SSE state, export payload,
[connectionId] jaringan+refresh menulis),
catalog-sync GET/POST + models/test POST, PUT
providers/keys sisa, OAuth/auth mutasi,
cli-tools/tunnel/headroom/pxpipe, executor/
translator penuh, switch penulis DB, single binary
final, tes HP, aktivasi produksi (pale-tide/
hermes-orkut tidak disentuh), push/CI. Sisa 196
route-method asli belum tersentuh. Kuota 15+15 tidak
terpenuhi (satu agent).

## Batch API #24 (cli-tools profiles read-only), 18 Des 2026
Spec docs/rust-cli-tools-profiles-spec.md, di atas
batch #23 usage stats/history (5871950b, golden
1373/1373; 196 route-method asli sisa). Inventaris
cli-tools: all-statuses/devin/cowork-registry/
antigravity-mitm/*-settings GET tidak aman (exec/
jaringan/state/file konfig berisi secret), yang
di-port dua route-method GET read-only filesystem:
hermes-profiles (listProfiles: default + profil
beridentitas, baca config.yaml+profile.yaml saja,
.env/auth.json/state.db hanya stat, api_key tidak
diambil/dikeluarkan) + codex-profiles
(~/.codex/*.config.toml, regex model persis,
mutasi POST/DELETE tetap Node), flag YUR_API_RUST
saja nol notify, guard publik->auth header ganda
fallback sebelum publik. Launcher meneruskan
HOME/USERPROFILE/APPDATA hanya saat flag API nyala
(sebelumnya HOME tidak diteruskan; sekalian
fallback DATA_DIR Windows). Subset fallback Node:
HOME non-POSIX/absolut-ternormalisasi (Windows,
relatif, kosong), sort localeCompare ambigu
(beda pertama kapital-sama/tanda-baca/non-ASCII;
nama khas coder/research-bot tetap Rust), UTF-8
rusak, lone CR/LS/PS, file >1MiB, entri >20rb,
error baca hermes selain ENOENT + readdir bukan
direktori (500 JS milik Node), nama codex
non-UTF8. Parser YAML teks dicerminkan persis
(blok/sentinel/backtracking kutip kosong/aux
__proto__ diabaikan/trim+\s JS), symlink profil
dilewati, identitas/config/codex symlink diikuti.
Budget-per-key mati, branding tetap,
Keybit/xiangchipi/Kei mati. Golden lawan JS hidup
1393/1393 (listProfiles diimpor apa adanya, codex
replikasi+konstanta source), sidecar unit 114/114,
unit JS launcher/hermes/codex 26/26, fmt+clippy
-D warnings bersih, eslint bersih. Belum:
cli-tools lain (25 GET settings/status/exec/
jaringan + mutasi), usage stream/export/
[connectionId], catalog-sync + models/test POST,
PUT providers/keys sisa, OAuth/auth mutasi,
tunnel/headroom/pxpipe, executor/translator
penuh, switch penulis DB, single binary final,
tes HP, aktivasi produksi (pale-tide/hermes-orkut
tidak disentuh), push/CI. Sisa 194 route-method
asli belum tersentuh. Kuota 15+15 tidak terpenuhi
(satu agent).

## Gate paritas 100% Rust Anything (diterapkan 18 Des 2026, Kabar Feed)
Rekam perilaku lama dulu, putar ulang lawan port: replay/diff
wajib 100% sebelum deploy/aktivasi unit mana pun. Mismatch = bug
port, bukan bug rekaman; known-diffs hanya dengan persetujuan
user + alasan. Fallback rate hanya turun; lift/single-binary
ditolak selama fallback > 0. Ledger angka per batch:
docs/rust-parity-ledger.md (terakhir 1393/1393 batch24;
batch25 golden belum jalan = gate belum lolos, tidak aktivasi).

## Batch API #26 (tunnel status via kanal state Node), 18 Des 2026
Spec docs/rust-tunnel-status-spec.md, di atas batch
#25 pxpipe/headroom (e76d3fe2; 198 path/307 method
asli sisa). Satu route-method baru GET
/api/tunnel/status, flag YUR_API_RUST saja nol
notify/audit/tulis. Probe proses Node
(cloudflared PID, cache tailscale loggedIn/running,
download) lewat kanal state internal baru GET
/api/yur/internal/tunnel-state token state yang sama
dengan usage-state (terpisah dari invalidasi; guard
pengecualian GET+token sesudah CSRF+publik, route
cek constant-time sebelum probe, 403 generik).
Snapshot tri-state minimal {v:1,tunnelRunning,
tailscaleLoggedIn,tailscaleRunning,download}
boolean-atau-null lazy short-circuit persis manager,
tanpa URL/shortId/pid/secret/settings; handler murni
DI pola usageState, probe dari modul tunnel yang
sama. Rust tunnel_status.rs: header ganda (termasuk
x-yur-internal-token klien) fallback sebelum publik
-> publik 404 -> auth 401 (BUKAN local-only) ->
fetch loopback timeout 5 dtk cap 64 KiB tanpa
redirect -> assembly settings DB +
DATA_DIR/tunnel/state.json subset, skew
null+enabled fallback, urutan kunci persis JS,
Vary Origin, nol notify/mutasi. Method lain/
kapital/slash/encode/subpath fallback Node;
enable/disable/tailscale-* + path internal tidak
didaftarkan (404 sidecar); token internal klien
dibuang di proxy(). Budget-per-key mati, branding
tetap, Keybit/xiangchipi/Kei mati. Golden lawan JS
hidup 1446/1446 (on/off kombinasi, gating,
download, guard anon/publik/ganda nol fetch, state
aneh/skew fallback lalu pulih, state.json aneh,
konstanta drift manager/route/guard), unit Rust
tunnel_status 4/4, unit JS tunnel-state+guard+
usage-state 58/58, fmt+clippy -D warnings bersih,
eslint bersih. Belum: tunnel lain 6 route
(enable/disable/tailscale-* spawn/login/install),
cli-tools/headroom/pxpipe sisa, usage
stream/export/[connectionId], catalog-sync +
models/test POST, PUT providers/keys sisa,
OAuth/auth mutasi, executor/translator penuh,
switch penulis DB, single binary final, tes HP,
aktivasi produksi (pale-tide/hermes-orkut tidak
disentuh), push/CI. Sisa 197 path/306 method asli
belum tersentuh. Kuota 15+15 tidak terpenuhi (satu
agent editor).
