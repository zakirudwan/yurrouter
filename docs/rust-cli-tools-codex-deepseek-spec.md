# Batch #42: GET /api/cli-tools/codex-settings + deepseek-tui-settings (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; POST/DELETE
and every other method stay on Node through the existing fallback.

## Konteks + pilihan batch

Di atas `6206d82e` (merge Batch #41 devin-settings + openclaw-settings,
golden 2539/2539). Sisa queue read-only cli-tools yang belum di-port:
`codex-settings` (raw TOML string, tanpa parse di GET),
`deepseek-tui-settings` (parser TOML line-based kecil),
`codewhale-settings` / `forge-settings` / `jcode-settings` (TOML via confbox),
`grok-build-settings` (TOML + capabilities),
`hermes-settings` / `cowork-settings` (JSONC + medan kompleks),
`cowork-mcp-registry` / `cowork-mcp-tools` (fetch jaringan),
`all-statuses` (agregat 19 GET), `antigravity-mitm*` (state/proses).

Batch ini memilih dua route GET read-only deterministik tanpa dependensi
jaringan dan tanpa parse TOML penuh:

- `GET /api/cli-tools/codex-settings` — deteksi `codex` lewat `which codex`
  atau `~/.codex/config.toml`; GET hanya membaca isi mentah `config.toml`
  sebagai string (tanpa parse TOML) lalu substring check `hasYurRouter`.
- `GET /api/cli-tools/deepseek-tui-settings` — deteksi `deepseek` lewat
  `which deepseek` atau `~/.deepseek/config.toml`; parser TOML line-based
  (hanya `[section]`, `key = "value"`, `key = value`) lalu `hasYurRouter`
  mengecek `provider === "openai"` dan `providers.openai.base_url` cocok
  regex `/localhost|127\.0\.0\.1|0\.0\.0\.0/` pada object datar hasil parser.

## Referensi JS

- `src/app/api/cli-tools/codex-settings/route.js`
- `src/app/api/cli-tools/deepseek-tui-settings/route.js`

## codex-settings

- `getCodexConfigPath()` = `path.join(os.homedir(), ".codex", "config.toml")`.
- `checkCodexInstalled()`:
  1. `which codex` sukses -> `installed: true`.
  2. gagal: `fs.access(configPath)` sukses -> `installed: true`; selain itu
     `installed: false`.
- Tidak terpasang:
  `{ installed: false, config: null, message: "Codex CLI is not installed" }`.
- `readConfig()`: `fs.readFile(configPath, "utf-8")`; ENOENT -> `null`; error
  lain dilempar -> route 500 `{ error: "Failed to check codex settings" }`
  (Rust: fallback Node).
- `hasYurRouterConfig(config)`:
  `if (!config) return false;` lalu
  `config.includes('model_provider = "yurrouter"') || config.includes('[model_providers.yurrouter]')`.
  `config` kosong `""` -> falsy -> `false`.
- Terpasang:
  `{ installed: true, config: <raw string atau null>, hasYurRouter, configPath }`.

## deepseek-tui-settings

- `getDeepSeekConfigPath()` = `path.join(os.homedir(), ".deepseek", "config.toml")`.
- `checkDeepSeekInstalled()`:
  1. `which deepseek` sukses -> `installed: true`.
  2. gagal: `fs.access(configPath)` sukses -> `installed: true`; selain itu
     `installed: false`.
- Tidak terpasang:
  `{ installed: false, settings: null, message: "DeepSeek TUI is not installed" }`.
- `readConfigToml()`: `fs.readFile(configPath, "utf-8")`; ENOENT -> `""`;
  error lain dilempar -> route 500 `{ error: "Failed to check deepseek-tui settings" }`
  (Rust: fallback Node).
- `parseToml(content)`:
  - `content.split(/\r?\n/)`; tiap baris `line.trim()` (whitespace JS);
  - lewati baris kosong atau diawali `#`;
  - `/^\[([^\]]+)\]$/` -> canonic section key: bila `result[name]` falsy,
    set `{}`; `currentSection = result[name]`;
  - `/^(\w+)\s*=\s*"([^"]*)"$/` -> `currentSection[key] = value` (string);
  - `/^(\w+)\s*=\s*(.+)$/` -> `currentSection[key] = value.trim()` (string);
  - urutan kunci object JS (indeks array kanonis dulu) dipertahankan lewat
    `js_ordered`.
  - Nama section yang bentrok dengan properti `Object.prototype`
    (`constructor`, `__proto__`, `toString`, ...) atau key `__proto__`
    tidak dicerminkan -> fallback Node (prototype semantics).
  - Baris ber-LF/CRLF/whitespace JS didukung; lone CR / U+2028 / U+2029
    -> fallback Node (regex line terminator JS tidak dicerminkan).
- `hasYurRouterConfig(config)`:
  - `if (!config) return false;`
  - `if (config.provider !== "openai") return false;`
  - `const openaiSection = config["providers.openai"];`
    `if (!openaiSection?.base_url) return false;`
  - `/localhost|127\.0\.0\.1|0\.0\.0\.0/.test(openaiSection.base_url)`.
- Terpasang:
  `{ installed: true, settings: <object hasil parser>, hasYurRouter, configPath }`.

## Edge-case + test plan

Kedua route di golden diferensial (`golden-api.mjs`), 100% kasus direkam:

1. Source assert konstanta route JS.
2. Terpasang via `which` palsu + file; terpasang via file saja tanpa `which`.
3. Output persis referensi + urutan kunci; body byte-identik JSON.stringify.
4. Query string diabaikan; CLI token; tanpa auth 401 + `Vary: Origin`;
   `requireLogin=false` lokal 200 / origin asing 401; `x-yur-public: 1`
   ganda / mode publik 404.
5. Varian method/path: POST, DELETE, PUT, kapital, trailing slash, subpath,
   persen-encode, HEAD -> fallback Node.
6. codex: file hilang -> `config: null`; string kosong -> `config: ""`,
   `hasYurRouter: false`; baris `model_provider = "yurrouter"`; section
   `[model_providers.yurrouter]`; substring di tengah teks; file >1 MiB /
   non-UTF8 / direktori -> fallback Node; file dihapus -> tidak terpasang lagi.
7. deepseek-tui: file hilang dengan `which` -> settings `{}`; section &
   komentar & baris tak dikenal diabaikan; duplikat section; key integer-like
   urutan JS; quoted vs unquoted; nilai kosong; provider bukan `openai`;
   `providers.openai.base_url` mengandung `localhost` / `127.0.0.1` /
   `0.0.0.0` vs host lain; section `providers.openai` string/`base_url` kosong;
   trailing whitespace NBSP/BOM; CRLF; >1 MiB / non-UTF8 / direktori /
   lone CR / U+2028 / `__proto__` / section `constructor` -> fallback Node;
   file dihapus -> tidak terpasang lagi.
8. Berurutan pulih setelah fallback.

## Implementasi

- `rust/yur-sidecar/src/cli_settings.rs`:
  - `codex_config_path`, `codex_has_yur`, `codex_settings_response`,
    `codex_route_response`.
  - `deepseek_config_path`, `parse_deepseek_toml`, `deepseek_has_yur`,
    `deepseek_settings_response`, `deepseek_route_response`.
  - Unit test: `codex_settings_output_dan_raw_config`,
    `deepseek_tui_parser_dan_output`.
- `rust/yur-sidecar/src/main.rs`: route GET-only untuk kedua path, daftar
  `API_BATCH_PATHS` / `API_BATCH2_PATHS`, `is_api_batch_path`,
  `is_proxy_path` + test varian/subpath/traversal, dispatch `api_batch2`.
- `rust/yur-sidecar/scripts/golden-api.mjs`: blok Batch #42; total korpus
  dikunci `EXPECTED_GOLDEN_TOTAL = 2646` (107 check baru).
- `rust/yur-sidecar/scripts/bench-batch42-fixture.mjs`,
  `bench-batch42.mjs`, `bench-batch42-results-20261225.json`.

Fallback Node (bukan 500 dari Rust) untuk: error baca selain ENOENT, file
>1 MiB, non-UTF8, direktori, non-GET/PUT/POST/DELETE, varian path/subpath/
persen-encode, HEAD, header `x-yur-public` ganda, HOME relatif, serta kasus
parser deepseek yang tidak aman dicerminkan (key `__proto__`, section nama
properti `Object.prototype`, lone CR, U+2028/U+2029, section menimpa string
truthy lalu assignment yang di JS melempar TypeError).

## Verifikasi

- `cargo fmt -- --check`, `cargo clippy --offline --all-targets -- -D warnings`,
  `cargo test --offline`, `cargo build --offline --release`.
- Golden release: `node rust/yur-sidecar/scripts/golden-api.mjs rust/yur-sidecar/target/release/yur-sidecar`
  -> `golden-api: 2646/2646 pass`.
- Bench Node vs Rust 5 round interleaved, HTTP hop penuh, respons byte-identik
  (`bench-batch42-results-20261225.json`):
  - codex-settings (38.719 B, sha256
    `5e17f6cf7344fb7968baa4d4f3b217b05bf1020bb3ca91bb06d18043762e029f`):
    c=1 Node 91,6 rps / Rust 529,8 rps (5,78x), p50 10,41 vs 1,72 ms
    (0,17x), p95 15,55 vs 2,35 ms (0,15x), p99 19,07 vs 2,73 ms (0,14x),
    CPU/req 6,345 vs 0,385 ms (0,06x); c=8 Node 105,7 / Rust 2184,5 rps
    (20,66x), p50 73,62 vs 3,48 ms (0,05x), p95 114,63 vs 5,78 ms (0,05x),
    p99 134,19 vs 7,55 ms (0,06x), CPU/req 7,093 vs 0,320 ms (0,05x).
  - deepseek-tui-settings (49.518 B, sha256
    `d65718a2b4468757bafce7f57d6983bc9ff8076f51ff578759413b077a413ec1`):
    c=1 Node 90,3 rps / Rust 336,5 rps (3,73x), p50 10,04 vs 2,90 ms
    (0,29x), p95 16,07 vs 3,98 ms (0,25x), p99 27,35 vs 4,70 ms (0,17x),
    CPU/req 9,065 vs 1,485 ms (0,16x); c=8 Node 97,9 / Rust 1309,3 rps
    (13,37x), p50 80,04 vs 5,82 ms (0,07x), p95 112,04 vs 9,53 ms (0,09x),
    p99 128,00 vs 11,90 ms (0,09x), CPU/req 6,977 vs 1,313 ms (0,19x).
  - RSS puncak: Rust ~27,4 MB vs Node ~599,6 MB; finalStats Node RSS
    587.864 KB, Rust RSS 28.016 KB; PID bench Node 2871116 / Rust 2871179,
    port 20287 / 20288 (keduanya sudah dihentikan setelah bench).
