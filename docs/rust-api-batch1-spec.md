# Spec batch API routes Rust #1 (18 Des 2026)

## Pilihan batch + alasan
235 route.js Next. Batch pertama = 4 route publik read-only yang
di-poll dashboard/healthcheck dan sudah ada di allowlist publik
dashboardGuard: `GET /api/health`, `OPTIONS /api/health`,
`GET /api/version`, `GET /api/settings/require-login`,
`GET /api/auth/status`. Dampak: membuktikan pola port API penuh
(settings dari DB read-only yur-db + verifikasi sesi JWT yur-db +
cookie) tanpa risiko tulis: Node tetap satu-satunya penulis DB,
tidak ada route mutasi, tidak ada secret yang keluar (auth/status
hanya flag + nama tampilan sesi, sama seperti JS). Route
berauth-berat (keys/settings/providers) menunggu pola ini terbukti.

## Kontrak (cermin JS persis)
- health: `{ok:true}` + CORS `*`/`GET, OPTIONS`/`Content-Type`;
  OPTIONS 204 body kosong header sama.
- version: `{currentVersion, latestVersion:null, hasUpdate:false}`;
  currentVersion dari env `YUR_VERSION` (launcher mengisinya dari
  package.json). Tanpa YUR_VERSION -> fallback Node (jangan tebak).
- require-login: `{requireLogin: settings.requireLogin!==false,
  tunnelDashboardAccess: settings.tunnelDashboardAccess!==false}`.
  Settings = merge default settingsRepo (requireLogin/tunnel true).
- auth/status: bentuk 17 field route.js persis, termasuk default
  label, `oidcConfigured` (issuer ter-trim slash + clientId +
  secret non-kosong sesudah trim), `samlConfigured`
  (entryPoint && cert truthy), displayName/loginMethod dari klaim
  sesi terverifikasi (authenticated+jti+sv vs kv, revoked ditolak,
  MFA-pending ditolak), hasPassword dari settings.password.
  Cookie `auth_token` diparse seperti browser mengirimnya.
- Method selain GET (dan OPTIONS health) -> fallback Node.

## Flag + fallback
Hanya `YUR_API_RUST=1` (di atas `YUR_SIDECAR=1`) yang menyalakan.
Flag mati / DB tidak bisa dibuka / settings rusak tak terduga /
secret JWT tidak tersedia padahal cookie ada / YUR_VERSION kosong
-> proxy ke Node upstream (perilaku lama persis, termasuk bentuk
catch JS). Rust tidak pernah menulis DB, tidak pernah membuat
file jwt-secret (itu milik Node), tidak menebak versi.
DB: `YUR_DB_PATH` > `DATA_DIR/db/data.sqlite` >
`~/.yurrouter/db/data.sqlite` (Windows APPDATA). Dibuka read-only
per request (revoke/settings selalu segar, WAL dibaca di samping
penulis Node). Secret: `JWT_SECRET` env (validasi placeholder/
<32 = fallback, cermin dashboardSession) > `DATA_DIR/jwt-secret`
(trim, >=32) > tidak ada. Launcher hanya meneruskan
YUR_API_RUST/DATA_DIR/JWT_SECRET/YUR_VERSION ke sidecar bila
YUR_API_RUST=1.

## Golden differential
`rust/yur-sidecar/scripts/golden-api.mjs`: DB WAL dibuat
node:sqlite (penulis tetap terbuka), settings beberapa varian,
token HS256 ditandatangani node:crypto (valid OIDC, SAML, revoked,
expired, MFA-pending, sampah, tanpa cookie), sidecar hidup
flag-on lawan mock Node penanda fallback; semua respons harus
sama dengan referensi JS route + tidak ada yang jatuh ke mock.
Flag-off dan DB-hilang harus jatuh ke mock (fallback terbukti).

## Di luar batch
Route mutasi/berauth lain, executor/translator penuh, switch
penulis DB, single binary final, tes HP. Budget-per-key tidak
dihidupkan; Keybit/xiangchipi/Kei tidak disentuh; branding tetap;
tidak menyalin 9router-rs.
