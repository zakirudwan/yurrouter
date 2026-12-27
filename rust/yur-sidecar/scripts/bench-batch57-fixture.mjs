// Fixture Bench Batch #57 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: requireLogin=true.
//   - kv yur: sessionVersion=3, revokedSessions={}, kurs manual
//     fxRateOverride (tanpa jaringan), default model + budget Compare.
//   - kv pricing: override harga openai/gpt-x.
//   - combos: c57-bench (models JSON array).
//   - yurCostLedger: 20 baris 30 hari terakhir + 1 baris harga unknown +
//     1 baris compare yang dikecualikan dari penghematan.
//   - jwt-secret tetap + cookie auth_token penuh (totpVerified) ditulis ke
//     <dataDir>/bench57-cookie.txt.
//
// Jalankan terhadap dataDir yang DB-nya SUDAH dimigrasi oleh boot pertama
// custom-server.js (HENTIKAN server dulu, lalu boot ulang Node + sidecar
// dengan DATA_DIR yang sama).
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch57-fixture.mjs /home/boxd/bench57/data

import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("usage: node bench-batch57-fixture.mjs <data-dir>");
  process.exit(2);
}
const resolvedDataDir = path.resolve(dataDir);
const dedicatedBenchDir =
  path.basename(resolvedDataDir) === "data" &&
  path.basename(path.dirname(resolvedDataDir)).startsWith("bench57");
if (!dedicatedBenchDir && !process.argv.includes("--force")) {
  console.error(
    `menolak menulis ke DATA_DIR non-bench: ${resolvedDataDir} ` +
    "(pakai --force hanya untuk direktori sekali pakai)");
  process.exit(2);
}
const dbfile = path.join(dataDir, "db", "data.sqlite");
if (!fs.existsSync(dbfile)) {
  console.error(`DB belum ada: ${dbfile} (boot custom-server.js sekali dulu)`);
  process.exit(2);
}

const JWT_SECRET = "bench57-secret-0123456789abcdef0123456789";
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, "jwt-secret"), JWT_SECRET, { mode: 0o600 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = b64({ alg: "HS256", typ: "JWT" });
const body = b64({
  iat: now, exp: now + 24 * 3600, authenticated: true,
  jti: "bench57-jti", sv: 3, totpVerified: true,
});
const sig = crypto.createHmac("sha256", JWT_SECRET)
  .update(`${head}.${body}`).digest("base64url");
const token = `${head}.${body}.${sig}`;
fs.writeFileSync(path.join(dataDir, "bench57-cookie.txt"), token, { mode: 0o600 });

const db = new DatabaseSync(dbfile);
db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");

db.exec("DELETE FROM settings");
db.prepare("INSERT INTO settings (id, data) VALUES (1, ?)").run(JSON.stringify({
  requireLogin: true,
}));

db.exec("DELETE FROM kv WHERE scope IN ('yur', 'pricing', 'dashboardMfa')");
const setKv = db.prepare("INSERT OR REPLACE INTO kv VALUES (?, ?, ?)");
setKv.run("yur", "sessionVersion", "3");
setKv.run("yur", "revokedSessions", "{}");
setKv.run("yur", "fxRateOverride", JSON.stringify({
  rate: 16000, setAt: "2026-12-20T10:00:00.000Z",
}));
setKv.run("yur", "savingsDefaultModel",
  JSON.stringify("anthropic/claude-sonnet-4-6"));
setKv.run("yur", "compareBudgetMicroUsd", JSON.stringify(750000));
setKv.run("pricing", "openai",
  JSON.stringify({ "gpt-x": { input: 9, output: 11 } }));

db.exec("DELETE FROM combos WHERE id = 'c57-bench'");
db.prepare("INSERT INTO combos (id, name, kind, models, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)")
  .run("c57-bench", "Bench Combo 57", "fallback",
    JSON.stringify(["openai/gpt-x", "anthropic/claude-sonnet-4-6"]),
    "2026-12-17T01:00:00.000Z", "2026-12-17T02:00:00.000Z");

db.exec("DELETE FROM yurCostLedger");
const insLedger = db.prepare(
  `INSERT INTO yurCostLedger (timestamp, provider, model, source,
   promptTokens, completionTokens, costMicroUsd, fxRateMicro, fxDate,
   includeInSavings) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const nowMs = Date.now();
for (let i = 0; i < 20; i++) {
  insLedger.run(
    new Date(nowMs - (i + 1) * 3600 * 1000).toISOString(),
    i % 2 === 0 ? "openai" : "anthropic",
    i % 2 === 0 ? "gpt-x" : "claude-sonnet-4-6",
    "api", 100 + i * 10, 50 + i * 5, 1000 + i * 123,
    16_000_000_000, "2026-12-27", 1);
}
insLedger.run(
  new Date(nowMs - 2 * 3600 * 1000).toISOString(),
  "openai", "harga-tidak-diketahui", "api", 7, 3, null, null, null, 1);
insLedger.run(
  new Date(nowMs - 3 * 3600 * 1000).toISOString(),
  "openai", "gpt-x", "compare", 999, 999, 99999, null, null, 0);

db.close();
console.log(
  `fixture ok dataDir=${dataDir} token=${path.join(dataDir, "bench57-cookie.txt")}`);
