# Batch #46: GET /api/cli-tools/codewhale-settings, forge-settings, jcode-settings (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; POST/DELETE
and every other method stay on Node through the existing fallback.

## Konteks + pilihan batch

Di atas `680624a5` (Batch #45 cowork-settings, golden 2813/2813).
Tiga route cli-tools read-only berbasis file TOML di HOME, tanpa jaringan dan
tanpa capabilities:

- `GET /api/cli-tools/codewhale-settings` -> `~/.codewhale/config.toml`
- `GET /api/cli-tools/forge-settings` -> `~/.forge/config.toml`
- `GET /api/cli-tools/jcode-settings` -> `~/.jcode/config.toml` +
  `hasYurRouterConfig` atas `providers`

Route ini memakai ulang `cli_profiles::home_from_env` (HOME absolut
ternormalisasi), `cli_profiles::read_text_capped_raw` (cap 1 MiB + UTF-8),
`claude_settings::cli_found` (`/bin/sh -c "which <bin>"`),
`api::js_truthy`, `api::js_ordered`, dan
`routing_config::json_js_stringify_safe` + `serde_json` untuk output.

TOML diparse oleh parser subset Rust baru (`toml_settings.rs`) yang
mencocokkan `confbox` 0.2.4 (`parseTOML`, dibundel di `node_modules` root)
tanpa menambah dependency crate (`toml` tidak ada di `Cargo.lock`).

## Referensi JS

- `src/app/api/cli-tools/codewhale-settings/route.js` (`GET`,
  `getCodewhaleDir`, `getCodewhaleConfigPath`, `checkCodewhaleInstalled`,
  `hasYurRouterConfig`, `readConfig`)
- `src/app/api/cli-tools/forge-settings/route.js` (`GET`, `getForgeDir`,
  `getForgeConfigPath`, `checkForgeInstalled`, `hasYurRouterConfig`,
  `readConfig`)
- `src/app/api/cli-tools/jcode-settings/route.js` (`GET`, `getJcodeConfigDir`,
  `getConfigPath`, `getProviderEnvPath`, `checkJcodeInstalled`,
  `hasYurRouterConfig`, `readConfig`)
- Guard: `src/dashboardGuard.js` (`PROTECTED_API_PATHS` `/api/cli-tools`,
  `LOCAL_ONLY_PATHS`).
- Helper Rust bersama: `rust/yur-sidecar/src/toml_settings.rs`,
  `rust/yur-sidecar/src/cli_profiles.rs`,
  `rust/yur-sidecar/src/claude_settings.rs`, `rust/yur-sidecar/src/api.rs`,
  `rust/yur-sidecar/src/routing_config.rs`.

## Semantik route (codewhale + forge, bentuk identik)

- Deteksi terpasang: `which codewhale` / `which forge` (lewat `execSync`,
  `stdio` diabaikan) ATAU `fs.accessSync(configPath)` (file/dir config ada).
- Tidak terpasang:
  - codewhale: `{"installed":false,"config":null,"message":"CodeWhale CLI is not installed"}`
  - forge: `{"installed":false,"config":null,"message":"ForgeCode CLI is not installed"}`
- Terpasang:
  - `readConfig()`: `fs.readFileSync(configPath, "utf-8")`; bila kosong/error
    baca -> `null`; selain itu `parseTOML(content)` di dalam try/catch ->
    gagal parse = `null`.
  - `hasYurRouterConfig(content)`: `content ? (content.includes("managed by YurRouter")
    || content.includes("localhost:20129")) : false`.
  - Respons urut kunci: `installed`, `config` (objek terurut
    `JSON.stringify` JS via `js_ordered`; `null` bila kosong/rusak), `hasYurRouter`,
    `configPath` (`<HOME>/.<tool>/config.toml`).
  - Tidak ada outer try/catch -> error tak terduga menjadi 500
    `{"error":{"message":err.message}}`, tetapi Rust hanya mengembalikan
    `Some` untuk kasus yang hasilnya pasti sama dengan referensi.

## Semantik route (jcode)

- `getConfigPath()` = `~/.jcode/config.toml`. `getProviderEnvPath()` hanya
  dipakai POST/DELETE, bukan GET.
- Deteksi terpasang: `which jcode` ATAU `fs.accessSync(~/.jcode)` (direktori).
- Tidak terpasang:
  `{"installed":false,"message":"jcode not installed. Install via: curl -fsSL https://raw.githubusercontent.com/1jehuang/jcode/master/scripts/install.sh | bash"}`
- Terpasang:
  - `readConfig()`: try baca + `parseTOML`; error apa pun (termasuk file
    hilang atau TOML rusak) -> `{ providers: {} }` (bukan `null`).
  - `hasYurRouterConfig(config)`:
    - `if (!config || !config.providers) return false;`
    - `if (providers["yurrouter"]) return true;`
    - selain itu iterasi `Object.entries(providers)` (urutan kunci JS, integer-like
      lebih dulu): bila `provider.base_url` truthy dan
      `provider.base_url.includes("localhost:20129")` -> true.
  - Respons urut kunci: `installed`, `config`, `hasYurRouter`, `configPath`.
  - Tidak ada outer try/catch; Rust mengembalikan `None` (fallback Node) untuk
    kasus yang membuat JS melempar `TypeError` (mis. `base_url` truthy
    non-string, `provider` null).

## Parser TOML subset (`toml_settings.rs`)

Parser Rust murni dengan tiga hasil:

- `TomlOutcome::Parsed(Value)` — objek JSON terurut JS (`js_ordered`), lolos
  `json_js_stringify_safe` (format angka serde sama dengan `JSON.stringify`).
- `TomlOutcome::ParseError` — TOML rusak; dicerminkan persis seperti
  `parseTOML` melempar (codewhale/forge: `config = null`; jcode:
  `{ providers: {} }`).
- `TomlOutcome::Unsupported` — di luar subset pasti -> `None` = fallback Node
  utuh.

Bentuk yang didukung: komentar `#`, tabel `[a.b]`, array of tables `[[a]]`,
dotted keys, key bare/quoted, string basic/literal (termasuk multiline dan
escape `\b \t \n \f \r \" \\ \e \xHH \uHHHH \UHHHHHHHH`), integer desimal
(underscore, tanda `+/-`), hex `0x`, octal `0o`, binary `0b`, float desimal
(termasuk `1.0`, `1e3`, tanda, underscore), boolean `true`/`false`, array,
inline table (newline + trailing comma diperbolehkan; dotted key di dalam
inline table sah selama bukan memperluas inline table eksplisit yang sudah
ada — `a = { b = { c = 1 }, b.d = 2 }` menghasilkan `ParseError` seperti
confbox `trying to redefine an already defined value`). Batas kapasitas dan
kedalaman mengikuti batas JS yang wajar; key `__proto__` dan semantik khusus
lain mengikuti perilaku confbox yang sudah direferensikan.

Fallback `Unsupported` (sengaja) mencakup: tanggal/waktu/datetime TOML
(`1979-05-27`, `07:32:00`, `07:32` TOML 1.1 tanpa detik,
`1979-05-27 07:32:00`, tanggal invalid), surrogate tunggal seperti `\uD800`
(string valid di JS tetapi tidak muat di Rust `String`), `inf`/`nan`
(JSON.stringify JS menjadi `null`), float yang format serde-nya berbeda dari JS
(`1e20`, `0.000001`), non-finite, file > 1 MiB, non-UTF8, direktori/error baca
selain ENOENT, HOME relatif/tidak valid, serta sintaks TOML yang tidak
tercerminkan dengan pasti.

Verifikasi parser terhadap 82 kasus referensi yang dihasilkan confbox asli:
0 mismatch, 9 fallback sengaja (`date`, `time`, `datetime`, `datetime_space`,
`date_bad`, `inf`, `nan`, `float_1e20`, `float_1e-6`).

## Guard/auth

`codewhale-settings`, `forge-settings`, dan `jcode-settings` BUKAN
`LOCAL_ONLY_PATHS` (`src/dashboardGuard.js` hanya mendaftarkan
`cowork-settings` dan `antigravity-mitm`); ketiganya ada di bawah
`PROTECTED_API_PATHS` `/api/cli-tools` dengan guard umum:

- tanpa kredensial -> 401 `{"error":"Unauthorized"}` + `Vary: Origin`;
- cookie sesi valid (termasuk dari non-lokal/`X-Forwarded-For`) -> 200;
- `x-9r-cli-token` sah -> 200 di mana pun;
- `requireLogin=false` -> hanya request lokal murni 200; Origin asing 401;
- mode publik (`YUR_PUBLIC_MODE=1`) -> 404 `{"error":"Not found"}`.

Fallback tambahan yang dijaga harness/guard umum: non-GET (POST/DELETE/PUT),
HEAD, kapital/trailing slash/subpath/persen-encode, header `x-yur-public`
ganda, query diabaikan pada GET yang lolos.

## File yang diubah/ditambah

- `rust/yur-sidecar/src/toml_settings.rs` (baru): parser TOML subset
  (`TomlOutcome`, `parse_toml`), handler `codewhale_settings_response`,
  `forge_settings_response`, `jcode_settings_response`, wrapper
  `*_route_response`, dan 5 unit test (`toml_parser_bentuk_umum`,
  `toml_parser_error_dan_unsupported`, `codewhale_settings_output_dan_fallback`,
  `forge_settings_output`, `jcode_settings_output_dan_has_yur`).
- `rust/yur-sidecar/src/main.rs`: `mod toml_settings`, route
  `.route("/api/cli-tools/{codewhale,forge,jcode}-settings", any(api_route))`,
  daftar `API_BATCH_PATHS`/`API_BATCH2_PATHS`, `is_api_batch_path` subpath,
  `is_proxy_path`, pre-public list, dispatch arm di `api_batch2`, dan unit
  test `is_proxy_path` (66 baris ditambah).
- `rust/yur-sidecar/scripts/golden-api.mjs`: blok golden Batch #46 (154 check
  baru, total 2967) dan `EXPECTED_GOLDEN_TOTAL = 2967`.
- `rust/yur-sidecar/scripts/bench-batch46-fixture.mjs`,
  `bench-batch46.mjs`, `bench-batch46-results-20261226.json`.
- `docs/rust-cli-tools-codewhale-forge-jcode-spec.md`,
  `docs/rust-parity-ledger.md`, `CHANGELOG.md`.

## Rencana uji (golden diferensial)

1. Source assert ketiga route JS dan guard (`dashboardGuard.js`): path dir,
   `which`, `parseTOML`, `hasYurRouterConfig`, pesan tidak terpasang, catch 500,
   serta ketiganya bukan `LOCAL_ONLY_PATHS`.
2. Referensi JS hidup memakai `const { parseTOML } = await import("confbox")`;
   route GET direplikasi persis (deteksi `which`/file, baca, parse, hasYurRouter).
3. Config TOML kompleks untuk ketiganya: key integer `"2"`/`"10"`, tabel,
   dotted key, array campuran (`1`, `1.0`, `1.5`, `1e3`, `-0.0`, `0x10`, `0o7`,
   `0b101`, `1_000`), inline table bertingkat dengan key integer, escape
   `\t`/`\u00e9`, literal string, string multiline, array of tables; jcode
   providers match, non-match, yurrouter truthy/falsy, providers array/string/
   angka/bool, `providers."2"` vs `providers."10"` (urutan integer JS).
4. Output persis referensi + urutan kunci top-level dan nested; body
   byte-identik `JSON.stringify(ref)` untuk ketiganya.
5. Query diabaikan; CLI token 200 (lokal dan non-lokal via `X-Forwarded-For`);
   anon 401 `{"error":"Unauthorized"}` + `Vary: Origin`; sesi valid non-lokal
   200 (bukan local-only); `requireLogin=false` lokal 200 dan Origin asing 401.
6. Varian isi config codewhale + forge: file hilang, kosong, whitespace,
   komentar saja, komentar YurRouter, malformed dengan/tanpa penanda, BOM,
   integer besar, max safe integer, float `1234567890123456.0`, urutan key
   integer, inline/array.
7. Fallback Node codewhale + forge (11 kasus masing-masing): tanggal, waktu,
   waktu tanpa detik (`07:32`), surrogate tunggal (`\uD800`), `inf`, `nan`,
   `1.0e20`, `0.000001`, non-UTF8, > 1 MiB, direktori; jumlah `fallbackHits`
   tepat; pulih sesudah fallback. Varian isi juga mencakup inline dotted valid
   `a = { b.c = 1, b.d = 2 }` dan inline redefinition
   `a = { b = { c = 1 }, b.d = 2 }` (keduanya sesuai referensi confbox).
8. Varian isi config jcode: file hilang, kosong, komentar, `providers.yurrouter`
   truthy/falsy, providers array/string/angka/bool, tanpa providers, urutan
   integer dengan `base_url` non-string yang belum ter-reach vs ter-reach,
   malformed, `base_url` kosong; fallback jcode (6 kasus): `base_url` angka
   (`TypeError`), urutan integer yang menaruh non-string lebih dulu,
   tanggal, `inf`, non-UTF8, > 1 MiB.
9. Deteksi via `which` (PATH berisi binary palsu `codewhale`/`forge`/`jcode`):
   terpasang tanpa file; `which` + file -> diparse; tanpa `which` + file ->
   terpasang; tanpa keduanya -> belum terpasang; file dihapus -> belum
   terpasang lagi; direktori `.jcode` saja -> terpasang `{providers:{}}`.
10. HOME relatif -> fallback Node untuk ketiganya (3 fallback).
11. Varian method/path: POST, DELETE, PUT, kapital, trailing slash, subpath,
    persen-encode, HEAD, header `x-yur-public` ganda -> fallback Node.
12. Mode publik: ketiganya 404 `{"error":"Not found"}` + `Vary: Origin`.

## Bench Node vs Rust (26 Des 2026)

Sumber: `rust/yur-sidecar/scripts/bench-batch46-results-20261226.json`
(`node rust/yur-sidecar/scripts/bench-batch46.mjs --rounds 5`), 5 round
interleaved (urutan Node/Rust berganti tiap round), HTTP hop penuh, 4 vCPU.
Node = Next standalone `custom-server.js`; Rust = `yur-sidecar` release
`YUR_API_RUST=1`; keduanya `DATA_DIR=/tmp/bench46/data`,
`HOME=/tmp/bench46/home`. Body diverifikasi sha256 identik sebelum ukur.

| Skenario (N c=1 / c=8) | Target | rps | p50 ms | p95 ms | p99 ms | CPU/req ms | RSS median KB | HWM KB |
|---|---|---|---|---|---|---|---|---|
| codewhale-settings c=1 (510 B, N=2000) | Node | 83,1 | 11,836 | 17,753 | 19,637 | 6,115 | 679.900 | 679.900 |
| | Rust | 522,8 | 1,750 | 2,772 | 3,069 | 0,375 | 21.936 | 23.396 |
| codewhale-settings c=8 (510 B, N=3000) | Node | 92,4 | 84,320 | 124,535 | 143,610 | 6,237 | 679.680 | 679.892 |
| | Rust | 2293,8 | 3,273 | 5,425 | 6,845 | 0,297 | 20.400 | 23.396 |
| forge-settings c=1 (290 B, N=2000) | Node | 95,0 | 10,160 | 15,693 | 18,530 | 5,430 | 679.828 | 679.892 |
| | Rust | 618,0 | 1,522 | 2,252 | 2,756 | 0,290 | 19.528 | 23.396 |
| forge-settings c=8 (290 B, N=3000) | Node | 88,4 | 88,321 | 129,799 | 151,996 | 6,303 | 680.124 | 680.124 |
| | Rust | 2428,0 | 3,154 | 5,112 | 6,519 | 0,260 | 19.192 | 23.396 |
| jcode-settings c=1 (18.115 B, N=2000) | Node | 73,5 | 13,549 | 19,878 | 21,528 | 7,030 | 680.168 | 680.168 |
| | Rust | 403,6 | 2,303 | 4,034 | 4,463 | 1,070 | 19.392 | 23.396 |
| jcode-settings c=8 (18.115 B, N=3000) | Node | 85,0 | 92,343 | 131,188 | 150,670 | 7,010 | 679.684 | 679.892 |
| | Rust | 1560,8 | 4,983 | 7,516 | 9,044 | 1,020 | 23.140 | 23.396 |

Rasio Rust/Node (median 5 round): rps 0,16x/0,04x, 0,15x/0,04x,
0,18x/0,05x (codewhale/forge/jcode, c=1/c=8); p95 0,16x/0,04x,
0,14x/0,04x, 0,20x/0,06x; CPU/req 0,06x/0,05x, 0,05x/0,04x, 0,15x/0,15x.
`finalStats`: Node `ticks=49118 rssKb=681460 hwmKb=681936`; Rust
`ticks=4330 rssKb=23184 hwmKb=23396`.

Respons byte-identik tiap skenario: codewhale 510 B sha256
`2d1a2c29a6de71cdaabc6bd01bd74daafafec64e624bcbb577c74727d2808990`;
forge 290 B sha256
`085b82b1c0e9ca523b684ba4f349e881a2c28dc3f3d8b323a8938adcf642d297`;
jcode 18.115 B sha256
`8bca1cf84603bc8ac06818e508ccc3c61a061f82451b4cd2d253e9d2f16b7e52`.

## Verifikasi

- `cargo fmt -- --check` -> 0
- `cargo clippy --offline --all-targets -- -D warnings` -> 0
- `cargo test --offline` -> `222 passed; 0 failed`
- `cargo build --offline --release` -> 0
- Golden release:
  `node rust/yur-sidecar/scripts/golden-api.mjs rust/yur-sidecar/target/release/yur-sidecar`
  -> `golden-api: 2967/2967 pass`
- `git diff --check` -> 0
- Bench Node vs Rust 5 round interleaved, HTTP hop penuh, respons byte-identik
  (`bench-batch46-results-20261226.json`) — lihat tabel di atas.
