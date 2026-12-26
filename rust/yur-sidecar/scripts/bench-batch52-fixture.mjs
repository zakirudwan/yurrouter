// Fixture Bench Batch #52 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: requireLogin=true
//   - kv: yur sessionVersion=3, revokedSessions={}; dashboardMfa/state
//     enabled=true + secretEnc + backupCodeHashes (secret tidak pernah keluar);
//     mitmAlias 12 tool x 10 alias.
//   - freeCatalog: 64 entry (8 provider x 8 model) dengan limit, capabilities,
//     routable, status campuran.
//   - freeQuota: 64 baris dengan windowStart tetap di masa depan (tidak
//     roll selama bench), beberapa exhausted (rpm/tpm/rpd/tpd/cooldown),
//     learned limit.
//   - providerConnections: 2 koneksi aktif per provider (prioritas beda) +
//     1 non-aktif.
//   - jwt-secret tetap + cookie auth_token penuh (totpVerified) ditulis ke
//     <dataDir>/bench52-cookie.txt.
//
// Jalankan terhadap dataDir yang DB-nya SUDAH dimigrasi oleh boot pertama
// custom-server.js (HENTIKAN server dulu, lalu boot ulang Node + sidecar
// dengan DATA_DIR yang sama).
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch52-fixture.mjs /home/boxd/bench52/data

import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("usage: node bench-batch52-fixture.mjs <data-dir>");
  process.exit(2);
}
const dbfile = path.join(dataDir, "db", "data.sqlite");
if (!fs.existsSync(dbfile)) {
  console.error(`DB belum ada: ${dbfile} (boot custom-server.js sekali dulu)`);
  process.exit(2);
}

const JWT_SECRET = "bench52-secret-0123456789abcdef0123456789";
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, "jwt-secret"), JWT_SECRET, { mode: 0o600 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = b64({ alg: "HS256", typ: "JWT" });
const body = b64({
  iat: now, exp: now + 24 * 3600, authenticated: true,
  jti: "bench52-jti", sv: 3, totpVerified: true,
});
const sig = crypto.createHmac("sha256", JWT_SECRET)
  .update(`${head}.${body}`).digest("base64url");
const token = `${head}.${body}.${sig}`;
fs.writeFileSync(path.join(dataDir, "bench52-cookie.txt"), token, { mode: 0o600 });

const db = new DatabaseSync(dbfile);
db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
db.exec("DELETE FROM settings");
db.prepare("INSERT INTO settings (id, data) VALUES (1, ?)").run(JSON.stringify({
  requireLogin: true,
}));
db.exec("DELETE FROM kv WHERE scope = 'dashboardMfa'");
const setKv = db.prepare("INSERT OR REPLACE INTO kv VALUES (?, ?, ?)");
setKv.run("yur", "sessionVersion", "3");
setKv.run("yur", "revokedSessions", "{}");
setKv.run("dashboardMfa", "state", JSON.stringify({
  enabled: true,
  secretEnc: { iv: "00112233445566778899aabb", tag: "ccddeeff00112233445566778899aabb",
    data: "deadbeef" },
  backupCodeHashes: Array.from({ length: 8 }, (_, i) => `hash-${i}-0123456789abcdef`),
  enabledAt: "2026-12-01T00:00:00.000Z",
  lastUsedCounter: 123456,
}));

// --- MITM alias: 12 tool x 10 alias ------------------------------------
db.exec("DELETE FROM kv WHERE scope = 'mitmAlias'");
const tools = [
  "antigravity", "cursor", "claude", "codex", "windsurf", "kiro",
  "vscode", "jetbrains", "zed", "neovim", "sublime", "emacs",
];
const aliasModels = [
  "claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5",
  "gpt-5", "gpt-5-mini", "gpt-5-codex", "gemini-2.5-pro",
  "gemini-2.5-flash", "deepseek-v3", "qwen3-coder",
];
for (const tool of tools) {
  const map = {};
  for (let i = 0; i < aliasModels.length; i++) {
    map[`alias-${tool}-${i}`] = aliasModels[i];
  }
  setKv.run("mitmAlias", tool, JSON.stringify(map));
}

// --- Free pool: 64 catalog + 64 quota + koneksi ------------------------
const providers = [
  "ai21", "anthropic", "cerebras", "cohere",
  "deepseek", "google", "groq", "mistral",
];
const cols = [
  "provider", "modelId", "displayName", "source", "status", "sizeLabel",
  "intelligenceRank", "speedRank", "rpmLimit", "rpdLimit", "tpmLimit",
  "tpdLimit", "monthlyTokenBudget", "contextWindow", "capabilities",
  "power", "powerSource", "routable", "fetchedAt", "verifiedAt",
  "observedModelId", "observedAt", "consecutiveFailures", "lastError",
  "lastSeenAt", "overrideJson", "createdAt", "updatedAt",
];
db.exec("DELETE FROM freeCatalog");
const insCat = db.prepare(
  `INSERT INTO freeCatalog(${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
const statuses = ["active", "active", "active", "active",
  "active", "quarantine", "disabled", "active"];
const ts = "2026-12-17T01:00:00.000Z";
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
      lastSeenAt: active ? "2026-12-25T00:00:00.000Z" : null,
      overrideJson: i === 0 ? JSON.stringify({ note: "bench" }) : null,
      createdAt: ts,
      updatedAt: ts,
    };
    insCat.run(...cols.map((c) => row[c] ?? null));
  }
}

db.exec("DELETE FROM providerConnections");
const insConn = db.prepare(
  `INSERT INTO providerConnections (id, provider, authType, name, email, priority,
     isActive, data, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
for (let p = 0; p < providers.length; p++) {
  const provider = providers[p];
  insConn.run(`conn-${provider}-a`, provider, "api-key", `${provider} A`, null,
    2, 1, "{}", ts, ts);
  insConn.run(`conn-${provider}-b`, provider, "api-key", `${provider} B`, null,
    1, 1, "{}", ts, ts);
  insConn.run(`conn-${provider}-off`, provider, "api-key", `${provider} Off`, null,
    0, 0, "{}", ts, ts);
}

db.exec("DELETE FROM freeQuota");
const quotaCols = [
  "connectionId", "provider", "modelId",
  "rpmUsed", "rpmWindowStart", "rpdUsed", "rpdWindowStart",
  "tpmUsed", "tpmWindowStart", "tpdUsed", "tpdWindowStart",
  "learnedRpm", "learnedRpd", "learnedTpm", "learnedTpd",
  "exhaustedUntil", "last429At", "updatedAt",
];
const insQuota = db.prepare(
  `INSERT INTO freeQuota(${quotaCols.join(", ")}) VALUES (${quotaCols.map(() => "?").join(", ")})`);
// WindowStart di masa depan (2100-01-01 UTC) -> rollWindows tidak mereset
// selama bench, resetAtMs/time deterministik dan body stabil.
const FUT = 4102444800000;
for (const provider of providers) {
  for (let i = 0; i < 8; i++) {
    const modelId = `${provider}-free-${i + 1}`;
    const mode = (providers.indexOf(provider) + i) % 5;
    const q = {
      connectionId: `conn-${provider}-b`,
      provider,
      modelId,
      rpmUsed: 3 + (i % 5),
      rpmWindowStart: FUT,
      rpdUsed: 12 + i,
      rpdWindowStart: FUT,
      tpmUsed: 500 + i * 100,
      tpmWindowStart: FUT,
      tpdUsed: 5000 + i * 1000,
      tpdWindowStart: FUT,
      learnedRpm: mode === 1 ? 20 : null,
      learnedRpd: mode === 2 ? 500 : null,
      learnedTpm: null,
      learnedTpd: mode === 3 ? 500 : null,
      exhaustedUntil: mode === 4 ? FUT + 3600000 : null,
      last429At: mode === 1 ? FUT - 1000 : null,
      updatedAt: ts,
    };
    insQuota.run(...quotaCols.map((c) => q[c] ?? null));
  }
}

db.close();
console.log(
  `fixture ok dataDir=${dataDir} tools=${tools.length} catalog=64 quota=64 ` +
  `token=${path.join(dataDir, "bench52-cookie.txt")}`);
