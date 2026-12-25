# Rust sidecar Batch #40: GET cli-tools crush-settings + pi-settings

Status: 25 Des 2026, opsional di balik `YUR_API_RUST` (default-off).
Mutasi POST/DELETE tetap Node lewat proxy. Sidecar hanya menjawab
`GET` yang pasti; selain itu fallback Node utuh.

## Referensi JS (wajib cermin persis)

### `GET /api/cli-tools/crush-settings`

File: `src/app/api/cli-tools/crush-settings/route.js`

- `getCrushConfigPath()`:
  `path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "crush", "crush.json")`.
  `XDG_CONFIG_HOME` kosong/tidak ada -> `$HOME/.config/crush/crush.json`.
- `getCrushDir()`: `path.dirname(getCrushConfigPath())` (tidak dipakai GET).
- `checkCrushInstalled()`: `which crush` (POSIX) / `where crush`
  (Windows) sukses -> `true`; jika gagal, `fs.access(configPath)`
  sukses -> `true`; selain itu `false`.
- `readConfig()`: `fs.readFile(configPath, "utf-8")` lalu
  `JSON.parse`; error apa pun (ENOENT, JSON rusak, I/O) -> `null`.
  JSON polos, **bukan** JSONC (tidak ada strip trailing comma).
- `hasYurRouterConfig(settings)`:
  1. `if (!settings || !settings.providers) return false;`
  2. `const p = settings.providers["yurrouter"];`
     `if (p && p.base_url) return true;`
  3. `for (const prov of Object.values(settings.providers))`:
     `if (prov.base_url && prov.base_url.includes("20129")) return true;`
  4. `return false;`
- GET tidak terpasang:
  `{ installed:false, config:null, message:"Crush CLI is not installed" }`.
- GET terpasang:
  `{ installed:true, config, hasYurRouter, configPath }` (urutan kunci
  itu; `config` hasil JSON.parse apa adanya, termasuk urutan kunci JS).
- POST/DELETE (mutasi) tetap Node.

### `GET /api/cli-tools/pi-settings`

File: `src/app/api/cli-tools/pi-settings/route.js`

- `getPiModelsJsonPath()` = `$HOME/.pi/agent/models.json`.
- `resolveModelsJsonPath()`: cek `fs.access(agentPath)`; bila ada
  kembalikan agentPath. Lainnya cek `fs.access($HOME/.pi/models.json)`;
  bila ada kembalikan rootPath. Lainnya kembalikan agentPath (default).
- `checkPiInstalled()`: `which pi` (POSIX) / `where pi` (Windows)
  sukses -> `true`; jika gagal cek `fs.access(agentPath)`, lalu
  `fs.access(rootPath)`; selain itu `false`.
- `readConfig()`: `resolveModelsJsonPath()` lalu
  `fs.readFile(targetPath, "utf-8")` lalu `JSON.parse`; error apa pun ->
  `null`. JSON polos, bukan JSONC.
- `hasYurRouterConfig(settings)` sama dengan Crush tetapi kunci
  `baseUrl`:
  1. `if (!settings || !settings.providers) return false;`
  2. `const p = settings.providers["yurrouter"];`
     `if (p && p.baseUrl) return true;`
  3. `for (const prov of Object.values(settings.providers))`:
     `if (prov.baseUrl && prov.baseUrl.includes("20129")) return true;`
  4. `return false;`
- GET tidak terpasang:
  `{ installed:false, config:null, message:"Pi CLI is not installed" }`.
- GET terpasang: `const config = await readConfig(); const configPath =
  await resolveModelsJsonPath();` lalu
  `{ installed:true, config, hasYurRouter, configPath }` (urutan kunci
  itu). Resolusi path dilakukan dua kali persis JS.
- POST/DELETE tetap Node.

## Rencana implementasi Rust

File: `rust/yur-sidecar/src/cli_settings.rs`

- `crush_config_path(home, xdg_config_home)` murni; route membaca
  `XDG_CONFIG_HOME` dari env. Nilai kosong/tidak ada -> `$HOME/.config`.
  Env non-UTF8, relatif, atau tidak ternormalisasi (`//`, `/./`, `/../`,
  trailing slash selain `/`) -> fallback Node karena `configPath` string
  Node bisa berbeda; path absolut ternormalisasi dicerminkan persis.
- `pi_agent_models_path(home)`, `pi_root_models_path(home)`,
  `pi_resolve_models_path(home)` (cek `path_exists` dua lokasi).
- `has_yur_provider(config, key)` untuk `base_url` (Crush) / `baseUrl`
  (Pi):
  - `providers` truthy:
    - object/array: iterasi urutan `Object.values` JS. Untuk object,
      kunci array-index (uint32 selain `2^32-1`) lebih dulu menaik, baru
      sisanya urutan sisip; urutan ini penting karena short-circuit
      truthy/TypeError bergantung elemen yang ditemui lebih dulu.
    - string: karakter JS tidak punya properti `base_url`/`baseUrl`,
      hasil `false`.
    - number/boolean truthy: `Object.values` kosong, hasil `false`.
    - null/falsy: `false`.
  - shortcut `providers["yurrouter"]` truthy dan properti `base_url`/
    `baseUrl` truthy -> `true` (nilai apa pun, tanpa memanggil
    `.includes`).
  - elemen `null` di object/array membuat JS melempar TypeError
    (`Cannot read properties of null (reading 'base_url')`) -> Rust
    `None` = fallback Node.
  - properti `base_url`/`baseUrl` truthy non-string pada elemen iterasi:
    JS memanggil `.includes`, yang melempar untuk number/boolean/object
    (array punya `.includes` tapi semantik equality berbeda) -> Rust
    `None` = fallback Node.
  - string yang mengandung substring `"20129"` (case-sensitive) -> true.
- Respons memakai `read_json_plain` (JSON polos, cap 1 MiB, UTF-8,
  `json_js_stringify_safe`) dan `js_ordered` untuk config.
- `main.rs`: daftarkan kedua path di router, `API_BATCH_PATHS`,
  prefix `is_api_batch_path`, `API_BATCH2_PATHS`, `api_batch2`, guard
  header ganda, dan unit test `is_proxy_path`.

## Matriks edge-case + expected behavior

| Kasus | Crush | Pi |
|---|---|---|
| `which` sukses, file tidak ada | 200 `{installed:true,config:null,hasYurRouter:false,configPath}` | 200 sama, configPath agent |
| `which` gagal, file utama ada | terpasang, baca file | terpasang, baca agent |
| `which` gagal, file hilang | 200 `installed:false`, `message` | 200 `installed:false`, `message` |
| Pi agent hilang, root ada | n/a | terpasang, configPath root, baca root |
| Pi agent ada, root ada | n/a | agent menang |
| Pi keduanya hilang, which sukses | n/a | config null, configPath agent |
| `XDG_CONFIG_HOME` absolut | dipakai untuk path | tidak relevan |
| `XDG_CONFIG_HOME` kosong/unset | `$HOME/.config` | tidak relevan |
| `XDG_CONFIG_HOME` non-UTF8/relatif/tidak ternormalisasi | fallback Node | tidak relevan |
| Config JSON rusak/trailing comma | config null, hasYurRouter false | config null, hasYurRouter false |
| Config objek/skalar/array/null | dijawab sesuai JS; `hasYurRouter` aturan Object.values | sama |
| `providers.yurrouter` dengan `base_url`/`baseUrl` truthy | true | true |
| `providers` berisi provider lain dengan substring `"20129"` | true | true |
| `providers` string/kosong/number/boolean | false (string tidak punya properti) | false |
| `providers` object/array berisi `null` | fallback Node (JS TypeError -> 500), urut `Object.values` JS | fallback Node |
| provider lain `base_url`/`baseUrl` truthy non-string | fallback Node | fallback Node |
| Config >1 MiB | fallback Node | fallback Node |
| Config non-UTF8 | fallback Node | fallback Node |
| Path config direktori | fallback Node | fallback Node |
| `1e999`/`9e308`/integer 310 digit | fallback Node | fallback Node |
| `1.0`, `1e20`, `-0`, integer di luar safe JS | fallback Node | fallback Node |
| Lone surrogate | fallback Node | fallback Node |
| Kedalaman JSON >100 | fallback Node | fallback Node |
| HOME relatif/non-UTF8 | fallback Node | fallback Node |
| Method selain GET (POST/DELETE/PUT), HEAD | fallback Node | fallback Node |
| Kapital/trailing slash/subpath/persen-encode | fallback Node | fallback Node |
| Header `x-yur-public` ganda | fallback Node | fallback Node |
| Anon tanpa auth | 401 | 401 |
| Mode publik `x-yur-public:1` | 404 | 404 |
| Query string | diabaikan | diabaikan |

## Rencana pengujian

1. Unit test Rust di `cli_settings.rs`:
   - `crush_config_path` XDG absolut/kosong/unset.
   - `pi_resolve_models_path` agent > root > default agent.
   - `has_yur_provider` varian object/array/string/number/null,
     shortcut yurrouter, TypeError -> None.
   - `crush_settings_response`/`pi_settings_response` output + fallback.
2. Golden differential di `rust/yur-sidecar/scripts/golden-api.mjs`:
   referensi JS direplikasi dari source route; cek source assert,
   semua varian, fallback, method/varian path/HEAD/header ganda, auth,
   mode publik. `EXPECTED_GOLDEN_TOTAL` diperbarui.
3. Verifikasi wajib: `cargo fmt -- --check`,
   `cargo clippy --offline --all-targets -- -D warnings`,
   `cargo test --offline`, `cargo build --offline --release`,
   golden dengan binary release.
4. Reviewer gate read-only sebelum commit; semua temuan blocking
   diperbaiki dan diuji ulang.
5. Bench Node vs Rust nyata (HTTP hop penuh, fixture file besar, 5 run
   interleaved, warmup, sha256 body parity, CPU/RSS/alamat dari
   `/proc`), hasil disimpan di `rust/yur-sidecar/scripts/`.
6. Commit/push, CI blocking hijau, merge ke master.
