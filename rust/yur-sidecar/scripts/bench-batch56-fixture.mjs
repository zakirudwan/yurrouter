// Fixture Bench Batch #56 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: requireLogin=true, featureFlags.prometheus=false,
//     providerOverrides untuk openai, anthropic, dan claude (alias "cc").
//   - kv: yur sessionVersion=3, revokedSessions={}.
//   - jwt-secret tetap + cookie auth_token penuh (totpVerified) ditulis ke
//     <dataDir>/bench56-cookie.txt.
//
// Jalankan terhadap dataDir yang DB-nya SUDAH dimigrasi oleh boot pertama
// custom-server.js (HENTIKAN server dulu, lalu boot ulang Node + sidecar
// dengan DATA_DIR yang sama).
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch56-fixture.mjs /home/boxd/bench56/data

import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("usage: node bench-batch56-fixture.mjs <data-dir>");
  process.exit(2);
}
const dbfile = path.join(dataDir, "db", "data.sqlite");
if (!fs.existsSync(dbfile)) {
  console.error(`DB belum ada: ${dbfile} (boot custom-server.js sekali dulu)`);
  process.exit(2);
}

const JWT_SECRET = "bench56-secret-0123456789abcdef0123456789";
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, "jwt-secret"), JWT_SECRET, { mode: 0o600 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = b64({ alg: "HS256", typ: "JWT" });
const body = b64({
  iat: now, exp: now + 24 * 3600, authenticated: true,
  jti: "bench56-jti", sv: 3, totpVerified: true,
});
const sig = crypto.createHmac("sha256", JWT_SECRET)
  .update(`${head}.${body}`).digest("base64url");
const token = `${head}.${body}.${sig}`;
fs.writeFileSync(path.join(dataDir, "bench56-cookie.txt"), token, { mode: 0o600 });

const db = new DatabaseSync(dbfile);
db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");

db.exec("DELETE FROM settings");
db.prepare("INSERT INTO settings (id, data) VALUES (1, ?)").run(JSON.stringify({
  requireLogin: true,
  featureFlags: { prometheus: false },
  providerOverrides: {
    openai: {
      headers: {
        "X-Bench-OpenAI": "ya",
        "X-Custom": "nilai",
      },
    },
    anthropic: {
      headers: {
        "Anthropic-Version": "override",
        "X-Bench-Anthropic": "ya",
      },
    },
    claude: {
      headers: {
        "X-Bench-Claude": "ya",
      },
    },
  },
}));

db.exec("DELETE FROM kv WHERE scope IN ('yur', 'dashboardMfa')");
const setKv = db.prepare("INSERT OR REPLACE INTO kv VALUES (?, ?, ?)");
setKv.run("yur", "sessionVersion", "3");
setKv.run("yur", "revokedSessions", "{}");

db.close();
console.log(
  `fixture ok dataDir=${dataDir} token=${path.join(dataDir, "bench56-cookie.txt")}`);
