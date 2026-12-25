// Fixture Bench Batch #37 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - HOME/.factory/settings.json (JSONC trailing comma, customModels
//     YurRouter, nested kunci array-index, 60 field ekstra)
//   - HOME/.config/opencode/opencode.json (JSONC trailing comma,
//     provider.yurrouter.models 60+ model + kunci array-index,
//     options.baseURL localhost, model yurrouter/..., nested kunci
//     array-index, 60 field ekstra)
//   - bin palsu `droid` + `opencode` (checkInstalled `which` sukses)
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan HOME + PATH yang sama untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch37-fixture.mjs \
//     /tmp/bench37/data/db/data.sqlite /tmp/bench37/home

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const home = process.argv[3];
if (!dbfile || !home) {
  console.error("usage: node bench-batch37-fixture.mjs <path-ke-data.sqlite> <home-dir>");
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

// Droid settings.json: customModels YurRouter + nested kunci integer-like +
// trailing comma + field ekstra.
const droidExtra = [];
for (let i = 0; i < 60; i++) {
  droidExtra.push(`  "droidKey${String(i).padStart(2, "0")}": {
    "enabled": ${i % 2 === 0},
    "label": "droid-${i}",
  },`);
}
const droidJson = `{
  "10": "index-ten",
  "2": "index-two",
  "customModels": [
    {
      "id": "custom:YurRouter-0",
      "model": "yurrouter/auto",
      "nested": { "b": 1, "2": 2, "a": 3 },
      "baseUrl": "http://localhost:20129/v1",
    },
  ],
  "theme": "dark",
${droidExtra.join("\n")}
}`;
const droidPath = path.join(home, ".factory", "settings.json");
fs.mkdirSync(path.dirname(droidPath), { recursive: true });
fs.writeFileSync(droidPath, droidJson);

// OpenCode config: provider.yurrouter.models banyak model + options.baseURL +
// nested kunci integer-like + trailing comma.
const modelLines = [];
for (let i = 0; i < 60; i++) {
  modelLines.push(`      "provider/model-${String(i).padStart(2, "0")}": {
        "name": "Model ${i}",
        "limit": { "context": ${8000 + i * 1000}, "output": 4096 },
      },`);
}
const opencodeExtra = [];
for (let i = 0; i < 60; i++) {
  opencodeExtra.push(`  "opencodeKey${String(i).padStart(2, "0")}": {
    "enabled": ${i % 2 === 0},
    "label": "opencode-${i}",
  },`);
}
const opencodeJson = `{
  "provider": {
    "yurrouter": {
      "name": "YurRouter",
      "models": {
        "10": { "name": "index-ten" },
        "2": { "name": "index-two" },
${modelLines.join("\n")}
      },
      "options": {
        "baseURL": "http://localhost:20129/v1",
      },
    },
  },
  "model": "yurrouter/provider/model-00",
  "editor": { "b": 1, "2": 2, "a": 3 },
${opencodeExtra.join("\n")}
}`;
const opencodePath = path.join(home, ".config", "opencode", "opencode.json");
fs.mkdirSync(path.dirname(opencodePath), { recursive: true });
fs.writeFileSync(opencodePath, opencodeJson);

// Fake `droid` + `opencode` untuk `which` di checkInstalled.
const binDir = path.join(path.dirname(home), "bin");
fs.mkdirSync(binDir, { recursive: true });
for (const name of ["droid", "opencode"]) {
  fs.writeFileSync(path.join(binDir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}

console.log(
  "fixture ok",
  Object.keys(JSON.parse(droidJson.replace(/,(\s*[}\]])/g, "$1"))).length,
  Object.keys(JSON.parse(opencodeJson.replace(/,(\s*[}\]])/g, "$1"))).length,
  db.prepare("select count(*) c from kv").get().c,
);
db.close();
