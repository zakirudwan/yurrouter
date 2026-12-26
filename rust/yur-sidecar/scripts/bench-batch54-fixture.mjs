// Fixture Bench Batch #54 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: requireLogin=true (SAML belum dikonfigurasi).
//   - kv: yur sessionVersion=3, revokedSessions={}; fxRateOverride manual
//     {rate: 15800.5, setAt: "2026-12-26T00:00:00.000Z"} -> GET
//     /api/yur/fx-rate tanpa jaringan.
//   - usageHistory: 120 baris (apiKey mentah, tokens JSON, cost, status).
//   - yurRoutingLog: 120 baris (mode/outcome/shadowDiffers campuran).
//   - requestDetails: 120 baris dengan payload rahasia yang harus diredaksi
//     export (request/providerRequest/providerResponse/response -> redacted).
//   - browser-profiles: 4 direktori (default, B, a, z-profile) + 1 file
//     -> GET /api/providers/web-login.
//   - jwt-secret tetap + cookie auth_token penuh (totpVerified) ditulis ke
//     <dataDir>/bench54-cookie.txt.
//
// Jalankan terhadap dataDir yang DB-nya SUDAH dimigrasi oleh boot pertama
// custom-server.js (HENTIKAN server dulu, lalu boot ulang Node + sidecar
// dengan DATA_DIR yang sama).
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch54-fixture.mjs /home/boxd/bench54/data

import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("usage: node bench-batch54-fixture.mjs <data-dir>");
  process.exit(2);
}
const dbfile = path.join(dataDir, "db", "data.sqlite");
if (!fs.existsSync(dbfile)) {
  console.error(`DB belum ada: ${dbfile} (boot custom-server.js sekali dulu)`);
  process.exit(2);
}

const JWT_SECRET = "bench54-secret-0123456789abcdef0123456789";
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, "jwt-secret"), JWT_SECRET, { mode: 0o600 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = b64({ alg: "HS256", typ: "JWT" });
const body = b64({
  iat: now, exp: now + 24 * 3600, authenticated: true,
  jti: "bench54-jti", sv: 3, totpVerified: true,
});
const sig = crypto.createHmac("sha256", JWT_SECRET)
  .update(`${head}.${body}`).digest("base64url");
const token = `${head}.${body}.${sig}`;
fs.writeFileSync(path.join(dataDir, "bench54-cookie.txt"), token, { mode: 0o600 });

// Profil browser untuk GET /api/providers/web-login.
const profilesDir = path.join(dataDir, "browser-profiles");
fs.rmSync(profilesDir, { recursive: true, force: true });
fs.mkdirSync(profilesDir, { recursive: true });
for (const d of ["default", "B", "a", "z-profile"]) {
  fs.mkdirSync(path.join(profilesDir, d), { recursive: true });
}
fs.writeFileSync(path.join(profilesDir, "file.txt"), "x");

const db = new DatabaseSync(dbfile);
db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");

// --- settings ----------------------------------------------------------
db.exec("DELETE FROM settings");
db.prepare("INSERT INTO settings (id, data) VALUES (1, ?)").run(JSON.stringify({
  requireLogin: true,
}));

// --- kv -----------------------------------------------------------------
db.exec("DELETE FROM kv WHERE scope IN ('yur', 'dashboardMfa')");
const setKv = db.prepare("INSERT OR REPLACE INTO kv VALUES (?, ?, ?)");
setKv.run("yur", "sessionVersion", "3");
setKv.run("yur", "revokedSessions", "{}");
setKv.run("yur", "fxRateOverride", JSON.stringify({
  rate: 15800.5, setAt: "2026-12-26T00:00:00.000Z",
}));

// --- usageHistory ------------------------------------------------------
db.exec("DELETE FROM usageHistory");
try { db.exec("DELETE FROM sqlite_sequence WHERE name = 'usageHistory'"); } catch {}
const insUsage = db.prepare(`INSERT INTO usageHistory
  (timestamp, provider, model, connectionId, apiKey, endpoint, promptTokens,
   completionTokens, cost, status, tokens, meta, requestId, attemptSeq)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const providers = ["openai", "anthropic", "google", "deepseek", "groq", "mistral"];
for (let i = 1; i <= 120; i++) {
  const provider = providers[i % providers.length];
  insUsage.run(
    new Date(Date.UTC(2026, 11, 20, 0, 0, 0) + i * 1000).toISOString(),
    provider,
    `bench-model-${provider}-${i % 5}`,
    `conn-${provider}`,
    `sk-bench54-${String(i).padStart(4, "0")}-rahasia`,
    "/v1/chat/completions",
    i * 10,
    i % 7,
    i / 10000,
    i % 5 === 0 ? "error" : "success",
    JSON.stringify({ prompt_tokens: i * 10, completion_tokens: i % 7 }),
    null,
    `req-${i}`,
    0,
  );
}

// --- yurRoutingLog -----------------------------------------------------
db.exec("DELETE FROM yurRoutingLog");
try { db.exec("DELETE FROM sqlite_sequence WHERE name = 'yurRoutingLog'"); } catch {}
const insRouting = db.prepare(`INSERT INTO yurRoutingLog
  (createdAt, mode, sessionId, apiKeyHash, promptChars, score, tier, strategy,
   reasons, steps, chosenModel, actualModel, candidates, escalations, outcome,
   latencyMs, costMicroUsd, shadowDiffers, judge)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
for (let i = 1; i <= 120; i++) {
  const provider = providers[i % providers.length];
  const model = `bench-model-${provider}-${i % 5}`;
  insRouting.run(
    new Date(Date.UTC(2026, 11, 20, 1, 0, 0) + i * 1000).toISOString(),
    i % 3 === 0 ? "live" : "smart",
    `sess-${i % 10}`,
    crypto.createHash("sha256").update(`bench54-key-${i}`).digest("hex"),
    100 + i,
    i % 100,
    i % 2 === 0 ? "mid" : "low",
    i % 2 === 0 ? "smart-ladder" : "direct",
    JSON.stringify(["reason-a", `reason-${i}`]),
    JSON.stringify([{ step: 1, score: i % 100 }]),
    `${provider}/${model}`,
    `${provider}/${model}`,
    JSON.stringify([`${provider}/${model}`]),
    "[]",
    i % 5 === 0 ? "error" : (i % 4 === 0 ? "fallback" : "success"),
    i * 2,
    i * 100,
    i % 2,
    i % 3 === 0 ? JSON.stringify({ note: `judge-${i}` }) : null,
  );
}

// --- requestDetails ----------------------------------------------------
db.exec("DELETE FROM requestDetails");
const insRd = db.prepare(`INSERT INTO requestDetails
  (id, timestamp, provider, model, connectionId, status, data)
  VALUES (?, ?, ?, ?, ?, ?, ?)`);
for (let i = 1; i <= 120; i++) {
  const provider = providers[i % providers.length];
  const model = `bench-model-${provider}-${i % 5}`;
  const id = `rd-bench54-${String(i).padStart(4, "0")}`;
  const ts = new Date(Date.UTC(2026, 11, 20, 2, 0, 0) + i * 1000).toISOString();
  insRd.run(
    id, ts, provider, model, `conn-${provider}`,
    i % 5 === 0 ? "error" : "success",
    JSON.stringify({
      id, timestamp: ts, provider, model, connectionId: `conn-${provider}`,
      status: i % 5 === 0 ? "error" : "success",
      tokens: { prompt_tokens: i * 10, completion_tokens: i % 7 },
      latency: i * 1.5,
      request: { prompt: `rahasia-request-${i}` },
      providerRequest: { body: `rahasia-provider-request-${i}` },
      providerResponse: { raw: `rahasia-provider-response-${i}` },
      response: { text: `rahasia-response-${i}` },
      apiKey: "sk-rahasia-bench54-tidak-boleh-keluar",
    }),
  );
}

db.close();
console.log(
  `fixture ok dataDir=${dataDir} usage=120 routing=120 details=120 ` +
  `profiles=4 token=${path.join(dataDir, "bench54-cookie.txt")}`);
