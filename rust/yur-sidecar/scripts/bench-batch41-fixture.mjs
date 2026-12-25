// Fixture Bench Batch #41 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - HOME/.openclaw/openclaw.json: JSON ~28 KB, models.providers
//     (60 provider + yurrouter), agents.list 10 agent dengan model
//     string/object, kunci integer-like, nested, 60 field extra
//   - HOME/.openclaw/agents/<i>/models.json: models.providers.yurrouter
//     .models[0].id = "local/agent-<i>"
//   - HOME/bin-bin/devin: executable mencetak versi; openclaw: `exit 0`
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan HOME + PATH yang sama untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch41-fixture.mjs \
//     /tmp/bench41/data/db/data.sqlite /tmp/bench41/home

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const home = process.argv[3];
if (!dbfile || !home) {
  console.error("usage: node bench-batch41-fixture.mjs <path-ke-data.sqlite> <home-dir>");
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

const agentDirs = [];
for (let i = 0; i < 10; i++) {
  const dir = path.join(home, `.openclaw/agents/agent-${i}`);
  agentDirs.push(dir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "models.json"),
    JSON.stringify({
      providers: {
        yurrouter: {
          baseUrl: "http://localhost:20129/v1",
          models: [
            {
              id: `local/agent-${i}`,
              name: `Agent ${i}`,
              nested: { b: 1, "2": 2, a: 3 },
            },
            { id: `other/agent-${i}` },
          ],
        },
        openai: { baseUrl: "https://api.example/v1" },
      },
    }),
  );
}

const providers = {};
for (let i = 0; i < 60; i++) {
  const id = `provider-${String(i).padStart(2, "0")}`;
  providers[id] = {
    type: "openai-compat",
    baseUrl: `https://example.invalid/${id}/v1`,
    apiKey: `dummy-key-${i}`,
    models: [
      { id: `model-${i}-a`, name: `Model ${i} A`, contextWindow: 128000 },
      { id: `model-${i}-b`, name: `Model ${i} B`, contextWindow: 64000 },
    ],
  };
}
providers.yurrouter = {
  type: "openai-compat",
  baseUrl: "http://localhost:20129/v1",
  apiKey: "dummy-local",
  models: [{ id: "local/default", name: "Local Default", contextWindow: 200000 }],
};

const cfg = {
  "10": "index-ten",
  "2": "index-two",
  models: { providers },
  agents: {
    list: Array.from({ length: 10 }, (_, i) => ({
      id: `agent-${i}`,
      name: `Agent ${i}`,
      model: i % 2 === 0
        ? { primary: `yurrouter/local/agent-${i}`, fallbacks: ["openai/gpt-x"] }
        : `yurrouter/local/agent-${i}`,
      agentDir: agentDirs[i],
      nested: { b: 1, "2": 2, a: 3, deep: { z: true, a: null } },
    })),
    defaults: {
      model: { primary: "yurrouter/local/default" },
      models: { "yurrouter/local/default": { alias: "local" } },
    },
  },
  nested: { b: 1, "2": 2, a: 3, deep: { z: true, a: null } },
  list: Array.from({ length: 20 }, (_, i) => ({
    id: `entry-${i}`,
    url: `http://localhost:20129/v1/chat/${i}`,
    enabled: i % 2 === 0,
  })),
};
for (let i = 0; i < 60; i++) {
  cfg[`extraKey${String(i).padStart(2, "0")}`] = {
    enabled: i % 2 === 0,
    label: `extra-${i}`,
    note: `payload-${"x".repeat(120)}-${i}`,
  };
}

const settingsJson = JSON.stringify(cfg);
const settingsPath = path.join(home, ".openclaw", "openclaw.json");
fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
fs.writeFileSync(settingsPath, settingsJson);

const binDir = path.join(home, "bin-bin");
fs.mkdirSync(binDir, { recursive: true });
fs.writeFileSync(
  path.join(binDir, "devin"),
  "#!/bin/sh\nprintf '  devin 1.2.3  \\nsecond line\\n'\n",
  { mode: 0o755 },
);
fs.writeFileSync(path.join(binDir, "openclaw"), "#!/bin/sh\nexit 0\n", {
  mode: 0o755,
});

console.log(
  "fixture ok",
  settingsJson.length,
  Object.keys(providers).length,
  agentDirs.length,
  db.prepare("select count(*) c from kv").get().c,
  settingsPath,
  path.join(binDir, "devin"),
);
db.close();
