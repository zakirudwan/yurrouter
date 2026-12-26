// Fixture Bench Batch #53 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: requireLogin=true, providerModelSync berisi beberapa provider
//     (integer-like key + field campuran) untuk GET /api/providers/model-sync.
//   - kv: yur sessionVersion=3, revokedSessions={}; rateLimit:defaults
//     {rpm:120,tpm:200000,enabled:true}.
//   - apiKeys: 12 key (isActive campuran, rpm/tpm limit campuran).
//   - yurRateLimitHits: 60 baris (recentHits 20/10 terbaru).
//   - providerConnections: 18 baris -> 8 plaintext-none, 8 envelope valid
//     (master secret file), 2 envelope rusak (error) — tidak ada plaintext
//     sehingga boot migration instrumentation Node tidak mengubah fixture.
//   - yur-master-secret tetap + jwt-secret tetap + cookie auth_token penuh
//     (totpVerified) ditulis ke <dataDir>/bench53-cookie.txt.
//
// Jalankan terhadap dataDir yang DB-nya SUDAH dimigrasi oleh boot pertama
// custom-server.js (HENTIKAN server dulu, lalu boot ulang Node + sidecar
// dengan DATA_DIR yang sama).
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch53-fixture.mjs /home/boxd/bench53/data

import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("usage: node bench-batch53-fixture.mjs <data-dir>");
  process.exit(2);
}
const dbfile = path.join(dataDir, "db", "data.sqlite");
if (!fs.existsSync(dbfile)) {
  console.error(`DB belum ada: ${dbfile} (boot custom-server.js sekali dulu)`);
  process.exit(2);
}

const JWT_SECRET = "bench53-secret-0123456789abcdef0123456789";
const MASTER_SECRET = "bench53-master-0123456789abcdef0123456789abcdef";
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, "jwt-secret"), JWT_SECRET, { mode: 0o600 });
fs.writeFileSync(path.join(dataDir, "yur-master-secret"), MASTER_SECRET, { mode: 0o600 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = b64({ alg: "HS256", typ: "JWT" });
const body = b64({
  iat: now, exp: now + 24 * 3600, authenticated: true,
  jti: "bench53-jti", sv: 3, totpVerified: true,
});
const sig = crypto.createHmac("sha256", JWT_SECRET)
  .update(`${head}.${body}`).digest("base64url");
const token = `${head}.${body}.${sig}`;
fs.writeFileSync(path.join(dataDir, "bench53-cookie.txt"), token, { mode: 0o600 });

// KEK + envelope v1 persis connCrypto.js (scrypt N=2^17, HKDF-SHA256,
// AES-256-GCM) supaya baris "encrypted" benar-benar didekripsi kedua target.
const KEK = crypto.scryptSync(MASTER_SECRET, "yurrouter-conn-kek-v1", 32, {
  N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024,
});
function encryptEnvelope(secrets, connectionId) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.hkdfSync("sha256", KEK, salt,
    `yurrouter-conn-v1:${connectionId}`, 32);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(secrets), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    v: 1,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: ciphertext.toString("base64"),
  };
}

const db = new DatabaseSync(dbfile);
db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");

// --- settings ----------------------------------------------------------
db.exec("DELETE FROM settings");
const providerModelSync = {};
const providers = [
  "openai", "anthropic", "google", "deepseek",
  "groq", "mistral", "cerebras", "cohere",
];
for (let i = 0; i < providers.length; i++) {
  providerModelSync[providers[i]] = {
    autoFetch: true,
    autoSync: i % 2 === 0,
    autoHideFailed: i % 3 === 0,
    "2": "dua",
    "10": "sepuluh",
    lastSyncAt: "2026-12-26T00:00:00.000Z",
    source: `bench-${i}`,
  };
}
db.prepare("INSERT INTO settings (id, data) VALUES (1, ?)").run(JSON.stringify({
  requireLogin: true,
  providerModelSync,
}));

// --- kv -----------------------------------------------------------------
db.exec("DELETE FROM kv WHERE scope IN ('yur', 'dashboardMfa')");
const setKv = db.prepare("INSERT OR REPLACE INTO kv VALUES (?, ?, ?)");
setKv.run("yur", "sessionVersion", "3");
setKv.run("yur", "revokedSessions", "{}");
setKv.run("yur", "rateLimit:defaults",
  JSON.stringify({ rpm: 120, tpm: 200000, enabled: true }));

// --- apiKeys -----------------------------------------------------------
db.exec("DELETE FROM apiKeys");
const insKey = db.prepare(
  `INSERT INTO apiKeys (id, key, name, machineId, isActive, createdAt,
     accessRestricted, accessAllow, rpmLimit, tpmLimit, keyPrefix)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
for (let i = 1; i <= 12; i++) {
  insKey.run(
    `key-${String(i).padStart(2, "0")}`,
    `sk-bench53-${String(i).padStart(2, "0")}-rahasia`,
    `Bench Key ${i}`,
    "bench-machine",
    i % 4 === 0 ? 0 : 1,
    `2026-12-${String(i).padStart(2, "0")}T00:00:00.000Z`,
    0,
    null,
    i % 3 === 0 ? 60 * i : null,
    i % 2 === 0 ? 100000 * i : null,
    `sk-bench53-${String(i).padStart(2, "0")}`,
  );
}

// --- yurRateLimitHits --------------------------------------------------
db.exec("DELETE FROM yurRateLimitHits");
try { db.exec("DELETE FROM sqlite_sequence WHERE name = 'yurRateLimitHits'"); } catch {}
const insHit = db.prepare(
  `INSERT INTO yurRateLimitHits (createdAt, apiKeyHash, apiKeyName, endpoint,
     kind, limitValue, retryAfterSec) VALUES (?, ?, ?, ?, ?, ?, ?)`);
for (let i = 1; i <= 60; i++) {
  insHit.run(
    `2026-12-26T00:00:${String(i % 60).padStart(2, "0")}.000Z`,
    crypto.createHash("sha256").update(`bench-hit-${i}`).digest("hex"),
    i % 3 === 0 ? null : `Bench Key ${(i % 12) + 1}`,
    "/v1/chat/completions",
    i % 2 === 0 ? "rpm" : "tpm",
    100 + i,
    i % 5,
  );
}

// --- providerConnections ----------------------------------------------
db.exec("DELETE FROM providerConnections");
const insConn = db.prepare(
  `INSERT INTO providerConnections (id, provider, authType, name, email,
     priority, isActive, data, createdAt, updatedAt)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const ts = "2026-12-26T01:00:00.000Z";
let connCount = 0;
for (let i = 0; i < providers.length; i++) {
  const provider = providers[i];
  insConn.run(`conn-${provider}-none`, provider, "apikey",
    `${provider} None`, null, 1, 1, "{}", ts, ts);
  connCount++;
  const id = `conn-${provider}-enc`;
  const data = {
    providerSpecificData: { region: "id" },
    _yurEnc: encryptEnvelope({ '["apiKey"]': `sk-enc-${provider}` }, id),
  };
  insConn.run(id, provider, "apikey", `${provider} Enc`, null, 2, 1,
    JSON.stringify(data), ts, ts);
  connCount++;
}
for (const id of ["conn-broken-1", "conn-broken-2"]) {
  const data = { _yurEnc: { v: 9, salt: "x", iv: "x", tag: "x", data: "x" } };
  insConn.run(id, "openai", "apikey", id, null, 3, 1,
    JSON.stringify(data), ts, ts);
  connCount++;
}
db.close();
console.log(
  `fixture ok dataDir=${dataDir} providers=${providers.length} keys=12 ` +
  `hits=60 conns=${connCount} token=${path.join(dataDir, "bench53-cookie.txt")}`);
