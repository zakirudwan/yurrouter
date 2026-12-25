# Batch #44: GET /api/cli-tools/hermes-settings (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; POST/DELETE
and every other method stay on Node through the existing fallback.

## Konteks + pilihan batch

Di atas `29d9ca43` (merge Batch #43 grok-build-settings, golden 2710/2710).
`hermes-settings` GET adalah route cli-tools read-only berbasis file yang
deterministik: deteksi instalasi lewat `which hermes` / `~/.hermes/config.yaml`,
resolve profil default atau `profiles/<name>` lewat `?profile=`, lalu parse
`config.yaml` dengan regex `hermesYaml.js` (tanpa parser YAML penuh, tanpa
jaringan, tanpa capabilities). Helper YAML/profil Hermes sudah ada di
`cli_profiles.rs` dari Batch #24, sehingga batch ini memakai ulang
`home_from_env`, `read_text_capped`, `text_shape_ok`, `block_body`,
`parse_kv`, `has_yur_router`, dan `valid_hermes_name`.

## Referensi JS

- `src/app/api/cli-tools/hermes-settings/route.js` (`GET`,
  `checkHermesInstalled`, `getProfileParam`, `resolveHome`, `readConfigYaml`)
- `src/app/api/cli-tools/hermes-settings/hermesYaml.js` (`parseModelBlock`,
  `parseDelegationBlock`, `parseAuxRoles`, `parseSttBlock`,
  `hasYurRouterConfig`, `isYurRouterStt`, `stripYamlQuotes`)
- `src/app/api/cli-tools/hermes-settings/hermesProfiles.js`
  (`resolveHermesHome`, `dirExists`, `isValidProfileName`,
  `PROFILE_NAME_RE`, `getHermesRoot`, `getProfilesRoot`)

## Semantik route

- Path: `~/.hermes/config.yaml` untuk profil default;
  `~/.hermes/profiles/<name>/config.yaml` untuk profil bernama.
- `checkHermesInstalled()`:
  1. `exec("where hermes")` di Windows / `exec("which hermes")` di POSIX;
     sukses -> `installed: true`.
  2. Bila gagal, `fs.access(~/.hermes/config.yaml)`; ada -> `true`; selain
     itu `false`.
- Tidak terpasang:
  `{ installed: false, settings: null, message: "Hermes Agent is not installed" }`
  (urutan kunci persis).
- Profil dari `request.nextUrl.searchParams.get("profile") || null`, lalu
  `.trim()`:
  - kosong atau `"default"` -> profil default, `dir` = `<HOME>/.hermes`,
    `isDefault: true`;
  - selain itu harus cocok `PROFILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/`
    dan `name.toLowerCase() !== "default"`; gagal -> status 400
    `{ error: "Invalid Hermes profile name (letters, digits, - and _ only, max 64 chars)" }`;
  - containment check `path.resolve` -> status 400
    `{ error: "Invalid Hermes profile path" }` (tidak tercapai untuk nama POSIX valid);
  - profil bernama yang direktori `profiles/<name>` tidak ada / bukan
    direktori (`fs.stat().isDirectory()`) -> status 404
    `{ error: 'Hermes profile "<name>" not found' }`.
- `readConfigYaml`: `fs.readFile(configPath, "utf-8")`; `ENOENT` -> `""`;
  error baca lain dilempar -> route menangkap dan menjawab status 500
  `{ error: "Failed to check hermes settings" }`.
  Rust: `ReadText::Missing` -> `""`; error lain / >1 MiB / non-UTF8 /
  lone CR / U+2028 / U+2029 -> fallback Node utuh.
- Terpasang:
  `{ installed: true, profile: { name, dir, isDefault }, settings: { model, delegation, auxiliary, stt }, hasYurRouter, hasYurRouterStt, configPath }`
  (urutan kunci persis).
- `hasYurRouter` = `hasYurRouterConfig(model) || hasYurRouterConfig(delegation) || Object.values(auxiliary).some(hasYurRouterConfig)`.
- `hasYurRouterConfig(cfg)` = `cfg?.base_url` truthy &&
  `cfg.provider === "custom"` &&
  `/localhost|127\.0\.0\.1|0\.0\.0\.0/.test(cfg.base_url)`.
- `hasYurRouterStt` = `isYurRouterStt(stt)` =
  `stt?.provider === "openai" && !!stt?.base_url && stt?.api_key === "${OPENAI_API_KEY}"`.

## Parser (`hermesYaml.js`)

- `parseKeyValues(body)`: untuk key tertentu, regex
  `^[ \t]+<key>:[ \t]*["']?([^"'\r\n]+)["']?` flag `m`; match pertama menang;
  nilai `.trim()`; tidak ada -> `null`.
- `parseModelBlock(yaml)`: `MODEL_BLOCK_RE` =
  `/^model:[ \t]*\r?\n((?:[ \t]+.*\r?\n?|[ \t]*\r?\n)*)/m`;
  tidak cocok -> `null` (termasuk sentinel `model: ""`); selain itu
  `{ default, provider, base_url, api_key }`.
- `parseDelegationBlock(yaml)`: `DELEGATION_BLOCK_RE` =
  `/^delegation:[ \t]*\r?\n((?:[ \t]+.*\r?\n?|[ \t]*\r?\n)*)/m`;
  tidak cocok -> `null`; selain itu `{ model, provider, base_url }`.
- `parseAuxRoles(yaml)`: `AUX_BLOCK_RE` =
  `/^auxiliary:[ \t]*\r?\n((?:(?:[ \t]+.*\r?\n?)|(?:[ \t]*\r?\n))*)/m`;
  tidak cocok -> `{}`. Peran: `subRe` =
  `/^  ([A-Za-z0-9_]+):[ \t]*\r?\n((?:(?:[ \t]{4,}.*\r?\n?)|(?:[ \t]*\r?\n))*)/gm`;
  tiap peran `{ model, provider, base_url }`. Duplikat menimpa value tanpa
  mengubah posisi kunci; `__proto__` tidak masuk `Object.values`/`Object.entries`.
  Urutan kunci object mengikuti aturan JS: kunci indeks array (`0..4294967294`)
  urut numeric lebih dulu, sisanya urutan insertion.
- `parseSttBlock(yaml)`: `STT_BLOCK_RE` =
  `/^stt:[ \t]*\r?\n((?:(?:[ \t]+.*\r?\n?)|(?:[ \t]*\r?\n))*)/m`;
  tidak cocok -> `null`. Baris `^  \S` di-parse dengan
  `^  ([A-Za-z0-9_]+):[ \t]*(.*)$`; nilai non-kosong langsung masuk `direct`
  (dengan `stripYamlQuotes`), nilai kosong menjadikan key itu `current`
  (sub-block head). Bila `current === "openai"` dan baris `^ {4,}\S`,
  di-parse `^ {4,}([A-Za-z0-9_]+):[ \t]*(.*)$` ke `openai` hanya bila nilai
  non-kosong. Hasil `{ enabled, provider, model, base_url, api_key }` dari
  `direct.enabled`, `direct.provider`, `openai.model`, `openai.base_url`,
  `openai.api_key`, masing-masing `?? null`.
- `stripYamlQuotes(value)` =
  `value.replace(/^[ \t]*["']|["'][ \t]*$/g, "").trim()`.

## Edge-case + fallback

Fallback Node utuh (bukan 500 dari Rust) untuk:

- Method selain GET (POST/DELETE/PUT), varian path (kapital, trailing slash,
  subpath, persen-encode), HEAD, header `x-yur-public` ganda, mode publik
  ditolak 404 oleh guard sidecar.
- Error baca selain ENOENT, direktori, file > 1 MiB, non-UTF8.
- Teks dengan lone CR, U+2028, U+2029 (terminator baris JS berbeda).
- `HOME` relatif / tidak ternormalisasi (Windows, absen, dsb).

## Implementasi

- `rust/yur-sidecar/src/cli_profiles.rs`:
  - `AuxRole`, `parse_aux_entries` (menyimpan role + model/provider/base_url;
    `parse_aux_roles` tetap membungkus untuk `hermes-profiles`).
  - `HermesSettingsOutcome`, `SttCfg`, `HermesHome`,
    `js_strip_yaml_quotes`, `parse_stt_kv`, `stt_direct_line`, `stt_sub_line`,
    `parse_stt_block`, `is_yur_router_stt`, `dir_exists`,
    `resolve_hermes_settings_home`, `opt_string`, `model_block_value`,
    `delegation_block_value`, `aux_role_value`, `stt_value`,
    `hermes_settings_response`, `hermes_settings_route_response`.
  - `auxiliary` diurutkan ulang dengan `crate::api::js_ordered` agar urutan
    kunci sama dengan `JSON.stringify` JS.
  - Unit test `hermes_settings_parser_dan_output`.
- `rust/yur-sidecar/src/main.rs`: route GET-only
  `/api/cli-tools/hermes-settings`, `API_BATCH_PATHS`,
  `API_BATCH2_PATHS`, `is_api_batch_path`, `is_proxy_path`, dispatch
  `api_batch2`, test varian/subpath/traversal.
- `rust/yur-sidecar/scripts/golden-api.mjs`: blok Batch #44 (61 check baru),
  total korpus dikunci `EXPECTED_GOLDEN_TOTAL = 2771`; referensi parser
  memakai import hidup `hermesYaml.js` + `hermesProfiles.js`.
- `rust/yur-sidecar/scripts/bench-batch44-fixture.mjs`,
  `bench-batch44.mjs`, `bench-batch44-results-20261225.json`.

## Rencana uji (golden diferensial)

1. Source assert route `hermes-settings`, `hermesYaml.js`, `hermesProfiles.js`.
2. Terpasang via `which hermes` palsu + config default; terpasang via
   `~/.hermes/config.yaml` saja; tidak terpasang; file dihapus -> kembali
   tidak terpasang; config.yaml direktori saja -> terpasang lalu fallback.
3. Output default persis referensi + urutan kunci; body byte-identik
   `JSON.stringify(referensi)`; query lain diabaikan; `?profile=`,
   `?profile=default`, `?profile=coder`, trim/encoding, query duplikat ambil
   pertama; anon 401 + `Vary: Origin`; CLI token; `requireLogin=false`
   lokal 200 / origin asing 401.
4. Profil: dir ada tanpa config -> ENOENT; dir bukan direktori -> 404;
   tidak ada -> 404; nama 64 char lolos nama lalu 404; nama 65 char 400;
   invalid (spasi, slash, traversal, `__proto__`, `DEFAULT`) -> 400 pesan
   persis.
5. Varian isi yang tetap di Rust: empty; `model: ""`; `model:` tanpa
   newline; hanya provider top-level; aux-only yurrouter; delegation-only
   yurrouter; STT bukan yurrouter; STT yurrouter; STT valueless openai lalu
   baris lain; STT direct key kosong; aux numerik + duplikat; CRLF; tanpa
   newline akhir.
6. Fallback Node: file > 1 MiB, non-UTF8, direktori, lone CR, U+2028,
   U+2029; jumlah fallback tepat; pulih sesudah fallback; HOME relatif pada
   sidecar terpisah juga fallback Node.
7. Varian method/path: POST, DELETE, PUT, kapital, trailing slash, subpath,
   persen-encode, HEAD, header `x-yur-public` ganda -> fallback.
8. Mode publik: route 404 sebelum handler.
9. Differential fuzz 600 kasus YAML acak + 600 kasus dengan `which hermes`
   palsu lawan fungsi JS hidup: `mismatches=0`, `fallbackHits=0`.

## Verifikasi

- `cargo fmt -- --check` -> 0
- `cargo clippy --offline --all-targets -- -D warnings` -> 0
- `cargo test --offline` -> `216 passed; 0 failed`
- `cargo build --offline --release` -> 0
- Golden release:
  `node rust/yur-sidecar/scripts/golden-api.mjs rust/yur-sidecar/target/release/yur-sidecar`
  -> `golden-api: 2771/2771 pass`
- `git diff --check` -> 0
- Bench Node vs Rust 5 round interleaved, HTTP hop penuh, respons byte-identik
  867 B sha256
  `6d57a08eb389e454440e5172b15cdf10d11b4cd54890270adad7cc34344c574d`
  (`bench-batch44-results-20261225.json`):
  - c=1: Node 116,0 rps, p50 8,12 ms, p95 12,57 ms, p99 14,69 ms,
    CPU/req 5,230 ms, RSS median 571.716 KB; Rust 568,1 rps, p50 1,72 ms,
    p95 2,17 ms, p99 2,76 ms, CPU/req 0,405 ms, RSS median 16.128 KB.
    Delta: rps 4,90x; p50 0,21x; p95 0,17x; p99 0,19x; CPU 0,08x.
  - c=8: Node 135,2 rps, p50 57,21 ms, p95 86,73 ms, p99 100,26 ms,
    CPU/req 4,793 ms, RSS median 572.240 KB; Rust 2.084,1 rps, p50 3,62 ms,
    p95 5,85 ms, p99 7,34 ms, CPU/req 0,367 ms, RSS median 16.220 KB.
    Delta: rps 15,42x; p50 0,06x; p95 0,07x; p99 0,07x; CPU 0,08x.
  - finalStats: Node RSS/hwm 585.872 KB (~572,1 MB), CPU ticks 13112; Rust
    RSS 16.376 KB (~16,0 MB), hwm 16.572 KB (~16,2 MB), CPU ticks 977; PID
    bench Node 3328009 / Rust 3328011, port 20287 / 20288 (keduanya sudah
    dihentikan setelah bench).
