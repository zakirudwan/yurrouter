// Fixture Bench Batch #59 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: requireLogin=true.
//   - kv yur: sessionVersion=3, revokedSessions={}.
//   - jwt-secret tetap + cookie auth_token penuh (totpVerified) ditulis ke
//     <dataDir>/bench59-cookie.txt.
//   - freeCatalog: 40 model aktif di provider gratis (groq/gemini/
//     cloudflare-ai), 5 model katalog tanpa data, alias oc/dv, dan entri
//     nonaktif.
//   - yurHealthRollup: baris traffic/probe/chaos dengan bucket di masa
//     depan (bobot peluruhan tepat 1 -> deterministik antar request),
//     seluruh enam bucket latensi, row-only provider gratis, dan provider
//     non-gratis.
//   - yurMaskingStatus: asli/curiga/lolos-ringan/palsu/belum-terverifikasi.
//   - freeQuota + yurQuotaReservations: state kuota beragam dan reservasi
//     aktif/kedaluwarsa.
//   - providerConnections: kosong (semua provider no-auth statis muncul).
//
// Jalankan terhadap dataDir yang DB-nya SUDAH dimigrasi oleh boot pertama
// custom-server.js (HENTIKAN server dulu, lalu boot ulang Node + sidecar
// dengan DATA_DIR yang sama). Saat menjalankan Node untuk bench, set
// FREEPOOL_SYNC=off (dan MODEL_CATALOG_SYNC=off): tanpa itu timer boot
// free-pool (30 dtk seed, 90 dtk snapshot, 150 dtk live refresh) menambah
// ±531 baris freeCatalog di tengah pengukuran sehingga ukuran body berubah.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch59-fixture.mjs /home/boxd/bench59/data

import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("usage: node bench-batch59-fixture.mjs <data-dir>");
  process.exit(2);
}
const resolvedDataDir = path.resolve(dataDir);
const dedicatedBenchDir =
  path.basename(resolvedDataDir) === "data" &&
  path.basename(path.dirname(resolvedDataDir)).startsWith("bench59");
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

const JWT_SECRET = "bench59-secret-0123456789abcdef0123456789";
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, "jwt-secret"), JWT_SECRET, { mode: 0o600 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = b64({ alg: "HS256", typ: "JWT" });
const body = b64({
  iat: now, exp: now + 24 * 3600, authenticated: true,
  jti: "bench59-jti", sv: 3, totpVerified: true,
});
const sig = crypto.createHmac("sha256", JWT_SECRET)
  .update(`${head}.${body}`).digest("base64url");
const token = `${head}.${body}.${sig}`;
fs.writeFileSync(path.join(dataDir, "bench59-cookie.txt"), token, { mode: 0o600 });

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

db.exec("DELETE FROM providerConnections");
db.exec("DELETE FROM yurHealthRollup");
db.exec("DELETE FROM freeCatalog");
db.exec("DELETE FROM yurMaskingStatus");
db.exec("DELETE FROM freeQuota");
db.exec("DELETE FROM yurQuotaReservations");

const TS = "2026-12-26T10:00:00.000Z";
const insCat = db.prepare(
  "INSERT INTO freeCatalog (provider, modelId, displayName, source, status, " +
  "rpmLimit, rpdLimit, tpmLimit, tpdLimit, capabilities, routable, " +
  "createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
const addCat = (provider, modelId, displayName, status, limits = {}) =>
  insCat.run(provider, modelId, displayName, "manual", status,
    limits.rpm ?? null, limits.rpd ?? null, limits.tpm ?? null,
    limits.tpd ?? null, '["chat"]', 1, TS, TS);

const insHealth = db.prepare(
  "INSERT INTO yurHealthRollup (provider, model, connectionId, bucketHour, source, " +
  "requests, successes, failures, latencySumMs, latencyCount, latLt500, latLt1000, " +
  "latLt2000, latLt5000, latLt15000, latGte15000, lastError, lastStatus, updatedAt) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
const addHealth = (provider, model, source, bucketHour, requests, successes,
  failures, buckets, connectionId = "c1") => {
  const latCount = buckets.reduce((a, b) => a + b, 0);
  insHealth.run(provider, model, connectionId, bucketHour, source,
    requests, successes, failures, latCount * 120, latCount,
    ...buckets, null, "ok", TS);
};

const hour = Math.floor(Date.now() / 3600000);
const H_FUT = hour + 5;
const H_FUT2 = hour + 6;
const providers = ["groq", "gemini", "cloudflare-ai"];
const bucketSets = [
  [1, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 0],
  [0, 0, 1, 0, 0, 0],
  [0, 0, 0, 1, 0, 0],
  [0, 0, 0, 0, 1, 0],
  [0, 0, 0, 0, 0, 1],
];

for (let i = 0; i < 40; i++) {
  const provider = providers[i % providers.length];
  const model = `bench-model-${String(i).padStart(2, "0")}`;
  const limits = i % 7 === 0
    ? { rpm: 0, rpd: 0, tpm: 0, tpd: 0 }
    : { rpm: 60, rpd: 1000, tpm: 100000, tpd: 1000000 };
  addCat(provider, model, `Bench Model ${i}`, "active", limits);
  const requests = 20 + (i % 30);
  const failures = i % 5;
  const successes = requests - failures;
  const pattern = bucketSets[i % bucketSets.length];
  const buckets = pattern.map((k) => k * requests);
  addHealth(provider, model, "traffic", H_FUT, requests, successes, failures,
    buckets);
  if (i % 5 === 0) {
    addHealth(provider, model, "traffic", H_FUT2, 10, 10, 0,
      [10, 0, 0, 0, 0, 0], "c2");
  }
  if (i % 2 === 0) {
    addHealth(provider, model, "probe", H_FUT, 5, 4, 1,
      [5, 0, 0, 0, 0, 0]);
  }
  if (i === 39) {
    addHealth(provider, model, "chaos", H_FUT2, 999, 999, 0,
      [0, 0, 0, 0, 0, 999], "c-chaos");
  }
}

// Katalog tanpa data (masuk universe, insufficient).
for (let i = 0; i < 5; i++) {
  addCat("groq", `catalog-only-${i}`, `Catalog Only ${i}`, "active",
    { rpm: 30, rpd: 500, tpm: 50000, tpd: 500000 });
}
// Entri nonaktif (bukan katalog aktif; row-only tetap lewat provider gratis).
addCat("gemini", "row-only-bench", "Row Only Bench", "deprecated");
addHealth("gemini", "row-only-bench", "traffic", H_FUT, 15, 14, 1,
  [15, 0, 0, 0, 0, 0]);
addHealth("gc", "alias-row-bench", "traffic", H_FUT, 12, 12, 0,
  [0, 0, 12, 0, 0, 0]);
// Provider non-gratis tidak masuk universe.
addHealth("openai", "nonfree-bench", "traffic", H_FUT, 30, 30, 0,
  [30, 0, 0, 0, 0, 0]);

// Alias katalog + no-auth statis.
addCat("oc", "big-pickle", "Catalog Big Pickle", "active",
  { rpm: 50, rpd: 500, tpm: 1000, tpd: 2000 });
addHealth("oc", "big-pickle", "traffic", H_FUT, 26, 25, 1,
  [26, 0, 0, 0, 0, 0]);
addCat("dv", "swe-1.6-fast", "Devin Catalog First", "active", {});
addCat("devin-cli", "swe-1.6-fast", "Devin Catalog Last", "active", {});

const insMask = db.prepare(
  "INSERT INTO yurMaskingStatus (provider, model, verdict, score, lastScanAt, quarantined) " +
  "VALUES (?, ?, ?, ?, ?, ?)");
const addMask = (provider, model, verdict, score = 90) =>
  insMask.run(provider, model, verdict, score, TS, 0);
for (let i = 0; i < 40; i++) {
  const provider = providers[i % providers.length];
  const model = `bench-model-${String(i).padStart(2, "0")}`;
  const verdict = i % 9 === 0 ? "palsu"
    : i % 3 === 0 ? "asli"
      : i % 3 === 1 ? "curiga" : "lolos-ringan";
  addMask(provider, model, verdict, 80 + (i % 15));
}
addMask("oc", "big-pickle", "lolos-ringan", 75);
addMask("dv", "swe-1.6-fast", "asli", 88);
addMask("devin-cli", "swe-1.6-fast", "palsu", 89);

const insQuota = db.prepare(
  "INSERT INTO freeQuota (connectionId, provider, modelId, rpmUsed, rpdUsed, " +
  "tpmUsed, tpdUsed, exhaustedUntil, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
for (let i = 0; i < 40; i += 4) {
  const provider = providers[i % providers.length];
  const model = `bench-model-${String(i).padStart(2, "0")}`;
  insQuota.run("c1", provider, model, 10 + i, 100 + i, 1000 + i * 10,
    10000 + i * 100, i % 8 === 0 ? Date.now() + 3600000 : 0, TS);
}
insQuota.run("c1", "oc", "big-pickle", 5, 10, 100, 200, 0, TS);

const insRes = db.prepare(
  "INSERT INTO yurQuotaReservations (poolKey, tokens, status, createdAt, expiresAt) " +
  "VALUES (?, ?, ?, ?, ?)");
const futureIso = new Date(Date.now() + 3600000).toISOString();
const pastIso = new Date(Date.now() - 3600000).toISOString();
for (let i = 0; i < 40; i += 8) {
  const provider = providers[i % providers.length];
  const model = `bench-model-${String(i).padStart(2, "0")}`;
  insRes.run(`${provider}/${model}`, 500, "active", TS, futureIso);
  insRes.run(`${provider}/${model}`, 9000, "expired", TS, futureIso);
  insRes.run(`${provider}/${model}`, 8000, "active", TS, pastIso);
}
insRes.run("oc/big-pickle", 100, "active", TS, futureIso);
insRes.run("opencode/big-pickle", 200, "active", TS, futureIso);

db.close();
console.log(
  `fixture ok dataDir=${dataDir} token=${path.join(dataDir, "bench59-cookie.txt")}`);
