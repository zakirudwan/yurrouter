// Fixture Bench Batch #39 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - HOME/.omp/agent/models.yml: YAML ~14 KB, 60 provider + provider
//     yurrouter (localhost:20129) + localhost:20129 di provider lain
//   - HOME/.smelt/config.json: JSON ~14 KB, 60 field ekstra, kunci
//     integer-like, nested object, array, _managedBy + baseUrl 20129
//   - HOME/bin-bin/omp dan smelt: executable `exit 0` untuk `which`
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan HOME + PATH yang sama untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch39-fixture.mjs \
//     /tmp/bench39/data/db/data.sqlite /tmp/bench39/home

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const home = process.argv[3];
if (!dbfile || !home) {
  console.error("usage: node bench-batch39-fixture.mjs <path-ke-data.sqlite> <home-dir>");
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

// --- OMP models.yml: 60 provider sintetis + yurrouter + localhost:20129.
const ompProviders = [];
for (let i = 0; i < 60; i++) {
  ompProviders.push(`  provider-${String(i).padStart(2, "0")}:
    baseUrl: https://example.invalid/provider-${i}/v1
    apiKey: dummy-key-${i}
    api: openai-completions
    models:
      - id: model-${i}-a
        name: Model ${i} A
        contextWindow: 128000
        maxTokens: 8192
      - id: model-${i}-b
        name: Model ${i} B
        contextWindow: 64000
        maxTokens: 4096`);
}
ompProviders.push(`  yurrouter:
    baseUrl: http://localhost:20129/v1
    apiKey: dummy-yurrouter
    api: openai-completions
    models:
      - id: yurrouter/router/subq-savant-1.5
        name: YurRouter SubQ Savant 1.5
        contextWindow: 200000
        maxTokens: 16384
      - id: yurrouter/router/subq-fast
        name: YurRouter SubQ Fast
        contextWindow: 128000
        maxTokens: 8192
  mirror-local:
    baseUrl: http://localhost:20129/v1
    apiKey: dummy-local
    api: openai-completions
    models:
      - id: local/default
        name: Local Default`);
const ompYml = `providers:\n${ompProviders.join("\n")}\n`;
const ompPath = path.join(home, ".omp", "agent", "models.yml");
fs.mkdirSync(path.dirname(ompPath), { recursive: true });
fs.writeFileSync(ompPath, ompYml);

// --- Smelt config.json: kunci integer-like di depan, nested, array, 60 field.
const smeltCfg = {
  "10": "index-ten",
  "2": "index-two",
  _managedBy: "yurrouter",
  baseUrl: "http://localhost:20129/v1",
  provider: "yurrouter",
  model: "yurrouter/router/subq-savant-1.5",
  nested: { b: 1, "2": 2, a: 3, deep: { z: true, a: null } },
  list: Array.from({ length: 20 }, (_, i) => ({
    id: `entry-${i}`,
    url: `http://localhost:20129/v1/chat/${i}`,
    enabled: i % 2 === 0,
  })),
};
for (let i = 0; i < 60; i++) {
  smeltCfg[`smeltKey${String(i).padStart(2, "0")}`] = {
    enabled: i % 2 === 0,
    label: `smelt-${i}`,
    note: `payload-${"x".repeat(120)}-${i}`,
  };
}
const smeltJson = JSON.stringify(smeltCfg);
const smeltPath = path.join(home, ".smelt", "config.json");
fs.mkdirSync(path.dirname(smeltPath), { recursive: true });
fs.writeFileSync(smeltPath, smeltJson);

// --- Fake binaries so `which omp` / `which smelt` sukses.
const binDir = path.join(home, "bin-bin");
fs.mkdirSync(binDir, { recursive: true });
for (const name of ["omp", "smelt"]) {
  fs.writeFileSync(path.join(binDir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}

console.log(
  "fixture ok",
  ompYml.length,
  smeltJson.length,
  JSON.parse(smeltJson).baseUrl,
  db.prepare("select count(*) c from kv").get().c,
  binDir,
);
db.close();
