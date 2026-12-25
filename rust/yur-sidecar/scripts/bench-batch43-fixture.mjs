// Fixture Bench Batch #43 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - HOME/.grok/config.toml: TOML ~20 KB dengan [models] default,
//     [subagents.models] mapping yurrouter-*, [model.yurrouter] lengkap
//     (model/base_url/name/api_key/api_backend/context_window) +
//     [model.yurrouter-general-purpose] / [model.yurrouter-explore],
//     ditambah 200 section lain berisi key quoted, angka, komentar, dsb.
//   - HOME/bin-bin/grok: executable `exit 0` (deteksi via `which grok`)
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan HOME + PATH yang sama untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch43-fixture.mjs \
//     /tmp/bench43/data/db/data.sqlite /tmp/bench43/home

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const home = process.argv[3];
if (!dbfile || !home) {
  console.error("usage: node bench-batch43-fixture.mjs <path-ke-data.sqlite> <home-dir>");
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

// Grok Build config.toml (~20 KB)
const grokLines = [
  "# Grok Build config fixture Batch #43",
  "[models]",
  'default = "yurrouter"',
  "",
  "[subagents.models]",
  'general-purpose = "yurrouter-general-purpose"',
  'explore = "yurrouter-explore"',
  'plan = "custom-plan"',
  "",
  "[model.yurrouter]",
  'model = "openai/gpt-5"',
  'base_url = "http://localhost:20129/v1"',
  'name = "YurRouter"',
  'description = "Routed via YurRouter gateway"',
  'api_key = "sk-fixture-local"',
  'api_backend = "chat_completions"',
  "context_window = 128000",
  "",
  "[model.yurrouter-general-purpose]",
  'model = "openai/gpt-5-mini"',
  'base_url = "http://localhost:20129/v1"',
  'name = "YurRouter Subagent"',
  'api_backend = "chat_completions"',
  "context_window = 64000",
  "",
  "[model.yurrouter-explore]",
  'model = "openai/gpt-5-nano"',
  'base_url = "http://localhost:20129/v1"',
  'name = "YurRouter Explore"',
  "context_window = 32000.5",
  "",
];
for (let i = 0; i < 200; i++) {
  const sid = String(i).padStart(3, "0");
  grokLines.push(`# section ${sid}`);
  grokLines.push(`[profiles.profile_${sid}]`);
  grokLines.push(`model = "profile-model-${i}"`);
  grokLines.push(`name = "Profile ${sid}"`);
  grokLines.push(`base_url = "https://example.invalid/${sid}/v1"`);
  grokLines.push(`api_key = "sk-profile-${sid}"`);
  grokLines.push(`api_backend = "chat_completions"`);
  grokLines.push(`context_window = ${1000 + i}`);
  grokLines.push(`note = "${"x".repeat(64)}-${i}"`);
  grokLines.push(`enabled = ${i % 2 === 0}`);
  grokLines.push("");
}
const grokConfig = grokLines.join("\n");
const grokPath = path.join(home, ".grok", "config.toml");
fs.mkdirSync(path.dirname(grokPath), { recursive: true });
fs.writeFileSync(grokPath, grokConfig);

const binDir = path.join(home, "bin-bin");
fs.mkdirSync(binDir, { recursive: true });
fs.writeFileSync(path.join(binDir, "grok"), "#!/bin/sh\nexit 0\n", {
  mode: 0o755,
});

console.log(
  "fixture ok",
  grokConfig.length,
  grokPath,
  path.join(binDir, "grok"),
  db.prepare("select count(*) c from kv").get().c,
);
db.close();
