// Fixture Bench Batch #45 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - HOME/.config/Claude-3p/configLibrary/_meta.json: {"appliedId":"id-1"}
//   - HOME/.config/Claude-3p/configLibrary/id-1.json: config Cowork JSONC
//     ~30 KB berisi inferenceProvider/inferenceGatewayBaseUrl/inferenceModels,
//     managedMcpServers (browsermcp bridge, custom, exa/tavily default, 150
//     plugin lain dengan toolPolicy prefix, plugin tanpa nama), dan key nested.
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan HOME yang sama untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch45-fixture.mjs \
//     /tmp/bench45/data/db/data.sqlite /tmp/bench45/home

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const home = process.argv[3];
if (!dbfile || !home) {
  console.error("usage: node bench-batch45-fixture.mjs <path-ke-data.sqlite> <home-dir>");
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

const managedMcpServers = [
  {
    name: "browsermcp",
    url: "http://localhost:20129/api/mcp/browsermcp/sse",
    transport: "sse",
    toolPolicy: { "browsermcp-browser_click": "allow", browser_click: "allow" },
  },
  {
    name: "custom-one",
    url: "http://localhost:20129/api/mcp/custom-one/sse",
    transport: "sse",
    custom: true,
  },
  {
    name: "exa",
    url: "https://mcp.exa.ai/mcp",
    transport: "http",
    oauth: false,
    toolPolicy: {
      "exa-web_search_exa": "allow",
      "web_fetch_exa": "allow",
    },
  },
  {
    name: "tavily",
    url: "https://mcp.tavily.com/mcp",
    transport: "http",
    oauth: true,
    toolPolicy: {
      "tavily_search": "allow",
      "tavily_extract": "allow",
      "tavily_crawl": "allow",
      "tavily_map": "allow",
    },
  },
];
for (let i = 0; i < 150; i++) {
  const id = String(i).padStart(3, "0");
  managedMcpServers.push({
    name: `plugin-${id}`,
    url: `https://example.invalid/${id}/mcp`,
    transport: i % 2 === 0 ? "http" : "sse",
    oauth: i % 3 === 0,
    toolPolicy: {
      [`plugin-${id}-tool_a`]: "allow",
      "tool_b": "allow",
      "10": "allow",
    },
  });
}
const config = {
  "2": "integer-key-dua",
  "1": "integer-key-satu",
  inferenceProvider: "gateway",
  inferenceGatewayBaseUrl: "http://localhost:20129/v1",
  inferenceGatewayApiKey: "fixture-api-key",
  inferenceModels: ["model-alpha", "model-beta", { name: "model-gamma" }, { name: "model-delta" }],
  managedMcpServers,
  nested: { "10": "sepuluh", "2": "dua", z: [1, { "2": "c", "1": "d" }] },
  note: "x".repeat(1024),
};
const configText = JSON.stringify(config, null, 2).replace(/\n}$/, ",\n}\n");
const configDir = path.join(home, ".config", "Claude-3p", "configLibrary");
fs.mkdirSync(configDir, { recursive: true });
const metaPath = path.join(configDir, "_meta.json");
const configPath = path.join(configDir, "id-1.json");
fs.writeFileSync(metaPath, '{"appliedId": "id-1",}\n');
fs.writeFileSync(configPath, configText);

console.log(
  "fixture ok",
  configText.length,
  metaPath,
  configPath,
  db.prepare("select count(*) c from kv").get().c,
);
db.close();
