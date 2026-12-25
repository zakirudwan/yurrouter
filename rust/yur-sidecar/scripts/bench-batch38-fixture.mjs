// Fixture Bench Batch #38 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - HOME/.config/Code/User/chatLanguageModels.json (JSONC trailing comma:
//     array berisi entri Other + entri YurRouter dengan models id/url,
//     nested kunci array-index, 60 field ekstra di entri YurRouter, plus
//     60 entri Other tambahan di array)
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan HOME + PATH yang sama untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch38-fixture.mjs \\
//     /tmp/bench38/data/db/data.sqlite /tmp/bench38/home

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const home = process.argv[3];
if (!dbfile || !home) {
  console.error("usage: node bench-batch38-fixture.mjs <path-ke-data.sqlite> <home-dir>");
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

const entryExtra = [];
for (let i = 0; i < 60; i++) {
  entryExtra.push(`    "copilotKey${String(i).padStart(2, "0")}": {
      "enabled": ${i % 2 === 0},
      "label": "copilot-${i}",
    },`);
}
const otherEntries = [];
for (let i = 0; i < 60; i++) {
  otherEntries.push(`  {
    "name": "Provider-${i}",
    "models": [{ "id": "model-${i}", "url": "https://example.invalid/${i}" }],
    "meta": { "b": 1, "2": 2, "a": 3 },
  },`);
}
const models = [];
for (let i = 0; i < 10; i++) {
  models.push(`      {
        "id": "yurrouter/model-${i}",
        "name": "YurRouter Model ${i}",
        "url": "http://localhost:20129/v1/chat/completions",
      },`);
}
const copilotJson = `[
${otherEntries.join("\n")}
  {
    "10": "index-ten",
    "2": "index-two",
    "name": "YurRouter",
    "vendor": "azure",
    "models": [
${models.join("\n")}
    ],
    "nested": { "b": 1, "2": 2, "a": 3 },
${entryExtra.join("\n")}
  },
]`;
const copilotPath = path.join(home, ".config", "Code", "User", "chatLanguageModels.json");
fs.mkdirSync(path.dirname(copilotPath), { recursive: true });
fs.writeFileSync(copilotPath, copilotJson);

console.log(
  "fixture ok",
  JSON.parse(copilotJson.replace(/,(\s*[}\]])/g, "$1")).length,
  db.prepare("select count(*) c from kv").get().c,
);
db.close();
