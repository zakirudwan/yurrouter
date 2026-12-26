// Fixture Bench Batch #47 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - HOME berisi config untuk 19 CLI tool yang digabung oleh
//     GET /api/cli-tools/all-statuses (claude, codex, opencode, droid,
//     openclaw, hermes, cowork, cline, kilo, deepseek-tui, jcode,
//     grok-build, devin, pi, omp, crush, forge, smelt, codewhale).
//   - bin dir berisi binary palsu tiap tool (devin mencetak versi).
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan HOME/PATH yang sama untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch47-fixture.mjs \
//     /tmp/bench47/data/db/data.sqlite /tmp/bench47/home /tmp/bench47/bin

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const home = process.argv[3];
const bindir = process.argv[4];
if (!dbfile || !home || !bindir) {
  console.error("usage: node bench-batch47-fixture.mjs <path-ke-data.sqlite> <home-dir> <bin-dir>");
  process.exit(2);
}

const db = new DatabaseSync(dbfile);
db.exec(
  "PRAGMA journal_mode = WAL; DELETE FROM settings; " +
  "INSERT INTO settings (id, data) VALUES (1, '{\"requireLogin\":false}');",
);
db.exec("CREATE TABLE IF NOT EXISTS kv (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key));");
const setKv = db.prepare("INSERT OR REPLACE INTO kv VALUES ('yur', ?, ?)");
setKv.run("sessionVersion", "3");
setKv.run("revokedSessions", "{}");

const HERMES47 = [
  "model:",
  '  default: "openai/gpt"',
  '  provider: "custom"',
  '  base_url: "http://localhost:20129/v1"',
  "  api_key: ${OPENAI_API_KEY}",
  "",
  "delegation:",
  '  model: "openai/mini"',
  '  provider: "custom"',
  '  base_url: "http://127.0.0.1:20129/v1"',
  "",
  "auxiliary:",
  "  10:",
  '    model: "openai/ten"',
  "    provider: custom",
  '    base_url: "http://0.0.0.0:20129/v1"',
  "  2:",
  '    model: "openai/two"',
  "    provider: other",
  '    base_url: "http://example.com/v1"',
  "  vision:",
  '    model: "openai/vision"',
  "    provider: custom",
  '    base_url: "http://localhost:20129/v1"',
  "",
  "stt:",
  '  enabled: "true"',
  '  provider: "openai"',
  "  openai:",
  '    model: "groq/whisper-large-v3"',
  '    base_url: "http://127.0.0.1:20129/v1"',
  "    api_key: ${OPENAI_API_KEY}",
  "",
].join("\n");

const DEEPSEEK47 = [
  "# YurRouter config",
  'provider = "openai"',
  '10 = "ten"',
  '2 = "two"',
  "",
  "[providers.openai]",
  'base_url = "http://localhost:20129/v1"',
  'api_key = "fixture-api-key"',
  'model = "deepseek-chat"',
  "",
].join("\n");

const JCODE47 = [
  "# Jcode config",
  '"10" = "sepuluh"',
  '"2" = "dua"',
  "[providers.alpha]",
  'type = "openai-compatible"',
  'base_url = "https://api.example.invalid/v1"',
  "[providers.beta]",
  'base_url = "http://localhost:20129/v1"',
  "[providers.gamma]",
  'base_url = "http://127.0.0.1:20129/v1"',
  'extra = { nested = [true, { k = "v" }], num = 1.0 }',
  "",
].join("\n");

const GROK47 = [
  "# YurRouter grok config",
  "[models]",
  'default = "yurrouter"',
  "",
  "[subagents.models]",
  'general-purpose = "yurrouter-general-purpose"',
  'explore = "lain"',
  'plan = "yurrouter-plan"',
  "",
  "[model.yurrouter]",
  'model = "openai/gpt"',
  'base_url = "http://localhost:20129/v1"',
  'name = "YurRouter"',
  'api_key = "fixture-api-key"',
  'api_backend = "chat_completions"',
  "context_window = 128000",
  "",
  "[model.yurrouter-general-purpose]",
  'model = "openai/mini"',
  'base_url = "http://127.0.0.1:1/v1"',
  "context_window = 32000.5",
  "",
  "[model.yurrouter-plan]",
  'model = "openai/plan"',
  'base_url = ""',
  "",
].join("\n");

const CODEWHALE47 = [
  "# CodeWhale config - managed by YurRouter",
  '"2" = "dua"',
  '"10" = "sepuluh"',
  "[tools]",
  "enabled = true",
  "[openai]",
  'base_url = "http://localhost:20129/v1"',
  'api_key = "fixture-api-key"',
  'model = "yurrouter/model"',
  "[nested]",
  "a.b = 1",
  "nums = [1, 1.0, 1.5, 1e3, -0.0, 0x10, 0o7, 0b101, 1_000]",
  'inline = { x = 1, y = { "2" = "b", "1" = "a" } }',
  'esc = "tab\\there\\u00e9"',
  "lit = 'raw\\path'",
  'ml = """',
  "line1",
  'line2"""',
  "[[servers]]",
  'name = "satu"',
  "[[servers]]",
  'name = "dua"',
  "",
].join("\n");

const FORGE47 = [
  "# Forge config",
  'model = "forge-model"',
  '"10" = 10',
  '"2" = 2',
  "[models.default]",
  'provider = "yurrouter"',
  'base_url = "http://localhost:20129/v1"',
  "[providers]",
  "[providers.yurrouter]",
  'type = "openai"',
  "a.b.c = 3",
  "a.b.d = 4",
  "",
].join("\n");

const files = {
  ".claude/settings.json": `{
  "env": { "ANTHROPIC_BASE_URL": "http://localhost:20129/v1", "ANTHROPIC_AUTH_TOKEN": "fixture-api-key", },
  "permissions": { "allow": ["Bash", "Read",], },
  "number": 12.5,
}`,
  ".claude.json": `{
  "mcpServers": {
    "exa": { "type": "http", "url": "https://mcp.exa.ai/mcp", },
    "other": { "type": "stdio" },
  },
}`,
  ".codex/config.toml": "model = \"gpt-5\"\n"
    + "model_provider = \"yurrouter\"\n"
    + "[model_providers.yurrouter]\n"
    + "name = \"YurRouter\"\n"
    + "base_url = \"http://localhost:20129/v1\"\n",
  ".config/opencode/opencode.json": `{
  "provider": {
    "yurrouter": {
      "models": { "10": {}, "2": {}, "m1": {} },
      "options": { "baseURL": "http://localhost:20129/v1", },
    },
  },
  "model": "yurrouter/m1",
  "editor": { "b": 1, "2": 2, "a": 3 },
}`,
  ".factory/settings.json": `{
  "customModels": [
    { "id": "custom:YurRouter-0", "model": "m-47",
      "nested": { "b": 1, "2": 2, "a": 3 }, },
  ],
  "theme": "dark",
}`,
  ".openclaw/openclaw.json": JSON.stringify({
    "10": "ten",
    "2": "two",
    models: {
      providers: {
        yurrouter: { baseUrl: "http://localhost:20129/v1" },
        openai: { baseUrl: "https://api.example/v1" },
      },
    },
    agents: { list: [{ id: "a", model: "yurrouter/plain" }] },
  }),
  ".hermes/config.yaml": HERMES47,
  ".config/Claude-3p/configLibrary/_meta.json": '{"appliedId": "id-1",}',
  ".config/Claude-3p/configLibrary/id-1.json": `{
  "inferenceProvider": "gateway",
  "inferenceGatewayBaseUrl": "http://localhost:20129/v1",
  "inferenceModels": ["model-a", {"name": "model-b"}],
  "managedMcpServers": [
    {"name": "exa", "url": "https://mcp.exa.ai/mcp", "transport": "http", "oauth": 0},
  ],
  "nested": {"10": "a", "2": "b"},
}`,
  ".cline/data/globalState.json": `{
  "openAiModelId": "model-47",
  "actModeApiProvider": "openai",
  "planModeApiProvider": "anthropic",
  "openAiBaseUrl": "http://127.0.0.1:20129",
  "other": 1,
}`,
  ".local/share/kilo/auth.json": `{
  "10": "idx",
  "2": "idx2",
  "openai-compatible": {
    "baseUrl": "http://localhost:20129/v1",
    "apiKey": "fixture-api-key",
  },
  "yurrouter": { "baseURL": "https://api.example/v1", },
}`,
  ".deepseek/config.toml": DEEPSEEK47,
  ".jcode/config.toml": JCODE47,
  ".grok/config.toml": GROK47,
  ".pi/agent/models.json": '{"10":"ten","2":"two","providers":{"yurrouter":{"baseUrl":"http://localhost:20129/v1"},"other":{"baseUrl":"https://api.example/v1"}},"nested":{"b":1,"2":2,"a":3}}',
  ".omp/agent/models.yml": "providers:\n  yurrouter:\n    baseUrl: http://localhost:20129/v1\n  other:\n    baseUrl: http://example.invalid/v1\n",
  ".config/crush/crush.json": '{"10":"ten","2":"two","providers":{"yurrouter":{"base_url":"http://localhost:20129/v1"},"openai":{"type":"openai-compat"}},"nested":{"b":1,"2":2,"a":3}}',
  ".forge/config.toml": FORGE47,
  ".smelt/config.json": '{"10":"ten","2":"two","_managedBy":"other","baseUrl":"http://localhost:20129/v1","nested":{"b":1,"2":2,"a":3}}',
  ".codewhale/config.toml": CODEWHALE47,
};

for (const [rel, content] of Object.entries(files)) {
  const file = path.join(home, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

fs.mkdirSync(bindir, { recursive: true });
for (const name of ["claude", "codex", "opencode", "droid", "openclaw",
  "hermes", "cline", "kilo", "deepseek", "jcode", "grok", "pi", "omp",
  "crush", "forge", "smelt", "codewhale"]) {
  fs.writeFileSync(path.join(bindir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}
fs.writeFileSync(path.join(bindir, "devin"),
  "#!/bin/sh\nprintf '  v1.2.3  \\nsecond line\\n'\n", { mode: 0o755 });

let totalBytes = 0;
for (const content of Object.values(files)) totalBytes += content.length;
console.log(
  "fixture ok",
  Object.keys(files).length,
  totalBytes,
  path.join(home, ".codewhale", "config.toml"),
  bindir,
  db.prepare("select count(*) c from kv").get().c,
);
db.close();
