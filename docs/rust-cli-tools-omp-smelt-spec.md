# Spec batch API Rust #39 — cli-tools omp-settings + smelt-settings read-only (25 Des 2026)

## Konteks + pilihan batch
Di atas `52b0fa29` (Batch #38 copilot-settings, golden
2207/2207). Sisa queue read-only cli-tools: `devin-settings`
(exec `devin --version`), `codewhale-settings` / `forge-settings`
(TOML via confbox), `deepseek-tui-settings` (parser TOML
line-based), `grok-build-settings` (TOML + capabilities),
`jcode-settings` (TOML), `pi-settings`, `omp-settings`,
`smelt-settings`, `crush-settings`, `openclaw-settings`,
`hermes-settings`, `cowork-settings`, `cowork-mcp-registry`
(fetch jaringan), `all-statuses` (agregat 19 GET),
`antigravity-mitm*` (state/proses).

Batch ini memilih dua route GET read-only paling deterministik
tanpa dependensi TOML/jaringan dan tanpa membaca secret keluar:

- `GET /api/cli-tools/omp-settings` — deteksi `omp` terpasang
  (`which omp`, lalu `fs.access` pada `~/.omp/agent/agent.db`
  atau `~/.omp/agent/models.yml`), lalu jawab
  `{ installed, hasYurRouter, configPath }` (atau
  `{ installed:false, config:null, message }`). `hasYurRouter` =
  isi `models.yml` mengandung `"yurrouter:"` atau
  `"localhost:20129"`.
- `GET /api/cli-tools/smelt-settings` — deteksi `smelt`
  terpasang (`which smelt`, lalu `fs.access` pada
  `~/.smelt/config.json`), baca JSON polos (BUKAN JSONC) dari
  `~/.smelt/config.json`, jawab
  `{ installed, config, hasYurRouter, configPath }` (atau
  `{ installed:false, config:null, message }`).
  `hasYurRouter` = `settings._managedBy === "yurrouter"` ATAU
  `typeof settings.baseUrl === "string" && settings.baseUrl.length > 0
  && settings.baseUrl.includes("20129")`.

Dua route-method baru di sidecar di belakang `YUR_API_RUST=1`
(di atas `YUR_SIDECAR=1`, default mati). Nol mutasi/invalidasi/
audit/notify. POST/DELETE tetap Node lewat proxy.

Home: JS `os.homedir()` membaca `$HOME` (POSIX). Rust subset:
hanya POSIX dengan HOME absolut ternormalisasi (tanpa trailing
slash kecuali root, tanpa `//`, `/./`, `/../`); HOME absen/
kosong/relatif/non-UTF8 atau platform Windows = fallback Node.
Baca file memakai `read_text_capped_raw` (cap 1 MiB).

Keamanan: path tetap di bawah HOME; tidak ada input user untuk
path/command; `config` dikembalikan apa adanya — sama dengan route
JS. `YUR_API_RUST` tetap opt-in.

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard, deny-by-default): mode publik
`x-yur-public: 1` -> 404 -> auth (CLI token / sesi penuh TOTP /
`requireLogin=false` lokal murni) -> route. GET tanpa CSRF.
Kapital/trailing-slash/ter-encode path, subpath, method selain
GET (termasuk POST/DELETE), HEAD, header ganda/non-UTF8 (cookie/
cli-token/x-yur-public/host/origin) = fallback Node. Query
diabaikan. Respons `Vary: Origin`, tanpa `Cache-Control`.

### omp-settings
- `getOmpDir()` = `path.join(os.homedir(), ".omp", "agent")`;
  `getOmpDbPath()` = `.../agent.db`; `getOmpModelsYmlPath()` =
  `.../models.yml`.
- `checkOmpInstalled()`: `which omp` sukses -> `installed:true`;
  else `fs.access(agent.db)` sukses -> true; else
  `fs.access(models.yml)` sukses -> true; else false.
- `readModelsYml()`: `fs.readFile(models.yml, "utf-8")`, error
  apa pun -> `""`.
- `hasYurRouterInYml(content)`: `if (!content) return false;
  content.includes("yurrouter:") || content.includes("localhost:20129")`.
- GET:
  - tidak terpasang -> `{ installed:false, config:null,
    message:"Oh My Pi is not installed" }` (urutan kunci itu).
  - terpasang -> `{ installed:true, hasYurRouter, configPath }`
    (urutan kunci itu; TIDAK ada `config`).

### smelt-settings
- `getSmeltConfigPath()` = `path.join(os.homedir(), ".smelt",
  "config.json")`.
- `checkSmeltInstalled()`: `which smelt` sukses -> true; else
  `fs.access(configPath)` sukses -> true; else false.
- `readConfig()`: `JSON.parse(await fs.readFile(path, "utf-8"))`,
  error apa pun (ENOENT/rusak/direktori) -> `null`. Tidak ada
  stripping trailing comma (JSON polos).
- `hasYurRouterConfig(settings)`: falsy -> false; selain itu
  `settings._managedBy === "yurrouter"` (strict string) ATAU
  (`typeof settings.baseUrl === "string"` && panjang > 0 &&
  contains `"20129"`). Nilai non-objek truthy (array/string/
  angka/boolean) -> properti undefined -> false.
- GET:
  - tidak terpasang -> `{ installed:false, config:null,
    message:"Smelt CLI is not installed" }`.
  - terpasang -> `{ installed:true, config, hasYurRouter,
    configPath }` (urutan kunci itu).

## Edge case + kontrak fallback
- `omp`: file `models.yml` hilang/error -> `""` ->
  `hasYurRouter:false` (bukan fallback). File valid UTF-8 <= 1 MiB
  -> substring match exact (case-sensitive).
- `omp`: non-GET, varian path, subpath, persen-encode, HEAD,
  header ganda, HOME relatif, file non-UTF8/>1 MiB/direktori ->
  fallback Node utuh.
- `smelt`: JSON valid -> `config` di-serialisasi dengan urutan
  kunci JS (`Object.keys`: indeks array kanonis menaik dulu, sisanya
  urutan sisip); JSON rusak/file hilang/kosong -> `config:null`;
  trailing comma -> `config:null` (JSON.parse gagal).
- `smelt`: angka yang representasi serde-nya beda dengan
  `JSON.stringify` JS (`1.0`, `1e20`, dst), integer di luar safe
  range, `1e999`, lone surrogate, kedalaman >100, file >1 MiB/non-
  UTF8/direktori, HOME relatif, method/path varian, HEAD, header
  ganda -> fallback Node utuh.
- Keduanya: anon tanpa token -> 401 `{"error":"Unauthorized"}`
  + `Vary: Origin`; token CLI sah -> 200; `requireLogin=false`
  lokal -> 200, origin asing -> 401; mode publik
  `x-yur-public: 1` -> 404 `{"error":"Not found"}`.

## Desain Rust
- `rust/yur-sidecar/src/claude_settings.rs`: tambah
  `pub(crate) fn read_json_plain(path) -> Option<Option<Value>>` —
  baca teks cap 1 MiB, `parse_js_json` (tanpa strip trailing
  comma), lalu `json_js_stringify_safe`; `Missing`/JSON rusak ->
  `Some(None)` (config null), selain
  cap/UTF-8/dirediksi/angka tak aman -> `None` (fallback).
- `rust/yur-sidecar/src/cli_settings.rs`: tambah
  `OMP_NOT_INSTALLED`, `SMELT_NOT_INSTALLED`,
  `omp_settings_response(home, which_ok)`,
  `smelt_has_yur(config)`, `smelt_settings_response(home, which_ok)`,
  `omp_route_response()`, `smelt_route_response()`, plus unit test.
- `rust/yur-sidecar/src/main.rs`: daftarkan route
  `/api/cli-tools/omp-settings` dan `/api/cli-tools/smelt-settings`
  di router, `API_BATCH_PATHS`, prefix `is_api_batch_path`,
  `API_BATCH2_PATHS`, daftar guard header ganda, dispatch
  `api_batch2`, dan test `is_proxy_path`.

## Rencana tes
- Unit test Rust: `omp_settings_response` (tidak terpasang; which;
  db; yml; substring match; kosong/hilang); `smelt_has_yur` semua
  cabang; `smelt_settings_output_dan_fallback` (installed via
  which/file, JSON polos vs trailing comma, non-objek, urutan kunci
  integer-like, fallback angka/rusak/non-UTF8/>1 MiB).
- Golden API (`rust/yur-sidecar/scripts/golden-api.mjs`) blok
  Batch #39: source assert route JS; ref handler JS direplikasi;
  kasus auth/query/CLI token/anon 401/`requireLogin=false`/mode
  publik; varian isi omp + smelt; varian fallback (>1 MiB, non-UTF8,
  direktori, `1e999`, `1.0`, `1e20`, integer tak aman, surrogate,
  kedalaman >100, HOME relatif); method/path varian (POST, DELETE,
  PUT, kapital, trailing slash, subpath, persen-encode, HEAD, header
  `x-yur-public` ganda).
- Bench A/B Node vs Rust (`bench-batch39*.mjs`) dengan fixture HOME
  + SQLite bersama, parity sha256 sebelum ukur, 5 run interleaved,
  c=1 dan c=8, ukur rps/p50/p95/p99/CPU/RSS/HWM.
