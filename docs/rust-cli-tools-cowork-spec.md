# Batch #45: GET /api/cli-tools/cowork-settings (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; POST/DELETE
and every other method stay on Node through the existing fallback.

## Konteks + pilihan batch

Di atas `f99ba545` (merge Batch #44 hermes-settings, golden 2771/2771).
`cowork-settings` GET adalah route cli-tools read-only berbasis file JSON/JSONC
plus konstanta plugin statis, tanpa jaringan dan tanpa capabilities. Route ini
memakai ulang `claude_settings::read_jsonc` (cap 1 MiB UTF-8, strip trailing
comma regex JS `,(\s*[}\]])` + `JSON.parse`, penolakan angka yang tidak
representable di serde tanpa beda format dari JS), `cli_profiles::home_from_env`,
`api::js_truthy`, `api::js_ordered`, dan `api::js_to_string`.

## Referensi JS

- `src/app/api/cli-tools/cowork-settings/route.js` (`GET`, `checkInstalled`,
  `getCandidateRoots`, `getAppInstallPaths`, `resolveAppRootForRead`,
  `getConfigDir`, `getMetaPath`, `readJson`)
- `src/shared/constants/coworkPlugins.js`
  (`DEFAULT_PLUGINS`, `LOCAL_STDIO_PLUGINS`)
- Helper Rust bersama: `rust/yur-sidecar/src/claude_settings.rs` (`read_jsonc`),
  `rust/yur-sidecar/src/api.rs`, `rust/yur-sidecar/src/cli_profiles.rs`.

## Semantik route

- Root kandidat (Linux/POSIX):
  `[~/.config/Claude-3p, ~/.config/Claude]`.
  `checkInstalled`: `fs.access` tiap root kandidat lalu path instalasi app
  (kosong di Linux) -> `installed` true bila ada satu yang bisa diakses.
- Tidak terpasang:
  `{"installed":false,"config":null,"message":"Claude Desktop (Cowork mode) not detected"}`.
- Terpasang:
  - `resolveAppRootForRead`: root kandidat pertama yang `configLibrary`-nya
    bisa diakses; bila tidak ada, root kandidat pertama.
  - `configDir = <root>/configLibrary`.
  - `meta = readJson(configDir/_meta.json)`, `appliedId = meta?.appliedId || null`.
  - `configPath = appliedId ? <configDir>/<appliedId>.json : null`.
  - `config = configPath ? readJson(configPath) : null`.
  - `baseUrl = config?.inferenceGatewayBaseUrl || null`.
  - `models = Array.isArray(config?.inferenceModels) ? map(m =>
    typeof m === "string" ? m : m?.name).filter(Boolean) : []` — semua nilai
    truthy dipertahankan apa adanya (bukan hanya string).
  - `managedMcp = Array.isArray(config?.managedMcpServers) ? ...
    : []`; `hasYurRouter = !!(config?.inferenceProvider === "gateway" && baseUrl)`.
  - `stdioNames` = nama `LOCAL_STDIO_PLUGINS`; `localPlugins` = nama entri
    `managedMcp` yang namanya stdio dan `typeof url === "string"` serta
    `url.includes("/api/mcp/")`.
  - `customPlugins` = entri `m.custom` truthy ATAU (`!stdioNames.has(m.name)`
    && url string mengandung `/api/mcp/`), dipetakan
    `{name, url, transport, custom: true}`.
  - `plugins` = `managedMcp` yang tidak `custom` dan bukan entri bridge stdio;
    tiap entri dipetakan ke `{name, url, transport, oauth: !!m.oauth,
    toolNames}`. `toolNames`:
    - `keys = m.toolPolicy ? Object.keys(m.toolPolicy) : []` (urutan kunci JS).
    - prefix `"<m.name>-"` di-strip berulang dari tiap key, hasil dedupe dalam
      `Set` (urutan kemunculan pertama dipertahankan).
    - bila ada `DEFAULT_PLUGINS` dengan `name === m.name` dan `toolNames` array,
      pakai `toolNames` default; selain itu `Array.from(bare)`.
  - Urutan kunci respons: `installed, config, hasYurRouter, configPath,
    cowork{appliedId, baseUrl, models, provider, plugins, localPlugins,
    customPlugins}, defaultPlugins, localStdioPlugins`.
  - `config` adalah objek JSON mentah dengan urutan kunci JS
    (`js_ordered`: key integer-like lebih dulu terurut numerik).
  - `provider = config?.inferenceProvider || null`.
- `readJson` JS: gagal baca/parse -> `null` (tidak 500).

## Semantik Rust + fallback Node

Rust menjawab GET hanya bila semuanya bisa dicerminkan persis; selain itu
`None` -> fallback utuh ke Node:

- platform bukan Linux (`candidate_roots` hanya Linux; darwin/win32 berisi
  path lain dan tetap fallback Node);
- `HOME` relatif / tidak valid (`home_from_env` gagal);
- `read_jsonc` fallback: file > 1 MiB, non-UTF8, direktori/error baca
  selain ENOENT, angka JSON yang tidak safe/format serde beda JS
  (`1.0`, `-0`, `1e20`, integer tidak aman, dan sejenisnya), kedalaman
  lebih dari batas JS/serde, surrogate/escape aneh;
- `_meta.json`: `appliedId` truthy non-string (mis. `123`), mengandung `/`
  atau NUL;
- `managedMcpServers` bukan array (saat truthy non-null) atau elemen yang
  membuat route JS melempar TypeError (mis. elemen `null` sehingga
  `m.name` throw) -> fallback;
- `toolPolicy` ada tapi bukan objek.

Gate LOCAL_ONLY dashboardGuard (sama dengan `/api/headroom/extras`): CLI token
sah lolos di mana pun; sesi dashboard valid atau `requireLogin=false` hanya
lolos dari request lokal murni; request non-lokal/anon tanpa CLI token -> 403
`{"error":"Local only: CLI token required"}` + `Vary: Origin`. Fallback
tambahan yang dijaga harness/guard umum: non-GET (POST/DELETE/PUT), HEAD,
kapital/trailing slash/subpath/persen-encode, header `x-yur-public` ganda,
HOME relatif.

## File yang diubah/ditambah

- `rust/yur-sidecar/src/cowork_settings.rs` (baru): handler GET + konstanta
  `DEFAULT_PLUGINS`/`LOCAL_STDIO_PLUGINS` + unit test
  `cowork_settings_parser_dan_output`.
- `rust/yur-sidecar/src/main.rs`: `mod cowork_settings`, route
  `.route("/api/cli-tools/cowork-settings", any(api_route))`, daftar
  `API_BATCH_PATHS`/`API_BATCH2_PATHS`, `is_proxy_path`, dispatch arm, gate
  `LOCAL_ONLY` bersama `/api/headroom/extras` (`AllowCli`, atau `AllowAuth`
  hanya bila `local`; selain itu 403 `Local only: CLI token required`), dan
  unit test path.
- `rust/yur-sidecar/scripts/golden-api.mjs`: blok golden Batch #45 (42 check
  baru, total 2813) dan `EXPECTED_GOLDEN_TOTAL = 2813`.
- `rust/yur-sidecar/scripts/bench-batch45-fixture.mjs`,
  `bench-batch45.mjs`, `bench-batch45-results-20261225.json`.
- `docs/rust-cli-tools-cowork-spec.md`, `docs/rust-parity-ledger.md`,
  `CHANGELOG.md`.

## Rencana uji (golden diferensial)

1. Source assert route `cowork-settings` + `coworkPlugins.js`.
2. Referensi JS hidup memakai import `DEFAULT_PLUGINS` dan
   `LOCAL_STDIO_PLUGINS`; config JSONC kompleks berisi key integer, nested
   object, `inferenceModels` campuran (string/object/null/false/0/angka/
   array/object), `managedMcpServers` dengan browsermcp bridge, custom,
   exa/tavily default, plugin unnamed, `toolPolicy` kosong/prefix ganda/key
   integer, `oauth` truthy/falsy.
3. Output kompleks persis referensi + urutan kunci; urutan plugin/name/
   toolNames; customPlugins/localPlugins; models filter(Boolean); urutan
   kunci config integer + nested; body byte-identik `JSON.stringify(ref)`.
4. Query diabaikan; CLI token lokal maupun non-lokal (dengan `X-Forwarded-For`)
   200; sesi valid non-lokal 403 lokal-only; anon 403 lokal-only +
   `Vary: Origin`; `requireLogin=false` lokal 200 dan Origin asing/non-lokal
   403.
5. Mutasi file: config hilang -> `config:null`, configPath tetap; config JSON
   rusak -> `config:null`; meta JSON rusak -> `appliedId:null`; meta
   `appliedId` kosong -> `appliedId:null`.
6. Fallback Node (6 kasus): config angka `1.0`, config angka `-0`, appliedId
   angka, config > 1 MiB, config non-UTF8, config direktori; jumlah fallback
   tepat; pulih sesudah fallback.
7. Varian method/path: POST, DELETE, PUT, kapital, trailing slash, subpath,
   persen-encode, HEAD, header `x-yur-public` ganda -> fallback Node.
8. Root cadangan: `Claude-3p` ada tanpa `configLibrary`, `Claude` punya ->
   pakai `Claude`; tidak terpasang persis referensi + urutan kunci;
   terpasang tanpa `configLibrary`; root `Claude` berupa file -> tetap
   hasil referensi; root `Claude-3p` berupa file -> ENOTDIR fallback Node;
   HOME relatif fallback Node; mode publik -> 404.
9. Differential fuzz 600 kasus acak lawan referensi JS hidup:
   `cases=600 mismatches=0 fallbackHits=61`.

## Verifikasi

- `cargo fmt -- --check` -> 0
- `cargo clippy --offline --all-targets -- -D warnings` -> 0
- `cargo test --offline` -> `217 passed; 0 failed`
- `cargo build --offline --release` -> 0
- Golden release:
  `node rust/yur-sidecar/scripts/golden-api.mjs rust/yur-sidecar/target/release/yur-sidecar`
  -> `golden-api: 2813/2813 pass`
- Differential fuzz lawan JS hidup: `cases=600 mismatches=0 fallbackHits=61`
- `git diff --check` -> 0
- Bench Node vs Rust 5 round interleaved, HTTP hop penuh, respons byte-identik
  48.455 B sha256
  `40928dea6b902623c6f18f941b2518b83f11c864d65b4df60548cfb933b314d1`
  (`bench-batch45-results-20261225.json`; `BENCH_EXIT=0`):
  - c=1: Node median 514,2 rps, p50 1,81 ms, p95 2,59 ms, p99 4,44 ms,
    CPU/req 2,285 ms, RSS median 389.856 KB; Rust median 529,4 rps, p50
    1,63 ms, p95 3,10 ms, p99 3,60 ms, CPU/req 1,720 ms, RSS median 39.056
    vs hwm 39.704 KB. Delta: rps 1,03x; p50 0,90x; p95 1,20x; p99 0,81x;
    CPU 0,75x.
  - c=8: Node median 647,7 rps, p50 11,53 ms, p95 17,86 ms, p99 25,35 ms,
    CPU/req 2,043 ms, RSS median 398.560 KB; Rust median 2.044,1 rps, p50
    3,58 ms, p95 7,25 ms, p99 9,32 ms, CPU/req 1,473 ms, RSS median 39.056
    vs hwm 41.300 KB. Delta: rps 3,16x; p50 0,31x; p95 0,41x; p99 0,37x;
    CPU 0,72x.
  - finalStats: Node RSS 390.716 KB / hwm 479.652 KB, CPU ticks 5639; Rust
    RSS 39.732 KB / hwm 41.348 KB, CPU ticks 4062; PID bench Node 3454758 /
    Rust 3454762, port 20287 / 20288 (keduanya sudah dihentikan setelah bench).

Catatan jujur: delta c=1 kecil (1,03x rps, p95 Rust sedikit lebih tinggi
1,20x) karena route membaca dua file kecil + respons ~48 KB dan kedua target
sama-sama didominasi I/O/parsing; keunggulan jelas di c=8 (3,16x rps) dan
RSS (~10x lebih kecil). Tetap opt-in `YUR_API_RUST`.
