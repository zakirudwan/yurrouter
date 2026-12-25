# Batch #43: GET /api/cli-tools/grok-build-settings (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; POST/DELETE
and every other method stay on Node through the existing fallback.

## Konteks + pilihan batch

Di atas `4ca4a942` (merge Batch #42 codex-settings + deepseek-tui-settings,
golden 2646/2646). `grok-build-settings` GET adalah route cli-tools read-only
berbasis file yang deterministik: deteksi instalasi lewat `which grok` /
`~/.grok/bin/grok` / `~/.grok/config.toml`, lalu parse `~/.grok/config.toml`
dengan parser regex `parseGrokBuildConfig` (tanpa parser TOML penuh, tanpa
jaringan, tanpa capabilities).

## Referensi JS

- `src/app/api/cli-tools/grok-build-settings/route.js` (`GET`, `checkGrokInstalled`,
  `readConfigToml`, `hasYurRouterConfig`, `getGrokDir`, `getGrokConfigPath`,
  `getGrokBinPath`)
- `src/lib/grokBuildConfig.js` (`parseGrokBuildConfig`, `sectionRegExp`,
  `getSectionField`, `getSectionNumber`, `parseModelSection`,
  `GROK_MAIN_MODEL_SLOT`, `GROK_SUBAGENT_TYPES`)

## Semantik route

- Path: `getGrokDir()` = `path.join(os.homedir(), ".grok")`;
  `getGrokConfigPath()` = `<home>/.grok/config.toml`;
  `getGrokBinPath()` = `<home>/.grok/bin/grok`.
- `checkGrokInstalled()`:
  1. `exec("where grok")` di Windows / `exec("which grok")` di POSIX; sukses ->
     `installed: true`.
  2. Bila gagal, `fs.access` pada `getGrokBinPath()` lalu `getGrokConfigPath()`;
     ada salah satu -> `installed: true`; selain itu `false`.
- Tidak terpasang:
  `{ installed: false, settings: null, message: "Grok Build is not installed" }`
  (urutan kunci persis).
- `readConfigToml()`: `fs.readFile(configPath, "utf-8")`; `ENOENT` -> `""`;
  error lain dilempar -> route menangkap dan menjawab status 500
  `{ error: "Failed to check grok-build settings" }`.
  Rust: `ReadText::Missing` -> `""`; error lain / >1 MiB / non-UTF8 /
  lone CR / U+2028 / U+2029 -> `None` = fallback Node utuh.
- `hasYurRouterConfig(settings)` = `Boolean(settings?.model?.base_url)`
  (string non-kosong truthy; `""` -> false).
- Terpasang:
  `{ installed: true, settings, hasYurRouter, configPath }` (urutan kunci persis).

## Parser (`parseGrokBuildConfig(toml)`)

Konstanta: `GROK_MAIN_MODEL_SLOT = "yurrouter"`,
`GROK_SUBAGENT_TYPES = ["general-purpose", "explore", "plan"]`,
`MODELS_SECTION = "models"`, `SUBAGENT_MODELS_SECTION = "subagents.models"`.

- `escapeRegExp(value)` = `value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")`.
- `sectionRegExp(section)` =
  `new RegExp(\`^\\[${escapeRegExp(section)}\\][ \\t]*\\r?\\n((?:(?!\\[)[^\\r\\n]*\\r?\\n?)*)\`, "m")`.
  - Header harus di awal baris, persis `[section]` lalu spasi/tab opsional,
    wajib diikuti `\r?\n` (header di EOF tanpa newline tidak cocok, header
    dengan komentar setelah `]` tidak cocok).
  - Capture group 1 = badan section: baris-baris sampai sebelum baris yang
    dimulai `[` (baris malformed tetap menghentikan body), atau EOF.
    `[` di tengah baris adalah isi biasa.
  - Match pertama menang (section duplikat: yang pertama dipakai).
- `getSectionField(toml, section, key)`:
  `match[1].match(new RegExp(\`^[ \\t]*${escapeRegExp(key)}[ \\t]*=[ \\t]*"([^"]*)"\`, "m"))`
  -> `field[1]` atau `null`. Anchor `^` flag `m`, key persis diikuti `=`;
  `[^"]*` di JS boleh lintas baris sampai kutip penutup pertama; single quote
  tidak cocok; komentar setelah kutip penutup diabaikan.
- `getSectionNumber(toml, section, key)`:
  `match[1].match(new RegExp(\`^[ \\t]*${escapeRegExp(key)}[ \\t]*=[ \\t]*([0-9]+(?:\\.[0-9]+)?)\`, "m"))`
  -> `Number(field[1])`, `Number.isFinite(value) ? value : null`.
  - Negatif/`.5` tidak cocok -> `null`; `00128` -> `128`; `128.50` -> `128.5`;
    `1e3` menangkap `1` -> `1`; `128.` menangkap `128`; overflow -> `null`.
- `parseModelSection(toml, slot)`:
  - `sectionRegExp("model." + slot)` tidak cocok -> `null`.
  - `body = match[1] || ""`; `contextWindow = getSectionNumber(...)`.
  - Object berurutan:
    `{ model, base_url, name, api_key, api_backend, context_window, raw }`
    dengan tiap field string atau `null`, dan
    `context_window = Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : null`,
    `raw = body` (string mentah badan section).
- `parseGrokBuildConfig(toml)`:
  - Untuk tiap `type` di `GROK_SUBAGENT_TYPES`:
    - `mapping = getSectionField(toml, "subagents.models", type)`
    - `subagentMappings[type] = mapping`
    - `subagentModels[type] = mapping === "yurrouter-" + type ? parseModelSection(toml, mapping) : null`
  - Return berurutan:
    `{ model: parseModelSection(toml, "yurrouter"), default: getSectionField(toml, "models", "default"), subagentModels, subagentMappings }`.
- Urutan kunci object JS dipertahankan via `serde_json` `preserve_order`.

## Edge-case + fallback

Fallback Node utuh (bukan 500 dari Rust) untuk:

- Method selain GET (POST/DELETE/PUT), varian path (kapital, trailing slash,
  subpath, persen-encode), HEAD, header `x-yur-public` ganda, mode publik
  ditolak 404 oleh guard sidecar.
- Error baca selain ENOENT, direktori, file > 1 MiB, non-UTF8.
- Teks dengan lone CR, U+2028, U+2029 (terminator baris/dot JS berbeda).
- `context_window` yang representasi `JSON.stringify` JS-nya tidak bisa
  dicerminkan serde (mis. `100000000000000000000` = 1e20 -> JS
  `100000000000000000000` vs serde `1e20`) -> `None`.
  Angka yang aman (integer <= 2^53-1, desimal yang formatnya sama, atau
  overflow ke Infinity -> null) dijawab Rust.

## Implementasi

- `rust/yur-sidecar/src/cli_settings.rs`:
  - `GROK_BUILD_NOT_INSTALLED`, `GROK_SUBAGENT_TYPES`.
  - `grok_build_config_path`, `find_grok_section`, `find_grok_field`,
    `find_grok_number`, `grok_get_field`, `grok_get_number`,
    `grok_context_window`, `parse_grok_model_section`,
    `parse_grok_build_config`, `grok_build_has_yur`,
    `grok_build_settings_response`, `grok_build_route_response`.
  - Unit test `grok_build_parser_dan_output`.
- `rust/yur-sidecar/src/cli_profiles.rs`: `text_shape_ok` jadi
  `pub(crate)` dan dipakai ulang (lone CR / LS / PS).
- `rust/yur-sidecar/src/main.rs`: route GET-only
  `/api/cli-tools/grok-build-settings`, `API_BATCH_PATHS`,
  `API_BATCH2_PATHS`, `is_api_batch_path`, `is_proxy_path`, dispatch
  `api_batch2`, test varian/subpath/traversal.
- `rust/yur-sidecar/scripts/golden-api.mjs`: blok Batch #43 (64 check baru),
  total korpus dikunci `EXPECTED_GOLDEN_TOTAL = 2710`; referensi parser
  memakai import hidup `src/lib/grokBuildConfig.js`.
- `rust/yur-sidecar/scripts/bench-batch43-fixture.mjs`,
  `bench-batch43.mjs`, `bench-batch43-results-20261225.json`.

## Rencana uji (golden diferensial)

1. Source assert konstanta/sintaks route dan parser JS.
2. Terpasang via `which grok` palsu + file; terpasang via
   `~/.grok/bin/grok` saja; terpasang via `~/.grok/config.toml` saja; tidak
   terpasang; file dihapus -> kembali tidak terpasang.
3. Output persis referensi + urutan kunci; body byte-identik
   `JSON.stringify(referensi)`; query diabaikan; CLI token; anon 401 +
   `Vary: Origin`; `requireLogin=false` lokal 200 / origin asing 401.
4. Varian parser yang tetap di Rust: empty; tanpa section; header EOF tanpa
   newline; trailing spasi/tab vs komentar pada header; duplikat section;
   `[` di tengah nilai; nilai lintas baris; kutip belum ditutup; prefix key
   `model_x`; indentasi tab/spasi; single quote; komentar sesudah nilai;
   baris `[` malformed; CRLF; BOM; format `context_window` (`00128`,
   `128.50`, `0`, `0.0`, `1e3`, `-5`, `.5`, `128.`, overflow, max safe, 1e21 (aman));
   unicode + backslash; section lain sebelum model; mapping subagent
   non-slot vs slot; `model.yurrouterX` bukan `model.yurrouter`.
5. Fallback Node: lone CR, U+2028, U+2029, `context_window` 1e20,
   file > 1 MiB, non-UTF8, direktori; jumlah fallback tepat; pulih sesudah
   fallback; HOME relatif pada sidecar terpisah juga fallback Node.
6. Varian method/path: POST, DELETE, PUT, kapital, trailing slash, subpath,
   persen-encode, HEAD, header `x-yur-public` ganda -> fallback.
7. Mode publik: route 404 sebelum handler.

## Verifikasi

- `cargo fmt -- --check` -> 0
- `cargo clippy --offline --all-targets -- -D warnings` -> 0
- `cargo test --offline` -> `215 passed; 0 failed`
- `cargo build --offline --release` -> 0
- Golden release:
  `node rust/yur-sidecar/scripts/golden-api.mjs rust/yur-sidecar/target/release/yur-sidecar`
  -> `golden-api: 2710/2710 pass`
- `git diff --check` -> 0
- Bench Node vs Rust 5 round interleaved, HTTP hop penuh, respons byte-identik
  (`bench-batch43-results-20261225.json`):
  - grok-build-settings (1.373 B, sha256
    `c512da3f2dfdcf3de450f10ba3e87d328f731e2adcee72505aacb3b67c79e58e`):
    - c=1: Node 111,8 rps, p50 8,18 ms, p95 12,72 ms, p99 15,32 ms,
      CPU/req 5,145 ms, RSS median 576.168 KB; Rust 587,4 rps, p50 1,62 ms,
      p95 2,25 ms, p99 2,58 ms, CPU/req 0,375 ms, RSS median 15.084 KB.
      Delta: rps 5,26x; p50 0,20x; p95 0,18x; p99 0,17x; CPU 0,07x.
    - c=8: Node 114,8 rps, p50 67,08 ms, p95 98,58 ms, p99 114,65 ms,
      CPU/req 5,280 ms, RSS median 576.396 KB; Rust 2.380,9 rps, p50 3,21 ms,
      p95 5,17 ms, p99 6,35 ms, CPU/req 0,317 ms, RSS median 15.156 KB.
      Delta: rps 20,73x; p50 0,05x; p95 0,05x; p99 0,06x; CPU 0,06x.
  - RSS median: Rust ~14,8 MB vs Node ~576,2 MB; finalStats puncak
    (hwmKb) Rust 15.420 KB vs Node 614.744 KB; finalStats RSS Node
    614.744 KB, Rust 15.216 KB; PID bench Node 3093979 / Rust 3093982,
    port 20287 / 20288 (keduanya sudah dihentikan setelah bench).
