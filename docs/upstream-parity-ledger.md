# Ledger paritas upstream YurRouter

Catatan snapshot upstream, delta yang relevan, dan vonis adopsi selektif
per batch. Fitur upstream yang berguna dipertahankan apa adanya;
divergensi hanya bila terbukti perlu (keamanan/identitas/keputusan user)
dan dicatat di sini. Adopsi = diadaptasi ke arsitektur YurRouter, bukan
salin-tempel mentah; atribusi lisensi ada di `NOTICE`, `LICENSE-OMNIROUTE`,
dan `LICENSE-9ROUTERX`.

## Snapshot 21 Desember 2026

Sumber: pantauan upstream 20 Desember 2026 23:57 WIB (git ls-remote +
GitHub API compare). Clone lokal sebagian tidak ada/basi, jadi snapshot
di bawah adalah patokan, bukan isi clone.

| Upstream | Snapshot | Catatan clone |
|---|---|---|
| 9Router | v0.6.3 | Clone lokal basi di v0.5.123 — jangan jadikan patokan delta |
| OmniRoute | HEAD `0142b3e6` (tag stabil v3.8.55, cabang release/v3.8.56) | Clone lokal tidak dijamin selevel HEAD |
| 9RouterX | HEAD `68c4f5ca` (tag v1.10.0) | Clone referensi ada, belum tentu selevel HEAD |
| 9router-go | HEAD `8e913bac` (stabil v1.9.19; exp jangan diambil sebagai stabil) | Clone lokal tidak ada |
| n9router | v0.4.70 | Clone lokal tidak ada |

## Delta relevan sejak snapshot sebelumnya

- **OmniRoute** (`0142b3e6`): secret query keluar dari baris info resend,
  guard URL custom node SystemOne + refuse redirect, first-run wizard saat
  `INITIAL_PASSWORD` masih placeholder, semantic-cache
  private/snapshot/model-rewrite, `FIRECRAWL_BASE_URL` loopback/LAN,
  diagnostik combo skipped-target, anti emergency-fallback probe SSE,
  Bedrock system fold, sesi/vision Command Code, katalog Kiro per plan.
- **9RouterX** (`68c4f5ca`): strategi routing free-family, budget windows
  berjangkar reset kuota provider, tune advisor, push channel
  Pushover/DingTalk/ServerChan, resilience scheduler, socket handoff
  restart, MCP library.
- **9router-go** (`8e913bac`): keamanan AWS SigV4 (dedupe header +
  redact credential case-insensitive), strict-proxy tidak fallback
  direct, karantina ban akun Antigravity, `/v1/models` cache-only,
  perbaikan SSE/tool-name, budget carryover.
- **9Router** v0.6.3 dan **n9router** v0.4.70: tidak ada delta baru yang
  dicatat pantauan terakhir.

## Vonis batch 21 Desember 2026 (refresh keamanan)

Diadopsi (diadaptasi, dengan tes perilaku di
`tests/unit/upstream-refresh-security-20261221.test.js`):

| Item | Asal | Bentuk di YurRouter |
|---|---|---|
| Strict-proxy tidak egress direct | 9router-go `8e913bac` | Cabang MITM DNS bypass di `open-sse/utils/proxyFetch.js` menolak `strictProxy` + proxy dimaksud tak ter-resolve sebelum egress direct; strict tanpa intended (Qoder) tetap direct; bypass `connectionNoProxy`/`noProxy` per-koneksi yang cocok tetap direct walau strict (keputusan operator per koneksi); env `NO_PROXY`/`no_proxy` hanya meniadakan proxy env — tidak membatalkan strict + proxy koneksi dimaksud yang tak ter-resolve (tetap throw) dan tidak mengalahkan proxy koneksi yang ter-resolve |
| Placeholder `INITIAL_PASSWORD` | OmniRoute `0142b3e6` | Login remote ditolak 403 `mustChangePassword` bila belum ada hash tersimpan dan `INITIAL_PASSWORD` absen/whitespace/placeholder (`123456`/`CHANGEME`/`change-me`); lokal tetap boleh, hash tersimpan menang, MFA bukan bypass; onboarding melaporkan `passwordIsDefault` dan `complete: false` — kecuali login password dimatikan SSO terkonfigurasi (OIDC/SAML, predikat bersama route login): tanpa hash/`INITIAL_PASSWORD` pun onboarding bisa `complete: true`; SSO belum terkonfigurasi dan mode `both` tetap penghalang. Default credential backend tidak diubah — keputusan user masih terbuka |
| SigV4 dedupe + redact | 9router-go `8e913bac` | Canonical header menggabung duplikat mixed-case dengan koma deterministik; header caller host/date/authorization/token dibuang case-insensitive; `redactSignedHeaders` Bedrock case-insensitive. Signature input bersih identik dengan vector lama |
| Cache completion kosong | OmniRoute semantic-cache (prinsip) | `isEmptyChatCompletion` di response cache: respons `choices` tanpa isi tidak disimpan/dilayani; tanpa `choices` bukan empty; reasoning/tool_calls/content part bukan empty |
| Redact secret query di log | OmniRoute `0142b3e6` | Regex query `logRedact` melebar ke `signature`/`secret`/`password`/`apiKey`/`auth`/`sig`/`client_secret` + P3 reviewer `x-api-key`/`refresh_token`/`id_token`/`X-Amz-Signature`/`clientSecret`/`passwd`/`pwd`; param non-rahasia mirip nama (`signal`/`author`/`tokenize`/`pwdx` dll) tetap utuh |

Ditunda (belum diadopsi batch ini, bukan ditolak permanen):

- SystemOne refuse-redirect (OmniRoute) — butuh pemetaan jalur custom
  node YurRouter dulu. **Diselesaikan 24 Des 2026** (lihat bagian
  "Vonis batch 24 Desember 2026 (SystemOne refuse-redirect)").
- MCP library (9RouterX) — permukaan besar, batch tersendiri.
- Socket handoff restart (9RouterX) — menyentuh siklus hidup server.
- Resilience scheduler (9RouterX) — batch routing tersendiri.
- Sisa delta OmniRoute/9RouterX/9router-go di atas yang tidak disebut
  sebagai diadopsi.

Dilarang dihidupkan tanpa keputusan user eksplisit:

- **Budget-per-key** (termasuk bentuk budget windows/carryover upstream)
  — jangan hidup. Pantauan upstream hanya mencatat keberadaannya.

## Vonis batch 21 Desember 2026 (upstream selektif)

Snapshot pantauan 21 Desember 2026 05:57 WIB: OmniRoute v3.8.55
(HEAD cabang release/v3.8.56 `cab6f8ce`), 9RouterX v1.10.0
(HEAD `9ec78d1f`), 9router-go v1.9.19 (HEAD `c5a0a6ed`, exp bukan
stabil). Clone lokal basi/tidak ada, dinyatakan jujur: OmniRoute
clone `cc595e50`, 9RouterX clone `21fa4c00`, 9router-go tidak ada
clone — adopsi berdasarkan spec perilaku pantauan, bukan salin kode
clone. Atribusi lisensi tetap di `NOTICE`/`LICENSE-OMNIROUTE`/
`LICENSE-9ROUTERX`; bentuk di YurRouter adaptasi arsitektur sendiri.

Diadopsi (tes perilaku
`tests/unit/upstream-selektif-20261221.test.js` +
`tests/unit/upstream-selektif-chat-20261221.test.js`):

| Item | Asal | Bentuk di YurRouter |
|---|---|---|
| Refuse default-password takeover | 9router-go | Login: password terbukti valid tapi placeholder (`123456`/`CHANGEME`/`change-me`, trim+case-insensitive) dari remote = 403 `mustChangePassword` tanpa cookie/pending-MFA, **walau hash placeholder tersimpan** (celah batch refresh: hash tersimpan menang). Lokal tetap boleh, password kuat remote 200, SSO-disabled tidak berubah, salah password tetap 401+lockout. Settings: `newPassword` placeholder ditolak 400 sebelum hash. Default credential backend `INITIAL_PASSWORD \|\| "123456"` **tidak diubah** (keputusan user) |
| Semantic-cache no-store | OmniRoute | Request `Cache-Control: no-store` (atau alias `x-yurrouter-cache-no-store: true`) skip lookup+store; `no-cache` (Cache-Control/Pragma/alias `x-yurrouter-no-cache: true`) skip lookup saja, store boleh. Respons `Cache-Control: no-store`/`private`, `Set-Cookie`, `Vary: *` tidak disimpan (Vary lain diabaikan). Hit membawa `Cache-Control: private, no-store`. Parse token persis case-insensitive (koma+parameter, substring tidak memicu), Headers/plain-object/array, malformed diabaikan. Flag/opt-in/tenant/TTL tidak berubah; `finish()` tidak memaksa baca body untuk no-store |
| Proxy-pool exclusion per turn | 9RouterX | `pickProxyPoolId(..., excludeIds?)` filter sebelum cursor; semua ter-exclude = null, cursor tidak bergerak; tanpa argumen perilaku lama identik; random satu kandidat deterministik. `getProviderCredentials` opsi `excludeProxyPoolIds` ke kedua call-site rotasi (no-auth + provider-level keyed). Binding per-koneksi/single `proxyPoolId` tidak di-exclude. Chat: set exclusion per request, pool hasil rotasi yang gagal masuk set. Rotasi habis + pool strict terlibat = `strictProxy` + intended pool strict terakhir tanpa URL, gate `proxyFetch` menolak (bukan direct diam-diam); non-strict habis = direct seperti lama. Handler non-chat tidak disentuh |
| Fail-closed expiry | 9router-go | `shouldRefreshCredentials`: `expiresAt` hadir tapi invalid (sampah/NaN/boolean/object) + ada `refreshToken` = refresh; absen/kosong tetap false; tanpa `refreshToken` tetap dispatch. Epoch/ISO valid tidak berubah, single-flight utuh. Copilot sama: `copilotTokenExpiresAt` invalid = `needsRefresh` true (executor github + jalur copilot tokenRefresh) |

Ditunda batch ini (belum diadopsi, bukan ditolak permanen):

- Seal `proxyPools`+settings (9router-go) — batch keamanan tersendiri.
- ACP registry/auth-allowlist (OmniRoute) — permukaan baru, batch tersendiri.
- cli-tools local-only — keputusan user, tidak diubah batch ini.
- Same-account pool retry/health runtime (9RouterX) — exclusion per
  turn diadopsi, health/retry runtime belum.
- pinDns anti-SSRF (OmniRoute) — YurRouter sudah punya guard lebih
  kuat, tidak diduplikasi.
- Tenant local (OmniRoute semantic-cache) — kunci cache tenant API
  key yang ada dipertahankan apa adanya.
- **Budget-per-key** — tetap dilarang hidup tanpa keputusan user
  eksplisit (lihat bagian di atas).

### Kualifikasi reviewer independen + fix P2 (21 Desember 2026)

Reviewer REVISE 1 P2 + 4 P3 atas batch selektif di atas:

- **P2-1 (diperbaiki)**: baris "Semantic-cache no-store" di atas
  semula hanya terbukti di helper `responseCacheStoreBlocked` +
  `finish()` dengan header buatan tes — handler chatCore
  (non-streaming, SSE→JSON, streaming) men-strip header upstream
  sebelum `finish()` melihatnya, jadi respons `no-store`/`private`/
  `Vary: *`/`Set-Cookie` upstream tetap tersimpan di jalur produksi.
  Fix: `cache-control` + `vary` ikut `upstreamResponseHeaders`
  (diteruskan ke client; di streaming direktif lemah upstream tidak
  menimpa `no-cache` bawaan SSE, hanya `no-store`/`private` menang),
  SSE→JSON kini juga meneruskan header upstream, dan `Set-Cookie`
  upstream hanya diteruskan sebagai penanda kehadiran internal di
  objek Response (Symbol `markUpstreamSetCookie`/
  `hasUpstreamSetCookie`) yang diperiksa `finish()` — nilai cookie
  tidak pernah bocor ke client. Bukti wiring lewat chatCore asli
  (mock hanya executor upstream + usageDb):
  `tests/unit/upstream-cache-signal-wiring-20261221.test.js`.
  Pelajaran: helper + unit hijau ≠ terbukti; sinyal harus sampai
  jalur produksi.
- **P3-1 (kualifikasi jujur, tidak diubah)**: exclusion pool hanya
  terakumulasi pada fallback akun keyed. Provider no-auth:
  `markAccountUnavailable("noauth")` mengembalikan
  `shouldFallback: false`, jadi satu percobaan saja — pool hasil
  rotasi yang gagal tidak di-exclude dan tidak dicoba ulang pool
  berikutnya dalam turn yang sama. Set exclusion juga hidup di
  `handleSingleModelChat`, jadi reset per anggota combo (bukan per
  request combo utuh). Akumulasi no-auth butuh batas retry eksplisit
  (tanpa itu loop fallback bisa berputar pada koneksi virtual yang
  sama) — batch tersendiri, bukan tambalan murah.
- **P3-2 (diperbaiki)**: expiry boolean tanpa `refreshToken` semula
  memicu refresh karena `parseTimeMs` memakai `new Date(true)`
  (epoch+1ms = terlihat kedaluwarsa). `parseTimeMs` kini menolak
  boolean eksplisit sebagai invalid; dengan `refreshToken` tetap
  refresh (fail-closed slice 4), tanpa `refreshToken` dispatch apa
  adanya.
- **P3-3 (residual dicatat, tidak diubah)**: rotasi habis + pool
  strict = intended pool strict tanpa URL, gate `proxyFetch`
  menolak egress direct — kecuali proxy env legacy
  (`HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`) terpasang: env proxy itu
  mengisi `proxyUrl` sehingga request egress lewat env proxy, bukan
  ditolak gate. Env `NO_PROXY` yang cocok mengosongkan env proxy dan
  gate tetap menolak. Perilaku env legacy dipertahankan apa adanya
  batch ini.
- **P3-4 (dicatat saja)**: flaky residual suite allowlist tetap
  ditangani `--retry=1` mode CI; tidak ada perubahan batch ini.

## Vonis batch 21 Desember 2026 (upstream2, pantauan 11:57 WIB)

Snapshot pantauan 21 Desember 2026 11:57 WIB: 9Router v0.6.3
`44e0aa4f`, OmniRoute v3.8.55 (HEAD release/v3.8.56 `d226e351`),
n9router v0.4.70 `13f858a4`, 9RouterX v1.10.0 (HEAD `9ec78d1f`),
9router-go v1.9.19 (exp v1.9.20-exp.9, HEAD `650c18e3` — exp bukan
stabil), Hermes v1.0.8, Ares v5.5.7. Clone lokal basi/tidak ada,
dinyatakan jujur: OmniRoute clone `cc595e50`, 9router-go tidak ada
clone — adopsi selektif perilaku dari spec pantauan, bukan salin
mentah kode clone. Nol publish, Hermes tidak disentuh,
**budget-per-key tetap dilarang hidup**.

Diadopsi (tes wiring
`tests/unit/upstream2-chat-20261221.test.js`,
`upstream2-proxy-media-cookie-20261221.test.js`,
`upstream2-media-20261221.test.js`,
`upstream2-account-loop-20261221.test.js`):

| Item | Asal | Bentuk di YurRouter |
|---|---|---|
| Cache-Control public sanitasi + fusion sinyal | OmniRoute semantic-cache | `public`/`s-maxage` upstream disanitasi client-facing jadi `private, no-store` di `upstreamResponseHeaders`; sinyal internal `finish()` tetap blokir store. `no-store`/`private`/`Vary: *`/`Set-Cookie`/`retry-after`/ratelimit dipertahankan; streaming direktif lemah (termasuk public) tidak menimpa `no-cache` SSE. Fusion: store-block diagregasi dari semua panel yang teksnya dipakai + judge, penanda internal di respons final sebelum `finish()`; panel gagal tidak menyumbang; degrade 1 jawaban non-stream memakai respons panel langsung (nol replay model sama), client streaming tetap replay sadar karena panel non-stream tidak berbentuk SSE |
| No direct-retry proxy dimaksud | 9router-go | Proxy per-koneksi ter-resolve (pool/binding/url/enabled) gagal jaringan non-strict = throw masked `nonRetryable`, NOL direct, konsisten cabang utama/stealth/MITM; adapter tidak direct-retry (masked nonRetryable), relay preservasi. Env-proxy saja mempertahankan fallback direct lama. `connectionNoProxy` cocok = direct sah. Tes lama `ssrf3-proxy-testutils` ekspektasi koneksi dibalik, jalur env dipertahankan. **P3-3 diperbaiki**: strict + intended tak ter-resolve + env proxy = gate menolak (env bukan proxy dimaksud), `NO_PROXY` cocok tetap menolak — perubahan perilaku dari residual batch selektif. Abort/nonRetryable/body-stream diteruskan tanpa direct |
| Media read caps 32MiB | 9router-go | `CAP_MEDIA_BYTES` 32MiB streaming cancel: grok-web `grokAssetDownload` image+video + chat stream (+ NDJSON media), chatgpt-web `imageGenHttp.downloadUrl` (`maxBytes` + `readBodyBytesCapped`), cursor `makeFetchRequest` (`maxResponseBytes`/`guardBodyStream`). Content-Length bohong tertangkap dari chunk asli, tepat 32MiB lulus, >cap `RESPONSE_TOO_LARGE`. **Veo artifact 100MiB keputusan lama tidak diubah**. Residual: blob di konteks halaman browser (page-context) di luar cap ini |
| Cookie domain boundary | 9router-go | (a) `webLogin.harvest()`: localStorage hanya halaman yang hostname-nya cocok dot-boundary `config.cookieDomain`; `cookieDomain` kosong = tolak semua cookie+localStorage; `evildeepseek.com`/`deepseek.com.evil.com` ditolak, `chat.deepseek.com`/`.deepseek.com` diterima. (b) `mimoLoginSession.parseSetCookie`: atribut `Domain` hanya diterima bila suffix sah host request dan ≥2 label (bukan TLD telanjang), selain itu host-only; leading-dot/case/trailing-dot dinormalisasi, host IP hanya Domain persis |
| Error wire bersih | OmniRoute responses-WS masking/internal-error (prinsip) | Sanitasi titik tunggal `buildErrorBody`/`errorResponse`/`writeStreamError` + `createErrorResult` chatCore + combo `unavailableResponse`/envelope `lastError`: redact userinfo URL kredensial, assignment token/api-key/password/authorization, Bearer/Basic, `sk-*`, email upstream, path filesystem, ekor stack; cap 2000 char. Status/kode/`retry-after`/pesan normal `model_not_allowed` utuh. PII: placeholder echo di-unmask kembali, URUTAN sanitasi dulu baru unmask (email klien selamat, kredensial+email upstream ter-redact pesan sama) |
| No-replay custom node | OmniRoute no-replay fallback stop (selektif) | Hanya `openai-compatible-*`: marker internal WeakSet di Response + inherit (rekonstruksi peek empty-failover, `rebuildResponse`), tidak pernah di wire, klien tidak bisa memalsu lewat header/body. Replay boleh: 4xx terjawab kecuali 408, 5xx body/header upstream, pra-kirim `ECONNREFUSED`/`ENOTFOUND`/`EAI_AGAIN`/`ENETUNREACH`/connect-timeout, 401 refresh-retry. Dilarang: 408/504 ambigu, 5xx tanpa jawaban, reset/abort/timeout sesudah kirim, 2xx malformed/stream kosong/zero-content. Combo latch: anggota berikut + capacity-adapter global/solo-augmented (keduanya lewat `handleComboChat`) + tunggu cooldown transient berhenti. Loop akun `chat.js` berhenti tanpa `markAccountUnavailable`/cooldown. Retry internal BaseExecutor custom digerbang kelas yang sama; fresh-socket `proxyFetch` tidak jalan pada policy no-replay kecuali pra-kirim terbukti; provider biasa preservasi. Residual: handler non-chat dan panel fusion (paralel, bukan replay berurutan) di luar latch ini |

Vonis kandidat lain pantauan 11:57:

- **Suggested-models SSRF (9router-go)**: YurRouter sudah lebih kuat
  (`fetchPublic` pin DNS semua hop + cap JSON) — tidak diduplikasi;
  tes wiring route preservasi ditambah: private/metadata/
  `localhost.`/userinfo → `{data:[]}` nol egress, type asing 400.
- **OAuth late-refresh CAS (OmniRoute)**: sudah lebih kuat (pintu
  tunggal refresh single-flight + CAS persist) — tidak diduplikasi.
- **Responses-WS (OmniRoute)**: tidak ada permukaan WebSocket
  responses di YurRouter — ditunda sampai permukaan itu ada.
- **Google AI Ultra (OmniRoute)**: ditunda — impersonasi, tanpa
  akun/spec; jalur Google yang ada sudah tercakup.
- **No-replay wholesale combo umum**: keputusan user — hanya custom
  node slice 6 di atas, combo/provider biasa tetap fallback.
- **P3-1 residual** (exclusion pool no-auth tidak terakumulasi):
  tetap residual batch tersendiri. **P3-4** flaky: tetap `--retry=1`
  mode CI. P3-3 diperbaiki batch ini (lihat tabel).
- **Budget-per-key**: tetap dilarang hidup tanpa keputusan user
  eksplisit.

### Fix REVISE reviewer upstream2 (21 Desember 2026)

- **P2-1 retry internal custom**: 500/502/503 body kosong (termasuk
  `x-request-id` saja) nol retry internal BaseExecutor — klasifikasi
  terjawab yang sama dengan chatCore (`responseAnswered`: header
  `retry-after`/`x-should-retry` atau body clone non-whitespace cap
  64KiB). Timer header BaseExecutor bukan pra-kirim: custom nol
  retry kecuali kode pra-kirim terbukti (`UND_ERR_CONNECT_TIMEOUT`
  dsb). Provider biasa preservasi.
- **P2-2 error wire**: assignment JSON berkutip (`"api_key": "…"`)
  ter-redact, bare `sk-*` pendek ter-redact, `errorCode` hanya
  `^[A-Za-z0-9_.-]{1,64}$` (bentuk `sk-*` pun ditolak) selain itu
  kode generik per status. Jangan over-redact aman: `token:8192`
  (limit numerik) dan baris `at capacity…` utuh; stack asli tetap
  dibuang.
- **P3-1 fusion degrade**: body ber-`tools` replay body asli ke
  model yang sama (panel tools-stripped tidak bisa membawa
  tool_calls); tanpa tools respons panel langsung seperti semula.
- **P3-2 chatgpt downloadUrl**: >32MiB = `null` per kandidat,
  loop kandidat lanjut ke id berikut (bukan gagal total).
- **P3-3 mimo Domain**: public suffix pendek dikenal (`co.uk`,
  `github.io`, dll daftar pendek di kode) ditolak host-only;
  registrable di bawahnya (`example.co.uk`, `foo.github.io`) sah.
  Residual: bukan daftar PSL penuh.
- **P3-4 stealth strict**: error fallback stealth ter-`maskProxyError`
  seperti cabang lain; `maskProxyError` juga me-mask bare `sk-*`.
- **P3-5 tes**: describe `upstream2-proxy-media-cookie` timeout
  20000; pin bare `sk-*` di tes revise.
- **P3-6 intended tak ter-resolve non-strict**: pool/enabled tanpa
  URL ter-resolve = throw nol egress walau non-strict dan walau env
  proxy terpasang (keputusan: direct/env diam-diam membocorkan
  egress). Preservasi: env-proxy saja fallback lama,
  `connectionNoProxy` cocok direct sah, URL tersimpan tapi disabled
  direct sah, strict-tanpa-intended (Qoder) direct sah.
  **Anthropic-compatible no-replay diperluas** (sama-sama node
  baseUrl konfigurasi user lewat BaseExecutor/chatCore/combo latch)
  dengan tes wiring. Clone answered cap 64KiB di atas.

## Keputusan CI darwin-arm64 (21 Desember 2026)

- Bukti: CI #168-#176 hijau dengan label `macos-latest` yang sama,
  lalu #177-#182 failure HANYA job Binary darwin-arm64 cancelled
  "not acquired by Runner" (job test hijau). Akar = kapasitas pool
  macOS arm64 (`macos-latest` = macos-26), bukan label usang.
- Asal-usul: darwin experimental + continue-on-error sejak
  e7b404a1 (19 Des 2026) memang dimaksudkan non-blocking, tapi
  cancelled not-acquired tidak ditelan continue-on-error sehingga
  conclusion run tetap failure. Retrigger kosong 2x bukan fix.
- Keputusan (bukan pelemahan diam-diam): darwin dipindah ke
  workflow terpisah `.github/workflows/darwin-arm64.yml`, dicoba
  tiap push rebuild/main/master + PR + workflow_dispatch, label
  `macos-15` (arm64, pool berbeda, versi eksplisit, didukung s.d.
  Nov 2027), build + smoke embed + artifact sama seperti semula.
  Matrix `rust-binaries` ci.yml tersisa linux-x64-gnu,
  linux-arm64-gnu, win32-x64 — ketiganya tetap blocking penuh
  tanpa continue-on-error. Publish tidak mengonsumsi artifact
  darwin (nol referensi di publish-npm/docker-publish), jadi gate
  publish tidak kehilangan apa pun yang sebelumnya blocking.
- Kejujuran status: darwin hanya "terbukti" bila workflow
  darwin-arm64 sendiri hijau; CI hijau saja tidak membuktikan
  darwin. Bila pool macos-15 pun tidak ter-acquire, kegagalannya
  terlihat di workflow itu, bukan menyembunyikan/memblokir CI.

## Vonis batch 24 Desember 2026 (9Router v0.6.5 selektif)

Referensi: 9Router v0.6.5 (CHANGELOG 2026-12-22, `docs/usage-by-key.md`,
`src/app/api/usage/*`, `src/lib/db/repos/usageRepo.js`,
`src/lib/modelCatalog/sync.js`, `src/shared/utils/selectableModels.js`)
dibandingkan v0.6.3. Diadopsi selektif, diadaptasi ke storage dan pool
YurRouter (bukan salin-tempel mentah):

| Item | Asal | Bentuk di YurRouter |
|---|---|---|
| Usage-by-key (`feat(usage): add usage-by-key report and fail-closed keyId sidecar fallback`, commit `20d1517f481677063a188c7bd4b09a94d8516ef5`) | 9Router v0.6.5 `docs/usage-by-key.md`, `usageQuery.js`, `keys/route.js`, `usageRepo.js` | `GET /api/usage/keys?period=...` (semua key configured termasuk disabled/unused, default `7d`, period `today\|24h\|7d\|30d\|60d\|all`, urut `createdAt,id`, key terhapus/keyless/daily-only dikecualikan) + `GET /api/usage/stats?keyId=...` (filter totals/breakdown/recent/last10 dari `usageHistory`; `pending`/`activeRequests`/`errorProvider` dikosongkan; tanpa `keyId` identik). Validasi period lalu keyId (`Invalid period`/`Invalid keyId` 400, `Unknown keyId` 404). Join memakai prefix hash 16 karakter (`apiKeyUsageHash`/`getApiKeyUsageTargets` di `apiKeysRepo.js`), bukan `apiKeys.key` mentah; raw key/full hash/potongan hash tidak keluar respons. Rust sidecar fail-closed: `keyId` hadir dalam bentuk apa pun → proxy utuh ke Node sebelum fetch state; `/api/usage/keys` di-guard lalu fallback Node. Spec: `docs/usage-by-key-spec.md` |
| Refresh katalog provider 6 jam | 9Router v0.6.5 `modelCatalog/sync.js` (`PROVIDER_SYNC_MS=6h`, `MAX_CONCURRENT_SYNCS=4`, `SYNC_SCAN_MS=60s`, pool `pending`/`retryAfter`/`lastFailed`/`queue`/`running`) + `selectCatalogAccount` | `src/lib/yur/providerModelSync.js`: auto-sync tetap opt-in `autoSync === true`; due per provider 6 jam, scan 60 detik, maks 4 sync paralel dengan antrean FIFO, dedupe `pending` per provider, `retryAfter` 60 detik (tanpa akun tersedia) / 30 menit (gagal), pemilihan akun tersedia (setara `filterAvailableAccounts` + `getEarliestModelLockUntil` yang dievaluasi terhadap jam injeksi: tolak nonaktif/`testStatus` error-expired-failed-invalid/rate-limit/model lock/OAuth kedaluwarsa tanpa refresh token atau apiKey, prioritaskan `active`/`success`, rotasi via `lastFailed`), fallback ke katalog tersimpan saat gagal (model lama tidak dihapus, `lastSyncedAt` tidak mundur, `lastSyncError` diisi ≤300 karakter), update settings diserialisasi. Spec: `docs/provider-catalog-refresh-spec.md` |

Ditunda (menunggu keputusan user, bukan ditolak permanen):

- **Label privasi/fallback non-sensitif Kilo** — belum ada sistem label
  privasi/tier di repo dan tidak ada file repo yang menyatakan Kilo
  melatih/meretensi data; klasifikasi resmi harus keputusan owner.
- **Auto-on refresh katalog provider** — default tetap opt-in
  (`autoSync === true`) sampai user memutuskan menyalakan untuk semua
  provider.
- **Budget-per-key/quota enforcement** — tetap dilarang hidup tanpa
  keputusan eksplisit user (lihat bagian di atas).

## Vonis batch 24 Desember 2026 (SystemOne refuse-redirect)

Referensi: delta OmniRoute `0142b3e6` "guard URL custom node SystemOne +
refuse redirect". Pemetaan jalur: satu-satunya panggilan upstream System One
ada di `open-sse/handlers/systemoneCore.js` (`handleSystemoneCore`), dipakai
`src/sse/handlers/systemone.js` (POST `/v1/systemone`) dan
`src/sse/services/systemoneRouter.js` (combo smart router); URL dibentuk dari
`credentials.providerSpecificData.baseUrl` override atau
`PROVIDER_MEDIA[provider].systemoneConfig.baseUrl`. Ping kind `systemone`
menembak endpoint lokal YurRouter sendiri sehingga berakhir di core yang sama.

| Item | Asal | Bentuk di YurRouter |
|---|---|---|
| SystemOne refuse-redirect | OmniRoute `0142b3e6` | `fetchConfiguredTransport`/`fetchConfiguredGuarded` punya opsi aditif `refuseRedirects` (default `false` = perilaku lama). Bila `true`, setiap respons `301/302/303/307/308` ber-`Location` pada hop pertama di-cancel body-nya dan dilempar `blockedUrlError("redirect refused", "redirect_refused")` (`Blocked URL: redirect refused`, `code: "redirect_refused"`, `nonRetryable: true`) tanpa hop kedua — same-origin, cross-origin, maupun downgrade `https → http`. `handleSystemoneCore` meneruskan `refuseRedirects: true`, sehingga override `providerSpecificData.baseUrl` (custom node) dan baseUrl registry sama-sama menolak redirect; error dipetakan ke HTTP 502 lewat jalur `catch` lama dengan `error.code` diteruskan (`redirect_refused`) dan membawa `nonRetryable: true`, sehingga `handleSystemone` mengembalikan respons langsung tanpa `markAccountUnavailable` (tanpa lock akun) dan tanpa retry akun lain. Guard URL yang sudah ada (metadata/userinfo/skema, `connectGuard`, validasi hop, strip kredensial cross-origin, tolak body kredensial 307/308, blokir downgrade) tetap utuh. Combo smart router fail-open `null` karena memakai core yang sama. Spec: `docs/systemone-refuse-redirect-spec.md` |

Tetap ditunda (bukan ditolak permanen): Seal `proxyPools`+settings
(9router-go) — memerlukan mirror dekripsi di Rust sidecar untuk `settings_raw`/
`settings_json`/`proxy_pools` (sidecar membaca kolom SQLite yang sama), jadi
batch keamanan tersendiri dengan pengujian Rust terpisah.

## Vonis batch 25 Desember 2026 (push channel 9RouterX)

Referensi: 9RouterX commit `cd4f7a418a2c2e5e56125b9003b43b6f32bf0faf` —
penambah adapter push Pushover, DingTalk, dan ServerChan (MIT).

| Item | Asal | Bentuk di YurRouter |
|---|---|---|
| Push channel Pushover/DingTalk/ServerChan | 9RouterX `cd4f7a4` | Tipe target alert baru `pushover`, `dingtalk`, `serverchan` di `ALERT_TARGET_TYPES` (`src/lib/yur/alerts.js`). Pushover: `POST` form-urlencoded ke URL tanpa param `token`/`user` (keduanya pindah ke body bersama `title`/`message`, clip 250/1024 byte). DingTalk: `POST` JSON `{msgtype:"text",text:{content}}` (clip 4096 byte); bila query URL punya `secret`, param dihapus lalu ditambah `timestamp` (ms) + `sign` base64 HMAC-SHA256 `timestamp+"\n"+secret`. ServerChan: `POST` query `title`/`desp` (clip 32 byte/32 KiB), body kosong tanpa `Content-Type`. Semua tetap lewat `deliverWebhookOnce` (SSRF guard terpin per hop, redirect manual, timeout); `deliverWebhookOnce` dapat opsi aditif `contentType` (undefined=JSON lama, string=header itu, null=tanpa header). Redaksi `src/lib/yur/alertTargetSecrets.js` menyembunyikan kredensial URL push di `GET /api/yur/alerts` + `GET/PATCH /api/settings` dengan mask ber-hash 8 hex (fail-closed untuk URL malformed, userinfo diredaksi/ditolak), dan `mergeAlertTargets` mewarisi/memulihkan URL/secret asli saat edit/toggle (termasuk edit parsial URL teredaksi). Redirect cross-origin yang memutar ulang body kredensial ditolak guard; body kosong ServerChan tidak mengirim `Content-Type`. UI `YurAlertTargetsCard` menampilkan tipe baru + hint URL. Spec: `docs/push-channels-spec.md`; tes: `tests/unit/push-channels-20261225.test.js` + `tests/unit/push-channels-routes.test.js` (32 tes). |

## Vonis batch 25 Desember 2026 (proxy health sweeper 9RouterX)

Referensi: 9RouterX commit `204e6d5d55ba2de8168b4c0b6b8c3c8c69cadb4d` —
"feat(proxy-pools): sweep pool health behind PROXY_HEALTH_SWEEPER" (MIT).

| Item | Asal | Bentuk di YurRouter |
|---|---|---|
| Proxy pool health sweeper | 9RouterX `204e6d5` | `src/lib/network/proxyHealthSweeper.js` (baru): env `PROXY_HEALTH_SWEEPER` default OFF (hanya `1`/`true`/`yes`/`on`), `PROXY_HEALTH_INTERVAL` default `30m` (durasi gaya Go; invalid/≤0/<1ms/>batas timer Node → default), `PROXY_HEALTH_THRESHOLD` default `3`. Wiring boot Node di `src/instrumentation.js` (fail-open), didokumentasikan di `.env.example`. Sweep hanya pool `isActive === true`, `autoHealth !== false`, dan `proxyUrl` non-kosong; maksimum 8 worker probe paralel, timeout 12 detik. Probe standar memakai `testProxyUrl` dengan opsi aditif `method: "GET"` (`HEAD` tetap default untuk route lama) ke `https://www.google.com/generate_204` lalu fallback `https://cloudflare.com/cdn-cgi/trace`; probe relay (`vercel`/`cloudflare`/`deno`/`netlify`) memakai header `x-relay-target`/`x-relay-path`/`x-relay-secret` tanpa `relay_secret` di URL dan `redirect: "error"`. Sukses mereset `testStatus: "active"`, `lastError: null`, `healthFailures: 0` (no-op bila sudah sehat, tanpa churn `updatedAt`); gagal menaikkan `healthFailures`, menulis `testStatus: "error"`, `lastTestedAt`, `lastError` termasking `maskRelaySecret`, dan menonaktifkan pool (`isActive: false`) tepat saat mencapai threshold. Error list/probe/update ditangkap; log hanya jumlah/id, tanpa URL/secret. Field `healthFailures`/`autoHealth` hidup di JSON `proxyPools.data` yang diteruskan Rust sidecar apa adanya (tanpa perubahan Rust; `autoHealth` dibaca dari baris tersimpan/import — tidak ada jalur tulis API/UI). Sebelum menulis, sweep membaca ulang daftar pool dan melewati pool yang snapshot-nya berubah selama probe; update `null` (baris hilang) tidak dihitung. Spec: `docs/proxy-health-sweeper-spec.md`; tes: `tests/unit/proxy-health-sweeper.test.js`, `tests/unit/proxy-health-sweeper-db.test.js`, `tests/unit/proxy-test-method.test.js` (26 tes). |

## Vonis batch 25 Desember 2026 (katalog Kiro per plan)

Referensi: OmniRoute `0142b3e6173411bf0ed62642c018145af95e7498`
`open-sse/services/kiroModels.ts` + `tests/unit/kiro-catalog-follows-plan.test.ts`.

| Item | Asal | Bentuk di YurRouter |
|---|---|---|
| Katalog Kiro per plan | OmniRoute `0142b3e6` | `open-sse/services/kiroModels.js`: `ListAvailableModels` mengikuti `nextToken` maks 10 halaman (satu halaman gagal = attempt gagal atomik, tanpa katalog parsial), region dari profile ARN → `providerSpecificData.region` valid → `us-east-1`, fallback endpoint `q.us-east-1`, urutan attempt profileArn + origin-only lalu origin-only tiap endpoint. Default profile ARN (`resolveDefaultProfileArn`) hanya untuk OAuth/sosial; `api_key`/`idc`/`external_idp` tanpa ARN tersimpan tidak meminjam default. Header `TokenType: API_KEY`/`EXTERNAL_IDP`. 401 menghentikan percobaan dan tetap lewat gate refresh tunggal/CAS yang ada. Cache key SHA-256 `kiro:<authMethod>:<connectionId\|profileArn\|clientId\|refreshToken\|accessToken>:<egressKey>`; `invalidateKiroModelCache(credentials, { egressKey })` additive. Ekspansi: `contextLength` hanya dari `tokenLimits.maxInputTokens` (tanpa default `200_000`), `outputTokenLimit` dari `maxOutputTokens`, `promptCaching` dinormalisasi (`supportsPromptCaching` boolean wajib), dedupe id model/varian. Route dashboard meneruskan `forceRefresh` dari `?refresh=true` dan memetakan `outputTokenLimit`/`promptCaching`. Spec: `docs/kiro-plan-catalog-spec.md`; tes: `tests/unit/kiro-plan-catalog.test.js` (12 tes), `tests/unit/kiro-plan-catalog-route.test.js` (2 tes), regresi `tests/unit/*kiro*.test.js` + `tests/unit/oauth-refresh-models-bound.test.js` (22 file, 258 tes). |

## Vonis batch 25 Desember 2026 (diagnostik skipped-target combo)

Referensi: OmniRoute `0142b3e6173411bf0ed62642c018145af95e7498` —
`open-sse/services/combo/decisionTrace.ts`, `open-sse/utils/error.ts`
(`ComboDiagnostics`, `sanitizeComboDiagnostics`,
`errorResponseWithComboDiagnostics`), tes
`tests/unit/combo/combo-skipped-targets-summary.test.ts` dan
`tests/unit/combo/combo-skip-diagnostics-22694.test.ts` (MIT License, Copyright
(c) 2026 Cheaper Inference - Diego Souza; lihat `LICENSE-OMNIROUTE`).

| Item | Asal | Bentuk di YurRouter |
|---|---|---|
| Diagnostik combo skipped-target | OmniRoute `0142b3e6` (#10681/#12659/#14068/#22694) | `open-sse/services/comboDecisionTrace.js` (baru): jejak keputusan combo in-memory berbatas (TTL 30 menit, 2000 trace, 512 event/trace, `truncated`), allowlist `COMBO_SKIP_REASONS` (alasan OmniRoute yang relevan + `key_rule` dan `masking_quarantine` khas YurRouter), `startComboTrace`/`recordComboDecision`/`recordSkippedTargets`/`finishComboTrace`/`finalizeComboTrace`/`getComboTrace`/`deleteComboTrace`/`summarizeSkippedTargets`/`resetComboTraceStore`, alasan tak dikenal dibuang tanpa melempar (fail-open), hanya metadata routing (tanpa prompt/body/header/kredensial/id akun/error mentah). `open-sse/utils/error.js`: `sanitizeComboDiagnostics` (whitelist `comboName`/`strategy`/`poolSize`/`attempted`/`attemptOrder`/`terminalReason`/`skippedTargets`, clamp 128/64/32 grup/32 target, semua string lewat `sanitizeErrorMessage`), `errorResponseWithComboDiagnostics` (body error standar + field ekstra `diagnostics`, strip header retry untuk penolakan permanen), `attachComboDiagnostics` (tempel ke error JSON yang ada tanpa ubah status/header; 2xx/non-JSON tidak disentuh). `open-sse/services/combo.js`: opsi aditif `comboTraceId` dan `comboDiagnostics`; tiap dispatch tercatat, error terminal membawa diagnostics untuk tidak ada fallback, no-replay, penolakan permanen, request-scoped, semua gagal (termasuk jalur `unavailableResponse` retry-after); `summarizeSkippedTargets` selalu disertakan apa pun `terminalReason`-nya (#22694), bukan hanya `all_targets_skipped`. `src/sse/handlers/chat.js`: cabang combo utama dan nested mencatat skip pra-dispatch `masking_quarantine` (`filterMaskedMembers`), `availability` (`filterUnhealthyModels`), `key_rule` (`filterModelsByKeyRules`) ke trace; trace dibuat lazy hanya saat ada skip (jalur normal tanpa alokasi trace), respons 403 semua-terkarantina/semua-terbuang-key-rule tetap status/pesan/kode sama + `diagnostics` `all_targets_skipped`, jalur fusion gagal membawa `attemptOrder`; trace dihapus setelah diagnostik dibangun/kombo selesai. Spec: `docs/combo-skip-diagnostics-spec.md`; tes: `tests/unit/combo-skip-diagnostics.test.js` (14 tes), `tests/unit/combo-skip-diagnostics-chat.test.js` (4 tes), regresi suite combo/key/masking/error (26 file, 400 tes). |

## Vonis batch 25 Desember 2026 (delta tool-call tanpa id 9router-go)

Referensi: 9router-go commit `a19f6db056122155aa4d2871459e628940bb7bb9`
— "fix(translator): open a content_block for id-less streaming tool-call
deltas (Closes #2932) (#2991)", file
`internal/translator/response_stream.go` (MIT; lihat `NOTICE`).

| Item | Asal | Bentuk di YurRouter |
|---|---|---|
| Delta tool-call streaming tanpa id | 9router-go `a19f6db0` | `openaiToClaudeResponse` (`open-sse/translator/response/openai-to-claude.js`): bila delta `tool_calls` tanpa `tc.id` membawa `function.name` untuk index yang belum terdaftar, blok `tool_use` didaftarkan memakai id hasil `fallbackToolCallId(idx)` (`call_<idx>_<ms>`, valid `^[a-zA-Z0-9_-]+$`). Delta arguments-only tanpa registrasi/nama tetap dibuang; `tc.id` upstream dipertahankan; prefix legacy `proxy_` tetap di-strip; input chunk tidak dimutasi. Spec: `docs/idless-tool-call-delta-spec.md`; tes: `tests/unit/openai-to-claude.test.js` (5 tes baru, total 19). |
