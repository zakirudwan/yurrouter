# Spec batch API Rust #26 — tunnel status aman via kanal state Node: GET /api/tunnel/status (18 Des 2026)

## Konteks + inventaris + pilihan batch
Di atas `e76d3fe2` (pxpipe stats/logs + headroom
extras log batch #25; 198 path / 307 method asli
belum tersentuh sebelum batch ini). Tunnel tersisa
7 route: `status` (GET), `enable`, `disable`,
`tailscale-enable`, `tailscale-disable`,
`tailscale-check`, `tailscale-install`. Yang di-port
satu route-method: GET `/api/tunnel/status` di
sidecar belakang `YUR_API_RUST=1` (di atas
`YUR_SIDECAR=1`, default mati). Bukan flag tulis:
nol mutasi/invalidasi/audit; flag tulis nyala tidak
mengubah jalur (golden membuktikan nol notify).
Enable/disable/tailscale-* tetap Node dan TIDAK
didaftarkan di sidecar (404 sidecar, bukan fallback):
spawn/kill proses + login + install bukan subset
aman.

Kenapa dulu ditahan (batch #25): status membaca
state proses Node — probe PID cloudflared
(`isCloudflaredRunning`), cache probe tailscale
(`isTailscaleLoggedIn`/`isTailscaleRunning`, refresh
background 10 dtk), dan state download cloudflared
(`getDownloadStatus`). Rust tidak bisa menebak state
itu. Solusi batch ini = kanal state Node read-only
yang sama dengan batch #23 (token per-proses
`YUR_INTERNAL_STATE_TOKEN` yang sudah ada, terpisah
dari token invalidasi):

- Endpoint internal Node
  `GET /api/yur/internal/tunnel-state`, header
  `x-yur-internal-token`. Guard: pengecualian sempit
  sesudah CSRF + mode publik: hanya GET path persis +
  token state valid yang lewat; route memeriksa token
  lagi constant-time SEBELUM settings/probe apa pun
  (403 generik `{error:"Forbidden"}`, env <32 = tolak
  semua). Token invalidasi tidak bisa membaca state
  tunnel; token state tidak bisa menginvalidasi.
  Klien lewat sidecar tidak bisa mencapai path
  internal (bukan path batch -> 404 sidecar).
- Handler murni DI pola `usageState.js`
  (`src/lib/yur/tunnelState.js`): route mengimpor
  probe dari modul tunnel yang sama persis seperti
  route status (`@/lib/tunnel`) + `getSettings` dari
  `@/lib/localDb`, supaya cache probe + state
  download instance-nya sama.
- Snapshot tri-state minimal v1:
  `{v:1, tunnelRunning, tailscaleLoggedIn,
  tailscaleRunning, download:{downloading,progress}}`.
  Boolean = hasil probe, `null` = manager JS tidak
  memprobe karena gating settings (lazy
  short-circuit persis manager: tunnel hanya bila
  `tunnelEnabled===true`; loggedIn hanya bila
  `tailscaleEnabled===true`; running hanya bila
  loggedIn). Download dibaca terakhir (live, persis
  route status sesudah probe). Tanpa
  URL/shortId/pid/secret/settings blob.
- Cache 3 dtk route status JS tidak ditiru: probe
  tailscale punya cache sendiri, probe PID murah,
  download memang live di JS.

## Assembly Rust (`tunnel_status.rs`)
Settings DB read-only ter-merge default +
`DATA_DIR/tunnel/state.json` (subset DATA_DIR pasti
yang sama dengan pxpipe; file cap 64 KiB, hanya
dibaca) + snapshot kanal. Cermin persis manager +
route, urutan kunci termasuk:

```
{tunnel:{enabled,settingsEnabled,tunnelUrl,shortId,
         publicUrl,running},
 tailscale:{enabled,settingsEnabled,tunnelUrl,
            running,loggedIn},
 download:{downloading,progress}}
```

- `settingsEnabled` = `settings.tunnelEnabled===true`
  / `tailscaleEnabled===true` persis (bukan truthy).
- `tunnel.tunnelUrl`/`shortId` dari state.json
  (`state?.x || ""`), `publicUrl` =
  `https://r<shortId>.abc-tunnel.us` atau `""`;
  `tailscale.tunnelUrl` = `settings.tailscaleUrl||""`.
  Keluar apa adanya walau tunnel mati, persis manager.
- `running`/`loggedIn` dari snapshot dengan gating
  settings DB Rust; `enabled = settingsEnabled &&
  running`.
- Skew settings antara snapshot Node dan DB Rust:
  nilai probe yang dibutuhkan tapi `null` (enabled
  di DB, tidak diprobe Node) = fallback Node utuh;
  sebaliknya probe ada tapi settings mati diabaikan
  persis gating manager (false). LoggedIn false +
  running true inkonsisten juga diabaikan
  (short-circuit).
- Subset `x || ""` pasti: string apa adanya, falsy
  (absen/null/false/""/0) jadi `""`, truthy
  bukan-string (angka/objek/array/true) = fallback.
- state.json hilang/korup/bukan objek = `("","")`
  persis `loadState` null; duplikat kunci terakhir
  menang persis `JSON.parse`. Beda tafsir
  serde-vs-JS (lone surrogate, angka overflow
  `1e999`, nesting >100), file >64 KiB/bukan
  file/UTF-8 rusak/error selain ENOENT = fallback.

## Guard + urutan Rust
Header ganda/non-UTF8 (termasuk
`x-yur-internal-token` kiriman klien) fallback
SEBELUM publik -> mode publik `x-yur-public: 1` 404
-> auth 401 (BUKAN local-only: `/api/tunnel/status`
tidak ada di `LOCAL_ONLY_PATHS`, hanya
`PROTECTED_API_PATHS /api/tunnel`; sesi sah dari
host asing tetap 200, golden membuktikan) -> fetch
state internal (token state hanya ke upstream
loopback http polos, timeout 5 dtk, cap 64 KiB,
tanpa redirect) -> assembly -> jawab `Vary: Origin`.
Anon/publik/header-ganda tidak pernah memicu fetch.
Token internal kiriman klien tunggal diabaikan
(bukan auth dashboard) dan dibuang di `proxy()`
untuk semua fallback (header hop baru), jadi
fallback tidak pernah membawa kredensial internal
ke Node. Method lain/kapital/trailing-slash/
ter-encode/subpath fallback Node persis varian
batch lain. Flag API mati/token state absen/
upstream bukan loopback = fallback sebelum fetch.

Validasi snapshot ketat dari byte mentah: kunci
persis lima + download persis dua, `v===1`,
tri-state boolean/null, `downloading` boolean,
`progress` integer 0..=100000 (>100 sah: server
download bisa berbohong soal content-length; di
atas cap fallback), kunci duplikat termasuk varian
escape `\u`, lone surrogate/overflow/nesting dalam
= fallback. Fetch gagal/timeout/status bukan
200/redirect/>64 KiB/bentuk aneh = fallback utuh,
lalu pulih saat normal (golden membuktikan).

## Tes
- Unit Rust `tunnel_status` 4/4: assembly on/off +
  urutan kunci persis string JSON, gating/skew,
  state.json aneh, parse snapshot ketat.
- Unit JS `tunnel-state` 9/9 (gating lazy persis,
  token sebelum probe, cross-token, tanpa secret) +
  guard cross-token di `dashboard-guard`.
- Golden differential `golden-api.mjs` seksi #26:
  on/off kombinasi + gating + download, guard
  anon/publik/header-ganda nol fetch, bukan
  local-only, method/varian fallback + strip token,
  enable/disable/tailscale-*/internal 404, state
  aneh/skew/duplikat/>64KiB/redirect/gagal fallback
  lalu pulih, state.json aneh, flag mati/tanpa
  token/token salah/flag tulis, referensi JS hidup
  + konstanta drift source manager/route/guard.

## Sisa jujur
Sebelum batch: 198 path / 307 method asli belum
tersentuh. Batch ini mem-port 1 path / 1 method
(GET tunnel/status), sisa 197 path / 306 method.
Tunnel lain 6 route (enable/disable/tailscale-*)
tetap Node. Branding tetap, budget-per-key mati,
Keybit/xiangchipi/Kei mati, pale-tide/hermes-orkut
tidak disentuh, commit lokal saja tanpa push/deploy.
Kuota 15+15 tidak terpenuhi (satu agent editor).
