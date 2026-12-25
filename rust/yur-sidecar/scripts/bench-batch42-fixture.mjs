// Fixture Bench Batch #42 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - HOME/.codex/config.toml: TOML ~20 KB dengan model_provider =
//     "yurrouter", [model_providers.yurrouter], banyak section/komentar
//   - HOME/.deepseek/config.toml: TOML ~20 KB dengan provider = "openai",
//     [providers.openai] base_url localhost, 200 section berisi key nilai
//     quoted/unquoted, key integer-like, komentar, duplikat section
//   - HOME/bin-bin/codex + deepseek: executable `exit 0`
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan HOME + PATH yang sama untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch42-fixture.mjs \
//     /tmp/bench42/data/db/data.sqlite /tmp/bench42/home

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const home = process.argv[3];
if (!dbfile || !home) {
  console.error("usage: node bench-batch42-fixture.mjs <path-ke-data.sqlite> <home-dir>");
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

// Codex config.toml (~20 KB)
const codexLines = [
  "# Codex config fixture Batch #42",
  'model = "gpt-5-codex"',
  'model_provider = "yurrouter"',
  'approval_policy = "on-request"',
  "",
  "[model_providers.yurrouter]",
  'name = "YurRouter"',
  'base_url = "http://localhost:20129/v1"',
  'wire_api = "responses"',
  "",
];
for (let i = 0; i < 200; i++) {
  codexLines.push(`# section ${i}`);
  codexLines.push(`[profiles.profile_${String(i).padStart(3, "0")}]`);
  codexLines.push(`model = "profile-model-${i}"`);
  codexLines.push(`provider = "${i % 3 === 0 ? "yurrouter" : "openai"}"`);
  codexLines.push(`note = "${"x".repeat(64)}-${i}"`);
  codexLines.push(`enabled = ${i % 2 === 0}`);
  codexLines.push("");
}
const codexConfig = codexLines.join("\n");
const codexPath = path.join(home, ".codex", "config.toml");
fs.mkdirSync(path.dirname(codexPath), { recursive: true });
fs.writeFileSync(codexPath, codexConfig);

// DeepSeek TUI config.toml (~20 KB)
const deepseekLines = [
  "# DeepSeek TUI config fixture Batch #42",
  'provider = "openai"',
  '10 = "index-ten"',
  '2 = "index-two"',
  'theme = "dark"',
  "",
  "[providers.openai]",
  'base_url = "http://localhost:20129/v1"',
  'api_key = "sk-fixture-local"',
  'model = "deepseek-chat"',
  "temperature = 0.2",
  "",
];
for (let i = 0; i < 200; i++) {
  const sid = String(i).padStart(3, "0");
  deepseekLines.push(`[providers.extra_${sid}]`);
  deepseekLines.push(`base_url = "https://example.invalid/${sid}/v1"`);
  deepseekLines.push(`label = "Provider ${sid}"`);
  deepseekLines.push(`retries = ${i % 5}`);
  deepseekLines.push(`note = "${"y".repeat(64)}-${i}"`);
  deepseekLines.push("");
  // key integer-like di dalam section
  deepseekLines.push(`[features.${sid}]`);
  deepseekLines.push(`10 = "ten-${sid}"`);
  deepseekLines.push(`2 = "two-${sid}"`);
  deepseekLines.push(`enabled = ${i % 2 === 0}`);
}
// Duplikat section: assignment harus menambah key ke section yang sama.
deepseekLines.push("[providers.openai]");
deepseekLines.push("extra_mode = \"local\"");
const deepseekConfig = deepseekLines.join("\n");
const deepseekPath = path.join(home, ".deepseek", "config.toml");
fs.mkdirSync(path.dirname(deepseekPath), { recursive: true });
fs.writeFileSync(deepseekPath, deepseekConfig);

const binDir = path.join(home, "bin-bin");
fs.mkdirSync(binDir, { recursive: true });
fs.writeFileSync(path.join(binDir, "codex"), "#!/bin/sh\nexit 0\n", {
  mode: 0o755,
});
fs.writeFileSync(path.join(binDir, "deepseek"), "#!/bin/sh\nexit 0\n", {
  mode: 0o755,
});

console.log(
  "fixture ok",
  codexConfig.length,
  deepseekConfig.length,
  codexPath,
  deepseekPath,
  path.join(binDir, "codex"),
  db.prepare("select count(*) c from kv").get().c,
);
db.close();
