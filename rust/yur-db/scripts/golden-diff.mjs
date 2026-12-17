// Golden differential yur-db (Rust) lawan JS hidup.
// JS di sini = penulis DB asli (node:sqlite, WAL, schema subset
// schema.js) + referensi keputusan apiKeysRepo.js/dashboardSession.js
// yang ditulis ulang dari semantiknya memakai node:crypto (modul
// aslinya menarik driver/alias Next, tidak bisa diimpor polos).
// Rust membaca DB yang sama read-only; semua keputusan harus sama.
import { DatabaseSync } from "node:sqlite";
import { createHash, createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const crateDir = path.resolve(here, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yur-db-golden-"));
const dbPath = path.join(tmp, "data.sqlite");
const hash = (k) => createHash("sha256").update(String(k)).digest("hex");

const KEY_HASHED = "sk-yur-goldenhashed00000000000000000000000000000";
const KEY_LEGACY = "sk-yur-goldenlegacy00000000000000000000000000000";
const KEY_OFF = "sk-yur-goldenoff000000000000000000000000000000000";
const keys = [KEY_HASHED, KEY_LEGACY, KEY_OFF, "sk-yur-unknown", "", `hash:${hash(KEY_HASHED)}`];

const db = new DatabaseSync(dbPath);
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO _meta VALUES ('schemaVersion', '9');
CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
INSERT INTO settings VALUES (1, '{}');
CREATE TABLE apiKeys (
  id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, name TEXT, machineId TEXT,
  isActive INTEGER DEFAULT 1, createdAt TEXT NOT NULL,
  accessRestricted INTEGER DEFAULT 0, accessAllow TEXT, rpmLimit INTEGER,
  tpmLimit INTEGER, keyGroup TEXT, keyTemplate TEXT, routingRules TEXT,
  quotaTokenDaily INTEGER, quotaTokenMonthly INTEGER, quotaUsdDailyMicro INTEGER,
  quotaUsdMonthlyMicro INTEGER, quotaIdrDaily INTEGER, quotaIdrMonthly INTEGER,
  keyHash TEXT, keyPrefix TEXT, mustRotate INTEGER DEFAULT 0);
CREATE UNIQUE INDEX idx_ak_keyhash ON apiKeys(keyHash);
CREATE TABLE apiKeyQuotaUsage (apiKeyId TEXT NOT NULL, periodType TEXT NOT NULL,
  periodKey TEXT NOT NULL, tokensUsed INTEGER NOT NULL DEFAULT 0,
  costMicroUsdUsed INTEGER NOT NULL DEFAULT 0, costIdrMicroUsed INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0, unknownCostRequests INTEGER NOT NULL DEFAULT 0,
  updatedAt TEXT NOT NULL, PRIMARY KEY (apiKeyId, periodType, periodKey));
CREATE TABLE kv (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY (scope, key));
INSERT INTO kv VALUES ('yur', 'sessionVersion', '3');
INSERT INTO kv VALUES ('yur', 'revokedSessions', '{"jti-revoked": 9999999999}');
`);
const ins = db.prepare(
  "INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, keyHash, keyPrefix) VALUES (?,?,?,?,?,?,?,?)"
);
ins.run("g1", `hash:${hash(KEY_HASHED)}`, "hashed", "m", 1, "2026-12-17T00:00:00Z", hash(KEY_HASHED), KEY_HASHED.slice(0, 12));
ins.run("g2", KEY_LEGACY, "legacy", "m", 1, "2026-12-17T00:00:00Z", null, null);
ins.run("g3", `hash:${hash(KEY_OFF)}`, "off", "m", 0, "2026-12-17T00:00:00Z", hash(KEY_OFF), KEY_OFF.slice(0, 12));
// DB sengaja TIDAK ditutup sebelum Rust membaca: pembaca WAL di
// samping penulis Node yang masih hidup, persis kondisi transisi.

// --- referensi JS (apiKeysRepo) ---
const rows = db.prepare("SELECT * FROM apiKeys").all();
function jsLookup(key) {
  if (!key || String(key).startsWith("hash:")) return "none";
  let row = rows.find((r) => r.keyHash === hash(key));
  if (row) return `${row.id}:mig=false:active=${row.isActive === 1}`;
  row = rows.find((r) => r.key === key);
  if (!row) return "none";
  return `${row.id}:mig=true:active=${row.isActive === 1}`; // JS asli menulis migrasi; Rust menandai
}
function jsValidate(key) {
  if (!key || String(key).startsWith("hash:")) return false;
  const row = rows.find((r) => r.keyHash === hash(key) || r.key === key);
  return !!row && row.isActive === 1;
}
function jsHash16(h) {
  if (!h || h === "local") return "none";
  for (const row of rows) {
    if (!row.key) continue;
    const hh = row.keyHash ? row.keyHash.slice(0, 16) : hash(row.key).slice(0, 16);
    if (hh === h) return row.id;
  }
  return "none";
}

// --- JWT HS256 (dashboardSession) ---
const secret = "golden-secret-at-least-32-characters-long";
const now = 1_800_000_000;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function sign(payload, alg = "HS256") {
  const head = b64({ alg, typ: "JWT" });
  const body = b64(payload);
  const sig =
    alg === "none"
      ? ""
      : createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}
const base = { authenticated: true, jti: "jti-ok", sv: 3, iat: now - 60, exp: now + 3600 };
const tokens = {
  valid: sign(base),
  revoked: sign({ ...base, jti: "jti-revoked" }),
  wrong_sv: sign({ ...base, sv: 2 }),
  expired: sign({ ...base, exp: now - 1 }),
  mfa_pending: sign({ mfaPending: true, jti: "jti-mfa", aud: "yurrouter:mfa-pending", iat: now, exp: now + 300 }),
  alg_none: sign(base, "none"),
  nbf_future: sign({ ...base, nbf: now + 600 }),
  tampered: sign(base).replace(/.$/, (c) => (c === "A" ? "B" : "A")),
};
// Keputusan JS yang diharapkan (verifyDashboardAuthToken, sv=3,
// revoked={jti-revoked}).
const expectToken = {
  valid: true, revoked: false, wrong_sv: false, expired: false,
  mfa_pending: false, alg_none: false, nbf_future: false, tampered: false,
};

const casesPath = path.join(tmp, "cases.json");
fs.writeFileSync(casesPath, JSON.stringify({ db: dbPath, secret, now, keys, tokens }));

const cargo = process.env.CARGO || "cargo";
const out = execFileSync(
  cargo,
  ["run", "--locked", "--quiet", "--manifest-path", path.join(crateDir, "Cargo.toml"),
   "--example", "golden", "--", casesPath],
  { encoding: "utf8" }
);
process.stdout.write(out);

let fail = 0;
const check = (label, cond) => {
  if (!cond) { console.error(`MISMATCH ${label}`); fail++; }
};
check("schema", out.includes("schema journal=wal version=Some(9) compatible=true"));
for (const key of keys) {
  const label = key === "" ? "<empty>" : key;
  check(
    `key ${label}`,
    out.includes(`key ${label} hash=${hash(key)} validate=${jsValidate(key)} lookup=${jsLookup(key)}`)
  );
  check(`hash16 ${label}`, out.includes(`hash16 ${hash(key).slice(0, 16)} -> ${jsHash16(hash(key).slice(0, 16))}`));
}
check("session_state", out.includes("session_state sv=3 revoked=1"));
for (const [name, want] of Object.entries(expectToken)) {
  check(`token ${name}`, out.includes(`token ${name} valid=${want}`));
}
db.close();
fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.error(`golden-diff: ${fail} mismatch`); process.exit(1); }
console.log(`golden-diff: ${keys.length} keys + ${Object.keys(tokens).length} tokens, semua keputusan Rust == JS`);
