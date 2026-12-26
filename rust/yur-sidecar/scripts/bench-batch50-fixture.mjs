// Fixture Bench Batch #50 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: requireLogin=true
//   - kv: yur sessionVersion=3, revokedSessions={}; dashboardMfa kosong
//   - kv freePool: snapshot/live/seed JSON valid
//   - freeCatalog: 64 entry (8 provider x 8 model) dengan status/routable,
//     capabilities JSON, overrideJson, field null/terisi.
//   - jwt-secret tetap + cookie auth_token penuh ditulis ke
//     <dataDir>/bench50-cookie.txt.
//
// Jalankan terhadap dataDir yang DB-nya SUDAH dimigrasi oleh boot pertama
// custom-server.js (HENTIKAN server dulu, lalu boot ulang Node + sidecar
// dengan DATA_DIR yang sama).
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch50-fixture.mjs /tmp/bench50/data

import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("usage: node bench-batch50-fixture.mjs <data-dir>");
  process.exit(2);
}
const dbfile = path.join(dataDir, "db", "data.sqlite");
if (!fs.existsSync(dbfile)) {
  console.error(`DB belum ada: ${dbfile} (boot custom-server.js sekali dulu)`);
  process.exit(2);
}

const JWT_SECRET = "bench50-secret-0123456789abcdef0123456789";
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, "jwt-secret"), JWT_SECRET, { mode: 0o600 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = b64({ alg: "HS256", typ: "JWT" });
const body = b64({ iat: now, exp: now + 24 * 3600, authenticated: true,
  jti: "bench50-jti", sv: 3 });
const sig = crypto.createHmac("sha256", JWT_SECRET)
  .update(`${head}.${body}`).digest("base64url");
const token = `${head}.${body}.${sig}`;
fs.writeFileSync(path.join(dataDir, "bench50-cookie.txt"), token, { mode: 0o600 });

const db = new DatabaseSync(dbfile);
db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
db.exec("DELETE FROM settings");
db.prepare("INSERT INTO settings (id, data) VALUES (1, ?)").run(JSON.stringify({
  requireLogin: true,
}));
db.exec("DELETE FROM kv WHERE scope = 'dashboardMfa'");
const setKv = db.prepare("INSERT OR REPLACE INTO kv VALUES ('yur', ?, ?)");
setKv.run("sessionVersion", "3");
setKv.run("revokedSessions", "{}");

const setFeed = db.prepare(
  "INSERT OR REPLACE INTO kv VALUES ('freePool', ?, ?)");
setFeed.run("snapshot", JSON.stringify({
  version: "2026-12",
  total: 64,
  providers: ["ai21", "anthropic", "cerebras", "cohere",
    "deepseek", "google", "groq", "mistral"],
  generatedAt: "2026-12-26T00:00:00.000Z",
}));
setFeed.run("live", JSON.stringify({
  lastSync: "2026-12-26T01:00:00.000Z",
  models: 64,
}));
setFeed.run("seed", JSON.stringify({
  seededAt: "2026-12-17T00:00:00.000Z",
  version: 1,
}));

const providers = [
  "ai21", "anthropic", "cerebras", "cohere",
  "deepseek", "google", "groq", "mistral",
];
const statuses = ["active", "active", "active", "active",
  "active", "quarantine", "disabled", "active"];
const ts = "2026-12-17T01:00:00.000Z";
const cols = [
  "provider", "modelId", "displayName", "source", "status", "sizeLabel",
  "intelligenceRank", "speedRank", "rpmLimit", "rpdLimit", "tpmLimit",
  "tpdLimit", "monthlyTokenBudget", "contextWindow", "capabilities",
  "power", "powerSource", "routable", "fetchedAt", "verifiedAt",
  "observedModelId", "observedAt", "consecutiveFailures", "lastError",
  "lastSeenAt", "overrideJson", "createdAt", "updatedAt",
];
db.exec("DELETE FROM freeCatalog");
const ins = db.prepare(
  `INSERT INTO freeCatalog(${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
for (const provider of providers) {
  for (let i = 0; i < 8; i++) {
    const status = statuses[i];
    const active = status === "active";
    const row = {
      provider,
      modelId: `${provider}-free-${i + 1}`,
      displayName: `${provider} Free ${i + 1}`,
      source: i % 2 === 0 ? "seed" : "live",
      status,
      sizeLabel: i % 3 === 0 ? "S" : i % 3 === 1 ? "M" : "L",
      intelligenceRank: 100 - i,
      speedRank: 50 + i,
      rpmLimit: 10 * (i + 1),
      rpdLimit: 1000 * (i + 1),
      tpmLimit: 100000 * (i + 1),
      tpdLimit: 10000000 * (i + 1),
      monthlyTokenBudget: `${i + 1}M`,
      contextWindow: 128000,
      capabilities: JSON.stringify(i % 4 === 0 ? ["chat", "vision"] : ["chat"]),
      power: 80 - i,
      powerSource: "seed",
      routable: active && i % 2 === 0 ? 1 : 0,
      fetchedAt: "2026-12-20T00:00:00.000Z",
      verifiedAt: active ? "2026-12-21T00:00:00.000Z" : null,
      observedModelId: `${provider}-free-${i + 1}`,
      observedAt: "2026-12-22T00:00:00.000Z",
      consecutiveFailures: active ? 0 : 3,
      lastError: active ? null : "upstream 429",
      lastSeenAt: null,
      overrideJson: i === 7 ? JSON.stringify({ displayName: `${provider} Override` }) : null,
      createdAt: ts,
      updatedAt: ts,
    };
    ins.run(...cols.map((c) => row[c] ?? null));
  }
}
db.close();
console.log(`fixture ok dataDir=${dataDir} token=${path.join(dataDir, "bench50-cookie.txt")}`);
