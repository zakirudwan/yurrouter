// Fixture Bench Batch #36 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - HOME/.local/share/kilo/auth.json (JSONC trailing comma, 60+ provider,
//     kunci array-index "2"/"10", openai-compatible baseUrl localhost)
//   - HOME/.cline/data/globalState.json (JSONC trailing comma, 4 field
//     respons + 120 field ekstra globalState)
//   - bin palsu `kilo` + `cline` (checkInstalled `which` sukses)
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan HOME + PATH yang sama untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch36-fixture.mjs \
//     /tmp/bench36/data/db/data.sqlite /tmp/bench36/home

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const home = process.argv[3];
if (!dbfile || !home) {
  console.error("usage: node bench-batch36-fixture.mjs <path-ke-data.sqlite> <home-dir>");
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

// Kilo auth.json: campuran provider + kunci integer-like + trailing comma.
const authLines = [];
for (let i = 0; i < 60; i++) {
  authLines.push(`  "provider-${String(i).padStart(2, "0")}": {
    "type": "api-key",
    "apiKey": "sk-bench-36-${i}",
    "baseUrl": "https://api.provider-${i}.example/v1",
    "model": "model-${i % 17}",
  },`);
}
const authJson = `{
  "10": "index-ten",
  "2": "index-two",
  "openai-compatible": {
    "type": "api-key",
    "apiKey": "sk-bench-yurrouter",
    "baseUrl": "http://localhost:20129/v1",
    "model": "yurrouter/auto",
  },
${authLines.join("\n")}
  "yurrouter": {
    "baseURL": "http://127.0.0.1:20129/v1",
  },
}`;
const kiloPath = path.join(home, ".local", "share", "kilo", "auth.json");
fs.mkdirSync(path.dirname(kiloPath), { recursive: true });
fs.writeFileSync(kiloPath, authJson);

// Cline globalState.json: 4 field respons di tengah field ekstra globalState.
const extraLines = [];
for (let i = 0; i < 120; i++) {
  extraLines.push(`  "globalStateKey${String(i).padStart(3, "0")}": {
    "enabled": ${i % 2 === 0},
    "label": "state-${i}",
  },`);
}
const globalStateJson = `{
${extraLines.slice(0, 60).join("\n")}
  "openAiModelId": "yurrouter/auto",
  "actModeApiProvider": "openai",
  "planModeApiProvider": "anthropic",
  "openAiBaseUrl": "http://127.0.0.1:20129",
${extraLines.slice(60).join("\n")}
}`;
const clinePath = path.join(home, ".cline", "data", "globalState.json");
fs.mkdirSync(path.dirname(clinePath), { recursive: true });
fs.writeFileSync(clinePath, globalStateJson);

// Fake `kilo` + `cline` untuk `which` di checkInstalled.
const binDir = path.join(path.dirname(home), "bin");
fs.mkdirSync(binDir, { recursive: true });
for (const name of ["kilo", "cline"]) {
  fs.writeFileSync(path.join(binDir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}

console.log(
  "fixture ok",
  Object.keys(JSON.parse(authJson.replace(/,(\s*[}\]])/g, "$1"))).length,
  Object.keys(JSON.parse(globalStateJson.replace(/,(\s*[}\]])/g, "$1"))).length,
  db.prepare("select count(*) c from kv").get().c,
);
db.close();
