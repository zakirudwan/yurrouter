// Fixture Bench Batch #44 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - HOME/.hermes/config.yaml: YAML ~20 KB dengan blok model (default,
//     provider custom, base_url localhost:20129), delegation, auxiliary
//     (termasuk role integer + vision), stt (provider openai + openai
//     base_url/api_key ${OPENAI_API_KEY}), ditambah 200 section profil
//     lain berisi key quoted, angka, komentar, dsb.
//   - HOME/bin-bin/hermes: executable `exit 0` (deteksi via `which hermes`)
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan HOME + PATH yang sama untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch44-fixture.mjs \
//     /tmp/bench44/data/db/data.sqlite /tmp/bench44/home

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const home = process.argv[3];
if (!dbfile || !home) {
  console.error("usage: node bench-batch44-fixture.mjs <path-ke-data.sqlite> <home-dir>");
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

// Hermes Agent config.yaml (~20 KB)
const hermesLines = [
  "# Hermes Agent config fixture Batch #44",
  "model:",
  '  default: "openai/gpt-5"',
  '  provider: "custom"',
  '  base_url: "http://localhost:20129/v1"',
  "  api_key: ${OPENAI_API_KEY}",
  "",
  "delegation:",
  '  model: "openai/gpt-5-mini"',
  '  provider: "custom"',
  '  base_url: "http://127.0.0.1:20129/v1"',
  "",
  "auxiliary:",
  "  10:",
  '    model: "openai/gpt-5-nano"',
  "    provider: custom",
  '    base_url: "http://0.0.0.0:20129/v1"',
  "  2:",
  '    model: "openai/gpt-5"',
  "    provider: other",
  '    base_url: "https://example.invalid/v1"',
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
];
for (let i = 0; i < 200; i++) {
  const sid = String(i).padStart(3, "0");
  hermesLines.push(`# section ${sid}`);
  hermesLines.push(`profile_${sid}:`);
  hermesLines.push(`  model: "profile-model-${i}"`);
  hermesLines.push(`  display_name: "Profile ${sid}"`);
  hermesLines.push(`  base_url: "https://example.invalid/${sid}/v1"`);
  hermesLines.push(`  api_key: "sk-profile-${sid}"`);
  hermesLines.push(`  enabled: ${i % 2 === 0}`);
  hermesLines.push(`  note: "${"x".repeat(64)}-${i}"`);
  hermesLines.push("");
}
const hermesConfig = hermesLines.join("\n");
const hermesPath = path.join(home, ".hermes", "config.yaml");
fs.mkdirSync(path.dirname(hermesPath), { recursive: true });
fs.writeFileSync(hermesPath, hermesConfig);

const binDir = path.join(home, "bin-bin");
fs.mkdirSync(binDir, { recursive: true });
fs.writeFileSync(path.join(binDir, "hermes"), "#!/bin/sh\nexit 0\n", {
  mode: 0o755,
});

console.log(
  "fixture ok",
  hermesConfig.length,
  hermesPath,
  path.join(binDir, "hermes"),
  db.prepare("select count(*) c from kv").get().c,
);
db.close();
