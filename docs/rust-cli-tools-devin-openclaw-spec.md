# Batch #41: GET /api/cli-tools/devin-settings + openclaw-settings (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; POST/DELETE
and every other method stay on Node through the existing fallback.

## Referensi JS

- `src/app/api/cli-tools/devin-settings/route.js`
- `src/app/api/cli-tools/openclaw-settings/route.js`

## devin-settings

- Kandidat path (POSIX, `isWindows === false`):
  1. `$HOME/.local/share/devin/bin/devin`
  2. `$HOME/.devin/bin/devin`
  3. `$HOME/.local/bin/devin`
  4. `/opt/homebrew/bin/devin`
  5. `/usr/local/bin/devin`
  6. `/usr/bin/devin`
- `checkDevinInstalled()`:
  1. `which devin` sukses -> `{ installed: true, source: "path" }`.
  2. iterasi kandidat berurutan; `fs.access` sukses pertama ->
     `{ installed: true, source: <path kandidat> }`.
  3. selain itu `{ installed: false, source: null }`.
- Tidak terpasang:
  `{ installed: false, message: "Devin CLI is not installed. Install it from https://cli.devin.ai and run `devin auth login`.", installUrl: "https://cli.devin.ai" }`.
- Terpasang:
  `{ installed: true, source, version, message: "Devin CLI detected. Make sure `devin auth login` has been run." }`.
- `version`: jalankan `devin --version` lewat shell; gagal / exit non-zero ->
  `null`. Sukses: `stdout.trim().split("\n")[0] || null` (baris pertama
  setelah trim, string kosong menjadi `null`). Tidak ada file config yang dibaca.
  Seperti `execAsync` Node (`maxBuffer` default 1 MiB per stream), stdout atau
  stderr yang melewati 1 MiB membuat child di-kill dan versi menjadi `null`.

## openclaw-settings

- Settings: `$HOME/.openclaw/openclaw.json`.
- Terpasang bila `which openclaw` sukses atau path settings dapat diakses
  (`fs.access`), sama seperti route.
- Tidak terpasang:
  `{ installed: false, settings: null, message: "Open Claw CLI is not installed" }`.
- `readSettings()`: baca UTF-8, strip trailing comma JSONC dengan regex
  `/,(\s*[}\]])/g` (sama dengan `strip_trailing_commas`), lalu `JSON.parse`.
  File hilang / error baca / JSON rusak -> `null` (bukan 500).
- `hasYurRouterConfig(settings)`:
  `!!settings?.models?.providers?.["yurrouter"]` dengan guard JS asli
  `if (!settings || !settings.models || !settings.models.providers) return false;`.
- `agentList = settings?.agents?.list || []` (nilai falsy -> `[]`; list
  truthy yang bukan array membuat `.map` melempar TypeError -> route 500 ->
  sidecar fallback Node utuh).
- Setiap `agent` di `agentList`:
  - `agentModel = agent.agentDir ? await readAgentModel(agent.agentDir) : null`.
  - `readAgentModel(agentDir)`:
    `path.join(agentDir, "models.json")`, baca UTF-8, `JSON.parse` polos,
    `data?.providers?.["yurrouter"]?.models?.[0]?.id || null`. Error apa pun
    (termasuk `path.join` pada agentDir non-string) -> `null`.
  - `resolveAgentModel(m)`: string -> string; object truthy (termasuk array)
    -> `m.primary ?? ""`; selain itu `""`.
  - Output agent: `{ ...agent, model: resolveAgentModel(agent.model), currentModel: agentModel }`
    (key lama tetap di posisinya, `model` ditimpa di posisi lama jika ada,
    jika tidak ada ditambahkan sebelum `currentModel`).
- Respons terpasang:
  `{ installed: true, settings, agents: enrichedAgents, hasYurRouter, settingsPath }`.

## Guard & fallback Rust

Sama dengan batch cli-tools sebelumnya: guard auth, CLI token, mode publik,
method selain GET, varian path (kapital, trailing slash, subpath,
persen-encode), HEAD, header ganda (`cookie`, `x-9r-cli-token`,
`x-yur-public`, `host`, `origin`), dan header non-UTF8 semuanya tetap
ditangani seperti route JS / fallback Node.

Nilai yang tidak bisa dicerminkan persis menghasilkan `None` -> fallback utuh
ke Node, termasuk: HOME relatif/non-UTF8/Windows, file settings/agent >1 MiB,
non-UTF8, direktori/FIFO, angka yang format serde-nya beda dari
`JSON.stringify` JS (`1.0`, `1e20`, `-0`), integer di luar safe JS, lone
surrogate, kedalaman JSON >100, list agent truthy bukan array, elemen agent
non-object (mis. `null` -> TypeError di JS), dan `agentDir` string relatif
(parity cwd tidak dijamin) atau non-UTF8. `agentDir` truthy non-string tetap
menjadi `currentModel: null` karena `path.join` ada di dalam `try/catch`
`readAgentModel`.

## Pengujian

- Unit test Rust di `rust/yur-sidecar/src/cli_settings.rs`.
- Golden diferensial di `rust/yur-sidecar/scripts/golden-api.mjs` (total
  dikunci di `EXPECTED_GOLDEN_TOTAL`, disinkronkan dengan
  `docs/rust-parity-ledger.md`).
- Bench Node vs Rust real di `rust/yur-sidecar/scripts/bench-batch41.mjs`
  dengan fixture `bench-batch41-fixture.mjs`; hasil tracked di
  `rust/yur-sidecar/scripts/bench-batch41-results-20261225.json`.
