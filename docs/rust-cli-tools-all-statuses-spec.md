# Batch #47: GET /api/cli-tools/all-statuses (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; every other
method stays on Node through the existing fallback.

## Konteks + pilihan batch

Di atas `be4ac5e5` (Batch #46 codewhale/forge/jcode, golden 2967/2967).
Endpoint komposit `GET /api/cli-tools/all-statuses`
(`src/app/api/cli-tools/all-statuses/route.js`) menggabungkan 19 getter status
CLI tool dalam satu round-trip. Semua 19 handler Rust sudah ada dari batch
sebelumnya, jadi batch ini hanya menambah modul komposisi tipis + wiring.

Urutan kunci persis `STATUS_GETTERS` (`route.js:24-44`):

1. `claude`
2. `codex`
3. `opencode`
4. `droid`
5. `openclaw`
6. `hermes`
7. `cowork`
8. `cline`
9. `kilo`
10. `deepseek-tui`
11. `jcode`
12. `grok-build`
13. `devin`
14. `pi`
15. `omp`
16. `crush`
17. `forge`
18. `smelt`
19. `codewhale`

## Referensi JS

- `src/app/api/cli-tools/all-statuses/route.js`: `STATUS_GETTERS`
  (`route.js:24-44`) dan `GET` (`route.js:47-60`).
- 19 route sumber getter di `src/app/api/cli-tools/*-settings/route.js`.
- Guard: `src/dashboardGuard.js` (`PROTECTED_API_PATHS` `/api/cli-tools`,
  `LOCAL_ONLY_PATHS` — `all-statuses` tidak terdaftar local-only).
- Handler Rust yang dipakai ulang:
  - `rust/yur-sidecar/src/claude_settings.rs` (`route_response`,
    `cli_found`)
  - `rust/yur-sidecar/src/cli_settings.rs` (13 wrapper `*_route_response`)
  - `rust/yur-sidecar/src/cli_profiles.rs` (`home_from_env`,
    `hermes_settings_route_response`, `HermesSettingsOutcome`)
  - `rust/yur-sidecar/src/cowork_settings.rs` (`cowork_route_response`)
  - `rust/yur-sidecar/src/toml_settings.rs` (`codewhale_route_response`,
    `forge_route_response`, `jcode_route_response`)

## Semantik route

- `GET()` memanggil tiap getter tanpa argumen via
  `Promise.all(Object.entries(STATUS_GETTERS).map(...))`
  (`route.js:48-58`); `res.json()` tiap hasil; exception per tool ditangkap
  menjadi `null` (`route.js:54-56`); hasil akhir
  `NextResponse.json(Object.fromEntries(entries))` (`route.js:59`) — status
  200, urutan kunci mengikuti `STATUS_GETTERS`.
- Query string diabaikan (getter dipanggil tanpa argumen; `hermes` tanpa
  `?profile=`).
- Respons tiap tool adalah respons GET masing-masing route, jadi
  bentuk dan fallback per tool mengikuti spec batch masing-masing:
  - `hermes`: `HermesSettingsOutcome::Ok(v)` -> `Some(v)`; varian lain
    (`Fallback`) -> `None` (fallback Node utuh). `cli_found("hermes")`
    menjalankan `/bin/sh -c "which hermes"`.
  - `crush`: membaca `XDG_CONFIG_HOME` (kosong/tidak diset -> `~/.config`);
    relatif/tidak valid -> `None`.
  - `jcode`: GET hanya memakai `~/.jcode/config.toml` plus `which jcode`;
    `XDG_CONFIG_HOME` hanya dipakai POST/DELETE, bukan GET.
  - `devin`: `which devin` lalu `devin --version`; versi diparsing persis
    seperti route JS.
  - `claude`, `codex`, `opencode`, `droid`, `openclaw`, `cline`, `kilo`,
    `deepseek-tui`, `grok-build`, `pi`, `omp`, `forge`, `smelt`, `codewhale`:
    wrapper yang sudah ada, tanpa argumen request.
- Komposisi Rust (`rust/yur-sidecar/src/all_statuses.rs`):
  - `GETTERS: [(&str, Getter); 19]` (`all_statuses.rs:28-48`) berurutan sama
    dengan `STATUS_GETTERS`.
  - `compose(getters)` (`all_statuses.rs:53-60`) memakai `serde_json::Map`
    dengan feature `preserve_order` (`rust/yur-sidecar/Cargo.toml:13`)
    sehingga urutan kunci terjaga.
  - **Kontrak fallback:** `None` dari getter mana pun -> `compose` langsung
    `None` (getter sisanya tidak dipanggil) -> `api_batch2` mengembalikan
    `Batch2::Fallback` -> proxy Node melayani route penuh. Tidak pernah ada
    jawaban parsial atau `null` yang ditebak.
  - `route_response()` (`all_statuses.rs:64-66`) memanggil
    `compose(&GETTERS)`; semua sub-getter dipanggil tanpa argumen.

## Wiring `main.rs`

- `mod all_statuses;` (`main.rs:15`).
- Route `.route("/api/cli-tools/all-statuses", any(api_route))`
  (`main.rs:282`).
- Masuk `API_BATCH_PATHS` (`main.rs:491`) dan `API_BATCH2_PATHS`
  (`main.rs:1056`), subpath `is_api_batch_path` (`main.rs:565-575`, baris
  573 untuk subpath `/api/cli-tools/all-statuses/`), daftar pre-public
  duplicate-header fallback `api_route` (`main.rs:5299-5355`, baris 5308
  untuk path exact), dan dispatch arm `api_batch2` (`main.rs:1808-1816`)
  yang mengembalikan `Batch2::Allow(v, false)` hanya jika `Some`, selain itu
  `Batch2::Fallback`. `is_proxy_path` (`main.rs:665-681`) sendiri memakai
  `is_api_batch_path`.
- Unit test `is_proxy_path` (`main.rs:5737-5746`): path persis, kapital
  + trailing slash, subpath fallback; traversal (`\..\settings`,
  `%2e%2e`) dan tetangga `all-statuses-other` bukan proxy path.

## Guard/auth (security notes)

- `all-statuses` BUKAN `LOCAL_ONLY_PATHS`; route berada di bawah
  `PROTECTED_API_PATHS` `/api/cli-tools` dengan guard umum
  `dashboardGuard.js`:
  - tanpa kredensial -> 401 `{"error":"Unauthorized"}` + `Vary: Origin`;
  - cookie sesi valid (termasuk dari non-lokal/`X-Forwarded-For`) -> 200;
  - `x-9r-cli-token` sah -> 200 di mana pun;
  - `requireLogin=false` -> hanya request lokal murni 200; Origin asing 401;
  - mode publik (`YUR_PUBLIC_MODE=1`) -> 404 `{"error":"Not found"}`.
- **Catatan keamanan (perilaku JS yang dipertahankan persis):**
  `all-statuses` sendiri tidak masuk `LOCAL_ONLY_PATHS`, sehingga sesi
  dashboard valid dari non-lokal (atau CLI token) boleh membacanya; karena
  agregat ini memanggil `coworkGet` juga, isi `cowork-settings` bisa
  terbaca lewat agregat meskipun route `cowork-settings` langsung dibatasi
  `LOCAL_ONLY_PATHS` (`src/dashboardGuard.js:188-189`). Ini perilaku route
  JS asli (`src/app/api/cli-tools/all-statuses/route.js:10,31`) dan sengaja
  tidak diubah demi paritas; bukan regresi dari port Rust.
- Hanya GET yang dilayani `api_batch2`; POST/DELETE/PUT/HEAD, varian path
  (kapital, trailing slash, subpath, persen-encode), dan header `x-yur-public`
  ganda tetap fallback Node lewat proxy.
- Tidak ada input request yang dipakai untuk path filesystem (query
  diabaikan); path config hanya di bawah HOME/XDG dari environment. HOME
  relatif/tidak valid -> fallback Node.
- Seperti route per-tool aslinya, body respons memuat isi config tool
  (termasuk field seperti `api_key` yang tertulis di config user) — persis
  respons JS, dilindungi guard `/api/cli-tools` yang sama. Tidak ada
  perubahan auth/guard.
- `custom-server.js` tidak diubah; penanganan IP/`X-Forwarded-For` tetap.
- Tidak ada `next build` lokal.

## File yang diubah/ditambah

- `rust/yur-sidecar/src/all_statuses.rs` (baru): tabel `GETTERS` 19 entri,
  `hermes_getter`, `compose`, `route_response`, dan 4 unit test
  (`getter_keys_match_status_getters_order`, `compose_preserves_order_and_values`,
  `compose_propagates_none_and_stops`, `compose_none_at_first_and_last_positions`).
- `rust/yur-sidecar/src/main.rs`: `mod all_statuses`, route, daftar
  `API_BATCH_PATHS`/`API_BATCH2_PATHS`, `is_api_batch_path`, `is_proxy_path`,
  pre-public list, dispatch `api_batch2`, unit test `is_proxy_path`.
- `rust/yur-sidecar/scripts/golden-api.mjs`: blok golden Batch #47 (39 check
  baru, total 3006) + `EXPECTED_GOLDEN_TOTAL = 3006`.
- `rust/yur-sidecar/scripts/bench-batch47-fixture.mjs`,
  `bench-batch47.mjs`, `bench-batch47-results-20261226.json`.
- `docs/rust-cli-tools-all-statuses-spec.md`, `docs/rust-parity-ledger.md`,
  `CHANGELOG.md`.

## Rencana uji (golden diferensial)

Referensi = route JS asli diimpor lewat `jiti` (alias `@` -> `src`,
`open-sse` -> `open-sse`), dengan `HOME`/`PATH`/`XDG_CONFIG_HOME` diatur
per panggilan lalu dipulihkan, dibandingkan byte-identik dengan body Rust.

1. Source assert `route.js`: import NextResponse, 4 getter yang di-import
   khusus, `Promise.all`, `Object.entries(STATUS_GETTERS).map`, `res.json()`,
   catch `[toolId, null]`, `Object.fromEntries`.
2. Urutan `STATUS_GETTERS` yang diparse dari source = 19 kunci.
3. `dashboardGuard.js`: `LOCAL_ONLY_PATHS` tetap ada dan tidak memuat
   `all-statuses`.
4. HOME kosong + PATH tanpa binary: 19 kunci urut, semua `installed:false`,
   tanpa `copilot`; body byte-identik referensi; query diabaikan; CLI token
   200; anon 401 `{"error":"Unauthorized"}` + `Vary: Origin`; sesi valid
   non-lokal 200 (bukan local-only); CLI token non-lokal 200.
5. Fixture 19 tool terpasang lengkap: body byte-identik referensi, semua
   `installed:true`, 18 tool `hasYurRouter:true` + devin versi `v1.2.3  `
   source `path`; query diabaikan.
6. Fallback propagasi saat satu sub-getter `None`: jcode tanggal TOML
   (`a = 1979-05-27`), codewhale direktori, claude direktori -> fallback
   Node (`fallback:true`, `url` route) dan pulih sesudahnya.
7. JSON rusak pada droid bukan fallback: `installed:true`, `settings:null`,
   body sama dengan referensi JS; pulih sesudahnya.
8. `which` saja (HOME kosong + PATH berisi binary + devin): body referensi;
   18 tool `installed:true` kecuali `cowork` (`false`), karena cowork butuh
   config.
9. HOME relatif -> fallback Node utuh.
10. `XDG_CONFIG_HOME` relatif -> crush `None` -> fallback Node utuh.
11. Varian method/path: POST, DELETE, PUT, kapital, trailing slash, subpath,
    persen-encode, HEAD, header `x-yur-public` ganda -> fallback Node.
12. `requireLogin=false`: request lokal murni tanpa kredensial -> 200 dengan
    body referensi; Origin asing -> 401 `{"error":"Unauthorized"}`
    (settings dipulihkan sesudahnya).
13. Mode publik: 404 `{"error":"Not found"}` + `Vary: Origin`.

## Bench Node vs Rust (26 Des 2026)

Perintah: `node rust/yur-sidecar/scripts/bench-batch47.mjs --node-port 20297 --node-pid <pid> --sidecar-port 20298 --sidecar-pid <pid> --rounds 5 --out rust/yur-sidecar/scripts/bench-batch47-results-20261226.json`.

Setup: fixture `bench-batch47-fixture.mjs` (DB SQLite `requireLogin=false`,
`sessionVersion=3`, 20 file config untuk 19 tool, fake bin `devin`), Node
24.22.3 `.next/standalone/custom-server.js` vs release sidecar dengan
`YUR_API_RUST=1`; 5 run interleaved, warmup 50, N=2000 (c=1) / N=3000
(c=8), HTTP hop penuh, `/proc/<pid>` untuk CPU/RSS. Body kedua target
byte-identik 7.954 B sha256
`8cebae80b64b6db78b53d9800222f142d08e34a809a97ab88383921e5964f61e`.

| Skenario | Node median rps | Rust median rps | Rasio rps | p95 Node ms | p95 Rust ms | Rasio p95 | CPU/req Node ms | CPU/req Rust ms | RSS median Node MB | RSS median Rust MB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| c=1 | 9,59 | 36,02 | 3,76x | 147,33 | 39,17 | 0,27x | 57,84 | 2,74 | 371,9 | 16,1 |
| c=8 | 9,25 | 149,34 | 16,15x | 1111,77 | 63,12 | 0,06x | 58,91 | 2,59 | 372,2 | 16,7 |

- p95 ratio range 0,06–0,27x; CPU/req ratio 0,04–0,05x.
- `finalStats`: Node RSS 382.508 KB, peak 498.936 KB (~487,2 MB); Rust RSS
  18.096 KB, peak 18.096 KB (~17,7 MB).
- Hasil mentah: `rust/yur-sidecar/scripts/bench-batch47-results-20261226.json`.

## Verifikasi

- `cargo fmt -- --check` -> 0
- `cargo clippy --offline --all-targets -- -D warnings` -> 0
- `cargo test --offline` -> `226 passed; 0 failed`
- `cargo build --offline --release` -> 0
- Golden release:
  `node rust/yur-sidecar/scripts/golden-api.mjs rust/yur-sidecar/target/release/yur-sidecar`
  -> `golden-api: 3006/3006 pass`
- `git diff --check` -> 0
