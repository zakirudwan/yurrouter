// Fixture Bench Batch #49 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: requireLogin=true, featureFlags.sidebarPresets=true
//   - kv: yur sessionVersion=3, revokedSessions={}; dashboardMfa kosong
//   - 3 providerConnections (2 aktif), 3 apiKeys (2 aktif), 2 combos
//     (+4 combo auto yang di-seed saat boot Node -> total 6 combo)
//   - jwt-secret tetap + cookie auth_token penuh (totpVerified tidak perlu
//     karena MFA tidak aktif) ditulis ke <dataDir>/bench49-cookie.txt.
//
// Jalankan terhadap dataDir yang DB-nya SUDAH dimigrasi oleh boot pertama
// custom-server.js (HENTIKAN server dulu, lalu boot ulang Node + sidecar
// dengan DATA_DIR yang sama).
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch49-fixture.mjs /tmp/bench49/data

import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("usage: node bench-batch49-fixture.mjs <data-dir>");
  process.exit(2);
}
const dbfile = path.join(dataDir, "db", "data.sqlite");
if (!fs.existsSync(dbfile)) {
  console.error(`DB belum ada: ${dbfile} (boot custom-server.js sekali dulu)`);
  process.exit(2);
}

const JWT_SECRET = "bench49-secret-0123456789abcdef0123456789";
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, "jwt-secret"), JWT_SECRET, { mode: 0o600 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = b64({ alg: "HS256", typ: "JWT" });
const body = b64({ iat: now, exp: now + 24 * 3600, authenticated: true,
  jti: "bench49-jti", sv: 3 });
const sig = crypto.createHmac("sha256", JWT_SECRET)
  .update(`${head}.${body}`).digest("base64url");
const token = `${head}.${body}.${sig}`;
fs.writeFileSync(path.join(dataDir, "bench49-cookie.txt"), token, { mode: 0o600 });

const db = new DatabaseSync(dbfile);
db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
db.exec("DELETE FROM settings");
db.prepare("INSERT INTO settings (id, data) VALUES (1, ?)").run(JSON.stringify({
  requireLogin: true,
  featureFlags: { sidebarPresets: true },
}));
db.exec("DELETE FROM kv WHERE scope = 'dashboardMfa'");
const setKv = db.prepare("INSERT OR REPLACE INTO kv VALUES ('yur', ?, ?)");
setKv.run("sessionVersion", "3");
setKv.run("revokedSessions", "{}");

const ts = "2026-12-17T01:00:00.000Z";
db.exec("DELETE FROM apiKeys");
const insKey = db.prepare(
  "INSERT INTO apiKeys (id, key, name, isActive, createdAt) VALUES (?, ?, ?, ?, ?)");
insKey.run("k1", "hash:bench49-k1", "Bench Key 1", 1, ts);
insKey.run("k2", "hash:bench49-k2", "Bench Key 2", 0, ts);
insKey.run("k3", "hash:bench49-k3", "Bench Key 3", 1, ts);

db.exec("DELETE FROM providerConnections");
const insConn = db.prepare(
  "INSERT INTO providerConnections (id, provider, authType, isActive, data, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)");
for (const [id, active] of [["p1", 1], ["p2", 0], ["p3", 1]]) {
  insConn.run(id, "openai", "apikey", active, "{}", ts, ts);
}

db.exec("DELETE FROM combos");
const insCombo = db.prepare(
  "INSERT INTO combos (id, name, kind, models, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)");
insCombo.run("c1", "bench-combo-1", null, '[\"m1\"]', ts, ts);
insCombo.run("c2", "bench-combo-2", null, '[\"m2\"]', ts, ts);
db.close();
console.log(`fixture ok dataDir=${dataDir} token=${path.join(dataDir, "bench49-cookie.txt")}`);
