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
  node YurRouter dulu.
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
