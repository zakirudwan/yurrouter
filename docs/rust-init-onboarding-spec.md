# Batch #49: GET /api/init + GET /api/yur/onboarding (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; every other
method stays on Node through the existing fallback. Batch ini menambah dua
route API ke sidecar Rust dan 89 check golden diferensial (total 3163/3163).

## Konteks + pilihan batch

Di atas `a21c8b14` (Merge Batch #48, golden 3074/3074), dua route GET kecil
belum punya padanan Rust:

1. `GET /api/init` (`src/app/api/init/route.js:2-4`) — endpoint inisialisasi
   publik yang mengembalikan teks statis `Initialized` 200. Masuk
   `PUBLIC_API_PATHS` (`src/dashboardGuard.js:88-100`), jadi tanpa auth dan
   tanpa cookie. Di mode publik, `/api/init` **bukan** jalur publik yang boleh
   dilihat (`PUBLIC_MODE_PATHS` hanya `/api/health` dan `/api/version`,
   `src/dashboardGuard.js:133`): request bertanda `x-yur-public: 1` dijawab
   404 `{"error":"Not found"}`.
2. `GET /api/yur/onboarding` (`src/app/api/yur/onboarding/route.js:15-49`) —
   status wizard onboarding: menuntut sesi dashboard penuh lewat
   `authorizeTrafficInspector(request)` (`route.js:16`), lalu flag
   `sidebarPresets` (`route.js:18-21`), lalu hitungan read-only koneksi/key/
   combo dan status password awal/login. Bukan route publik: deny-by-default
   `/api/*` di `dashboardGuard.js` berjalan lebih dulu di middleware, kemudian
   gate route memeriksa ulang sesi penuh.

Tidak ada perubahan auth/guard, `custom-server.js`, penanganan
`X-Forwarded-For`, atau skema DB.

## Referensi JS (perilaku yang dicerminkan)

### `/api/init`

- `src/app/api/init/route.js:2-4`:
  `export async function GET() { return new Response("Initialized", { status: 200 }); }`
- Hasil HTTP melalui Next: status 200, body `Initialized` (11 byte),
  `content-type: text/plain;charset=UTF-8`, `Vary: Origin`.
- `PUBLIC_API_PATHS` memuat `/api/init` (`src/dashboardGuard.js:90`), jadi
  middleware tidak menuntut auth. Query string diabaikan oleh route.
- Mode publik: `PUBLIC_MODE_PATHS = ["/api/health", "/api/version"]`
  (`src/dashboardGuard.js:133`); dengan `YUR_PUBLIC_MODE=1` dan header
  `x-yur-public: 1`, path lain (termasuk `/api/init`) dijawab 404
  `{"error":"Not found"}`. Tanpa header publik, perilaku normal tetap 200.

### `/api/yur/onboarding`

Urutan dan bentuk respons `route.js`:

1. **Gate route** `authorizeTrafficInspector(request)` (`route.js:16-17`,
   implementasi `src/lib/yur/trafficInspector.js:72-84`):
   - cookie `auth_token` tidak ada/invalid/kedaluwarsa/revoked/wrong `sv` ->
     401 `{"error":"Unauthorized"}`.
   - token valid tetapi bukan sesi penuh: `isFullDashboardSession(token)`
     (`src/lib/auth/mfaSession.js:28-35`) -> 200 bila `totpVerified === true`,
     atau bila MFA tidak aktif; bila MFA aktif dan klaim `totpVerified` bukan
     `true` -> 403
     `{"error":"MFA diperlukan: selesaikan verifikasi TOTP dulu"}`.
   - Gate route ini **tidak** menerima CLI token saja dan **tidak** menerima
     bypass `requireLogin=false` lokal; keduanya hanya bisa melewati guard
     middleware, bukan gate route.
2. **Refresh flag + 503**: `await getSettings().catch(() => null)` lalu
   `isEnabled("sidebarPresets")` (`route.js:18-21`); flag mati -> 503
   `{"error":"Onboarding nonaktif (flag sidebarPresets)"}`.
   - `isEnabled` server (`src/lib/yur/featureFlags.js:223-238`): env
     `NEXT_PUBLIC_YUR_FEATURE_SIDEBAR_PRESETS` lalu
     `YUR_FEATURE_SIDEBAR_PRESETS` (nilai `1/true/on/yes` atau
     `0/false/off/no`, trim+lowercase, nilai lain diabaikan) menang atas
     `settings.featureFlags.sidebarPresets` yang dinormalisasi hanya boolean
     (`normalizeFeatureFlags`, `featureFlags.js:164-175`); default OFF.
     `localStorage` hanya client dan tidak ikut di server.
3. **Baca DB read-only** (`route.js:22-27`): `getSettings()`, `getApiKeys()
   .catch(() => [])`, `getCombos().catch(() => [])`,
   `getProviderConnections().catch(() => [])`.
4. **Bentuk respons** (`route.js:28-48`), urutan kunci persis:
   - `hasConnection` = `activeConns > 0`
   - `activeConns` = jumlah connection dengan `isActive === true || isActive === 1`
   - `hasKey` = `activeKeys > 0`
   - `activeKeys` = jumlah key dengan `isActive === true` (rowToKey JS
     memetakan `isActive` ke boolean `row.isActive === 1 || row.isActive === true`)
   - `hasCombo` = `combos.length > 0`
   - `combos` = `combos.length`
   - `loginRequired` = `settings.requireLogin !== false`
   - `passwordIsDefault` = `!settings.password &&
     isDefaultInitialPassword(process.env.INITIAL_PASSWORD) &&
     !ssoPasswordLoginDisabledBy(settings)`
   - `complete` = `hasConnection && hasKey && loginRequired && !passwordIsDefault`
5. **Predikat password/SSO**:
   - `isDefaultInitialPassword` (`src/lib/auth/insecureDefaultPassword.js:14-16`):
     `typeof value !== "string"` (termasuk env tidak diset), `trim() === ""`,
     atau `trim().toLowerCase()` salah satu `123456`, `changeme`, `change-me`.
   - `ssoPasswordLoginDisabledBy` (`src/lib/auth/ssoPasswordLogin.js:14-21`):
     hanya untuk `authMode` `sso`/`saml`/`oidc`; `ssoType` efektif =
     `settings.ssoType || (authMode === "saml" ? "saml" : "oidc")`; SAML
     terkonfigurasi bila `samlEntryPoint && samlCert` truthy; OIDC
     terkonfigurasi bila issuer (setelah trailing slash dibuang) + clientId
     trim + clientSecret trim semuanya non-kosong; `authMode: "both"` atau SSO
     belum terkonfigurasi tidak mematikan password.
   - Catatan middleware MFA: untuk cookie plain (tanpa `totpVerified`) saat MFA
     aktif, middleware `hasValidToken` memakai `isFullDashboardSession` dan
     sudah menolak 401 `{"error":"Unauthorized"}` sebelum route dijalankan.
     Respons route 403 baru terlihat bila middleware meloloskan request, mis.
     token CLI valid + cookie plain, atau `requireLogin=false` pada request lokal.
     Golden mengunci kedua lapisan itu terpisah.

## Implementasi Rust

### `rust/yur-sidecar/src/onboarding.rs` (baru)

- Konstanta pesan persis: `AUTH_REQUIRED`, `MFA_REQUIRED`, `FLAG_OFF`,
  `SIDEBAR_PRESETS_FLAG`.
- `is_default_initial_password(value: Option<&str>) -> bool` (`onboarding.rs:24`):
  `None`, kosong/whitespace setelah trim, atau case-insensitive
  `123456`/`changeme`/`change-me` -> true; selain itu false.
- `settings_supported(settings: &Value) -> bool` (`onboarding.rs:41`): field
  `authMode`, `ssoType`, `oidcIssuerUrl`, `oidcClientId`,
  `oidcClientSecret`, `samlEntryPoint`, `samlCert` harus absen, null, atau
  string. Tipe lain tidak ditebak koersi JS-nya -> route fallback Node.
- `sso_password_login_disabled_by(settings) -> Option<&'static str>`
  (`onboarding.rs:62`): cermin `ssoPasswordLogin.js`, memakai ulang
  `api::oidc_configured` dan `api::saml_configured` (`api.rs:64`, `api.rs:71`).
- `is_active(row) -> bool` (`onboarding.rs:87`): `isActive` boolean `true` atau
  angka `1`; nilai lain (0, string, null, dll.) tidak dihitung aktif.
- `response(settings, conns, keys, combos, initial_password) -> Value`
  (`onboarding.rs:96`): menghitung respons dengan urutan kunci persis di atas.
  `loginRequired` hanya `false` bila `settings.requireLogin` adalah boolean
  `false`.

### `rust/yur-sidecar/src/api.rs`

- `oidc_configured`/`saml_configured` dijadikan `pub(crate)` (`api.rs:64`, `api.rs:73`).
- `flag_enabled(name, merged, env) -> bool` (`api.rs:377`): flag tak dikenal
  false; env override (`flag_env_override`, `api.rs:354`) dicek lebih dulu;
  fallback ke `normalize_feature_flags(merged.featureFlags)` hanya boolean;
  default false. Sama dengan `isEnabled` server JS.
- Unit test `flag_enabled_env_precedence` (`api.rs:1484`) mencakup settings,
  tipe non-boolean, flag tak dikenal, env `YUR_FEATURE_*`, env
  `NEXT_PUBLIC_YUR_FEATURE_*` (prioritas), dan nilai env tak dikenal.

### `rust/yur-sidecar/src/main.rs`

- `mod onboarding;` dan route Axum `.route("/api/init", any(api_route))` +
  `.route("/api/yur/onboarding", any(api_route))` (`main.rs:197-198`).
- `/api/init` masuk `API_BATCH_PATHS` (`main.rs:475`), `/api/yur/onboarding`
  masuk `API_BATCH_PATHS` (`main.rs:526`) dan `API_BATCH2_PATHS`
  (`main.rs:1093`); subpath `/api/init/` dan `/api/yur/onboarding/` dikenali
  `is_api_batch_path` (`main.rs:612` dan `main.rs:629`) supaya
  varian path tetap sampai fallback Node, bukan 404 sidecar.
- Gerbang header ganda/non-UTF8 untuk kedua path ditambahkan di
  `api_route` (`main.rs:5444`) sebelum cek mode publik.
- Handler `/api/init` (`main.rs:5543`): setelah cek mode publik, membalas 200
  body `Initialized`, `content-type: text/plain;charset=UTF-8`, `Vary: Origin`.
- `RouteSession` + `route_session_full` (`main.rs:1330`, `main.rs:1337`)
  mencerminkan `authorizeTrafficInspector`: cookie `auth_token` -> verifikasi
  `session_claims` (JWT secret dari env/data dir, `sv`, revoked, exp) -> cek
  `totpVerified === true` atau `db.mfa_enabled()`; hasil `Full`,
  `Unauthorized`, `MfaRequired`, atau `Fallback`.
- Handler onboarding di `api_batch2` (`main.rs:1502`): guard middleware umum ->
  `route_session_full` -> `settings_supported` -> `flag_enabled` 503 -> baca
  `INITIAL_PASSWORD` UTF-8 -> `list_api_key_rows`, `list_combos`,
  `list_provider_connections` read-only -> `onboarding::response`.
- Kontrak fallback `None`/
  `Batch2::Fallback` -> proxy ke Node utuh, tidak ada respons parsial.
  Fallback dipakai untuk non-GET/HEAD, varian path (kapital, trailing slash,
  subpath, persen-encode), header ganda/non-UTF8, mode header publik ganda,
  settings mentah bukan objek, field SSO non-string, `INITIAL_PASSWORD`
  non-UTF8, JWT secret tidak tersedia, error `session_claims`/MFA DB, dan
  bentuk baris DB ambigu (`Ok(None)` dari `list_api_key_rows` /
  `list_provider_connections`, mis. BLOB/integer di luar safe JS).
- Query error pada baca daftar mengikuti `.catch(() => [])` JS: key/connection
  error -> array kosong, combo error -> array kosong.

## File yang diubah/ditambah

- `rust/yur-sidecar/src/onboarding.rs` (baru): predikat + respons + 6 unit test.
- `rust/yur-sidecar/src/main.rs`: route, daftar batch, subpath, duplicate
  header gate, `RouteSession`/`route_session_full`, handler `/api/init` dan
  `/api/yur/onboarding`, unit test `is_proxy_path`.
- `rust/yur-sidecar/src/api.rs`: expose `oidc_configured`/`saml_configured`,
  `flag_enabled`, unit test prioritas env.
- `rust/yur-sidecar/scripts/golden-api.mjs`: helper `rawReqText`, hapus
  `INITIAL_PASSWORD` dari env bersih sidecar, blok golden Batch #49 (89 check
  baru), `EXPECTED_GOLDEN_TOTAL = 3163`.
- `rust/yur-sidecar/scripts/bench-batch49-fixture.mjs`, `bench-batch49.mjs`,
  `bench-batch49-results-20261226.json`.
- `docs/rust-init-onboarding-spec.md` (dokumen ini),
  `docs/rust-parity-ledger.md`, `CHANGELOG.md`.

## Rencana uji (golden diferensial)

Referensi onboarding = `src/app/api/yur/onboarding/route.js` asli yang diimpor
lewat `jiti` di child process dengan `DATA_DIR` khusus (`dataDir49`), env per
request (`INITIAL_PASSWORD`, `YUR_FEATURE_SIDEBAR_PRESETS`,
`NEXT_PUBLIC_YUR_FEATURE_SIDEBAR_PRESETS`) disimpan/dipulihkan tiap panggilan,
shim `request.cookies.get("auth_token")`, dan output JSON lewat penanda stdout
(konsol diarahkan ke stderr). Sidecar dibandingkan status, body, dan `Vary`
terhadap respons referensi. `/api/init` dibandingkan terhadap respons HTTP
langsung yang dikunci bentuknya.

Cakupan blok Batch #49 di `golden-api.mjs`:

1. Source assert route `/api/init` (`new Response("Initialized", { status: 200 })`),
   `PUBLIC_API_PATHS` memuat `/api/health`, `/api/init`, `/api/version`,
   `PUBLIC_MODE_PATHS` hanya health/version, route onboarding memakai
   `authorizeTrafficInspector`, `isEnabled("sidebarPresets")`,
   `isDefaultInitialPassword(process.env.INITIAL_PASSWORD)`,
   `!ssoPasswordLoginDisabledBy(settings)`, `k.isActive === true`,
   `c.isActive === true || c.isActive === 1`, dan bentuk `complete`.
2. `/api/init`: GET polos, GET query, GET cookie -> 200 `Initialized`, content-
   type `text/plain;charset=UTF-8`, `Vary: Origin`, tanpa fallback; mode publik
   `x-yur-public: 1` -> 404 `{"error":"Not found"}`, tanpa header publik tetap
   200; POST/PUT/DELETE/HEAD, `/API/INIT`, `/api/init/`, `/api/init/extra`,
   `/api/%69nit` -> fallback Node; header `x-yur-public` ganda -> fallback;
   traversal `%2e%2e` ditolak 404 sidecar.
3. `/api/yur/onboarding`: anon, token garbage/revoked/expired/wrong-sv/mfa-
   pending -> 401; sesi cookie penuh -> 200; urutan kunci + nilai persis;
   query diabaikan; tanpa koneksi aktif, tanpa key aktif, tanpa combo, dan
   `isActive` tipe aneh (string/2) -> hitungan serta `has*`/`complete` sesuai;
   flag `sidebarPresets` false/missing/non-boolean -> 503 pesan persis;
   settings JSON rusak -> flag default off 503; `requireLogin=false` + cookie
   -> `loginRequired:false`, `complete:false`; MFA aktif + cookie plain ->
   401 middleware, token `totp` -> 200, CLI token + plain cookie -> 403 route,
   CLI token saja -> 401, lokal `requireLogin=false` + plain cookie -> 403,
   lokal `requireLogin=false` anon -> 401 route; CLI token salah 401, CLI token
   + cookie valid 200.
4. `INITIAL_PASSWORD` absen/kosong/`123456`/`change-me`/`ChangeMe` ->
   `passwordIsDefault:true` dan `complete:false`; `1234567` -> false;
   `settings.password` tersimpan -> false; OIDC dan SAML terkonfigurasi ->
   false; `sso`+`ssoType` kosong+SAML saja -> tetap default; `both` -> tetap
   default; field SSO non-string -> fallback Node. Env flag
   `YUR_FEATURE_SIDEBAR_PRESETS=0` menang atas settings true;
   `NEXT_PUBLIC_YUR_FEATURE_SIDEBAR_PRESETS=1` menang atas settings false;
   nilai env tak dikenal jatuh ke settings.
5. Bentuk DB ambigu (BLOB di kolom `apiKeys.name`, settings non-objek array)
   -> fallback Node utuh lalu pulih; POST/PUT/DELETE/PATCH, kapital, trailing
   slash, subpath, persen-encode, HEAD, cookie ganda, `x-yur-public` ganda ->
   fallback Node; mode publik untuk onboarding + tanpa header tetap normal;
   traversal `%2e%2e` ditolak 404 sidecar.

## Bench Node vs Rust (26 Des 2026)

Fixture `rust/yur-sidecar/scripts/bench-batch49-fixture.mjs`:
`requireLogin=true`, `featureFlags.sidebarPresets=true`, 3 koneksi (2 aktif),
3 API key (2 aktif), 2 combo fixture (+4 combo auto yang di-seed saat boot Node
= 6 combo), `sessionVersion=3`, cookie JWT sesi penuh sah. Node 24.22.3
`.next/standalone/custom-server.js` (production) vs release sidecar
`YUR_API_RUST=1`, keduanya memakai `DATA_DIR` yang sama, HTTP hop penuh,
5 ronde interleaved, warmup 50, N=2000 (c=1) / N=3000 (c=8), CPU/RSS dari
`/proc/<pid>`. Kedua target diverifikasi byte-identik sebelum pengukuran:

- `GET /api/init`: 11 B, sha256
  `974c71cd9d1fb70191785e223866b5715b5c7c7f467ae68b54c038a25dbcc455`
- `GET /api/yur/onboarding`: 157 B, sha256
  `304c9be39be91cc63373c5b8d34be0a1773ee7b60c2865c0b2627162ff2deab8`

Perintah:
`node rust/yur-sidecar/scripts/bench-batch49.mjs --node-port 20349 --node-pid 1841085 --sidecar-port 20350 --sidecar-pid 1841088 --token-file /tmp/bench49/data/bench49-cookie.txt --rounds 5 --out rust/yur-sidecar/scripts/bench-batch49-results-20261226.json`

| Skenario | Node median rps | Rust median rps | Rasio rps | p95 Node ms | p95 Rust ms | Rasio p95 | CPU/req Node ms | CPU/req Rust ms | RSS median Node MB | RSS median Rust MB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `/api/init` c=1 | 1385,20 | 11762,44 | 8,49x | 0,872 | 0,122 | 0,14x | 0,800 | 0,025 | 663,8 | 14,0 |
| `/api/init` c=8 | 1573,63 | 25092,73 | 15,95x | 8,798 | 0,593 | 0,07x | 0,770 | 0,020 | 671,1 | 14,0 |
| `/api/yur/onboarding` c=1 | 748,29 | 2796,72 | 3,74x | 1,624 | 0,451 | 0,28x | 1,435 | 0,265 | 671,1 | 14,0 |
| `/api/yur/onboarding` c=8 | 901,11 | 10913,22 | 12,11x | 13,130 | 1,252 | 0,10x | 1,267 | 0,223 | 670,3 | 14,1 |

- `finalStats`: Node RSS 730.972 KB, peak 731.520 KB (~713,8 MB); Rust RSS
  14.720 KB, peak 14.720 KB (~14,4 MB) — ~49,7x lebih kecil.
- Hasil mentah:
  `rust/yur-sidecar/scripts/bench-batch49-results-20261226.json`.

## Verifikasi

- `cargo fmt -- --check` -> 0
- `cargo clippy --offline --all-targets -- -D warnings` -> 0
- `cargo test --offline` -> 240 passed; 0 failed
- `cargo build --offline --release` -> 0
- Golden release:
  `node rust/yur-sidecar/scripts/golden-api.mjs rust/yur-sidecar/target/release/yur-sidecar`
  -> `golden-api: 3163/3163 pass`
- `git diff --check` -> 0
