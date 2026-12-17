# Spec batch API routes Rust #2 (18 Des 2026)

## Pilihan batch + alasan
Sesudah batch #1 (publik), batch ini = route **berauth read-only**
berikutnya paling berdampak yang murni baca DB lokal:
`GET /api/settings` (di-poll dashboard, membawa feature flags),
`GET /api/combos`, `GET /api/provider-nodes`,
`GET /api/proxy-pools` (+`isActive`/`includeUsage`). Semua di
PROTECTED_API_PATHS dashboardGuard, tidak ada yang LOCAL_ONLY,
tidak ada mutasi, Node tetap satu-satunya penulis DB.

Ditunda dengan alasan eksplisit (bukan diam-diam):
- `GET /api/keys`: menempelkan `quotaUsage` per key (budget/quota
  per-key sedang mati atas perintah user — tidak dihidupkan lagi
  lewat Rust) + `fxRate` jaringan. Port setengah = kontrak beda.
- `GET /api/providers`: `providerConnections.data` bisa ber-envelope
  enkripsi connCrypto (dekripsi belum di-port) dan `?catalog=1`
  membawa registry provider ±70KB. Menunggu port connCrypto.
- Route mutasi/LOCAL_ONLY (cli-tools, tunnel, mcp, headroom,
  reset-password): CSRF + spawn/host-secret, batch tersendiri.

## Guard (cermin dashboardGuard.js untuk path ini)
Urutan persis JS: (1) CSRF hanya mutasi — batch ini GET saja,
method lain fallback Node tempat CSRF guard JS jalan; (2) mode
publik: `YUR_PUBLIC_MODE=1` + header `x-yur-public: 1` -> 404
`{error:"Not found"}` (path ini tidak pernah lewat jalur publik);
(3) auth deny-by-default `/api/*`: lolos bila salah satu —
token CLI `x-9r-cli-token` valid (sha256(machine-id file +
"9r-cli-auth" + auth/cli-secret file)[:16], banding constant-time,
file hanya dibaca, tidak dibuat), sesi dashboard PENUH
(isFullDashboardSession: JWT batch#1 + `totpVerified`, atau tanpa
klaim itu hanya bila TOTP mati di kv `dashboardMfa/state`), atau
`settings.requireLogin===false` DAN request lokal.
Selain itu 401 `{error:"Unauthorized"}`. Semua respons guard +
sukses membawa `Vary: Origin` (nextWithVary/jsonWithVary JS).

"Lokal" di sidecar (bind loopback, peer socket selalu loopback —
tidak boleh otomatis percaya): peer loopback DAN tanpa header
forwarding apa pun (`x-forwarded-*`, `x-real-ip`, `cf-connecting-ip`,
`forwarded`, `x-yur-public`, `x-9r-via-proxy`, `x-9r-real-ip`,
`x-9r-peer-token`) DAN Host kosong/loopback DAN Origin
kosong/loopback-valid. Tunnel/proxy yang meneruskan ke loopback
membawa XFF/Host publik -> bukan lokal (cermin x-9r-via-proxy
custom-server). SSH tunnel Host localhost tanpa XFF = lokal,
sama seperti Node. Origin cross-site + sesi valid pada GET tetap
lolos seperti JS (CSRF JS hanya mutasi; tanpa header CORS respons
tidak terbaca cross-origin), tapi requireLogin=false+Origin asing
= bukan lokal = 401.

Tidak bisa dipastikan -> fallback proxy Node (guard JS yang
memutuskan, perilaku lama): DB gagal dibuka/query error, cookie
ada tapi secret JWT tidak tersedia, header CLI ada tapi file
machine-id/cli-secret tidak ada, settings mentah bukan objek,
bentuk data aneh yang JS tangani dengan semantik spread/String
yang tidak dicerminkan (entri alertTargets bukan objek, proxyUrl
objek/array, updatedAt pool tak terparse, envelope `_yurEnc` pada
koneksi saat includeUsage). Path kapital/trailing-slash varian
batch (`/API/SETTINGS`, `/api/settings/`) juga fallback Node —
Next tidak peka huruf, sidecar tidak boleh 404-kan yang Node layani.

## Kontrak respons (cermin JS persis, urutan kunci termasuk)
- settings: mergeWithDefaults settingsRepo (default penuh di
  api.rs, `headroomUrl` default dari env HEADROOM_URL launcher,
  rename model capacityAdapter oc/mimo-v2.5-free ->
  oc/mimo-v2.6-flash-free), buang `password`/`oidcClientSecret`/
  `webhookSecret`/`alertTargets`, alertTargets dimask
  (botToken/secret -> *Configured), `oidcConfigured` truthiness
  mentah (tanpa trim, beda auth/status), `webhookSecretConfigured`,
  decorateFeatureFlags (normalize whitelist boolean, env override
  NEXT_PUBLIC_YUR_FEATURE_* > YUR_FEATURE_* nilai 1/true/on/yes/
  0/false/off/no, efektif env > settings > false),
  `enableRequestLogs`/`enableTranslator` env ==="true",
  `hasPassword`. Header `Cache-Control: no-store`.
  Catatan jujur: field lain yang JS tidak strip (mis.
  mitmSudoEncrypted) tetap keluar persis JS — mengubahnya =
  perubahan kontrak terpisah, bukan diam-diam di port.
- combos: `{combos:[{id,name,kind,models,createdAt,updatedAt}]}`
  ORDER BY createdAt ASC, models parseJson fallback [].
- provider-nodes: `{nodes:[{...data,id,type,name,createdAt,updatedAt}]}`.
- proxy-pools: `{proxyPools:[{...data,id,isActive,testStatus,
  createdAt,updatedAt}]}` urut updatedAt desc (Date JS), filter
  `isActive=true/false` saja yang dikenal, `includeUsage=true`
  menambah boundConnectionCount dari
  providerConnections.providerSpecificData.proxyPoolId, proxyUrl
  dimask `relay_secret=...` -> `<redacted>` (String(pool.proxyUrl||"")).
- Error handler JS (500 {error:"Failed to fetch ..."}) hanya bila
  query gagal — di Rust itu fallback Node, bukan 500 tebakan.

## Flag + fallback + env launcher
Tetap hanya `YUR_API_RUST=1` di atas `YUR_SIDECAR=1`. Launcher
meneruskan tambahan hanya bila flag nyala: YUR_PUBLIC_MODE,
ENABLE_REQUEST_LOGS, ENABLE_TRANSLATOR, HEADROOM_URL, dan prefix
YUR_FEATURE_*/NEXT_PUBLIC_YUR_FEATURE_*. Flag mati = env anak
persis lama, semua path ini proxy Node seperti sebelumnya
(API_BATCH_PATHS untuk is_proxy_path; trust-header tetap dibuang
+ XFF peer distempel saat proxy).

## Golden differential
Perluas `rust/yur-sidecar/scripts/golden-api.mjs`: tabel
combos/providerNodes/proxyPools/providerConnections + kv MFA +
file machine-id/cli-secret di DB WAL node:sqlite penulis hidup;
referensi JS ditulis ulang dari route/repo/guard; matriks guard
(tanpa auth, sesi valid/revoked/MFA-pending, TOTP nyala tanpa
klaim vs totpVerified, requireLogin=false lokal vs Origin asing
vs XFF vs Host publik, CLI token benar/salah, mode publik 404,
POST fallback, path kapital fallback) + kontrak settings
(secret tidak keluar, alert mask, flag env, default merge) +
combos/nodes/pools (urutan, JSON rusak, mask, filter, usage,
envelope -> fallback). Mock Node = penanda fallback; yang harus
dijawab Rust tidak boleh menyentuh mock.

## Di luar batch
Keys/providers (alasan di atas), mutasi, LOCAL_ONLY, executor/
translator, switch penulis DB, single binary final, tes HP,
aktivasi produksi, push/CI (proxy). Budget-per-key tetap mati;
Keybit/xiangchipi/Kei tidak disentuh; branding tetap; tidak
menyalin 9router-rs.
