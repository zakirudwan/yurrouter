// Fixture Bench Batch #51 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: requireLogin=true
//   - kv: yur sessionVersion=3, revokedSessions={}; dashboardMfa kosong
//   - yurCapabilityLabels: 24 provider x 8 model x 3 capability = 576 baris
//     (details JSON valid, satu JSON rusak, satu details NULL).
//   - DATA_DIR/yur-jobs: 60 manifest job (limit daftar 50) dengan createdAt
//     unik terurut + code.tsx untuk job genap.
//   - jwt-secret tetap + cookie auth_token penuh ditulis ke
//     <dataDir>/bench51-cookie.txt.
//
// Jalankan terhadap dataDir yang DB-nya SUDAH dimigrasi oleh boot pertama
// custom-server.js (HENTIKAN server dulu, lalu boot ulang Node + sidecar
// dengan DATA_DIR yang sama).
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch51-fixture.mjs /home/boxd/bench51/data

import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("usage: node bench-batch51-fixture.mjs <data-dir>");
  process.exit(2);
}
const dbfile = path.join(dataDir, "db", "data.sqlite");
if (!fs.existsSync(dbfile)) {
  console.error(`DB belum ada: ${dbfile} (boot custom-server.js sekali dulu)`);
  process.exit(2);
}

const JWT_SECRET = "bench51-secret-0123456789abcdef0123456789";
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, "jwt-secret"), JWT_SECRET, { mode: 0o600 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = b64({ alg: "HS256", typ: "JWT" });
const body = b64({ iat: now, exp: now + 24 * 3600, authenticated: true,
  jti: "bench51-jti", sv: 3 });
const sig = crypto.createHmac("sha256", JWT_SECRET)
  .update(`${head}.${body}`).digest("base64url");
const token = `${head}.${body}.${sig}`;
fs.writeFileSync(path.join(dataDir, "bench51-cookie.txt"), token, { mode: 0o600 });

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

// --- Labels: 576 baris ------------------------------------------------
db.exec("DELETE FROM yurCapabilityLabels");
const insLabel = db.prepare(
  `INSERT INTO yurCapabilityLabels(provider, model, capability, level, details, source, updatedAt)
   VALUES (?, ?, ?, ?, ?, ?, ?)`);
const caps = ["chat", "vision", "tools"];
const ts = "2026-12-26T01:00:00.000Z";
let labelCount = 0;
for (let p = 0; p < 24; p++) {
  const provider = `provider-${String(p).padStart(2, "0")}`;
  for (let m = 0; m < 8; m++) {
    const model = `model-${m}`;
    for (let c = 0; c < caps.length; c++) {
      let details;
      if (p === 23 && m === 7 && c === 2) details = "rusak";
      else if (p === 0 && m === 0 && c === 1) details = null;
      else details = JSON.stringify({
        capability: caps[c],
        levelHint: (p + m + c) % 10,
        nested: { index: labelCount, active: c % 2 === 0 },
      });
      insLabel.run(provider, model, caps[c], 5 + ((p + m + c) % 6), details,
        c === 0 ? "owner" : "catalog", ts);
      labelCount++;
    }
  }
}

// --- Jobs: 60 manifest + code.tsx -------------------------------------
const jobsDir = path.join(dataDir, "yur-jobs");
fs.rmSync(jobsDir, { recursive: true, force: true });
fs.mkdirSync(jobsDir, { recursive: true });
for (let i = 0; i < 60; i++) {
  const id = `job-${String(i).padStart(3, "0")}`;
  const dir = path.join(jobsDir, id);
  fs.mkdirSync(dir, { recursive: true });
  const createdAt =
    `2026-12-26T${String(Math.floor(i / 60)).padStart(2, "0")}:` +
    `${String(i % 60).padStart(2, "0")}:00.000Z`;
  const manifest = {
    jobId: id,
    recipe: i % 3 === 0 ? "remotion-tts" : "tts-only",
    createdAt,
    ok: i % 5 !== 0,
    audioDurationSec: i % 5 !== 0 ? 12.5 + i : null,
    singleModel: i % 2 === 0 ? "provider-03/model-3" : null,
    prompt: `benchmark job ${i}`,
    artifacts: i % 2 === 0 ? { code: "code.tsx", audio: null } : {},
  };
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  if (i % 2 === 0) {
    fs.writeFileSync(path.join(dir, "code.tsx"),
      `export const Job = ${i};\n`.repeat(200));
  }
}
db.close();
console.log(
  `fixture ok dataDir=${dataDir} labels=${labelCount} jobs=60 ` +
  `token=${path.join(dataDir, "bench51-cookie.txt")}`);
