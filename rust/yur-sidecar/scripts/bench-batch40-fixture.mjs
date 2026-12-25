// Fixture Bench Batch #40 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - XDG_CONFIG_HOME/crush/crush.json: JSON ~28 KB, 60 provider +
//     mirror-local (localhost:20129), kunci integer-like, nested, 60 field
//   - HOME/.pi/agent/models.json: JSON ~28 KB, 60 provider + mirror-local
//     (localhost:20129), kunci integer-like, nested, 60 field
//   - HOME/bin-bin/crush dan pi: executable `exit 0` untuk `which`
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan HOME + XDG_CONFIG_HOME + PATH yang sama untuk
// kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch40-fixture.mjs \
//     /tmp/bench40/data/db/data.sqlite /tmp/bench40/home /tmp/bench40/xdg

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const home = process.argv[3];
const xdg = process.argv[4];
if (!dbfile || !home || !xdg) {
  console.error("usage: node bench-batch40-fixture.mjs <path-ke-data.sqlite> <home-dir> <xdg-config-home>");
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

const buildConfig = (keyName) => {
  const providers = {};
  for (let i = 0; i < 60; i++) {
    const id = `provider-${String(i).padStart(2, "0")}`;
    providers[id] = {
      type: "openai-compat",
      [keyName]: `https://example.invalid/${id}/v1`,
      api_key: `dummy-key-${i}`,
      models: [
        { id: `model-${i}-a`, name: `Model ${i} A`, context_window: 128000 },
        { id: `model-${i}-b`, name: `Model ${i} B`, context_window: 64000 },
      ],
    };
  }
  // Tanpa kunci "yurrouter" supaya hasYurRouterConfig harus iterasi
  // Object.values(providers) sampai mirror-local di akhir.
  providers["mirror-local"] = {
    type: "openai-compat",
    [keyName]: "http://localhost:20129/v1",
    api_key: "dummy-local",
    models: [{ id: "local/default", name: "Local Default", context_window: 200000 }],
  };
  const cfg = {
    "10": "index-ten",
    "2": "index-two",
    providers,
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
  return JSON.stringify(cfg);
};

const crushJson = buildConfig("base_url");
const crushPath = path.join(xdg, "crush", "crush.json");
fs.mkdirSync(path.dirname(crushPath), { recursive: true });
fs.writeFileSync(crushPath, crushJson);

const piJson = buildConfig("baseUrl");
const piPath = path.join(home, ".pi", "agent", "models.json");
fs.mkdirSync(path.dirname(piPath), { recursive: true });
fs.writeFileSync(piPath, piJson);

const binDir = path.join(home, "bin-bin");
fs.mkdirSync(binDir, { recursive: true });
for (const name of ["crush", "pi"]) {
  fs.writeFileSync(path.join(binDir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}

console.log(
  "fixture ok",
  crushJson.length,
  piJson.length,
  JSON.parse(crushJson).providers["mirror-local"].base_url,
  JSON.parse(piJson).providers["mirror-local"].baseUrl,
  db.prepare("select count(*) c from kv").get().c,
  crushPath,
  piPath,
);
db.close();
