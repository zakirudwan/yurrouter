# Ledger paritas rewrite Rust YurRouter (gate Rust Anything)

Aturan (skill rust-anything, whole-app): rekam perilaku lama dulu
(record), putar ulang lawan port (replay/diff) wajib 100% sebelum
deploy/aktivasi unit mana pun. Mismatch = bug port, bukan bug
rekaman; rekaman hanya berubah dengan persetujuan user + alasan
tercatat (known-diffs). Fallback rate (porsi kasus yang masih
dijawab JS/Node) hanya boleh turun. Lift/single-binary ditolak
selama fallback > 0 atau ada unit gagal gate.

## Cara rekam-putar yang dipakai di repo ini
- API: `rust/yur-sidecar/scripts/golden-api.mjs` — korpus kasus
  direkam dari JS hidup (route asli diimpor apa adanya), diputar
  lawan sidecar Rust; jalan di CI (`.github/workflows/ci.yml`).
- yur-core: `rust/yur-core/scripts/golden-diff.mjs` + contoh golden.
- yur-db: `rust/yur-db/scripts/golden-diff.mjs` (DB WAL node:sqlite,
  JWT node:crypto).
- Executor/translator: golden fixture per format di crate masing-masing.
- Subset yang belum bisa dicerminkan persis TIDAK ditebak: fallback
  Node utuh di belakang flag (YUR_API_RUST / YUR_API_RUST_WRITE /
  YUR_SIDECAR / YUR_NATIVE_<UNIT>), default mati/opt-in.

## Angka paritas per batch (golden lawan JS hidup, dari commit)
| Commit | Golden | Paritas |
|---|---|---|
| 7d9cf82 | 39/39 | 100% |
| da514e2 | 76/76 | 100% |
| d6c3d16 | 96/96 | 100% |
| f5d2777 | 112/112 | 100% |
| e0a6057 | 142/142 | 100% |
| executor batch1 | 224/224 | 100% |
| translator pivot | 83/83, 82/82 | 100% |
| 2cfd158 | 217/217 | 100% |
| 9f83843 | 286/286 | 100% |
| c01f361 | 323/323 | 100% |
| b105b41 | 396/396 | 100% |
| d17401b | 447/447 | 100% |
| d538e85 | 518/518 | 100% |
| 9261a9d | 603/603 | 100% |
| 247d281 | 648/648 | 100% |
| 5b00828 | 695/695 | 100% |
| e19fd5a | 807/807 | 100% |
| 7fd0e23 | 879/879 | 100% |
| 18eba6f | 930/930 | 100% |
| 2b2fa28 | 959/959 | 100% |
| 7f40c64 | 1000/1000 | 100% |
| 9b5d8db | 1043/1043 | 100% |
| 1a1b1fb | 1087/1087 | 100% |
| 9073cad | 1146/1146 | 100% |
| a7077fc | 1208/1208 | 100% |
| a150ecb | 1242/1242 | 100% |
| f7ca557 | 1282/1282 | 100% |
| e8982a2 | 1320/1320 | 100% |
| 5871950 | 1373/1373 | 100% |
| 6f983bd (batch24) | 1393/1393 | 100% |
| e76d3fe (batch25 pxpipe/headroom) | golden batch ini BELUM jalan | gate BELUM lolos — tidak deploy/aktivasi |
| bcf7f7c (batch26 tunnel-status) | 1446/1446 | 100% |
| batch27 tags/search/presets + fix REVISE | 1488/1488 | 100% kasus terekam; preview/health/presets-POST tetap fallback Node |
| allowlist C2/C3 port disabled Rust (20 Des 2026, belum commit) | 1499/1499 | validasi tulis + trim/case GET/POST/DELETE disabled; DELETE multi-varian tetap fallback Node |
| SSRF2 masking port Rust + chart bracket (20 Des 2026, belum commit) | 1512/1512 | maskRelaySecret persis JS (userinfo/multi/case/encoded/hash/JSON/header) di maskPool+redactUrl, restore termasking bentuk apa pun fallback Node; chart referensi di-bracket now sebelum/sesudah request |
| Batch #29 yur/health + claude-settings read-only (22 Des 2026, belum commit) | 1614/1614 | 100% kasus terekam; non-GET/varian path/header publik ganda/baris tidak pasti/HOME relatif/file >1MiB/non-UTF8/tabel hilang fallback Node |
| Batch #30 yur/notifications + rtk/filters read-only (22 Des 2026, belum commit) | 1664/1664 | 100% kasus terekam; non-GET/varian path/header publik ganda/BLOB/integer di luar safe JS/tabel hilang fallback Node |
| Batch #31 yur/routing/config + yur/evals read-only (22 Des 2026, belum commit) | 1744/1744 | 100% kasus terekam; non-GET/varian path/header publik ganda/BLOB/angka tak seformat JS/array di evalBudgetTokens/tabel hilang fallback Node |
| Batch #32 yur/routing/decisions + yur/chat read-only (23 Des 2026, belum commit) | 1843/1843 | 100% kasus terekam; non-GET/varian path/header publik ganda/BLOB/integer di luar safe JS/REAL non-JSON tak seformat JS/JSON rusak/tabel hilang fallback Node. Paritas (bukan hot path); bench 25 Des baseline (5 run, N=1000/2000): c=8 1,68x routing-list & 1,67x chat-list vs Node, p95 0,54–0,55x, RSS puncak ~31,5 MB vs ~658 MB; c=1 routing-list 0,83x (lebih lambat). Setelah optimasi 25 Des (reuse koneksi SQLite read-only per thread, prepared-statement cache, count agregat 1 query, `js_ordered_mut` in-place): semua skenario menang 1,24x–5,22x rps vs Node, p95 0,21–0,96x, CPU/req 0,17–0,85x, RSS puncak ~52–54 MB vs ~669 MB — tetap opt-in `YUR_API_RUST` |
| Batch #33 yur/route-explain read-only (25 Des 2026, belum commit) | 1894/1894 | 100% kasus terekam; non-GET/varian path/header publik ganda/id non-finite/raksasa/BLOB/angka tak seformat JS/tabel hilang fallback Node. Bench 25 Des (5 run, N=1000/2000, HTTP hop penuh): route-explain c=1 3,61x rps, c=8 10,35x rps, 404 c=1 4,07x, p95 0,11–0,35x, CPU/req 0,14–0,18x, RSS puncak ~14,6–14,8 MB vs ~608–611 MB — tetap opt-in `YUR_API_RUST` |
| Batch #34 yur/routing/autotune read-only (25 Des 2026, belum commit) | 1932/1932 | 100% kasus terekam; non-GET/varian path/header publik ganda/BLOB/integer di luar safe JS/REAL/teks non-UTF8 di kolom mana pun/tabel hilang fallback Node; error baca konfigurasi/baris/riwayat mengikuti `.catch` JS (default/[]). Bench 25 Des (5 run, N=500/1000, HTTP hop penuh): autotune c=1 4,24x rps, c=8 9,46x rps, p95 0,08–0,31x, CPU/req 0,21–0,37x, RSS puncak ~81,1 MB vs ~558,7 MB — tetap opt-in `YUR_API_RUST` |
| Batch #35 yur/routing/autopromote read-only (25 Des 2026, belum commit) | 1972/1972 | 100% kasus terekam; non-GET/varian path/header publik ganda/HEAD/token CLI/anon 401/mode publik 404; config rusak/non-objek/array/SQL integer -> default dan primitif `powerOverridesAuto` -> `{}` sesuai JS; BLOB, angka tak aman, `promotedAt` non-ISO atau non-string truthy, TTL non-numerik/array, `powerOverridesAuto` array fallback Node. Cache hasil `merged_config` per teks mentah `routing:config` (SELECT tetap tiap request, invalidasi otomatis saat teks berubah). Bench 25 Des (5 run, N=3000/3000, HTTP hop penuh): autopromote c=1 1,78x rps, c=8 6,41x rps, p95 0,17–0,71x, CPU/req 0,32–0,45x, RSS puncak ~24,4 MB vs ~636,1 MB — tetap opt-in `YUR_API_RUST` |
| Batch #36 cli-tools kilo-settings + cline-settings read-only (25 Des 2026, belum commit) | 2050/2050 | 100% kasus terekam; non-GET/varian path/header publik ganda/HEAD/token CLI/anon 401/mode publik 404; JSONC trailing comma regex JS, `which` lalu `fs.access`, `Object.keys` urutan indeks JS, `hasYurRouter` varian, `settings` cline null ikut/undefined hilang; >1 MiB/non-UTF8/direktori/1e999/angka format serde beda JS (`1.0`, `1e20`)/integer tak aman/surrogate/kedalaman >100/baseUrl truthy non-string/array/HOME relatif fallback Node. Bench 25 Des (5 run, N=2000/3000, HTTP hop penuh): kilo-settings c=1 5,18x rps, c=8 17,06x rps; cline-settings c=1 4,95x rps, c=8 17,80x rps; p95 0,06–0,19x, CPU/req 0,07–0,09x, RSS puncak ~15,6 MB vs ~565,1 MB — tetap opt-in `YUR_API_RUST` |
| Batch #37 cli-tools droid-settings + opencode-settings read-only (25 Des 2026, belum commit) | 2154/2154 | 100% kasus terekam; non-GET/varian path/header publik ganda/HEAD/token CLI/anon 401/mode publik 404; JSONC trailing comma regex JS, `which droid|opencode` lalu `fs.access`, `Object.keys` urutan indeks JS/UTF-16, `hasYurRouter` droid short-circuit + `config.model`/`customModels` TypeError, `opencode` `{models, activeModel, baseURL}` varian, `settings`/`config` null; >1 MiB/non-UTF8/direktori/1e999/angka format serde beda JS (`1.0`, `1e20`)/integer tak aman/surrogate/kedalaman >100/`customModels` non-array atau elemen/id TypeError/`config.model` truthy non-string/HOME relatif fallback Node. Bench 25 Des (5 run, N=2000/3000, HTTP hop penuh): droid-settings c=1 5,46x rps, c=8 17,77x rps; opencode-settings c=1 5,87x rps, c=8 20,11x rps; p95 0,06–0,17x, CPU/req 0,07–0,10x, RSS puncak ~18,5 MB vs ~589,3 MB — tetap opt-in `YUR_API_RUST` |
| Batch #38 cli-tools copilot-settings read-only (25 Des 2026, belum commit) | 2207/2207 | 100% kasus terekam; non-GET/varian path/header publik ganda/HEAD/token CLI/anon 401/mode publik 404; JSONC trailing comma regex JS, path `~/.config/Code/User/chatLanguageModels.json` (darwin `~/Library/Application Support/Code/User/chatLanguageModels.json`), selalu `installed:true`, config hilang/rusak -> `null`, `hasYurRouter` array `entry.name === "YurRouter"`, `currentModel`/`currentUrl` = `entry?.models?.[0]?.id|url || null`; >1 MiB/non-UTF8/direktori/1e999/angka format serde beda JS (`1.0`, `1e20`)/integer tak aman/surrogate/kedalaman >100/elemen array `null` sebelum entri cocok/HOME relatif fallback Node. Bench 25 Des (5 run, N=2000/3000, HTTP hop penuh): copilot-settings c=1 1,86x rps, c=8 5,11x rps; p95 0,25–0,41x, CPU/req 0,40–0,44x, RSS puncak ~28,0 MB vs ~639,8 MB — tetap opt-in `YUR_API_RUST` |
| Batch #39 cli-tools omp-settings + smelt-settings read-only (25 Des 2026, belum commit) | 2288/2288 | 100% kasus terekam; non-GET/varian path/header publik ganda/HEAD/token CLI/anon 401/mode publik 404; omp `~/.omp/agent/models.yml` substring mentah `yurrouter:`/`localhost:20129`, `which omp` lalu `fs.access` `agent.db`/`models.yml`, respons `{installed, hasYurRouter, configPath}` atau `{installed:false, config:null, message}`; smelt `~/.smelt/config.json` JSON polos (bukan JSONC), `which smelt` lalu `fs.access` file, `hasYurRouter` `_managedBy === "yurrouter"` atau `baseUrl` string non-kosong mengandung `20129`, urutan kunci JS; >1 MiB/non-UTF8/direktori/1e999/number out of range (`9e308`, integer 310 digit)/angka format serde beda JS (`1.0`, `1e20`, `-0`)/integer tak aman/surrogate/kedalaman >100/HOME relatif fallback Node. Bench 25 Des (5 run, N=2000/3000, HTTP hop penuh): omp-settings c=1 5,61x rps, c=8 21,89x rps; smelt-settings c=1 4,80x rps, c=8 19,21x rps; p95 0,05–0,21x, CPU/req 0,05–0,11x, RSS puncak ~16,4 MB vs ~609,3 MB — tetap opt-in `YUR_API_RUST` |
| Batch #40 cli-tools crush-settings + pi-settings read-only (25 Des 2026, belum commit) | 2417/2417 | 100% kasus terekam; non-GET/varian path/header publik ganda/HEAD/token CLI/anon 401/mode publik 404; crush `($XDG_CONFIG_HOME || ~/.config)/crush/crush.json` JSON polos (bukan JSONC), pi `~/.pi/agent/models.json` fallback `~/.pi/models.json` JSON polos, `which crush`/`which pi` lalu `fs.access`, `hasYurRouter` shortcut `providers.yurrouter.base_url`/`baseUrl` lalu iterasi `Object.values` urutan indeks JS dan cek substring `20129`; >1 MiB/non-UTF8/direktori/1e999/number out of range (`9e308`, integer 310 digit)/angka format serde beda JS (`1.0`, `1e20`, `-0`)/integer tak aman/surrogate/kedalaman >100/provider `null`/truthy non-string base URL/XDG relatif atau tidak ternormalisasi/HOME relatif fallback Node. Bench 25 Des (5 run, N=2000/3000, HTTP hop penuh): crush-settings c=1 5,04x rps, c=8 19,10x rps; pi-settings c=1 5,09x rps, c=8 19,81x rps; p95 0,05–0,20x, CPU/req 0,11–0,14x, RSS puncak ~22,5 MB vs ~628,2 MB — tetap opt-in `YUR_API_RUST` |
| Batch #41 cli-tools devin-settings + openclaw-settings read-only (25 Des 2026, belum commit) | 2539/2539 | 100% kasus terekam; non-GET/varian path/header publik ganda/HEAD/token CLI/anon 401/mode publik 404; devin deteksi `which devin` lalu 6 kandidat path POSIX (`~/.local/share/devin/bin/devin`, `~/.devin/bin/devin`, `~/.local/bin/devin`, `/opt/homebrew/bin/devin`, `/usr/local/bin/devin`, `/usr/bin/devin`), `devin --version` baris pertama setelah trim atau `null`, stdout/stderr >1 MiB di-kill dan `null` seperti `execAsync` Node, tanpa file config; openclaw `~/.openclaw/openclaw.json` JSONC trailing comma regex JS, `which openclaw`/file, `hasYurRouter` `settings.models.providers.yurrouter` truthy, `agents.list` tiap agent diperkaya `model` (string / `{primary}` ?? "") dan `currentModel` dari `agentDir/models.json` (`providers.yurrouter.models[0].id || null`), urutan kunci JS; >1 MiB/non-UTF8/direktori/1e999/number out of range (`9e308`, integer 310 digit)/angka format serde beda JS (`1.0`, `1e20`, `-0`)/integer tak aman/surrogate/kedalaman >100/list agent truthy non-array/elemen agent non-object/agentDir relatif atau tidak ternormalisasi/HOME relatif fallback Node. Bench 25 Des (5 run, N=2000/3000, HTTP hop penuh, respons byte-identik sha256): devin-settings c=1 8,25x rps, c=8 25,82x rps; openclaw-settings c=1 4,45x rps, c=8 17,84x rps; p95 0,04–0,22x, CPU/req 0,05–0,18x, RSS puncak ~31,2 MB vs ~591,3 MB — tetap opt-in `YUR_API_RUST` |
| Batch #42 cli-tools codex-settings + deepseek-tui-settings read-only (25 Des 2026, belum commit) | 2646/2646 | 100% kasus terekam; non-GET/varian path/header publik ganda/HEAD/token CLI/anon 401/mode publik 404; codex `~/.codex/config.toml` dibaca mentah sebagai string tanpa parse TOML, `which codex`/file, `hasYurRouter` substring `model_provider = "yurrouter"` atau `[model_providers.yurrouter]`, config kosong falsy -> false; deepseek `~/.deepseek/config.toml` parser TOML line-based JS (`[section]`, `key = "value"`, `key = value`), `which deepseek`/file, `hasYurRouter` `provider === "openai"` dan `providers.openai.base_url` cocok `/localhost\|127\.0\.0\.1\|0\.0\.0\.0/`, urutan kunci JS `js_ordered`, duplikat section/key dan section string kosong diperlakukan sama; >1 MiB/non-UTF8/direktori/error baca selain ENOENT/key `__proto__`/section nama `Object.prototype`/lone CR/U+2028/U+2029/section string truthy lalu assignment/HOME relatif fallback Node. Bench 25 Des (5 run, N=2000/3000, HTTP hop penuh, respons byte-identik sha256): codex-settings c=1 5,78x rps, c=8 20,66x rps; deepseek-tui-settings c=1 3,73x rps, c=8 13,37x rps; p95 0,05–0,25x, CPU/req 0,05–0,19x, RSS puncak ~27,4 MB vs ~599,6 MB — tetap opt-in `YUR_API_RUST` |
| Batch #43 cli-tools grok-build-settings read-only (25 Des 2026, belum commit) | 2710/2710 | 100% kasus terekam; non-GET/varian path/header publik ganda/HEAD/token CLI/anon 401/mode publik 404; `~/.grok/config.toml` parser regex JS `parseGrokBuildConfig` (`sectionRegExp` `^\[section\][ \t]*\r?\n((?:(?!\[)[^\r\n]*\r?\n?)*)` flag m, field `^[ \t]*key[ \t]*=[ \t]*"([^"]*)"`, number `^[ \t]*context_window[ \t]*=[ \t]*([0-9]+(?:\.[0-9]+)?)`), deteksi `which grok`/`~/.grok/bin/grok`/`~/.grok/config.toml`, `hasYurRouter` = Boolean(settings?.model?.base_url), section/field pertama menang, `model.yurrouter` + `models.default` + `subagentModels`/`subagentMappings` untuk general-purpose/explore/plan, urutan kunci persis; >1 MiB/non-UTF8/direktori/error baca selain ENOENT/lone CR/U+2028/U+2029/context_window 1e20 (format serde beda JS)/HOME relatif fallback Node. Bench 25 Des (5 run, N=2000/3000, HTTP hop penuh, respons byte-identik sha256 `c512da3f2dfdcf3de450f10ba3e87d328f731e2adcee72505aacb3b67c79e58e`): c=1 5,26x rps, c=8 20,73x rps; p95 0,05–0,18x, CPU/req 0,06–0,07x, RSS median ~14,8 MB vs ~576,2 MB, finalStats puncak ~15,4 MB vs ~614,7 MB — tetap opt-in `YUR_API_RUST` |
| Batch #44 cli-tools hermes-settings read-only (25 Des 2026, belum commit) | 2771/2771 | 100% kasus terekam; non-GET/varian path/header publik ganda/HEAD/token CLI/anon 401/mode publik 404; `~/.hermes/config.yaml` atau `~/.hermes/profiles/<name>/config.yaml` via `?profile=`, validasi `PROFILE_NAME_RE`, 400/404 persis route JS; parser regex `hermesYaml.js` (`parseModelBlock`, `parseDelegationBlock`, `parseAuxRoles`, `parseSttBlock`, `hasYurRouterConfig`, `isYurRouterStt`, `stripYamlQuotes`), urutan kunci JS `js_ordered` (integer dulu) + duplikat role, `__proto__` diabaikan; >1 MiB/non-UTF8/direktori/error baca selain ENOENT/lone CR/U+2028/U+2029/HOME relatif fallback Node. Bench 25 Des (5 run, N=2000/3000, HTTP hop penuh, respons byte-identik 867 B sha256 `6d57a08eb389e454440e5172b15cdf10d11b4cd54890270adad7cc34344c574d`): c=1 4,90x rps, c=8 15,42x rps; p95 0,07-0,17x, CPU/req 0,08x, RSS median ~16 MB vs ~572 MB, finalStats puncak ~16,2 MB vs ~572,1 MB — tetap opt-in `YUR_API_RUST` |
| Batch #45 cli-tools cowork-settings read-only (25 Des 2026, belum commit) | 2813/2813 | 100% kasus terekam; gate LOCAL_ONLY dashboardGuard (CLI token lolos di mana pun; sesi valid/`requireLogin=false` hanya lokal murni, selain itu 403 `Local only: CLI token required`), non-GET/varian path/header publik ganda/HEAD/token CLI/anon 403 lokal-only/mode publik 404; root kandidat Linux `~/.config/Claude-3p`/`~/.config/Claude`, `configLibrary/_meta.json` lalu `<appliedId>.json` via `read_jsonc` (cap 1 MiB, strip trailing comma regex JS), respons `{installed, config, hasYurRouter, configPath, cowork{appliedId, baseUrl, models, provider, plugins, localPlugins, customPlugins}, defaultPlugins, localStdioPlugins}`; `models` filter(Boolean), plugin default `toolNames` vs strip prefix `name-` dedupe, `LOCAL_STDIO_PLUGINS` bridge, custom truthy, `hasYurRouter` gateway+baseUrl, urutan kunci JS `js_ordered`; >1 MiB/non-UTF8/direktori/angka format serde beda JS (`1.0`, `-0`)/appliedId non-string truthy atau slash/NUL/elemen `managedMcpServers` null (TypeError JS)/toolPolicy non-objek/platform non-Linux/HOME relatif fallback Node. Bench 25 Des (5 run, N=2000/3000, HTTP hop penuh, respons byte-identik 48.455 B sha256 `40928dea6b902623c6f18f941b2518b83f11c864d65b4df60548cfb933b314d1`): c=1 1,03x rps, c=8 3,16x rps; p95 0,41–1,20x, CPU/req 0,72–0,75x, RSS median ~38–39 MB vs ~390–399 MB, finalStats puncak ~41,3 MB vs ~479,7 MB — tetap opt-in `YUR_API_RUST` |
| Batch #46 cli-tools codewhale-settings + forge-settings + jcode-settings read-only (26 Des 2026, belum commit) | 2967/2967 | 100% kasus terekam; non-GET/varian path/header publik ganda/HEAD/token CLI/anon 401/sesi non-lokal 200/`requireLogin=false` lokal/asing 401/mode publik 404 (bukan `LOCAL_ONLY_PATHS`, di bawah `PROTECTED_API_PATHS` `/api/cli-tools`); `~/.codewhale/config.toml`, `~/.forge/config.toml`, `~/.jcode/config.toml` diparse `toml_settings.rs` subset TOML murni cermin `confbox` 0.2.4 `parseTOML` (outcome Parsed/ParseError/Unsupported), `which`/file, `hasYurRouter` substring `managed by YurRouter`/`localhost:20129` (codewhale/forge) atau `providers.yurrouter`/`base_url` mengandung `localhost:20129` (jcode), urutan kunci JS `js_ordered`; >1 MiB/non-UTF8/direktori/error baca selain ENOENT/tanggal-waktu TOML/`inf`/`nan`/float format serde beda JS (`1e20`, `0.000001`)/HOME relatif/bentuk yang membuat JS TypeError fallback Node. Bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik): codewhale-settings (510 B sha256 `2d1a2c29a6de71cdaabc6bd01bd74daafafec64e624bcbb577c74727d2808990`) c=1 6,29x rps, c=8 24,81x rps; forge-settings (290 B sha256 `085b82b1c0e9ca523b684ba4f349e881a2c28dc3f3d8b323a8938adcf642d297`) c=1 6,51x rps, c=8 27,46x rps; jcode-settings (18.115 B sha256 `8bca1cf84603bc8ac06818e508ccc3c61a061f82451b4cd2d253e9d2f16b7e52`) c=1 5,49x rps, c=8 18,37x rps; p95 0,04–0,20x, CPU/req 0,04–0,15x, RSS median ~19–23 MB vs ~680 MB, finalStats puncak ~23,4 MB vs ~681,9 MB — tetap opt-in `YUR_API_RUST` |
| Batch #47 cli-tools all-statuses read-only (26 Des 2026, belum commit) | 3006/3006 | 100% kasus terekam; endpoint komposit `GET /api/cli-tools/all-statuses` menggabungkan 19 getter dalam urutan persis `STATUS_GETTERS` (`claude`, `codex`, `opencode`, `droid`, `openclaw`, `hermes`, `cowork`, `cline`, `kilo`, `deepseek-tui`, `jcode`, `grok-build`, `devin`, `pi`, `omp`, `crush`, `forge`, `smelt`, `codewhale`) memakai ulang 19 wrapper Rust tanpa argumen request; `all_statuses.rs` `compose` menjaga urutan via `serde_json` `preserve_order` dan bila satu sub-getter `None` (tanggal TOML jcode, direktori codewhale/claude, HOME relatif, XDG relatif, dll.) seluruh route fallback Node utuh — tidak pernah parsial/`null` tebakan; droid JSON rusak tetap `settings:null` seperti JS; non-GET/varian path/HEAD/header publik ganda fallback Node; di bawah `PROTECTED_API_PATHS` `/api/cli-tools` (anon 401, sesi/CLI token, sesi non-lokal 200, `requireLogin=false` lokal 200/Origin asing 401, mode publik 404), bukan `LOCAL_ONLY_PATHS` (sehingga `cowork` ikut terbaca via agregat seperti route JS asli). Bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik 7.954 B sha256 `8cebae80b64b6db78b53d9800222f142d08e34a809a97ab88383921e5964f61e`): c=1 3,76x rps, c=8 16,15x rps; p95 0,06–0,27x, CPU/req 0,04–0,05x, RSS median ~16,1–16,7 MB vs ~371,9–372,2 MB, finalStats puncak ~17,7 MB vs ~487,2 MB — tetap opt-in `YUR_API_RUST` |
| Batch #48 translator/load read-only (26 Des 2026, belum commit) | 3074/3074 | 100% kasus terekam; `GET /api/translator/load?file=` mencerminkan persis `src/app/api/translator/load/route.js`: `searchParams.get("file")` nilai pertama + decode `%XX`/`+`→spasi + fragmen `#` diabaikan, allowlist 8 nama persis (`1_req_client.json`, `2_req_source.json`, `3_req_openai.json`, `4_req_target.json`, `5_res_provider.txt`, `6_res_openai.txt`, `7_res_client.txt`, `7_res_client.json`), file dibaca dari `<cwd>/logs/translator/<file>`; 400 `File parameter required` (tidak ada/kosong), 400 `Invalid file name` (di luar allowlist, traversal/path absolut/`%00`/kasing beda ditolak sebelum fs), 404 `File not found` (tidak ada), 200 `{success:true, content}` urutan kunci `success` lalu `content`; fallback Node utuh bila cwd gagal/non-UTF8, path ada tetapi direktori/non-regular, error baca, atau non-UTF8; non-GET/varian path/HEAD/header publik ganda juga fallback Node. Di bawah `PROTECTED_API_PATHS` `/api/translator` (anon 401, CLI token, sesi non-lokal 200, `requireLogin=false` lokal 200/Origin asing 401, mode publik 404), bukan `LOCAL_ONLY_PATHS`. Bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik 225 B sha256 `56e9cfc3e887d5c2142298b93b40cd1e71202717b9f24ec62866593a0fac31dd`): c=1 4,33x rps, c=8 15,81x rps; p95 0,08–0,23x, CPU/req 0,11x, RSS median ~12,3 MB vs ~527,7–599,2 MB — tetap opt-in `YUR_API_RUST` |
| Batch #49 init + yur/onboarding read-only (26 Des 2026, belum commit) | 3163/3163 | 100% kasus terekam; `GET /api/init` mengembalikan teks statis 200 `Initialized` (`text/plain;charset=UTF-8`, `Vary: Origin`) tanpa auth (`PUBLIC_API_PATHS`), tetapi mode publik `YUR_PUBLIC_MODE=1` + `x-yur-public: 1` -> 404 `{"error":"Not found"}` karena `PUBLIC_MODE_PATHS` hanya health/version; `GET /api/yur/onboarding` menjalankan guard middleware lalu gate route `authorizeTrafficInspector` (cookie sesi penuh; MFA aktif + cookie plain -> 401 middleware, 403 route hanya bila middleware meloloskan via CLI token/lokal `requireLogin=false`), flag `sidebarPresets` (503 `Onboarding nonaktif (flag sidebarPresets)`, env `NEXT_PUBLIC_YUR_FEATURE_*` > `YUR_FEATURE_*` > settings boolean), lalu baca SQLite read-only dengan urutan kunci `hasConnection, activeConns, hasKey, activeKeys, hasCombo, combos, loginRequired, passwordIsDefault, complete`; `passwordIsDefault` mencerminkan `isDefaultInitialPassword` (`INITIAL_PASSWORD` absen/kosong/`123456`/`changeme`/`change-me`) dan `ssoPasswordLoginDisabledBy` (OIDC/SAML terkonfigurasi); field SSO non-string, settings non-objek, `INITIAL_PASSWORD` non-UTF8, baris DB BLOB/ambigu, JWT/DB error, non-GET/varian path/HEAD/header ganda -> fallback Node utuh. Bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik): `/api/init` 11 B sha256 `974c71cd9d1fb70191785e223866b5715b5c7c7f467ae68b54c038a25dbcc455` c=1 8,49x rps, c=8 15,95x rps; `/api/yur/onboarding` 157 B sha256 `304c9be39be91cc63373c5b8d34be0a1773ee7b60c2865c0b2627162ff2deab8` c=1 3,74x rps, c=8 12,11x rps; p95 0,07–0,28x, CPU/req 0,03–0,18x, RSS median ~14,0–14,1 MB vs ~663,8–671,1 MB — tetap opt-in `YUR_API_RUST` |

| Batch #50 free-pool catalog + sync read-only (26 Des 2026, belum commit) | 3269/3269 | 100% kasus terekam; `GET /api/free-pool/catalog` mencerminkan `src/app/api/free-pool/catalog/route.js` + `rowToEntry`/`listFreeCatalogEntries`: query `summary=1` mengembalikan `{providers, totalProviders, totalEntries}` dengan rollup per provider `{provider, total, active, routable}` (`active` hanya status `active`, `routable` hanya `routable === 1 && status === "active"`, sort `active` desc lalu `provider.localeCompare`), sedangkan mode biasa memfilter `provider`/`status` (nilai kosong = tanpa filter, query `%XX`/`+` decode, duplikat pertama menang) dan mengembalikan `{entries, total, byStatus}`; entry 28 field urut persis `rowToEntry` (`capabilities` parseJson fallback `["chat"]`, `overrideJson` parseJson fallback `null`, `routable` dinormalisasi 1/0, `consecutiveFailures` truthy ? nilai : 0). `GET /api/free-pool/sync` mencerminkan `getFreePoolStatus`: `{entries, byStatus, snapshot, live, seed}` dengan `entries = COUNT(*)`, `byStatus` dari semua entry urut `provider ASC, modelId ASC`, dan state feed `parseJson(value, null)` dari `kv` scope `freePool` (hilang/rusak -> `null`, kunci integer diurutkan seperti `JSON.stringify`). Keduanya deny-by-default `/api/*` (bukan `PUBLIC_API_PATHS`/`PROTECTED_API_PATHS`/`LOCAL_ONLY_PATHS`): anon 401, sesi/CLI token 200, `requireLogin=false` lokal 200/Origin asing 401, mode publik 404; non-GET/HEAD/varian path/header ganda, BLOB/integer di luar safe JS/REAL non-finite, JSON yang tidak bisa dicerminkan serde, provider non-ASCII/non-`[a-z0-9-]`, atau kunci warisan `Object.prototype` -> fallback Node utuh. Bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik): catalog 42.753 B sha256 `228fe56be7b0a7a68c3d8d4fae4aed37767a724c613bc61807b7bd35b54b6d61` c=1 0,94x rps, c=8 2,84x rps; catalog-summary 504 B sha256 `11d2334045072910a1809cbf16e1f2e88ceeb07281af7d79b335792e3acec214` c=1 3,92x rps, c=8 12,84x rps; sync 360 B sha256 `055869d716a6cb655bc5e316c4f04fc565317b370b558feffb5c9b5e8812451f` c=1 3,90x rps, c=8 13,90x rps; p95 0,09–1,38x, CPU/req 0,15–0,89x, RSS median ~29,9–35,9 MB vs ~635,1–640,8 MB, finalStats puncak ~37,2 MB vs ~686,3 MB — tetap opt-in `YUR_API_RUST` |
| Batch #51 routing labels + jobs read-only (26 Des 2026, belum commit) | 3396/3396 | 100% kasus terekam; `GET /api/yur/routing/labels` mencerminkan `src/app/api/yur/routing/labels/route.js` + `listCapabilityLabels`/`resolveCapabilities`: `provider`/`model` dari searchParams (nilai pertama, `+`/`%XX`); bila keduanya truthy dan baris `yurCapabilityLabels` untuk pasangan itu ADA, respons `{labels}` berisi `{provider, model, capability, level, details, source}` per baris (kunci persis, tanpa `updatedAt`, `details || {}`); bila belum ada baris JS derive + menulis (`setCapabilityLabel`) sehingga Rust fallback Node; selain itu daftar `{labels}` dari `SELECT * FROM yurCapabilityLabels [WHERE provider = ?] [AND model = ?] ORDER BY provider, model, capability` dengan `details = parseJson(details, {})` (null/rusak -> `{}`, non-string apa adanya, `null` string JSON -> `null`), urutan kolom `SELECT *` termasuk kolom tambahan, NUL di-strip untuk parameter SQL (echo nilai asli). `GET /api/yur/routing/jobs` mencerminkan `src/app/api/yur/routing/jobs/route.js` + `jobs.js`: `?id=` valid `^[A-Za-z0-9_-]+$` -> `{job}` = manifest + `manifestPath` absolut + `code` (baca `code.tsx` hanya bila `artifacts?.code` truthy, file hilang -> `null`), id tidak valid/tidak ada -> 404 `{"error":"job tidak ditemukan"}`; tanpa id -> `listJobs(50)` = `{jobs}` item `{jobId, recipe, createdAt, ok, audioDurationSec ?? null, singleModel || null}` dari manifest valid (rusak/null dilewati), sort `createdAt` desc hanya untuk ISO kanonik `new Date().toISOString()` (`YYYY-MM-DDTHH:MM:SS.sssZ`; dengan pola tetap ini urutan byte digit sama dengan `localeCompare` ICU di en-US/et-EE/th-TH/ar-EG/ja-JP/id-ID/de-DE/sv-SE/tr-TR/hi-IN), slice 50. Keduanya deny-by-default `/api/*`: anon 401, sesi/CLI token 200, `requireLogin=false` lokal 200/Origin asing 401, mode publik 404; non-GET/HEAD/varian path/header ganda, DB/tabel/kolom rusak, BLOB, integer di luar safe JS, REAL non-finite atau REAL format serde beda JS (`1.0`), JSON non-serde, capability duplikat/non-string, `DATA_DIR` relatif/tidak ada, manifest non-UTF8/non-objek/rusak, `createdAt` non-string/kembar/non-kanonik (tanpa milidetik, offset `+`, huruf kecil, dll.), `code.tsx` non-UTF8 -> fallback Node utuh. Bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik): labels-all 125.232 B sha256 `87a2c664145532fb8861e639d78bf1daa4b18380b7851bbbdee2fcd0b6a4880c` c=1 0,84x rps, c=8 2,48x; labels-provider 5.217 B c=1 2,81x, c=8 8,51x; labels-model 545 B c=1 3,62x, c=8 12,38x; jobs-list 7.109 B c=1 1,35x, c=8 4,59x; jobs-get 4.915 B c=1 3,26x, c=8 11,49x; p95 median 0,10–1,39x (per-run 0,08–1,74x), CPU/req 0,17–3,82 ms, RSS median ~66,5–69,3 MB vs ~676,8–692,5 MB, finalStats puncak ~78,6 MB vs ~712,7 MB — tetap opt-in `YUR_API_RUST` |
| Batch #54 usage export + SAML metadata + web-login + fx-rate read-only (26 Des 2026, belum commit) | 3928/3928 | 100% kasus terekam; spesifikasi lengkap `docs/rust-batch54-usage-export-auth-web-login-spec.md`. `GET /api/usage/export` mencerminkan `src/app/api/usage/export/route.js` + `logExport.js`: guard middleware + gate `authorizeTrafficInspector` (`route_session_full`; 401 `Unauthorized`, 403 `MFA diperlukan: selesaikan verifikasi TOTP dulu`), validasi urutan `source → format → limit → filter → tanggal`, default `usage`/`csv`/limit 10.000, 3 sumber (`usage|routing|request-details`), halaman 500 baris maks 10.000, CSV formula escape `/^[\s\t]*[=+\-@|%]/` → `'`, header kolom tetap untuk 0 baris, JSON `[]`, usage memakai `apiKeyMasked` (tanpa raw `apiKey`), request-details payload selalu `{"redacted":true}`, header `Content-Type`/`Content-Disposition`/`Cache-Control: no-store`/`X-Export-Limit`/`Vary: Origin`, jumlah data >4 MiB/BLOB/unsafe integer/REAL non-finite/filter >4000 UTF-16 atau `%FF`/tanggal ambigu fallback Node. `GET /api/auth/saml/metadata` publik (`PUBLIC_API_PATHS` `/api/auth/saml`) tetapi hanya 404 XML `<?xml version="1.0"?><Error>saml_not_configured</Error>` (`application/xml`, `Cache-Control: no-cache`, `Vary: Origin`) yang di-port; terkonfigurasi (`samlEntryPoint`+`samlCert`) fallback Node; mode publik `x-yur-public: 1` 404 `{"error":"Not found"}`. `GET /api/providers/web-login` tanpa `?provider` (atau kosong) mengembalikan `{providers: Object.keys(WEB_LOGIN_CONFIGS), profiles}` dengan urutan provider tetap `grok-web, chatgpt-web, gemini-web, muse-web, deepseek-web, uc-web`, profil = subdirektori `<writableDataDir>/browser-profiles` selain `web-login` diurutkan `.sort()` UTF-16; `resolve_writable_data_dir` read-only (kandidat belum ada → fallback, tidak pernah `mkdir`); `?provider=` terisi fallback Node. `GET /api/yur/fx-rate` hanya override manual `fxRateOverride` (`rate>0`, `date=setAt.slice(0,10)`, `fetchedAt=Date.parse(setAt)`, `source:"manual"`) atau cache kv `fxRateUsdIdr` segar <6 jam (`source:"cache"`); cache basi/kosong/`fetchedAt` invalid fallback Node (fetch live `open.er-api.com` tidak dijalankan Rust); `PUT` fallback Node. Semua non-GET/HEAD, varian path/subpath/persen-encode, header ganda fallback Node; traversal `%2e%2e` ditolak 404. Bench 26 Des (5 run interleaved, N=1000/1500, warmup 50, HTTP hop penuh, respons byte-identik sha256): export-usage-json 31.512 B `24758c6fb0582354b0fea0d8c7010b332838fe0eee68b892257e632d73b7589a` c=1 1,13x, c=8 3,75x; export-usage-csv 15.174 B `ee391085bb86bfa1b047ba1a0a2d2d296c92ac3f2646a34e7f9315685ff2e2f2` c=1 0,98x, c=8 4,24x; export-routing-json 67.286 B `6e9db1cd646cf15a5a96d22fcc7251571aa8613cb892d2ed8830ef978391618a` c=1 0,75x, c=8 3,06x; export-request-details-csv 22.949 B `1ed308ad6d38ee14e4059fa074902a61939725eb1957ae29e72a580c609facbc` c=1 0,89x, c=8 3,16x; saml-metadata 55 B `7d3390f2b722b33ba0d6fb6b47136cc2afe82366acef15b2e243bd8eef2a6ed5` c=1 4,55x, c=8 11,67x; web-login-list 131 B `3143d760a21f62ff058803baf932cd68aa5bce8b97c60c9c2b5ae417eb557f1e` c=1 3,26x, c=8 10,84x; fx-rate 80 B `4667c7c06248e5372f4d3b1132e68f0e4c97e9e11e7bcb7d9e10968abd258045` c=1 3,82x, c=8 11,50x; p95 ratio 0,10–1,96x, CPU/req ratio 0,11–1,30x, RSS median ~33,8–35,4 MB vs ~609,4–616,1 MB, finalStats Node RSS 649.072 KB / HWM 649.072 KB vs Rust RSS 36.084 KB / HWM 40.912 KB — tetap opt-in `YUR_API_RUST` |
| Batch #55 traffic inspector list + detail read-only (27 Des 2026, belum commit) | 4155/4155 | 100% kasus terekam; spesifikasi lengkap `docs/rust-batch55-traffic-inspector.md`. `GET /api/yur/traffic` + `GET /api/yur/traffic/[id]` mencerminkan `src/app/api/yur/traffic/route.js`, `src/app/api/yur/traffic/[id]/route.js`, dan `src/lib/yur/trafficInspector.js`: gate route `authorizeTrafficInspector` (`route_session_full`; 401 `Unauthorized`, 403 `MFA diperlukan: selesaikan verifikasi TOTP dulu`) setelah guard middleware; mode publik `YUR_PUBLIC_MODE=1` + `x-yur-public: 1` → 404 `{"error":"Not found"}`. List memvalidasi `parseTrafficParams` (page default 1, pageSize default 20 maks 100, page >1.000.000 fallback, filter provider/model/connectionId/status, startDate/endDate hanya ISO kanonik; selain itu fallback Node), membaca `usageHistory` lewat `usage_history_page` (SQL/order `id DESC` sama `getUsageHistoryPage`), memetakan `toTrafficRequest` dengan `apiKeyMasked` saja (raw `apiKey` tidak pernah keluar; mask `<=12` UTF-16 → huruf pertama + `***`, else 8 + `***` + 4 terakhir), `tokens` `parseJson(_, {})`, lalu 100 keputusan `yurRoutingLog` via `routing_log_export_page` difilter provider prefix `provider/`, model equality, status `outcome`, dipetakan `toTrafficRouting`, respons `{requests, routing, pagination}` urutan kunci persis. Detail: `usage-<n>` (400 `id usage harus angka` bila bukan integer angka, 404 `request tidak ditemukan`, kandidat routing ±120 dtk dengan model sama diurutkan jarak naik stabil), `details-<id>` (404 `detail tidak ditemukan`, payload `{detail}` diredaksi `request`/`providerRequest`/`providerResponse`/`response` → `{"redacted":true}`), `routing-<n>` (404 `keputusan tidak ditemukan`, `{routing}`); id format salah 400 `Format id tidak dikenal (usage-<n> | details-<id> | routing-<n>)`; `/api/yur/traffic/stream` (SSE) tetap Node. Fallback Node utuh untuk non-GET/HEAD, varian path kapital/trailing slash/subpath/encoding segmen statis, escape `%` rusak atau `%FF`/UTF-8 overlong, header auth ganda/non-UTF8, BLOB, integer di luar safe JS, REAL non-finite/format beda JS, teks non-UTF8, surrogate pada mask, JSON non-serde, tanggal ambigu; encoding di segmen `id` dinamis dilayani Rust (sama Next) dan backslash ditolak 404 tanpa proxy. `auth_token_cookie` mencerminkan `RequestCookies` Next (decodeURIComponent, pasangan terakhir menang, tanpa trim/kutip) dan decoder signature JWT mencerminkan forgiving-base64 jose. Bench 27 Des (5 run interleaved, N=1000/1500, warmup 50, HTTP hop penuh, respons byte-identik sha256): traffic-list 46.330 B `2c0cbd1022b7ffa3db52a5c974a39252a1122bb241c4aee40e5a54cf1ccc89ec` c=1 0,82x, c=8 3,34x; traffic-list-filter 8.324 B `da5c52e6c5db687c37353097f4068a470d6d2365933d8f64dbdf25807173c610` c=1 1,30x, c=8 5,53x; traffic-list-page5 46.287 B `e0d139c408d724c1e54adb0959f3fb99d08411c6cdbeebb89231d47c626b3c24` c=1 0,85x, c=8 3,38x; traffic-detail-usage 1.948 B `f7e74e1ea43ea553a432103f84a82688af79a7a1330ad77257d6f9892739c0c6` c=1 1,64x, c=8 7,41x; traffic-detail-details 416 B `2d912c37cf158becacb279be96fb6fd4ced6239e9a2d4e3c75c1790811269ffc` c=1 4,64x, c=8 10,55x; traffic-detail-routing 398 B `a5225a6972c19653d38b739e30b5d02f369efc12331fb7469f3d2ba4896344a5` c=1 4,37x, c=8 11,27x; p95 ratio 0,68–9,06x, CPU/req ratio 0,90–6,61x, RSS median ~46,0–48,5 MB vs ~683,6–687,1 MB, finalStats Node RSS 706.040 KB / HWM 706.040 KB vs Rust RSS 48.652 KB / HWM 52.192 KB — tetap opt-in `YUR_API_RUST` |
| Batch #57 savings + combo GET read-only (27 Des 2026, belum commit) | 4445/4445 | 100% kasus terekam; spesifikasi lengkap `docs/rust-batch57-savings-combo-get.md`. `GET /api/yur/savings` mencerminkan `src/app/api/yur/savings/route.js` GET + `src/lib/yur/savings.js` (`periodRange`, `getSavingsSettings`, `getMostExpensivePricing`, `getModelPricing`, `priceTokensMicroUsd`, `computeSavings`) + jalur kurs manual/cache segar `src/lib/yur/fxRate.js` (`FX_TTL_MS` 6 jam, `rate > 0`, live/stale/tak diketahui fallback Node) + `pricingRepo.js`/`open-sse/providers/pricing.js`: `period` default `30d`, `7d`/`30d`/`all` (label `"Semua"`, rentang 30 hari), periode tak dikenal = 30 hari, kunci warisan `Object.prototype` -> 500 `{"error":"Invalid time value"}`; settings kv `yur` (`savingsDefaultModel` string truthy, `compareBudgetMicroUsd` number > 0 default `500000`); ledger `yurCostLedger` (`timestamp >= ? AND timestamp <= ? AND includeInSavings = 1 ORDER BY id ASC`), `costMicroUsd NULL` = unknown; urutan kunci respons JS (`period` … `estimated`, `settings` di ekor, `fxDate` hilang bila undefined). `GET /api/combos/[id]` mencerminkan `src/app/api/combos/[id]/route.js` GET + `combosRepo.js` (`rowToCombo`/`parseJson` default `[]`) -> `{id,name,kind,models,createdAt,updatedAt}`, 404 `{"error":"Combo not found"}`; `POST`/`PUT`/`DELETE`/subroute statis/id traversal/surrogate/BLOB/kontrol/tanpa JSON valid fallback Node; golden 4445/4445. |
| Batch #58 providers/client read-only (27 Des 2026, belum commit) | 4558/4558 | 100% kasus terekam; spesifikasi lengkap `docs/rust-batch58-providers-client.md`. `GET /api/providers/client` mencerminkan `src/app/api/providers/client/route.js` GET + `src/lib/db/repos/connectionsRepo.js` (`rowToConn`, `getProviderConnections` sort stabil `(a.priority || 999) - (b.priority || 999)`) + `src/lib/oauth/providers/index.js` (`backfillCodexEmails`) + `src/lib/yur/connCrypto.js` (dekripsi lewat `api::row_to_conn`) + `src/shared/constants/providers.js` (`USAGE_SUPPORTED_PROVIDERS` 34 id, `USAGE_APIKEY_PROVIDERS` 22 id dari codegen `features.usage`/`features.usageApikey` registry) + `open-sse/services/minimaxCodeLease.js` (`isLeaseConnection`: `authType === "mcode-lease"`). `backfillCodexEmails` yang menyentuh koneksi `codex`/`oauth` ber-`idToken` dengan email atau `providerSpecificData.chatgptAccountId` kosong (mutasi DB) -> fallback Node utuh. Filter eligible + `providerOptions` unik terurut; query `provider`/`accountStatus`/`sort` default `all`/`all`/`priority`, `page` default 1, `pageSize` default 20 maks 500 (`parsePositiveInt` parseInt basis 10 JS); filter provider lalu accountStatus (`isActive ?? true`); sort `provider` urut `USAGE_SUPPORTED_PROVIDERS` lalu `localeCompare`, default `priority ?? MAX_SAFE_INTEGER` lalu `provider.localeCompare`; pagination `totalPages = max(1, ceil(total/pageSize))`, `currentPage = min(page, totalPages)`; `sanitize` hanya `SAFE_FIELDS` 19 field urut persis + `maskName` (panjang UTF-16 <=16 apa adanya, run `[a-zA-Z0-9_-]{32,}` -> 8 unit UTF-16 + `***`, potong surrogate -> fallback) + `providerSpecificData` hanya bila truthy berisi `SAFE_PSD_FIELDS` 22 field urut persis (objek kosong tetap ada); `encryptionState`/`encryptionError` tidak pernah keluar; respons `{connections, providerOptions, pagination{page,pageSize,total,totalPages}, totals{eligibleConnections, providerFilteredConnections}}` urutan kunci JS. Fallback Node utuh untuk non-GET/HEAD, varian path kapital/trailing slash/subpath/persen-encode, header sensitif ganda/non-UTF8, BLOB, teks non-UTF8, JSON JS-valid/serde-invalid, angka di luar safe JS, REAL format beda JS, decrypt fallback, data BLOB/ambigu; traversal `%2e%2e`/`%5c` 404 tanpa proxy. Guard middleware: anon 401 `{"error":"Unauthorized"}` + `Vary: Origin`, CLI token/sesi MFA-aware, `requireLogin=false` lokal murni (termasuk anon saat MFA aktif, sama JS), mode publik 404. Bench 27 Des (5 run interleaved, N=1000/1500, warmup 50, HTTP hop penuh, respons byte-identik raw sha256 diverifikasi ulang tiap run, target Rust dipastikan bukan fallback Node, PID Node 2585710 port 20400 / Rust 2585726 port 20401, fixture 44 koneksi/41 eligible): client-default 5898 B `7146a159ec6f8b163614c484931d1970971570ea8e24f6d9193df62730659b42` c=1 1,58x / c=8 7,22x rps; client-provider 4953 B `a4b3100fc76ea1e9bbd43b7f59d96dac96b573d13c921ddd524e112e1b5b4a79` c=1 1,82x / c=8 7,11x; client-sort-all 12074 B `9d813aa00db21aa7f521dbf6156cd1062ec9a4bfe16803c821343600840ca091` c=1 1,42x / c=8 6,49x; client-inactive 3320 B `5beb17f364eed074654f57453759e141503902bddc4b96777bbe7c649527108f` c=1 1,67x / c=8 7,70x; p95 ratio 1,19–5,14x, CPU/req 1,75–2,90x, RSS median 29,4–30,4 MB vs 558,7–559,2 MB, finalStats Node RSS 629.280 KB / HWM 677.532 KB vs Rust RSS 31.960 KB / HWM 143.420 KB — eksplisit memindai 9 nilai secret fixture agar tidak muncul di respons Rust maupun referensi JS; data TEXT non-UTF8 fallback tanpa panic (`yur-db::list_provider_connections` memakai `ValueRef` + validasi UTF-8); tetap opt-in `YUR_API_RUST` |
| Batch #59 free-rankings read-only (27 Des 2026, belum commit) | 4635/4635 | 100% kasus terekam; spesifikasi lengkap `docs/rust-batch59-free-rankings.md`. `GET /api/yur/free-rankings` mencerminkan `src/app/api/yur/free-rankings/route.js` GET + `src/lib/yur/freeRankings.js` (`normalizeFreeRankingKey`, `normalizePoolKey`, `round`, `getFreeRankings`, `buildFreeRankings`) + `src/lib/yur/freeScore.js` (`WEIGHTS` s=0.35 l=0.2 a=0.2 q=0.15 c=0.1, `PRIOR` 0.5, `CONFIDENCE_K` 10, `MIN_SAMPLES` 20, label `"data belum cukup"`, `WILSON_Z` 1.96, `LATENCY_REF_MS` 500, `LATENCY_MAX_MS` 20000, 6 bucket latensi, `mapAuthenticityVerdict`, `estimateP95FromBuckets`, `aggregateDecayedRollupRows`, `scoreFreeModel`) + fallback JS `src/lib/yur/native.js` + `quotaSummary` `src/lib/yur/strategies.js` (`remainingFrac`/`exhausted`) + `getPoolReservedMap` `src/lib/yur/quotaPool.js` + `deactivatedProviderIds`/`listFreeNoAuthLlmProviders` `src/lib/yur/freeNoAuth.js` + `ALIAS_TO_ID`/`canonicalProviderId` + `isFreeProvider`. Query `range` (`HEALTH_RANGES` `1h|24h|7d|30d`, default `24h`, nilai pertama; kunci warisan `Object.prototype` fallback). Enam query read-only: `yurHealthRollup` (`bucketHour >= since`, `ORDER BY bucketHour ASC`), `freeCatalog`, `yurMaskingStatus` (`ORDER BY lastScanAt DESC`), `freeQuota` (`ORDER BY provider, modelId`), `yurQuotaReservations` aktif (`expiresAt > now`, `SUM(tokens)` per `poolKey`), `providerConnections` (hanya untuk deaktivasi provider no-auth). Universe: katalog active + model ber-rollup `source != 'chaos'` pada provider free kanonik + model statis provider free no-auth LLM (92 model; provider dengan >=1 koneksi dan semuanya nonaktif tersingkir). Peluruhan `0.5^(umur/12 jam)` (umur <=0 → bobot 1); `chaos` selalu dilewati; S = Wilson LB traffic, L = `clamp01(1 - ln(p95/500)/ln(20000/500))`, A = Wilson LB probe, Q = `asli 1`/`lolos-ringan 0.75`/`curiga 0.5`/`palsu` gerbang keluar/default 0.5; bobot komponen null dihapus lalu dinormalisasi; `confidence = n/(n+10)`; `score = 100*(confidence*raw + (1-confidence)*0.5)`; `ranked = !gated && raw != null && n >= 20`; item `excluded` `{...item, gateReason:"palsu"}`; urutan ranked `(score desc, key localeCompare)` lalu non-ranked `(n desc, score desc, key localeCompare)`. Respons `{checkedAt, range, summary{total, rankedCount, insufficientCount, excludedCount}, rankings, excluded}` urutan kunci JS. Fallback Node utuh untuk non-GET/HEAD, varian path kapital/trailing slash/subpath/persen-encode, header sensitif ganda/non-UTF8, BLOB, teks non-UTF8, integer di luar safe JS, REAL non-finite, angka non-numerik di kolom numerik yang dibaca, kunci non-ASCII/non-printable (sort ICU), kunci warisan, DB hilang/error; traversal `%2e%2e`/`%5c` 404 tanpa proxy; mode publik `YUR_PUBLIC_MODE=1` + `x-yur-public: 1` 404 `{"error":"Not found"}`. Guard middleware deny-by-default `/api/*`: anon 401 `{"error":"Unauthorized"}` + `Vary: Origin`, CLI token/sesi MFA-aware, `requireLogin=false` lokal murni, mode publik 404. Locale runtime non-en-US/C/POSIX/tidak diset (mis. `tr_TR`, `lt_LT`, `az_AZ`, `da_DK`, `th_TH`, `fr_FR`, variant `@euro`, non-UTF8) -> fallback Node utuh karena `localeCompare` ICU bergantung locale; enum `models` di `provider_catalog.json` hanya untuk provider free no-auth (430 entri, 128.003 byte). Golden API naik ke 4635/4635; respons dipindai eksplisit terhadap 2 nilai secret fixture (`sk-free-secret-59`, `quota-secret-59`). Bench 27 Des (5 run interleaved, N=1000 c=1 / N=1500 c=8, warmup 50, HTTP hop penuh, respons byte-identik sha256 diverifikasi ulang tiap run, target Rust dipastikan bukan fallback Node, PID Node 2671434 port 20500 / Rust 2671433 port 20501, fixture 49 freeCatalog/73 yurHealthRollup/43 yurMaskingStatus/11 freeQuota/17 yurQuotaReservations → universe 139 item: 36 ranked, 97 insufficient, 6 excluded): rankings-default 69177 B `bc01e03e5cac062ba07500819e38fafe2014b99712910c5d1b9f61082a1475de` c=1 0,81x / c=8 3,54x rps; rankings-1h 69176 B `5e3fdd5ba42b1ad5106c99a0eb06081fcf76a7d84f9e8a4830fcabaf8a5c193b` c=1 0,89x / c=8 3,68x; rankings-7d 69176 B `689c2448734d0007ede8ad8c5b4c99213c22b95dcd20fed81f3b2778bd89dbf9` c=1 0,87x / c=8 3,63x; rankings-30d 69177 B `355dfde7062e36d5a0815dd9d23f6095fab943ca02b9be3342fe1952c9138282` c=1 0,83x / c=8 3,68x; p95 ratio c=8 0,40–0,43x, p99 c=8 0,33–0,40x, RSS median 72,6–75,6 MB vs 584,6–585,2 MB (rasio median 7,73x–8,05x), finalStats Node RSS 599.276 KB / HWM 675.560 KB vs Rust RSS 77.224 KB / HWM 81.144 KB; tetap opt-in `YUR_API_RUST` |
| Batch #60 combos/health read-only (27 Des 2026, belum commit) | 4703/4703 | 100% kasus terekam; spesifikasi lengkap `docs/rust-batch60-combos-health.md`. `GET /api/combos/health` mencerminkan `src/app/api/combos/health/route.js` GET + `src/lib/yur/healthCollector.js` (`getHealthMatrix({range:"24h"})`, `aggregateRollupRows`, `classifyModelHealth`, `sinceBucketHourOf`) + `src/sse/services/model.js` (`getComboExpansion`) + `src/sse/services/comboSteps.js` (`normalizeStep`, `expandComboSteps`, `expandComboByName`, `canonicalProviderId`, `COMBO_MAX_DEPTH` 3, `COMBO_MAX_MEMBERS` 50, `COMBO_EXPAND_TIMEOUT_MS` 5000) + `src/lib/yur/quotaPool.js` (`resolveQuotaSharedMembers`) + `src/lib/yur/scanGuard.js` (`isQuarantinedValue`, `isMaskingBlockedRow`, `maskingRowFor`, `filterMaskedModelStrings`) + `open-sse/services/model.js` (`parseModel`, `MEDIA_ONLY_ALIASES`) + `combosRepo.js` (`rowToCombo`, `getCombos` urut `createdAt ASC`), `apiKeysRepo.js` (`rowToKey`), `freePoolRepo.js` (`rowToEntry`), `usageRepo.js` (`getUsageStats("today")`). Respons `{today:{requests,tokens,cost}, activeKeys, totalCombos, troubledCount, combos:[{name,status,members:[{model,status,requests,successes,successRate}],requests24h,successes24h,successRate,worstMember}]}` urutan kunci JS. Query read-only: `yurHealthRollup` (24h), `combos` (`ORDER BY createdAt ASC`), `apiKeys` (tanpa `keyHash`), `usageHistory` live hari ini, plus `freeCatalog`/`yurMaskingStatus` hanya bila ada combo LLM `quotaShared-*` tanpa slash. Ekspansi combo: combo-ref case-insensitive, cek siklus, batas kedalaman 3, 50 anggota, timeout 5000 ms, target virtual (`kind` truthy selain `llm`) dilewati, langkah `wildcard` → fallback Node; `quotaShared-*` memfilter katalog provider TEXT sama + `status='active'` + `routable` 1/true, lalu buang anggota dengan masking verdict `palsu` atau `quarantined` 1/"1"/true; alias `ag` → `antigravity`. Fallback Node utuh untuk non-GET/HEAD, varian path kapital/trailing slash/subpath/persen-encode, header sensitif ganda/non-UTF8, tabrakan kunci health `${provider}/${model}`, BLOB/teks non-UTF8/integer di luar safe JS/REAL non-finite, timestamp usage invalid, kunci warisan `Object.prototype`, duplikat kunci masking, dan `yurHealthRollup` hilang/error. `.catch` JS dipertahankan: `usageHistory` hilang/error → today nol, `combos`/`apiKeys` hilang/error → daftar kosong, `freeCatalog`/`yurMaskingStatus` hilang/error → tanpa katalog/masking. Guard middleware deny-by-default `/api/*`: anon 401 `{"error":"Unauthorized"}` + `Vary: Origin`, CLI token/sesi MFA-aware, `requireLogin=false` lokal murni, mode publik 404 `{"error":"Not found"}`. Golden API naik ke 4703/4703; respons dipindai eksplisit terhadap 4 nilai secret fixture (`sk-combo-secret-60`, `hash:aaa`, `hash:bbb`, `hash:ccc`). Bench 27 Des (5 run interleaved, N=1000 c=1 / N=1500 c=8, warmup 50, HTTP hop penuh, respons 15.490 B byte-identik sha256 `f286e0f4816c7e114a24a7cbff11e389ac55a5ce8d2c04593d08272fc0a1167f`, tanpa normalisasi, PID Node 2856706 port 20510 / Rust 2856708 port 20511, fixture 8 apiKeys / 25 combos / 53 freeCatalog / 8 yurMaskingStatus / 86 yurHealthRollup / 41 usageHistory): combos-health c=1 269,3 vs 615,8 rps (2,29x), c=8 298,6 vs 2303,8 rps (7,72x); p95 0,55x / 0,21x; p99 0,45x / 0,21x; CPU/req 0,34x / 0,34x; RSS median 34,1–38,0 MB vs 574,1–577,0 MB; finalStats Node ticks 5602 RSS 631.280 KB / HWM 638.816 KB vs Rust ticks 1765 RSS 41.948 KB / HWM 41.948 KB; tetap opt-in `YUR_API_RUST` |
| Batch #56 provider overrides + metrics disabled read-only (27 Des 2026, belum commit) | 4286/4286 | 100% kasus terekam; spesifikasi lengkap `docs/rust-batch56-provider-overrides-metrics.md`. `GET /api/providers/[id]/overrides` mencerminkan `src/app/api/providers/[id]/overrides/route.js` GET + `resolveProviderAlias` (`open-sse/services/model.js`, `MEDIA_ONLY_ALIASES`, `ALIAS_TO_PROVIDER_ID` urut registry; alias kalah tabrakan `mmf => mmf`, `tr => tokenrouter`, `qwen-cloud => qwen-cloud`, `muse-code => muse-code`; nama warisan `Object.prototype` ambigu fallback Node) terhadap settings `providerOverrides?.[canonical]?.headers || {}` dan transport header registry (`provider_catalog.json` kini memuat `aliases` + `transportHeaders`; 430 entri, 31 provider ber-header); respons `{headers,builtinHeaders}` urutan kunci JS; `PUT`/non-GET tetap Node. `GET /api/metrics` hanya jalur flag `prometheus` mati (env `NEXT_PUBLIC_YUR_FEATURE_PROMETHEUS` lalu `YUR_FEATURE_PROMETHEUS` menang atas `settings.featureFlags`, parse `1/true/on/yes` vs `0/false/off/no`, default OFF) → 503 `metrics disabled\n`, `content-type: text/plain; charset=utf-8`, `cache-control: no-store`, `vary: Origin`; flag menyala fallback Node (`renderMetrics()` live). Auth/mode publik mengikuti `dashboardGuard` (anon 401 `{"error":"Unauthorized"}` + `Vary: Origin`, CLI token, cookie sesi MFA-aware, `requireLogin=false` hanya lokal, mode publik `YUR_PUBLIC_MODE=1` + `x-yur-public: 1` → 404 `{"error":"Not found"}`). Fallback Node utuh untuk non-GET/HEAD, varian path/case/trailing slash/subpath, escape `%` rusak/non-UTF8 (`%2f`, `%FF`), header `cookie`/`x-9r-cli-token`/`x-yur-public`/`host`/`origin` ganda atau non-UTF8, settings JSON yang sah di JS tetapi ditolak serde (surrogate tunggal, nesting 130, overflow exponent), serta settings/override ambigu atau nilai unsafe `JSON.stringify` (JSON rusak di kedua sisi tetap default `{}`); traversal `%2e%2e`/`%5c` ditolak 404 tanpa proxy. Bench 27 Des (5 run interleaved, N=1000/1500, warmup 50, HTTP hop penuh, respons byte-identik sha256): overrides-openai 74 B `9b9079e2a3237ce0994c8ddbaa623b84ce6a44b5852399000ad1788c7a72a837` c=1 4,56x, c=8 15,26x; overrides-anthropic 193 B `7cbd1478ee9b0339e61c2c29270b0ca59d365df6336dd7d78aae969bc329e694` c=1 4,16x, c=8 11,26x; overrides-alias-cc 795 B `00b3d7c5a0d217c1174c176ce50cb85dcdcc2a2525894d3ec16f11479e65fec8` c=1 4,46x, c=8 12,99x; overrides-unknown 34 B `d6792f84e644fe1bb76acb25752b4cae74caf685fffa9d244d6458791fb7aeaf` c=1 4,56x, c=8 14,57x; metrics-disabled 17 B `181fc9b6f7291c7f070d0093d33c573d3f45f892b6de538e3d7f06d9f5ff6bbc` c=1 4,28x, c=8 10,31x; p95 ratio 3,21–11,74x, CPU/req ratio 5,70–8,80x, RSS median 18,4 MB vs 626,1–639,4 MB, finalStats Node RSS 654.100 KB / HWM 686.932 KB vs Rust RSS 18.868 KB / HWM 18.868 KB — tetap opt-in `YUR_API_RUST` |
| Batch #53 model-sync + webhook config + rate-limit + security read-only (26 Des 2026, belum commit) | 3745/3745 | 100% kasus terekam; spesifikasi lengkap `docs/rust-batch53-security-ops-spec.md`. `GET /api/providers/model-sync?providerId=` mencerminkan `src/app/api/providers/model-sync/route.js:15-24` + `getProviderModelSyncSettings` (`providerModelSync[providerId] || {}`, 400 `providerId is required` bila kosong, kunci warisan `Object.prototype`/nilai non-objek fallback). `GET /api/yur/webhooks/test` mencerminkan `src/app/api/yur/webhooks/test/route.js:89-100` + `getWebhookConfig`/`WEBHOOK_EVENTS`/`WEBHOOK_EVENT_LABELS`: gate `authorizeTrafficInspector` (401 `Unauthorized`, 403 MFA saat token plain + MFA aktif), respons 6 kunci urut `enabled, url, secretConfigured, events, allEvents, eventLabels` tanpa secret. `GET /api/yur/security/rate-limit` mencerminkan `getRateLimitDefaults` (kv `yur/rateLimit:defaults`, `Math.floor` clamp hanya >0, default rpm 120/tpm 200000/enabled true, cache 60 dtk JS di-reset di referensi) + `getApiKeys` 5 field tanpa `key`/`keyHash` + `listRateLimitHits(20)`; `GET /api/yur/security` mencerminkan `getConnectionEncryptionStatus` (state plaintext/encrypted/none/error, `plaintextIds`, decrypt envelope valid/rusak), `defaultPasswordInUse`, `masterSecretExists`, `rateLimit` (`recentHits(10)`), `tailscale` (3 langkah manual) urutan kunci persis. Divergensi sengaja: bila envelope ada tapi file master secret hilang dan env kosong, JS membuat file acak baru sedangkan Rust read-only melaporkan `error` + `{exists:false,fromEnv:false}` tanpa menulis. Fallback Node utuh untuk non-GET/HEAD, varian path/subpath/persen-encode, header ganda, BLOB, unsafe integer, REAL non-finite/format serde beda JS, kunci non-ASCII, mode publik `x-yur-public: 1` → 404. Bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik sha256): model-sync 175 B sha256 `66db30fd32ea347c9fa42c3e8790ef403c90adc28356080f543f64222dbc267d` c=1 3,97x rps, c=8 12,58x; webhook-test 751 B sha256 `f071a4097d773c5a39fbb4c7ecaf07f607f6e6732837b67cc2882869b3764404` c=1 4,23x, c=8 12,44x; rate-limit 5.813 B sha256 `c81cff07c703c66c59ef72205d223ab2e73546a7a929d6c278cd8a51d104eb00` c=1 1,76x, c=8 6,81x; security 2.953 B sha256 `c5bd1b76b0f1b627eec8c21c18582deb510a87b7acbba4d662a95891cf8eb2ab` c=1 2,17x, c=8 9,29x; p95 median 0,09–0,81x, CPU/req 0,15–0,48x, RSS median ~20,9–21,5 MB vs ~649,8–660,1 MB, finalStats puncak ~137,4 MB vs ~679,0 MB — tetap opt-in `YUR_API_RUST` |
| Batch #52 mitm alias + MFA status + free-pool quota read-only (26 Des 2026, belum commit) | 3525/3525 | 100% kasus terekam; `GET /api/cli-tools/antigravity-mitm/alias` mencerminkan `src/app/api/cli-tools/antigravity-mitm/alias/route.js` + `aliasRepo`/`kvStore`: `getMitmAlias(searchParams.get("tool") || undefined)` -> `{aliases}`; `?tool=` kosong/tanpa tool -> `getAll` (`SELECT key, value FROM kv WHERE scope = 'mitmAlias'` tanpa ORDER BY, `parseJson(value)` default `null` untuk JSON rusak, urutan kunci integer-like via `js_ordered_mut`; kunci warisan `Object.prototype` seperti `__proto__`/`constructor` -> fallback Node); tool truthy -> `mitmKv.get(tool)` -> `v || {}`; NUL di-strip untuk query (`strip_nul`); guard LOCAL_ONLY dashboardGuard (anon/non-lokal tanpa CLI token 403 `Local only: CLI token required`, sesi lokal/CLI token lolos, mode publik `x-yur-public: 1` 404 sebelum guard); PUT tetap Node. `GET /api/auth/mfa/status` mencerminkan `src/app/api/auth/mfa/status/route.js` + `mfaState.getMfaState`: kv `dashboardMfa/state` `parseJson(..., null)` -> `{enabled: !!state?.enabled, backupCodesRemaining: Array.isArray(state?.backupCodeHashes) ? length : 0, enabledAt: state?.enabledAt || null}`, `Cache-Control: no-store`, `secretEnc` tidak pernah keluar, state non-objek/rusak -> default. `GET /api/free-pool/quota` mencerminkan `src/app/api/free-pool/quota/route.js` + `getFreePoolQuotaView`: `SELECT * FROM freeCatalog` + `list_free_quota_rows` (`SELECT * FROM freeQuota ORDER BY provider ASC, modelId ASC`) + `list_active_provider_connections` (`isActive = 1`, sort stabil `(priority || 999)`), urutan kunci entry persis `provider, modelId, displayName, status, source, routable, connected, connectionId, limits{rpm,rpd,tpm,tpd}, learned{...}, used{...}, exhausted, exhaustedReason, resetAtMs, contextWindow, capabilities, power, fetchedAt, verifiedAt, observedModelId, observedAt, consecutiveFailures, lastError, lastSeenAt`, `routable` `=== 1 || true`, `connected` `!!connectionId`, `capabilities` `parseJson(row.capabilities, ["chat"])`, `consecutiveFailures` `|| 0`, `rollWindows` (reset rpm/tpm+used saat window menit `rpmWindowStart`/`tpmWindowStart` lewat 60 dtk, rpd/tpd+used saat hari UTC `rpdWindowStart`/`tpdWindowStart` lewat), `effectiveLimit` (learned > catalog > null), `isExhausted` (cooldown `exhaustedUntil` lalu rpm/rpd/tpm/tpd dengan `resetAtMs`), respons `{rows, total: rows.length}`, error -> 500 `{error:"Failed to load free-pool quota"}`; nilai tak tercerminkan (BLOB, unsafe integer, REAL non-finite, REAL/format float serde beda JS seperti `1e-6`, JSON non-serde) fallback Node utuh; non-GET/HEAD/varian path/header ganda fallback Node. Bench 26 Des (5 run interleaved, N=2000/3000, HTTP hop penuh, respons byte-identik): mitm-alias-all 4.101 B sha256 `2a7a69500a3b3b7b638a314662ae6c7f2c31475abfd4706bcaef769bde7c8157` c=1 3,24x rps, c=8 10,02x; mitm-alias-tool 389 B sha256 `40b8ce664e172c298a83aba3d9dc25397178449e4ab053c95b88fa2f63ecafb5` c=1 4,76x, c=8 14,25x; mfa-status 80 B sha256 `9fb7b1a0e4d3176095758c948448c7d318318643fefe97198bcdd11067dd716a` c=1 4,07x, c=8 13,87x; quota 44.181 B sha256 `6973ee857c950a6f799e905ff75cb6f5985d4578b5d446fb18ee8c0d819ac773` c=1 0,90x (lebih lambat, intra-process Node menang tipis), c=8 3,00x; p95 median 0,08–1,53x, CPU/req 0,13–0,97x, RSS median ~40,7–46,0 MB vs ~713,3–713,9 MB, finalStats puncak ~48,7 MB vs ~716,1 MB — tetap opt-in `YUR_API_RUST` |

## Status gate keseluruhan (26 Des 2026)
- Paritas kasus terekam: 4703/4703 = 100% (batch60 combos/health, batch59 free-rankings, batch58 providers/client, batch57 savings + combo GET, batch56 provider overrides + metrics disabled, batch55 traffic inspector, batch54 usage export + SAML metadata + web-login + fx-rate; batch25 pxpipe/headroom belum punya kasus golden, gate-nya tetap belum lolos).
- Batch #29 (22 Des 2026): dua route-method GET read-only baru di
  sidecar Rust, flag `YUR_API_RUST` saja, nol mutasi/notify:
  - `GET /api/yur/health` — `yurHealthRollup` lewat
    `YurDb::health_rollup_rows` (SQL sama dengan `listHealthRollup`,
    cap 1.000.000 baris). `range` dari `HEALTH_RANGES`
    (`1h|24h|7d|30d`, default `24h`, query `URLSearchParams.get`
    first-match + `+`->spasi), `provider`+`model` -> stats model,
    selain itu matrix provider+model. Baris `source === "chaos"`
    dilewati sebelum kolom lain dibaca (persis JS). Agregasi
    requests/successes/failures/latencySum/latencyCount/6 bucket
    latensi/lastError pertama/lastStatus terakhir/first+last
    bucketHour, successRate=successes/requests, avg=Math.round,
    p95 bucket max [500,1000,2000,5000,15000,15000] target
    ceil(0.95*latencyCount), klasifikasi idle/error/degraded
    (<95%)/healthy, skor provider
    `1 - errorModels/total*0.5 - degradedModels/total*0.2`
    clamp 0..1, sort skor terkecil lalu requests terbesar, urutan
    kunci JSON persis JS, `checkedAt` ISO UTC ms diambil setelah query.
    `range` kunci warisan (`toString`, `__proto__`) -> fallback
    Node; nilai baris tidak numerik/overflow/di luar safe integer,
    tabel hilang, header `x-yur-public` ganda -> fallback Node.
  - `GET /api/cli-tools/claude-settings` — deteksi
    `which claude` lewat `/bin/sh`, fallback `fs.access`
    `~/.claude/settings.json`; tidak terpasang ->
    `{installed:false, settings:null, message:"Claude CLI is not
    installed"}`. Terpasang: baca `settings.json` dan
    `~/.claude.json` cap 1 MiB UTF-8, strip trailing comma regex
    JS `/,(\s*[}\]])/g` lalu JSON.parse (regex JS dipakai apa
    adanya termasuk di dalam string; parse/read error ->
    `null`), `hasYurRouter = !!settings?.env?.ANTHROPIC_BASE_URL`,
    `exaMcpEnabled = !!claudeJson?.mcpServers?.exa`, `settingsPath`
    absolut; urutan kunci `installed, settings, hasYurRouter,
    exaMcpEnabled, settingsPath`. HOME relatif/lebih dari 1 MiB,
    UTF-8 rusak, direktori, angka overflow (`1e999`) -> fallback
    Node.
  - Guard: keduanya guard `/api/*` biasa (anon 401
    `{"error":"Unauthorized"}` + `Vary: Origin`, CLI token/sesi/
    requireLogin=false lokal lolos), mode publik
    `x-yur-public: 1` -> 404 `{"error":"Not found"}` sebelum
    handler. Hanya GET; POST/DELETE/PUT/HEAD, kapital, trailing
    slash, subpath, persen-encode -> fallback Node (mutasi
    claude-settings tetap Node).
  - Bukti run (22 Des 2026):
    `cargo build --release --manifest-path
    rust/yur-sidecar/Cargo.toml` -> EXIT 0;
    `node rust/yur-sidecar/scripts/golden-api.mjs
    rust/yur-sidecar/target/release/yur-sidecar` -> EXIT 0
    `golden-api: 1614/1614 pass` (total dikunci 1614);
    `cargo test --release --manifest-path
    rust/yur-sidecar/Cargo.toml` -> 137 passed;
    `cargo test --release --manifest-path
    rust/yur-db/Cargo.toml` -> 42 + 5 passed.
- Batch #30 (22 Des 2026): dua route-method GET read-only baru di
  sidecar Rust, flag `YUR_API_RUST` saja, nol mutasi/notify:
  - `GET /api/yur/notifications` — `yurNotifications` lewat
    `YurDb::list_notifications(100)` (SQL `SELECT * FROM
    yurNotifications ORDER BY id DESC LIMIT ?` dengan ikatan 100)
    dan `YurDb::count_active_notifications()` (SQL `SELECT COUNT(*)
    AS c FROM yurNotifications WHERE status = 'active'`). Respons
    JSON urutan kunci persis `{ notifications, unreadCount }`.
    `SELECT *` dipertahankan supaya urutan kolom sama dengan driver
    JS; BLOB, integer di luar safe JS (`|x| > 2^53-1`), REAL
    non-finite, tabel hilang, atau error DB -> fallback Node utuh.
    POST (dismiss/dismiss-all/create) tetap Node.
  - `GET /api/yur/rtk/filters` — katalog 55 filter RTK
    ter-embed dari codegen `scripts/gen-rtk-filters-catalog.mjs`
    (sumber langsung `rtkFilterCatalog()` + `RTK_FILTER_IDS` +
    `RTK_CATEGORIES` + `RTK_CATEGORY_ALIASES` di JS hidup, urutan
    priority desc lalu `id.localeCompare`). Query `filters` dan
    `categories` dibaca first-match (`+` -> spasi, persen-decode),
    `parseList` (absen = undefined, `""` = `[]`, lainnya split koma
    + trim JS + buang kosong), validasi `filters` dulu lalu
    `categories`. Normalisasi trim + lowercase, alias `cloud`/
    `infra` -> `docker`, `shell`/`generic` -> `system`, dedupe
    urutan pertama; id/kategori tak dikenal -> 400 pesan persis
    `Filter RTK tidak dikenal: "<raw>" (lihat GET
    /api/yur/rtk/filters)` / `Kategori RTK tidak dikenal: "<raw>"
    (lihat GET /api/yur/rtk/filters)` (kunci warisan seperti
    `toString` juga 400). Absen = semua lolos, `""` = tidak ada yang
    lolos, filters+categories = AND. Respons selalu 55 filter
    katalog dengan urutan kunci item `{ id, label, category,
    description, priority, enabled }`, `total: 55`, `categories`
    unik terurut ASCII `["build","docker","git","package",
    "system","test"]`. Katalog gagal parse/validasi -> fallback Node.
  - Guard: keduanya guard `/api/*` biasa (anon 401
    `{"error":"Unauthorized"}` + `Vary: Origin`, CLI token/sesi/
    requireLogin=false lokal lolos), mode publik
    `x-yur-public: 1` -> 404 `{"error":"Not found"}` sebelum
    handler. Hanya GET; POST/PUT/DELETE/HEAD, kapital, trailing
    slash, subpath, persen-encode, header `x-yur-public` ganda ->
    fallback Node.
  - Bukti run (22 Des 2026):
    `cargo fmt --manifest-path rust/yur-sidecar/Cargo.toml --
    --check` -> EXIT 0;
    `cargo clippy --release --manifest-path
    rust/yur-sidecar/Cargo.toml --all-targets -- -D warnings` ->
    EXIT 0;
    `cargo build --release --manifest-path
    rust/yur-sidecar/Cargo.toml` -> EXIT 0;
    `node rust/yur-sidecar/scripts/golden-api.mjs
    rust/yur-sidecar/target/release/yur-sidecar` -> EXIT 0
    `golden-api: 1664/1664 pass` (total dikunci 1664);
    `cargo test --release --manifest-path
    rust/yur-sidecar/Cargo.toml` -> 148 passed;
    `cargo test --release --manifest-path
    rust/yur-db/Cargo.toml` -> 43 + 5 passed.
- Batch #31 (22 Des 2026): dua route-method GET read-only baru di
  sidecar Rust, flag `YUR_API_RUST` saja, nol mutasi/notify:
  - `GET /api/yur/routing/config` — `getRoutingConfig` membaca kv
    scope `yur` key `routing:config` lewat `YurDb::kv_get_scalar`
    (membedakan baris hilang, NULL, TEXT, INTEGER/REAL, BLOB), lalu
    `mergeRoutingConfig` dangkal di atas `DEFAULT_CONFIG` 53 kunci
    yang di-codegen dari JS hidup lewat
    `rust/yur-sidecar/scripts/gen-routing-config-default.mjs` ->
    `src/routing_config_default.json` (assert 53 kunci, lightMax 40,
    heavyMin 70, default eval). JSON rusak/null/bool/angka/string ->
    default utuh; objek -> kunci default tertimpa di posisi lama,
    kunci baru di ekor; array -> spread indeks `"0"`, `"1"`, …
    (lalu urutan kunci integer-like disusun ulang persis
    JSON.stringify via `js_ordered`); BLOB -> fallback Node. Angka
    hasil parse wajib bisa di-stringify persis JS (format serde sama
    dengan `usage::js_number` ECMAScript, integer <= 2^53-1, finite,
    bukan -0): `1.0`, `0.000001`, `1e20`, `-0`, overflow/surrogate/
    terlalu dalam -> fallback Node utuh. Respons `{ config }`.
  - `GET /api/yur/evals` — `listEvalResults`: SQL `SELECT * FROM
    yurScanResults WHERE kind = 'eval'` + filter opsional
    `provider = ?` / `model = ?` (query kosong = tidak difilter,
    first-match, `+` -> spasi, persen-decode) + `ORDER BY id DESC
    LIMIT ?` lewat `YurDb::list_eval_result_rows` dengan
    `rows_as_json_checked` (BLOB, integer di luar safe JS, REAL
    non-finite -> fallback). Tiap baris dipetakan `{ ...r, tests:
    parseJson(r.tests, null) }` mempertahankan posisi kunci `tests`
    (JSON_TEXT valid di-parse + urutan kunci JS, JSON rusak/NULL ->
    null, non-string SQLite apa adanya). Limit persis `Math.max(1,
    Math.min(200, Number(searchParams.get("limit")) || 50))`:
    absen/""/0 -> 50, negatif/`-Infinity` -> 1, >200/`Infinity` ->
    200, `5.0`/`0x2`/spasi -> integer; bentuk tak pasti (`abc`,
    `NaN`, fraksi `2.7` yang di JS membuat SQLite error 500) ->
    fallback Node. `config` dari `getEvalConfig`: `{ evalEnabled:
    cfg?.evalEnabled === true, evalBudgetTokens: Number(...) || 2000,
    evalMaxQuestions: Number(...) || 6 }` memakai routing config
    yang sama; nilai string numerik/bool/null/Infinity dikonversi
    persis subset pasti, array/objek atau angka tak terformat ->
    fallback Node. Respons `{ results, config }` urutan kunci persis.
  - Guard: keduanya guard `/api/*` biasa (anon 401
    `{"error":"Unauthorized"}` + `Vary: Origin`, CLI token/sesi/
    requireLogin=false lokal lolos), mode publik
    `x-yur-public: 1` -> 404 `{"error":"Not found"}` sebelum
    handler. Hanya GET; POST/PUT/DELETE/HEAD, kapital, trailing
    slash, subpath, persen-encode, header `x-yur-public` ganda ->
    fallback Node. Tabel `kv`/`yurScanResults` hilang -> fallback
    Node utuh. PUT routing/config dan method tulis lain tetap Node.
  - Bukti run (22 Des 2026):
    `cargo fmt --manifest-path rust/yur-sidecar/Cargo.toml --
    --check` -> EXIT 0;
    `cargo clippy --release --manifest-path
    rust/yur-sidecar/Cargo.toml --all-targets -- -D warnings` ->
    EXIT 0;
    `cargo build --release --manifest-path
    rust/yur-sidecar/Cargo.toml` -> EXIT 0;
    `node rust/yur-sidecar/scripts/golden-api.mjs
    rust/yur-sidecar/target/release/yur-sidecar` -> EXIT 0
    `golden-api: 1744/1744 pass` (total dikunci 1744);
    `cargo test --release --manifest-path
    rust/yur-sidecar/Cargo.toml` -> 161 passed;
    `cargo test --release --manifest-path
    rust/yur-db/Cargo.toml` -> 44 + 5 passed.
- Batch #32 (23 Des 2026): dua route-method GET read-only baru di
  sidecar Rust, flag `YUR_API_RUST` saja, nol mutasi/notify. Ini
  route dashboard (paritas), BUKAN hot path `/v1`:
  - `GET /api/yur/routing/decisions` — mirror `route.js` GET +
    `yurRepo.js` `listRoutingDecisions`/`getRoutingDecision`/
    `countRoutingDecisions`: `?id=` truthy -> `{ decision }` atau 404
    `{"error":"keputusan tidak ditemukan"}`; tanpa id -> `mode` dan
    `limit = Math.max(1, Math.min(500, Number(param) || 100))`,
    respons `{ decisions, total, liveCount, shadowCount }`. Tiap baris
    `parseJson` untuk `reasons`/`steps`/`candidates`/`escalations`
    (default `[]`) dan `judge` (default `null`) di posisi kunci lama,
    lalu seluruh baris divalidasi `json_js_stringify_safe` (termasuk
    kolom non-JSON seperti `latencyMs`/`costMicroUsd`). Bentuk tak pasti
    (BLOB, integer di luar safe JS, REAL non-JSON tak seformat JS,
    JSON overflow/surrogate/terlalu dalam, `limit=abc`/`NaN`/fraksi)
    -> fallback Node utuh.
  - `GET /api/yur/chat` — mirror `route.js` GET + `listChatSessions`/
    `getChatSession`: tanpa `sessionId` -> `listChatSessions(50)` dengan
    `messageCount` di ekor, respons `{ sessions }`; `sessionId` truthy ->
    `{ session }` berisi `messages` `ORDER BY id ASC` atau 404
    `{"error":"Sesi tidak ditemukan"}`. Nilai baris tak tercerminkan ->
    fallback Node utuh.
  - Guard: guard `/api/*` biasa (anon 401 `{"error":"Unauthorized"}` +
    `Vary: Origin`, CLI token/sesi/requireLogin=false lokal lolos), mode
    publik `x-yur-public: 1` -> 404 `{"error":"Not found"}` sebelum
    handler. Hanya GET; POST/PUT/DELETE/HEAD, kapital, trailing slash,
    subpath, persen-encode, header `x-yur-public` ganda -> fallback
    Node. Tabel `yurRoutingLog`/`yurChatSessions`/`yurChatMessages`
    hilang -> fallback Node.
  - Bench A/B (23 Des 2026, fixture SQLite 2000 keputusan routing + 100
    sesi + 500 pesan, 3 run, warmup 30 req, fixture & payload identik,
    HTTP hop penuh untuk Rust; baseline Node = Next production server di
    `custom-server.js`, respons byte-identik sha256 untuk ketiga endpoint).
    Median 3 run (script `/tmp/opencode/bench32-run.mjs`, tidak dikomit):
    | Skenario | Node rps / p50 / p95 / p99 / RSS puncak | Rust rps / p50 / p95 / p99 / RSS puncak | Delta |
    |---|---|---|---|
    | routing-list (100 baris, 46.622 B) c=1 | 485,6 / 1,94 / 2,65 / 4,45 ms / 499 MB | 370,9 / 2,60 / 3,64 / 5,11 ms / 26 MB | 0,76x (Rust lebih lambat) |
    | routing-list c=8 | 527,7 / 12,86 / 26,01 / 31,63 ms / 557 MB | 1018,0 / 7,62 / 13,17 / 15,94 ms / 27 MB | **1,93x rps**, p95 0,51x, RSS ~1/20 |
    | chat-list (11.464 B) c=1 | 777,8 / 1,06 / 2,04 / 3,00 ms / 558 MB | 1062,4 / 0,92 / 1,20 / 1,43 ms / 27 MB | 1,37x |
    | chat-list c=8 | 1015,0 / 6,70 / 13,42 / 16,20 ms / 573 MB | 1842,5 / 4,21 / 7,05 / 9,01 ms / 27 MB | **1,82x rps**, p95 0,53x, RSS ~1/21 |
    | routing-detail c=1 | 1042,3 / 0,92 / 1,09 / 1,63 ms / 573 MB | 1284,9 / 0,72 / 1,25 / 1,46 ms / 27 MB | 1,23x |
  - Bench ulang (25 Des 2026, script dikomit
    `rust/yur-sidecar/scripts/bench-batch32.mjs`, fixture
    `rust/yur-sidecar/scripts/bench-batch32-fixture.mjs`, hasil mentah
    `rust/yur-sidecar/scripts/bench-batch32-results-20261225.json`):
    fixture sama (2000 keputusan routing + 100 sesi + 500 pesan,
    `requireLogin=false`), 5 round interleaved (urutan Node/Rust berganti
    tiap round), warmup 50 req/skenario, N=1000 (c=1) dan N=2000 (c=8)
    per round per target, HTTP hop penuh untuk Rust (klien -> sidecar
    `YUR_API_RUST=1` -> SQLite) dan Node = Next production server di
    `custom-server.js` pada DB yang sama; respons byte-identik sha256
    (`routing-list` 46.622 B `00ab1c84…`, `chat-list` 11.464 B
    `3896c60d…`, `routing-detail` 477 B `cc8cfd48…`). Mesin 4 vCPU,
    16 GB; RSS = puncak `VmHWM` proses. Median 5 run:
    | Skenario | Node rps / p50 / p95 / p99 / CPU per req / RSS puncak | Rust rps / p50 / p95 / p99 / CPU per req / RSS puncak | Delta (Rust vs Node) |
    |---|---|---|---|
    | routing-list (100 baris, 46.622 B) c=1 | 399,1 / 2,09 / 4,05 / 6,11 ms / 2,310 ms / 658,0 MB | 329,7 / 2,72 / 4,89 / 6,25 ms / 2,770 ms / 31,5 MB | 0,83x rps (Rust lebih lambat), p95 1,21x, RSS ~1/20,9 |
    | routing-list c=8 | 529,1 / 13,13 / 27,54 / 34,81 ms / 2,150 ms / 658,4 MB | 890,7 / 8,62 / 14,97 / 18,86 ms / 3,070 ms / 31,5 MB | **1,68x rps**, p95 0,54x, p99 0,54x, RSS ~1/20,9 |
    | chat-list (11.464 B) c=1 | 884,3 / 1,04 / 1,54 / 2,43 ms / 1,110 ms / 658,0 MB | 974,2 / 0,99 / 1,44 / 1,91 ms / 0,920 ms / 31,5 MB | 1,10x rps, p95 0,94x, p99 0,78x, CPU 0,83x |
    | chat-list c=8 | 938,8 / 7,68 / 14,88 / 17,77 ms / 1,125 ms / 658,1 MB | 1567,2 / 4,98 / 8,21 / 10,79 ms / 1,655 ms / 31,5 MB | **1,67x rps**, p95 0,55x, p99 0,61x, RSS ~1/20,9 |
    | routing-detail c=1 | 1104,5 / 0,83 / 1,29 / 1,98 ms / 0,900 ms / 658,0 MB | 1280,6 / 0,72 / 1,05 / 1,44 ms / 0,680 ms / 31,5 MB | 1,16x rps, p95 0,82x, p99 0,73x |
    CPU per req = CPU proses server (`utime+stime` `/proc/<pid>/stat`) /
    jumlah request. Rust memakai CPU/req lebih tinggi di c=8 (tokio paralel,
    4 vCPU) tetapi throughput lebih tinggi; Node terbatas ~1 core
    JavaScript. Sebelum run ini benchmark sempat dijalankan saat 2 sisa
    proses `jest-worker` dari build gagal masih membakar ~1,2 core; proses
    itu dimatikan dan run di atas diulang dari server bersih (tidak
    dipakai).
    Keputusan wire: tetap **opt-in / default-off** (`YUR_API_RUST`) —
    menang ~1,7x pada beban konkuren (c=8) dengan memori ~1/21, tetapi
    kalah di routing-list c=1 (0,83x), jadi bukan kandidat default-on.
  - Optimasi Batch #32 (25 Des 2026): setelah profiling baseline
    (strace 200 request routing-list: 23.475 syscall, di antaranya 600
    `openat`, 6.400 `fcntl`, 5.000 `pread64`, 3.200 `fstat`, 1.600
    `pwrite64`, 1.600 `newfstatat`, 200 `ftruncate`, 200 `mmap`/`munmap`
    karena koneksi SQLite dibuka+ditutup tiap request), perubahan:
    - `rust/yur-sidecar/src/main.rs`: `cached_readonly_db` dengan cache
      thread-local (`READONLY_DB_CACHE`, maks 4) berkunci
      `(PathBuf, dev, ino)` di Unix saja (non-Unix, termasuk Windows,
      tetap membuka koneksi read-only per request karena API identitas
      file stabilnya belum tersedia di Rust stable), dipakai
      `api_batch2`; tiap query tetap transaksi baca baru di WAL sehingga
      melihat commit terbaru Node dan file DB yang diganti/di-restore
      (inode baru) tidak memakai koneksi lama.
    - `rust/yur-db/src/lib.rs`: `prepare_cached` di `rows_as_json` dan
      `rows_as_json_checked`; `routing_decision_counts()` menggabungkan
      tiga `count_routing_decisions` menjadi satu query agregat
      (`COUNT(*)`, `SUM(CASE ...)` `live`/`shadow` dengan `COALESCE 0`,
      hasil sama persis); test unit ditambah untuk hitungan gabungan dan
      tabel kosong.
    - `rust/yur-sidecar/src/api.rs`: `js_ordered_mut` in-place (tanpa
      clone kunci/nilai bila objek tidak punya kunci array-index),
      `js_ordered` mendelegasikan ke sana; test kesetaraan output
      ditambah.
    - `rust/yur-sidecar/src/routing_decisions.rs`: `parse_col` memakai
      nilai milik sendiri + `js_ordered_mut`; `map_decision` hanya
      memvalidasi kolom non-JSON karena kolom JSON sudah divalidasi
      `parse_col` (tidak ada validasi/clone ganda).
    - `rust/yur-sidecar/src/chat.rs`: `sessions_response` dan
      `session_response` memakai `js_ordered_mut`.
    - Verifikasi: `cargo test --offline` `rust/yur-db` -> 5 passed
      (doc-test 0); `cargo test --offline` `rust/yur-sidecar` -> 170
      passed; `cargo build --release --offline` -> EXIT 0;
      `node rust/yur-sidecar/scripts/golden-api.mjs
      rust/yur-sidecar/target/release/yur-sidecar` -> EXIT 0
      `golden-api: 1846/1846 pass`; `cargo fmt --check` -> EXIT 0;
      `cargo clippy --offline --all-targets ... -- -D warnings` untuk
      `rust/yur-db` dan `rust/yur-sidecar` -> EXIT 0. Respons tetap
      byte-identik: `routing-list` 46.622 B `00ab1c84…`, `chat-list`
      11.464 B `3896c60d…`, `routing-detail?id=3000` 477 B `cc8cfd48…`.
    - Bench ulang 25 Des 2026 (fixture & script sama, salinan DB fixture
      disiapkan ulang, 5 round interleaved, warmup 50, N=1000 c=1 /
      N=2000 c=8 per round per target, Node `custom-server.js` port
      20238 PID 860998 vs sidecar `YUR_API_RUST=1` port 20239 PID
      861045, hasil mentah
      `rust/yur-sidecar/scripts/bench-batch32-results-20261225-optimized.json`):
      median 5 run:
      | Skenario | Node rps / p50 / p95 / p99 / CPU per req / RSS puncak | Rust rps / p50 / p95 / p99 / CPU per req / RSS puncak | Delta Rust vs Node | Rust baru vs baseline 25 Des |
      |---|---|---|---|---|
      | routing-list (100 baris, 46.622 B) c=1 | 530,1 / 1,80 / 2,12 / 4,96 ms / 1,990 ms / 668,5 MB | 656,9 / 1,39 / 2,03 / 3,12 ms / 1,330 ms / 52,5 MB | **1,24x rps**, p95 0,96x, p99 0,63x, CPU 0,67x, RSS 12,7x lebih rendah | **1,99x rps**, p95 0,41x, CPU 0,48x |
      | routing-list c=8 | 569,9 / 12,01 / 23,89 / 28,49 ms / 1,905 ms / 668,5 MB | 1438,9 / 4,88 / 10,69 / 13,34 ms / 1,610 ms / 54,3 MB | **2,52x rps**, p95 0,45x, p99 0,47x, CPU 0,85x, RSS 12,3x lebih rendah | **1,62x rps**, p95 0,71x, CPU 0,52x |
      | chat-list (11.464 B) c=1 | 1036,4 / 0,91 / 1,04 / 1,30 ms / 0,970 ms / 668,5 MB | 1946,3 / 0,48 / 0,70 / 0,88 ms / 0,380 ms / 54,3 MB | **1,88x rps**, p95 0,67x, p99 0,67x, CPU 0,39x, RSS 12,3x lebih rendah | **2,00x rps**, p95 0,48x, CPU 0,41x |
      | chat-list c=8 | 1127,0 / 5,82 / 11,69 / 17,59 ms / 1,025 ms / 669,3 MB | 5886,2 / 1,27 / 2,47 / 4,18 ms / 0,340 ms / 54,3 MB | **5,22x rps**, p95 0,21x, p99 0,24x, CPU 0,33x, RSS 12,3x lebih rendah | **3,76x rps**, p95 0,30x, CPU 0,21x |
      | routing-detail c=1 | 1153,6 / 0,81 / 0,96 / 1,16 ms / 0,870 ms / 669,3 MB | 4418,9 / 0,22 / 0,28 / 0,36 ms / 0,150 ms / 54,3 MB | **3,83x rps**, p95 0,29x, p99 0,31x, CPU 0,17x, RSS 12,3x lebih rendah | **3,45x rps**, p95 0,26x, CPU 0,22x |
      `finalStats`: Node RSS 692.340 KB / HWM 692.340 KB; Rust RSS
      52.420 KB / HWM 56.432 KB. Angka Node sedikit berbeda dari baseline
      karena beban VM; delta memakai run interleaved yang sama. RSS Rust
      naik dari 31,5 MB karena koneksi SQLite read-only dipertahankan per
      thread, tetapi tetap ~1/12 Node. Keputusan wire di commit ini tetap
      **opt-in / default-off** (`YUR_API_RUST`); default-on menunggu
      keputusan eksplisit user.
  - Bukti run (23 Des 2026):
    `cargo fmt --manifest-path rust/yur-db/Cargo.toml -- --check` dan
    `rust/yur-sidecar/Cargo.toml -- --check` -> EXIT 0;
    `cargo clippy --offline --locked --all-targets --manifest-path
    rust/yur-db/Cargo.toml -- -D warnings` dan `rust/yur-sidecar/
    Cargo.toml -- -D warnings` -> EXIT 0;
    `cargo test --offline --locked --manifest-path
    rust/yur-db/Cargo.toml` -> 45 + 5 passed;
    `cargo test --offline --locked --manifest-path
    rust/yur-sidecar/Cargo.toml` -> 168 passed;
    `cargo build --offline --locked --manifest-path
    rust/yur-sidecar/Cargo.toml` -> EXIT 0;
    `node rust/yur-db/scripts/golden-diff.mjs` -> EXIT 0
    `golden-diff: 6 keys + 8 tokens, semua keputusan Rust == JS`;
    `node rust/yur-sidecar/scripts/golden-api.mjs
    rust/yur-sidecar/target/debug/yur-sidecar` -> EXIT 0
    `golden-api: 1843/1843 pass` (total dikunci 1843).
  - Reviewer independen: sesi `ses_d5dcf9846ffd0MzDJTHat9SJ6v` (verdict
    REVISI); temuan wajib sudah diperbaiki: validasi row utuh di
    `map_decision`, panic `percent_decode` pada byte non-ASCII sesudah
    `%` (pakai byte-based hex decode + test), kasus golden REAL non-JSON
    `latencyMs=1e20` daftar+detail, komentar test Batch #32, ledger ini.
- Batch #33 (25 Des 2026): satu route GET read-only baru di sidecar
  Rust, flag `YUR_API_RUST` saja, nol mutasi/notify:
  - `GET /api/yur/route-explain?id=` — mirror
    `src/app/api/yur/route-explain/route.js` + `src/lib/yur/routeExplain.js`
    (`getRouteExplanation`/`explainFromRoutingLog`) +
    `getHealthStats` 24h (`healthCollector.js`). `id` kosong atau
    `Number(id)` NaN -> 400 `{"error":"Parameter id (decisionId) wajib"}`;
    baris `yurRoutingLog` tidak ada -> 404
    `{"error":"Keputusan routing tidak ditemukan"}`; selain itu 200 objek
    penjelasan dengan urutan kunci persis JS: `version` (1), `complete`,
    `decisionId`, `createdAt`, `mode`, `strategy` (eksplisit atau turunan
    shadow/combo/smart-ladder/unknown), `tier`, `score`, `promptChars`,
    `chosenModel`, `actualModel`, `reasons` (`{text}` dari `String(text)`
    JS), `steps` (stored + eskalasi `{type:"escalation",from,to,reason,at}`
    + `{type:"chosen",model,outcome,latencyMs}`), `alternatives`
    (`candidates` dengan `model` truthy dan `model !== chosenModel`,
    `{model,tier,whyNot}`), `outcome`, `latencyMs`, `costMicroUsd`,
    `judge` (`{model,tier,cached}` atau null), `health` (`{status,
    successRate,p95LatencyMs,requests}` 24h model terpilih
    `actualModel || chosenModel` bila `provider/model`, provider & model
    tidak kosong; baris `source === "chaos"` diabaikan; selain itu null),
    `note` (3 varian sesuai `complete` dan `mode === "shadow"`).
    Nilai tak tercerminkan (id Infinity/raksasa, BLOB, angka format
    serde beda, tabel hilang) -> fallback Node utuh. Guard `/api/*`
    biasa (anon 401 + `Vary: Origin`, CLI token/sesi/requireLogin=false
    lolos), mode publik `x-yur-public: 1` -> 404 sebelum handler;
    non-GET/HEAD/varian path/header publik ganda -> fallback Node.
  - `rust/yur-sidecar/src/route_explain.rs` (baru): `route_response`,
    `health_lookup`, `explain_from_routing_log`, unit test; memakai
    `routing_decisions::lookup_outcome`/`map_decision`,
    `health::route_explain_health` (baru di `health.rs`), `crate::strip_nul`
    sebelum bind SQLite (perbandingan/strategy tetap nilai asli),
    `crate::query_param` dan `pxpipe::js_number`.
  - `rust/yur-sidecar/src/main.rs`: route `/api/yur/route-explain`,
    allowlist `API_BATCH_PATHS` / `is_api_batch_path` /
    `API_BATCH2_PATHS`, cek header publik ganda, handler `api_batch2`.
  - `rust/yur-sidecar/scripts/golden-api.mjs`: Batch API #33 menguji
    tabel `yurRoutingLog` + `yurHealthRollup` terhadap referensi JS
    hidup; total dikunci naik 1846 -> 1894 (+47 check, semuanya LOLOS).
  - Verifikasi: `cargo fmt --manifest-path rust/yur-sidecar/Cargo.toml --
    --check` -> EXIT 0; `cargo clippy --offline --all-targets --
    -D warnings` untuk `rust/yur-db` dan `rust/yur-sidecar` -> EXIT 0;
    `cargo test --offline` `rust/yur-db` -> EXIT 0; `cargo test
    --offline` `rust/yur-sidecar` -> 173 passed, 0 failed; `cargo build
    --release --offline` -> EXIT 0; `node
    rust/yur-sidecar/scripts/golden-api.mjs
    rust/yur-sidecar/target/release/yur-sidecar` -> EXIT 0
    `golden-api: 1894/1894 pass`.
  - Parity SHA-256 Node vs Rust (DB fixture bench, port 20243/20244):
    `/api/yur/route-explain?id=1500` 838 B
    `7f360a1c991845ee…`; `id=2000` `631f7daff9ff6d41…`;
    `id=99999` 404 45 B `35685eac60b62e3d…`; `id=1`
    `670e612a33ba20d2…`; `id=abc` 400 `3f86d3951e7dea86…` — semua
    identik.
  - Bench A/B (25 Des 2026, script
    `rust/yur-sidecar/scripts/bench-batch33.mjs`, fixture
    `rust/yur-sidecar/scripts/bench-batch33-fixture.mjs`, hasil mentah
    `rust/yur-sidecar/scripts/bench-batch33-results-20261225.json`):
    fixture 2000 baris `yurRoutingLog` + 364 baris `yurHealthRollup`
    (7 provider x 13 model x 4 bucket, termasuk bucket chaos), 5 round
    interleaved, warmup 50 req/skenario, N=1000 (c=1) / N=2000 (c=8)
    per round per target, Node = Next production server di
    `custom-server.js` port 20243 PID 895086, Rust = sidecar
    `YUR_API_RUST=1` port 20244 PID 895089 pada DB yang sama, HTTP hop
    penuh, respons byte-identik sha256. Median 5 run (RSS = `VmHWM`
    proses):
    | Skenario | Node rps / p50 / p95 / p99 / CPU per req / RSS puncak | Rust rps / p50 / p95 / p99 / CPU per req / RSS puncak | Delta (Rust vs Node) |
    |---|---|---|---|
    | route-explain (838 B) c=1 | 911,1 / 0,97 / 1,24 / 1,93 ms / 1,250 ms / 607,5 MB | 3290,8 / 0,30 / 0,43 / 0,51 ms / 0,230 ms / 14,6 MB | **3,61x rps**, p95 0,35x, p99 0,26x, CPU 0,18x, RSS ~1/41,6 |
    | route-explain c=8 | 1090,9 / 6,11 / 12,27 / 18,35 ms / 1,230 ms / 610,5 MB | 11288,5 / 0,63 / 1,32 / 1,92 ms / 0,190 ms / 14,8 MB | **10,35x rps**, p95 0,11x, p99 0,10x, CPU 0,15x, RSS ~1/41,3 |
    | route-explain 404 (45 B) c=1 | 1248,2 / 0,75 / 0,91 / 1,63 ms / 0,900 ms / 611,0 MB | 5075,0 / 0,20 / 0,24 / 0,29 ms / 0,130 ms / 14,8 MB | **4,07x rps**, p95 0,26x, p99 0,18x, CPU 0,14x, RSS ~1/41,3 |
    `finalStats`: Node RSS 672.256 KB / HWM 672.768 KB; Rust RSS
    15.572 KB / HWM 15.572 KB. Keputusan wire tetap **opt-in /
    default-off** (`YUR_API_RUST`); default-on menunggu keputusan
    eksplisit user.
- Batch #34 (25 Des 2026): satu route GET read-only baru di sidecar
  Rust, flag `YUR_API_RUST` saja, nol mutasi/notify:
  - `GET /api/yur/routing/autotune` — mirror
    `src/app/api/yur/routing/autotune/route.js` GET
    (`Promise.all([getAutoTuneAnalysis(), getAutoTuneHistory()])` ->
    `{ ...analysis, history }`) + `src/lib/yur/autoTune.js`. POST
    (`apply:true`) tetap Node. SQL baris identik JS:
    `SELECT * FROM yurRoutingLog WHERE mode = ? AND createdAt >= ? ORDER BY id
    DESC LIMIT ?` dengan `["live", now-30*24*60*60*1000 ISO, 5000]`;
    `YurDb::autotune_rows_since` memindai seluruh kolom (BLOB,
    integer `|x| > 2^53-1`, REAL apa pun, teks non-UTF8 -> `None` =
    fallback Node utuh) tetapi hanya mengalokasikan `tier`,
    `escalations`, `outcome`. `getRoutingConfig` memakai
    `routing_config::merged_config` (baris `kv` scope `yur` key
    `routing:config`); `getAutoTuneHistory` membaca `autotune:history`
    dengan `parseJson(value, [])`; error DB pada ketiganya diikuti
    `.catch` JS (config default, rows `[]`, history `[]`). Perhitungan
    persis JS: `minSamples`/`step`/`lightMax`/`heavyMin` di-Number,
    `perTierMin = 20`, hanya tier `light`/`medium`/`heavy`, eskalasi
    dari panjang array `escalations`, gagal untuk outcome
    `all_failed`/`no_candidate`, rate dibulatkan
    `Math.round(x/n*1000)/1000`, ambang 0,05/0,1/0,3, batas 20/90/±15,
    dua kondisi light lalu dua kondisi medium, sort stabil
    `severity` desc, note 3 varian. Urutan kunci respons:
    `samples`, `perTier{light,medium,heavy{n,escalated,failed,escalationRate,failureRate}}`,
    `proposals[{field,from,to,reason,severity}]`, `note`, `days`,
    `mode`, `current{lightMax,heavyMin}` (nilai config mentah),
    `history`. Guard `/api/*` biasa (anon 401 + `Vary: Origin`, CLI
    token/sesi/requireLogin=false lolos), mode publik `x-yur-public: 1`
    -> 404 sebelum handler; non-GET/HEAD/varian path/header publik
    ganda -> fallback Node.
  - `rust/yur-sidecar/src/auto_tune.rs` (baru): `analyze_decisions`,
    `route_response`, `RouteOutcome`, format angka JS, unit test.
  - `rust/yur-db/src/lib.rs`: `AutoTuneRow`, `SqlScalar`,
    `YurDb::autotune_rows_since` + tes DB (filter mode/since/limit,
    BLOB, integer besar, REAL, tabel hilang).
  - `rust/yur-sidecar/src/main.rs`: route `/api/yur/routing/autotune`,
    allowlist `API_BATCH_PATHS` / `is_api_batch_path` /
    `API_BATCH2_PATHS`, cek header publik ganda, handler `api_batch2`.
  - `rust/yur-sidecar/scripts/golden-api.mjs`: Batch API #34 menguji
    `yurRoutingLog` + `kv` terhadap referensi JS hidup; total dikunci
    naik 1894 -> 1932 (+38 check, semuanya LOLOS).
  - Verifikasi: `cargo fmt --manifest-path
    rust/yur-sidecar/Cargo.toml -- --check` -> EXIT 0; `cargo clippy
    --offline --all-targets -- -D warnings` untuk `rust/yur-db` dan
    `rust/yur-sidecar` -> EXIT 0; `cargo test --offline` `rust/yur-db`
    -> 45 + 5 passed; `cargo test --offline` `rust/yur-sidecar` ->
    183 passed, 0 failed; `cargo build --release --offline` -> EXIT 0;
    `node rust/yur-sidecar/scripts/golden-api.mjs
    rust/yur-sidecar/target/release/yur-sidecar` -> EXIT 0
    `golden-api: 1932/1932 pass`.
  - Parity SHA-256 Node vs Rust (DB fixture bench, port 20245/20246,
    5000 baris `yurRoutingLog` live 30 hari + 5 riwayat): respons 1553
    B `61f748556d285723d3598d25db175e6175419c659c61f8301d38160c58310c45`
    — identik byte-per-byte.
  - Bench A/B (25 Des 2026, script
    `rust/yur-sidecar/scripts/bench-batch34.mjs`, fixture
    `rust/yur-sidecar/scripts/bench-batch34-fixture.mjs`, hasil mentah
    `rust/yur-sidecar/scripts/bench-batch34-results-20261225.json`):
    fixture 5000 baris `yurRoutingLog` (2000 light / 2000 medium /
    1000 heavy, JSON `reasons`/`steps`/`candidates`/`escalations`/
    `judge` realistis) + `routing:config` + 5 entri
    `autotune:history`; 5 round interleaved, warmup 50 req/skenario,
    N=500 (c=1) / N=1000 (c=8) per round per target, Node = Next
    production server di `custom-server.js` port 20245 PID 911939,
    Rust = sidecar `YUR_API_RUST=1` port 20246 PID 911942 pada DB yang
    sama, HTTP hop penuh, respons byte-identik sha256. Median 5 run
    (RSS = `VmHWM` proses):
    | Skenario | Node rps / p50 / p95 / p99 / CPU per req / RSS puncak | Rust rps / p50 / p95 / p99 / CPU per req / RSS puncak | Delta (Rust vs Node) |
    |---|---|---|---|
    | autotune (1553 B) c=1 | 25,7 / 37,93 / 44,39 / 49,72 ms / 40,620 ms / 558,7 MB | 109,1 / 8,23 / 13,83 / 22,04 ms / 8,680 ms / 81,1 MB | **4,24x rps**, p95 0,31x, p99 0,44x, CPU 0,21x, RSS ~1/6,9 |
    | autotune c=8 | 25,8 / 270,84 / 540,99 / 587,59 ms / 40,680 ms / 558,8 MB | 243,8 / 32,69 / 45,44 / 51,63 ms / 15,210 ms / 81,1 MB | **9,46x rps**, p95 0,08x, p99 0,09x, CPU 0,37x, RSS ~1/6,9 |
    `finalStats`: Node RSS 573.048 KB / HWM 573.048 KB; Rust RSS
    75.792 KB / HWM 83.156 KB. Keputusan wire tetap **opt-in /
    default-off** (`YUR_API_RUST`); default-on menunggu keputusan
    eksplisit user.
- Batch #35 (25 Des 2026): satu route GET read-only baru di sidecar
  Rust, flag `YUR_API_RUST` saja, nol mutasi/notify:
  - `GET /api/yur/routing/autopromote` — mirror
    `src/app/api/yur/routing/autopromote/route.js` GET
    (`{ enabled, minWins, minRequests, minSuccessRate, cooldownMs,
    ttlMs, promotions }`) + `src/lib/yur/autoPromote.js`
    (`pruneExpiredAutoOverrides`, `isExpired`) +
    `src/lib/yur/routingConfig.js` (`getRoutingConfig`). POST tetap
    Node.
  - Konfigurasi dibaca dari `kv` scope `yur` key `routing:config`
    lewat `routing_config::merged_config` di atas default
    `routing_config_default.json`; error baca / config rusak /
    non-objek / array / SQL integer mengikuti `getRoutingConfig` +
    `mergeRoutingConfig` JS (default utuh). Nilai `??` persis JS:
    `autoPromoteTtlMs ?? 86400000`, `autoPromoteMinWins ?? 3`,
    `autoPromoteMinRequests ?? 5`,
    `autoPromoteMinSuccessRate ?? 0.9`,
    `autoPromoteCooldownMs ?? 3600000`, `enabled =
    !!autoPromoteEnabled`. Prune memakai `Date.parse(promotedAt || "")`
    subset ISO pasti (`usage::parse_iso_ms`) dan perbandingan ketat
    `now - at > ttlMs`; entri falsy/non-objek atau tanpa `promotedAt`
    valid dibuang, urutan kunci (termasuk integer-like) ikut
    `JSON.stringify` JS. `powerOverridesAuto` primitif menghasilkan
    `{}` persis `Object.entries` JS. Nilai tak tercerminkan (config
    BLOB, angka tak aman/tak seformat JS, `promotedAt` non-ISO atau
    non-string truthy, TTL non-numerik/array, `powerOverridesAuto`
    array) -> fallback Node utuh.
  - `rust/yur-sidecar/src/auto_promote.rs` (baru): `promote_response`,
    `route_response`, `RouteOutcome`, prune/expiry + unit test. Cache
    hasil `merged_config` per teks mentah `routing:config` (SELECT
    tetap dijalankan tiap request; cache dipakai hanya bila teks mentah
    sama persis dan hasil valid). `routing_config.rs` memakai
    `js_ordered_mut` in-place dan `default_config` ter-cache.
  - `rust/yur-sidecar/src/main.rs`: route
    `/api/yur/routing/autopromote`, allowlist `API_BATCH_PATHS` /
    `API_BATCH2_PATHS` / `is_api_batch_path` / `is_proxy_path`, cek
    header publik ganda, handler `api_batch2`.
  - `rust/yur-sidecar/scripts/golden-api.mjs`: Batch API #35 menguji
    config default/penuh/nullish/TTL string/TTL 0/primitif/config
    rusak/non-objek/SQL integer + 7 kasus fallback + guard/auth +
    varian path/metode; total dikunci naik 1932 -> 1972 (+40 check,
    semuanya LOLOS).
  - Verifikasi: `cargo fmt -- --check` -> EXIT 0; `cargo clippy
    --offline --all-targets -- -D warnings` -> EXIT 0; `cargo test
    --offline` -> 190 passed, 0 failed; `cargo build --offline
    --release` -> EXIT 0; `node
    rust/yur-sidecar/scripts/golden-api.mjs
    rust/yur-sidecar/target/release/yur-sidecar` -> EXIT 0
    `golden-api: 1972/1972 pass`.
  - Parity SHA-256 Node vs Rust (DB fixture bench, port 20255/20256,
    300 entri `powerOverridesAuto`: 180 fresh + 120 expired/acak):
    respons 37082 B
    `1c4c7a9f6a04047c01ffc5c2a34c94f655d2d2d03f53356fcf70fa61c9ec9744`
    — identik byte-per-byte.
  - Bench A/B (25 Des 2026, script
    `rust/yur-sidecar/scripts/bench-batch35.mjs`, fixture
    `rust/yur-sidecar/scripts/bench-batch35-fixture.mjs`, hasil mentah
    `rust/yur-sidecar/scripts/bench-batch35-results-20261225.json`):
    fixture `routing:config` dengan `autoPromoteEnabled=true`,
    parameter hysteresis realistis, 300 entri `powerOverridesAuto`
    (180 fresh dalam TTL 24 jam, 120 kedaluwarsa/rusak), `settings.
    requireLogin=false`; 5 round interleaved, warmup 100
    req/skenario, N=3000 (c=1) / N=3000 (c=8) per round per target,
    Node = Next production server di `custom-server.js` port 20255
    PID 921896, Rust = sidecar `YUR_API_RUST=1` port 20256 PID
    921898 pada DB yang sama, HTTP hop penuh, respons byte-identik
    sha256. Median 5 run (RSS = `VmHWM` proses):
    | Skenario | Node rps / p50 / p95 / p99 / CPU per req / RSS puncak | Rust rps / p50 / p95 / p99 / CPU per req / RSS puncak | Delta (Rust vs Node) |
    |---|---|---|---|
    | autopromote (37082 B) c=1 | 754,6 / 1,26 / 1,50 / 3,61 ms / 1,357 ms / 636,1 MB | 1345,4 / 0,72 / 1,06 / 1,23 ms / 0,610 ms / 24,4 MB | **1,78x rps**, p95 0,71x, p99 0,34x, CPU 0,45x, RSS ~1/26,1 |
    | autopromote c=8 | 819,5 / 8,11 / 16,38 / 19,78 ms / 1,383 ms / 636,1 MB | 5254,9 / 1,36 / 2,80 / 3,77 ms / 0,437 ms / 24,4 MB | **6,41x rps**, p95 0,17x, p99 0,19x, CPU 0,32x, RSS ~1/26,1 |
    `finalStats`: Node RSS 648.748 KB / HWM 651.356 KB; Rust RSS
    25.104 KB / HWM 25.836 KB. Keputusan wire tetap **opt-in /
    default-off** (`YUR_API_RUST`); default-on menunggu keputusan
    eksplisit user.
- Batch #36 (25 Des 2026): dua route GET read-only baru di sidecar
  Rust, flag `YUR_API_RUST` saja, nol mutasi/notify:
  - `GET /api/cli-tools/kilo-settings` — mirror
    `src/app/api/cli-tools/kilo-settings/route.js` GET
    (`checkInstalled`, `readJson`, `hasYurRouterConfig`). Deteksi
    terpasang: `which kilo` (`/bin/sh -c`) sukses ATAU `fs.access`
    `~/.local/share/kilo/auth.json`. Tidak terpasang ->
    `{ installed:false, settings:null, message:"Kilo Code CLI is
    not installed" }`. Terpasang: baca `auth.json` cap 1 MiB UTF-8,
    strip trailing comma regex JS `/,(\s*[}\]])/g` lalu JSON.parse
    (parse/read error -> `null`); respons urutan kunci `installed`,
    `settings: { auth: Object.keys(auth) }` (urutan indeks array
    kanonis JS dulu, lalu sisip; array/string memakai indeks UTF-16;
    null/boolean/number kosong), `hasYurRouter`, `authPath`.
    `hasYurRouter`: entry `auth["openai-compatible"] ||
    auth["yurrouter"]`; `baseUrl = entry.baseUrl || entry.baseURL ||
    ""`; contains `localhost` / `127.0.0.1` / `yurrouter`.
  - `GET /api/cli-tools/cline-settings` — mirror
    `src/app/api/cli-tools/cline-settings/route.js` GET. Deteksi
    terpasang: `which cline` sukses ATAU `fs.access`
    `~/.cline/data/globalState.json`. Tidak terpasang ->
    `{ installed:false, settings:null, message:"Cline CLI is not
    installed" }`. Terpasang: baca `globalState.json` JSONC; respons
    urutan kunci `installed`, `settings` berisi
    `actModeApiProvider`, `planModeApiProvider`, `openAiBaseUrl`,
    `openAiModelId` (properti tidak ada/`undefined` tidak keluar,
    `null` ikut keluar), `hasYurRouter`, `globalStatePath`.
    `hasYurRouter`: `(actModeApiProvider === "openai" ||
    planModeApiProvider === "openai") &&
    (openAiBaseUrl || "").includes(localhost|127.0.0.1|yurrouter)`;
    non-openai short-circuit (baseUrl non-string tidak dievaluasi).
  - Kasus tak tercerminkan -> fallback Node utuh: file >1 MiB,
    non-UTF8, direktori, angka overflow (`1e999`) / tak aman /
    format serde beda dari `JSON.stringify` JS (`1.0`, `1e20`,
    `0.000001`), surrogate tunggal, kedalaman >100, HOME relatif, atau
    `baseUrl` truthy non-string saat dievaluasi (number/object/bool
    membuat JS melempar TypeError; array sebenarnya punya `.includes`
    tapi tetap fallback konservatif). Mutasi POST/DELETE tetap Node.
  - `rust/yur-sidecar/src/cli_settings.rs` (baru):
    `kilo_settings_response`, `cline_settings_response`,
    `kilo_route_response`, `cline_route_response`, `object_keys`,
    `kilo_has_yur`, `cline_has_yur` + unit test.
    `claude_settings::read_jsonc` dijadikan `pub(crate)` dan dipakai
    ulang (strip JSONC, cap 1 MiB, UTF-8, `parse_js_json`,
    `numbers_js_safe`).
  - `rust/yur-sidecar/src/main.rs`: route
    `/api/cli-tools/kilo-settings` +
    `/api/cli-tools/cline-settings`, allowlist `API_BATCH_PATHS` /
    `API_BATCH2_PATHS` / `is_api_batch_path` / `is_proxy_path`, cek
    header publik ganda, handler `api_batch2`. Test lama yang memakai
    `/api/cli-tools/cline-settings` sebagai contoh route tak
    terdaftar diganti `/api/cli-tools/devin-settings`; setelah
    devin-settings terdaftar di Batch #41, contoh itu diganti lagi
    menjadi `/api/cli-tools/unregistered-settings`.
  - `rust/yur-sidecar/scripts/golden-api.mjs`: Batch API #36 menambah
    78 check (source assert, JSONC + urutan kunci, query/CLI
    token/anon 401/requireLogin=false + origin asing, varian
    `hasYurRouter`, entry truthy non-object, angka aman + urutan kunci
    objek bersarang, JSON rusak, file hilang, non-objek, null vs
    undefined, fallback >1 MiB/non-UTF8/direktori/1e999/`1.0`/`1e20`/
    integer tak aman/surrogate/kedalaman >100/baseUrl array, tanpa
    `which` via fs.access, HOME relatif, POST/DELETE/PUT/kapital/
    trailing slash/subpath/persen-encode/HEAD/header publik ganda,
    mode publik 404); total dikunci naik 1972 -> 2050, semuanya
    LOLOS.
  - Verifikasi: `cargo fmt -- --check` -> EXIT 0; `cargo clippy
    --offline --all-targets -- -D warnings` -> EXIT 0; `cargo test
    --offline` -> 196 passed, 0 failed; `cargo build --offline
    --release` -> EXIT 0; `node
    rust/yur-sidecar/scripts/golden-api.mjs
    rust/yur-sidecar/target/release/yur-sidecar` -> EXIT 0
    `golden-api: 2050/2050 pass`.
  - Parity SHA-256 Node vs Rust (HOME fixture bench, port 20265/20266,
    64 kunci auth.json + 124 kunci globalState):
    - kilo-settings 1000 B
      `68ab62effa7395464fb8b020410b38d45a350d99f42113e0a2897f4659f3f455`
    - cline-settings 256 B
      `0966f7b66ff545cc33b04293741de6128bed90a22733f66397fe103dfd1463bc`
    — keduanya identik byte-per-byte.
  - Bench A/B (25 Des 2026, script
    `rust/yur-sidecar/scripts/bench-batch36.mjs`, fixture
    `rust/yur-sidecar/scripts/bench-batch36-fixture.mjs`, hasil mentah
    `rust/yur-sidecar/scripts/bench-batch36-results-20261225.json`):
    fixture `settings.requireLogin=false`, `auth.json` 64 kunci (JSONC
    trailing comma, kunci indeks `"2"`/`"10"`, `openai-compatible`
    baseUrl localhost, 60 provider + `yurrouter`), `globalState.json`
    124 kunci (4 field respons + 120 field ekstra), fake binary
    `kilo`/`cline` di PATH; 5 round interleaved, warmup 100
    req/skenario, N=2000 (c=1) / N=3000 (c=8) per round per target,
    Node = Next production server `custom-server.js` port 20265 PID
    928972, Rust = sidecar `YUR_API_RUST=1` port 20266 PID 929133
    dengan DATA_DIR/HOME/PATH sama, HTTP hop penuh, respons
    byte-identik sha256. Median 5 run (RSS = `VmHWM` proses):
    | Skenario | Node rps / p50 / p95 / p99 / CPU per req / RSS puncak | Rust rps / p50 / p95 / p99 / CPU per req / RSS puncak | Delta (Rust vs Node) |
    |---|---|---|---|
    | kilo-settings (1000 B) c=1 | 112,2 / 8,64 / 12,61 / 14,37 ms / 4,905 ms / 565,1 MB | 581,6 / 1,63 / 2,32 / 2,64 ms / 0,420 ms / 15,6 MB | **5,18x rps**, p95 0,18x, p99 0,18x, CPU 0,09x, RSS ~1/36,2 |
    | kilo-settings c=8 | 129,0 / 59,69 / 92,28 / 109,87 ms / 4,863 ms / 565,1 MB | 2201,3 / 3,48 / 5,59 / 6,79 ms / 0,383 ms / 15,6 MB | **17,06x rps**, p95 0,06x, p99 0,06x, CPU 0,08x, RSS ~1/36,2 |
    | cline-settings (256 B) c=1 | 112,4 / 8,51 / 13,41 / 15,28 ms / 5,075 ms / 565,1 MB | 556,2 / 1,68 / 2,58 / 2,92 ms / 0,435 ms / 15,6 MB | **4,95x rps**, p95 0,19x, p99 0,19x, CPU 0,09x, RSS ~1/36,2 |
    | cline-settings c=8 | 121,9 / 62,91 / 94,79 / 112,90 ms / 5,097 ms / 565,1 MB | 2169,9 / 3,54 / 5,61 / 7,09 ms / 0,377 ms / 15,6 MB | **17,80x rps**, p95 0,06x, p99 0,06x, CPU 0,07x, RSS ~1/36,2 |
    `finalStats`: Node RSS 611.536 KB / HWM 611.536 KB; Rust RSS
    16.112 KB / HWM 16.332 KB. Reviewer independen (subagent
    read-only): tidak ada temuan blocking; dua temuan medium/low
    diperbaiki sebelum commit (format angka serde vs JS lewat
    `json_js_stringify_safe`, urutan kunci objek bersarang lewat
    `js_ordered`, plus golden batas fallback tambahan). Catatan
    metodologi benches: CPU dihitung dari `/proc/<pid>/stat` proses
    utama (tidak termasuk CPU child `which`), dan parity SHA-256
    dihitung sebelum pengukuran (saat pengukuran dicek ukuran body).
    Keputusan wire tetap **opt-in / default-off** (`YUR_API_RUST`);
    default-on menunggu keputusan eksplisit user.
- Batch fondasi RTK (18 Des 2026): total golden-api dikunci persis di
  script-nya (1843 sesudah batch #32, 1894 sesudah batch #33, 1932 sesudah batch #34, 1972 sesudah batch #35, 2037 sesudah batch #36); filter regex RTK sengaja TIDAK
  diport ke Rust batch ini
  (risiko paritas/ReDoS regex belum bergolden per filter)
  — fondasi cap JS + golden dedup/normalize native existing dulu.
  Belum ada modul 9router-rs teradopsi (tabel registry adopsi di
  docs/rust-9router-rs-adoption.md masih kosong — itu tabel
  pencatatan, bukan modul kode).
- Fallback rate: BELUM nol — ±192 route-method asli belum tersentuh
  (dari 244 file route.js), executor/translator penuh belum,
  switch penulis DB belum, tunnel state proses Node belum.
- Aktivasi produksi: TIDAK. Semua flag default mati/opt-in;
  pale-tide/hermes-orkut menjalankan Node/JS.
- Syarat aktivasi per unit: golden batch itu 100% + reviewer +
  CI hijau. Syarat lift: fallback 0 + semua gate lolos + tes
  HP/Termux + pale-tide + hermes-orkut.

## Batch system-inject (21 Des 2026)
- Unit: `injectSystemPrompt` (open-sse/rtk/systemInject.js) ->
  plan Rust 0/1 op (rust/yur-native/src/system_inject.rs) dari
  proyeksi field napi (tanpa body utuh; content hanya
  system/developer), JS apply ke referensi asli. Flag
  YUR_NATIVE_SYSTEM_INJECT=1 persis, default mati/JS asli.
  Fallback JS asli sekali bila proyeksi/addon/envelope tidak layak
  (getter/proxy/non-polos/lone-surrogate/cap 1MiB/10000 item);
  apply throw fail-open tanpa fallback ganda.
  CLAUDE_SYSTEM_PROMPT dipasok JS di proyeksi.
- Golden: 375 kasus direkam JS hidup
  (rust/yur-native/scripts/gen-system-inject-golden.mjs ->
  fixtures/system-inject-golden.json; dispatch/chat/responses/
  claude/gemini/kiro/unicode/tool-urutan), replay Rust 375/375 +
  vitest differential flag on/off identik JSON+identitas
  (tests/unit/native-system-inject.test.js, masuk allowlist CI).
- Bench (scripts/bench-system-inject.mjs, warmup sekuensial):
  L1 plan murni dan L2 penuh (proyeksi+envelope+apply) KALAH gate
  1.5x lawan JS di semua ukuran (kecil L2 0.18x, sedang 0.16x,
  besar 0.05x, claude-array 0.01x; angka VM 21 Des 2026).
  Kesimpulan jujur: TIDAK di-wire default; flag tetap opt-in,
  default injector JS asli. Envelope JSON memang lebih mahal
  daripada mutasi JS langsung untuk unit sekecil ini.
- REVISE reviewer (21 Des 2026): proyeksi sadar-dispatch (P2) —
  nilai tak terpakai tidak menyeberang: input string tag saja
  tanpa nilai, Kiro content hanya target pertama (item sesudah
  target + currentMessage tidak dibaca), system/gemini/messages/
  input content hanya cabang terpilih (Gemini hanya holder+key
  terpilih, snake dari kepemilikan hasOwnProperty), sniff
  tag/keberadaan/enum (role/type/format/position). Getter/huge/
  lone-surrogate di cabang tak terpakai tidak lagi memicu
  fallback. P3: hole array berproto (nilai warisan
  Array.prototype[i]) -> fallback JS asli; bench nol ukuran
  gate -> kesimpulan non-gate, tidak klaim lulus. Golden 375
  diregen dari JS hidup (expected tidak berubah, total byte
  proyeksi 240523 -> 202783), replay Rust + differential
  flag on/off + fuzz 20000 kasus mismatch 0. Bench ulang tetap
  KALAH gate 1.5x di 4/4 ukuran gate (L2 kecil 0.17x, sedang
  0.06x, besar 0.11x, claude-array 0.05x; VM 21 Des 2026):
  flag tetap opt-in, default injector JS asli.

## Batch chat-script (21 Des 2026)
- Unit: `injectChatScript` (open-sse/rtk/systemInject.js) ->
  plan Rust 0/1 op (rust/yur-native/src/chat_script.rs) dari
  proyeksi sadar-dispatch per label format, JS apply satu operasi
  ke referensi asli (identitas utuh, return boolean identik).
  Flag terpisah YUR_NATIVE_CHAT_SCRIPT=1 persis, default
  mati/JS asli, addon malas. JS asli utuh di bawah wrapper;
  semantik asal persis (dispatch label saja, cap 20/8000/64000
  tolak, alternasi user..assistant, gerbang tool-result,
  idempotensi exact/Kiro SEP, history Kiro non-array
  dipertahankan).
- Privasi: isi turns tidak menyeberang (role enum + panjang
  content saja; seq dibangun JS dari turns asli saat apply),
  isi body tidak menyeberang (role/type enum, boolean
  tool-result/previous_response_id/conversation/modelId-presence,
  boolean alreadyInjected/idempotent dari perbandingan eksak JS
  sesudah descriptor-walk data polos). Cabang tak terpilih +
  ekor sesudah idx+seq tidak dibaca; scan modelId Kiro cermin
  titik berhenti JS. Fallback JS asli sekali bila proyeksi/
  addon/envelope/plan tidak layak (getter/proxy/non-polos/
  warisan proto/hole berproto/cap 1MiB/10000 item hanya yang
  dipindai; function/String-object HANYA di posisi yang
  ditraversal — turn/content turns/item — sedangkan role
  String-object/function pada item body hanya enum "other"
  sehingga native none identik JS, bukan fallback); apply
  throw return false fail-open tanpa fallback ganda (Kiro
  history absent dibuat [] lalu unshift throw -> []
  tertinggal, sama JS).
- Golden: 454 kasus direkam JS hidup
  (rust/yur-native/scripts/gen-chat-script-golden.mjs ->
  fixtures/chat-script-golden.json; dispatch semua format+asing,
  tool-gate, cap turns, idempotensi exact/SEP, unicode),
  replay Rust 454/454 + vitest differential flag on/off identik
  JSON+identitas+return (tests/unit/native-chat-script.test.js,
  masuk allowlist CI). Fuzz differential 20000 kasus mismatch 0,
  native semua (scripts/fuzz-chat-script.mjs). Mutation gerbang
  tool-result Rust tertangkap golden, revert bersih.
- Bench (scripts/bench-chat-script.mjs, warmup sekuensial):
  L2 penuh KALAH gate 1.5x di 3/3 ukuran gate (kecil 0.38x,
  sedang 0.25x, kiro-history 0.72x; besar non-gate 0.22x;
  angka VM 21 Des 2026). Kesimpulan jujur: TIDAK di-wire
  default; flag tetap opt-in, default injector JS asli.
  Bench nol ukuran gate = kesimpulan non-gate, bukan lulus.
- REVISE reviewer P2+2P3 (21 Des 2026, belum commit): P2
  override method array yang dipanggil JS asli kini fallback —
  turns[Symbol.iterator] (for-of), arr.slice (sameSeq),
  content.some (gerbang tool-result), history.find (scan
  modelId Kiro), own maupun polusi Array.prototype (termasuk
  getter proto + array relevan null-proto), hanya pada array/
  titik yang benar-benar dipanggil JS (presisi dispatch tetap
  native); own splice/unshift identik apply native, bukan
  temuan. P3a scan turns berhenti di penolak per-turn pertama
  (role asing/content kosong/>8000/total>64000 dkk): ekor
  getter sesudahnya tidak dibaca (native none), alternasi/
  awal/akhir tetap sesudah loop penuh. P3b envelope "error"
  hadir bentuk apa pun (bukan hanya string) -> fallback.
  Golden 454 diregen JS hidup: expected/result utuh, proyeksi
  21 kasus turns-invalid terpotong di penolak pertama (byte
  proyeksi 125217 -> 124524), replay Rust 454/454.
- FIX2 re-reviewer P2 residual kelas method array (21 Des 2026,
  belum commit): seq.every Kiro diasert intrinsik hanya bila
  history.length >= seq.length (polusi every true/false/throw
  fallback; history pendek/absent tetap native); norm.map
  diasert intrinsik proto sebelum chatSeq pertama di titik JS
  memanggilnya (seq malas sesudah gerbang cabang; Kiro sesudah
  scan modelId) karena native memanggil map 2x vs JS 1x
  (polusi bergantian/throw panggilan-2 fallback, map JS
  sekali); dispatch format switch manual menggantikan
  CHAT_FORMATS.includes (polusi includes tidak mengubah
  label); ArraySpeciesCreate slice+map: own constructor hadir
  bentuk apa pun pada array slice, atau resolusi
  constructor/Symbol.species bukan intrinsik import, ->
  fallback descriptor-only tanpa memicu getter (tes Claude/
  Gemini constructor getter throw, species getter throw,
  Array.prototype.constructor polusi; presisi gerbang gagal
  tetap native). Selaras kelas sama di system-inject lama:
  envelope "error" hadir bentuk apa pun -> fallback + tag
  format switch manual. Golden/fuzz/allowlist/cargo di bawah
  batch ini; wording ini dibuktikan tes FIX2 di
  tests/unit/native-chat-script.test.js +
  native-system-inject.test.js.
- FIX3 re-reviewer P2 kelas intrinsik (21 Des 2026, belum
  commit): intrinsik yang dipakai native ditangkap saat
  import + dicek native code (bukan native = tidak layak,
  di bawah asumsi bootstrap utuh saat import — batas FIX4
  di bawah, bukan selamanya tanpa syarat):
  Array.isArray, JSON.stringify/parse,
  Object.getOwnPropertyDescriptor/getPrototypeOf/keys, Set
  (+has/add/delete), types.isProxy, Number.isInteger,
  String startsWith/endsWith/charCodeAt, Symbol
  iterator/species; push internal diganti index-assign,
  Math.min diganti ternary (polusi Math.min tidak lagi
  mengubah head alreadyInjected jadi duplikat), Object.assign/
  join/for-of internal dihilangkan. Intrinsik yang dipanggil
  JS asli diasert descriptor-only persis di titik panggil JS:
  Array.isArray sesudah body valid sebelum turns (binding
  global Array ikut dicek), norm.push turn-valid pertama,
  JSON.stringify di titik sameSeq (binding global JSON ikut
  dicek), startsWith/endsWith Kiro hanya sesudah exact
  mismatch (short-circuit). Polusi throw-first/palsu di
  titik itu -> fallback JS asli sekali yang mengonsumsinya;
  presisi body/turns invalid, gerbang gagal, Kiro (sameSeq)
  tetap native counter polusi 0. JSON.parse palsu/throw dan
  GOPD/GPO/keys/Set/isProxy polusi tidak dikonsumsi native
  (tangkapan import). Asert intrinsik di apply throw
  (native-only, sebelum mutasi) -> fallback JS sekali, bukan
  false tanpa fallback; apply throw mutasi
  (frozen/sealed/setter) tetap false tanpa fallback ganda.
  RESIDUAL pre-existing system-inject (BUKAN tuntas, tidak
  diklaim): method yang dipanggil injector system JS asli —
  content/history.some, haystack.split(SEP).includes,
  arr.findIndex, c/sys.parts.push+unshift,
  Object.prototype.hasOwnProperty.call, startsWith
  CLAUDE_SYSTEM_PROMPT, Array.isArray titik system — belum
  diasert di titik panggilnya; tangkapan intrinsik internal
  FIX3 hanya menutup pemakaian internal bersama, bukan
  kelas JS-called system-inject. Golden/fuzz/allowlist/
  cargo di bawah batch ini; wording FIX3 dibuktikan tes
  FIX3 di tests/unit/native-chat-script.test.js.
- FIX4 re-reviewer P2 toJSON implisit + P3 Buffer/wording
  (21 Des 2026, belum commit): JSON.stringify tangkapan
  import tetap lookup toJSON lewat prototipe, jadi
  serialisasi proyeksi kini MANUAL tanpa toJSON (descriptor
  data own + Object.keys tangkapan; primitif lewat stringify
  tangkapan) di chat-script DAN system-inject lama
  (kelas sama ditutup sekalian, bukan residual) —
  Object.prototype.toJSON pengubah proyeksi dan
  Array.prototype.toJSON throw-first tidak lagi dikonsumsi
  native, termasuk gerbang gagal/Kiro/turns+body invalid
  yang di JS asli tidak pernah stringify (tetap native,
  counter toJSON 0). alreadyInjected mengasert descriptor
  toJSON Object/Array.prototype persis di titik sameSeq JS
  (hadir bentuk apa pun termasuk getter -> fallback JS
  asli sekali yang mengonsumsinya); own toJSON elemen head
  maupun nested (non-enumerable/getter/pengubah/throw-first)
  fallback di walkPlain descriptor-only. P3
  Buffer.byteLength (tangkapan identitas, bukan native
  code) kini try/catch + validasi number integer rentang
  UTF-8 [len, 3*len] di kedua titik injector: polusi
  sebelum import throw/string/NaN/0/negatif/huge ->
  fallback JS asli sekali, tidak lolos keluar
  injectChatScript/injectSystemPrompt dan tidak lolos cap;
  palsu yang mengembalikan angka dalam rentang tidak
  terdeteksi (cap saja, proyeksi sudah dibatasi state).
  Wording bootstrap dibatasi jujur: cek "native code"
  bertumpu pada Function.prototype.toString +
  String.prototype.indexOf apa adanya saat import dan
  binding global/prototipe diasumsikan utuh saat import —
  polusi sebelum import yang memalsukan bootstrap itu
  (mis. Function.prototype.toString/String.indexOf spoof
  menerima isArray palsu) adalah RESIDUAL di luar jaminan,
  bukan "tidak layak selamanya" mutlak. Residual
  pre-existing system-inject JS-called di FIX3 tetap
  berlaku apa adanya. Golden/fuzz/allowlist/cargo di
  bawah batch ini; wording FIX4 dibuktikan tes FIX4 di
  tests/unit/native-chat-script.test.js +
  native-system-inject.test.js.

## Batch gentcode 22 Des 2026 (branch terpisah, belum merge)

| Commit | Unit | Golden/Paritas | Bench (vs JS) | Status |
|---|---|---|---|---|
| `1367407c` (rust-retry-decision) | retry decision murni | 18/18 golden dari JS hidup | 38,0jt vs 0,8jt ops/s (~47x) | hijau, belum wire |
| `a88141a4` (rust-core-combo-bench) | rotated_models → Vec<&str> | golden diff 72/72 identik | 12,6jt vs 5,6jt (2,26x) | hijau, belum wire |
| `a88141a4` | executor_plan (buildUrl+transform+headers) | (golden 242 ada) | 404k vs 158k (2,55x) | hijau, belum wire |
| `0a4db4e9` (rust-retry-decision) | golden executor massal | 224→242 (auth registry, baseUrl edge, tool_calls inject) | — | hijau |
| `943d22fb` (rust-core-combo-bench) | golden credential filter/model-lock | 72→93, 0 mismatch | filter 15,5x; lock 3,9x | hijau |
| `cd760386` (rust-sse-optin) | SSE parseSseText default | — | KALAH 1,33–1,48x (57–126 KiB) → **default jadi opt-in YUR_NATIVE_SSE=1** (aturan kalah-bench) | hijau |
| PGO (belum commit, pengukuran) | yur-core bench | — | +13–15% (profil mikro; sidecar belum) | layak bersyarat |

## Bench sidecar 22 Des 2026 (scripts/sidecar-integration-bench.mjs --real-node, 60 pasang interleaved)

- Hop sidecar: TTFT delta median **+0,32 ms** (mean +0,54; p95 +2,91) — Node lokal cepat, hop lebih kecil dari angka mock lama (+2 ms).
- Latency total: direct median 2,95 ms vs sidecar 3,39 ms.
- RSS: sidecar **7,5→8,5 MB** vs Node **188→310 MB** (hemat ~35x) — menangnya di RSS/isolation, bukan latency (sesuai desain).
- Guard matrix: noKey/invalid/spoof-401 kedua jalur true; SSE valid true.
- Burst20: direct 51,4 ms vs sidecar 70,7 ms wall.
- Aktivasi produksi TETAP belum (default mati fail-open); menunggu bukti + keputusan user.

## PGO sidecar 22 Des 2026 — TIDAK layak (bukti)

- Prosedur: build instrumented (-Cprofile-generate) → profil dari integration-bench real-node (23 profraw) → llvm-profdata → build -Cprofile-use → bench ulang.
- Hasil: sidecar total median 3,43 ms vs baseline 3,39 ms (~0%; p95 fluktuatif) — **klaim "+59% throughput proxy" TIDAK terbukti** di workload ini.
- Catatan jujur: dua check skrip (traversal %2e%2e + nonV1) flaky 401 antar run (auth guard menolak sebelum path-404; backslash selalu 404) — BUKAN regresi kode sidecar (binary normal + PGO sama), order-guard/keadaan run; skrip belum dinormalisasi. PGO sidecar = tidak direkomendasikan; profil trafik produksi nyata belum dicoba.

## Bench usage native 22 Des 2026 — kalah, tetap opt-in (benar)

- `usageCalculateCostFromTokens` (addon, kontrak JSON per call): Rust 708k ops/s vs JS 5,81jt = **kalah 8,2x** (napi+JSON stringify/parse mendominasi panggilan kecil).
- Differential per-call IDENTIK (Object.is true, 4 bentuk input) — tidak ada mismatch angka.
- Status: unit ini SUDAH opt-in default mati (YUR_NATIVE_USAGE=1) — sesuai aturan "kalah bench = tidak di-wire default". Tidak ada perubahan kode.

## Inventaris route sidecar 22 Des 2026 (audit gentcode, setelah batch #28)

- JS total: 246 path route (src/app/api/**/route.js). Rust sidecar: 44 path `.route()` di src/ (metrik path, bukan route-method; bandingkan dengan angka PRD ±66/388 route-method — metrik beda, tidak dibandingkan langsung).
- Tanpa padanan Rust: 211 path, diklasifikasi:
  - **By design bukan port**: `/v1/*` (23 — sidecar mem-proxy streaming, bukan route port), `oauth/*` (21 — refresh OAuth tetap Node), `auth/*` (16 — tahap 5 DB/auth, Node satu-satunya penulis; dilarang sebelum paritas).
  - **Kandidat port read-only (antre)**: `cli-tools/*-settings` GET (25; codex/hermes-profiles sudah), `yur/*` subset baca (health matrix = baca SQLite via yur-db, menengah), `tunnel/status`, `proxy-pools` GET, `translator/*` info.
  - **Sudah port di batch #28**: pxpipe logs/stats, headroom/extras.
- Aksi: antre port per batch kecil (mulai cli-tools settings GET) sesudah kuota model Subq reset (error kuota 22 Des 16:17 WIB, reset 00:00 WIB — tidak retry membabi buta).
