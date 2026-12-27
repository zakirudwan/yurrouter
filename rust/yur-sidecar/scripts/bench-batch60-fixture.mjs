// Fixture Bench Batch #60 (dipakai bersama oleh Node dan sidecar Rust untuk
// GET /api/combos/health):
//   - settings: requireLogin=true.
//   - kv yur: sessionVersion=3, revokedSessions={}.
//   - jwt-secret tetap + cookie auth_token penuh (totpVerified) ditulis ke
//     <dataDir>/bench60-cookie.txt.
//   - apiKeys: 8 key (6 aktif, 1 nonaktif, 1 isActive aneh).
//   - combos: 24 combo llm/virtual: direct, combo-ref (termasuk case beda),
//     nested, siklus, wildcard tidak dipakai, quotaShared-groq/gemini/ag.
//   - freeCatalog: model aktif/routable per provider untuk pool quotaShared,
//     plus entri nonaktif/non-routable.
//   - yurMaskingStatus: kunci unik (tidak ada duplikat provider/model),
//     verdict asli/curiga/palsu/lolos-ringan + quarantined.
//   - yurHealthRollup: traffic/probe/chaos dengan bucket masa depan (bobot
//     peluruhan tepat 1 -> deterministik antar request) dan seluruh enam
//     bucket latensi untuk 40 model.
//   - usageHistory: baris hari ini dan kemarin (hanya hari ini yang dihitung
//     GET /api/combos/health lewat getUsageStats("today")).
//   - providerConnections: kosong (tidak ada data koneksi/rahasia yang perlu
//     didekripsi).
//
// Jalankan terhadap dataDir yang DB-nya SUDAH dimigrasi oleh boot pertama
// custom-server.js (HENTIKAN server dulu, lalu boot ulang Node + sidecar
// dengan DATA_DIR yang sama).
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch60-fixture.mjs /home/boxd/bench60/data

import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("usage: node bench-batch60-fixture.mjs <data-dir>");
  process.exit(2);
}
const resolvedDataDir = path.resolve(dataDir);
const dedicatedBenchDir =
  path.basename(resolvedDataDir) === "data" &&
  path.basename(path.dirname(resolvedDataDir)).startsWith("bench60");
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

const JWT_SECRET = "bench60-secret-0123456789abcdef0123456789";
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, "jwt-secret"), JWT_SECRET, { mode: 0o600 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = b64({ alg: "HS256", typ: "JWT" });
const body = b64({
  iat: now, exp: now + 24 * 3600, authenticated: true,
  jti: "bench60-jti", sv: 3, totpVerified: true,
});
const sig = crypto.createHmac("sha256", JWT_SECRET)
  .update(`${head}.${body}`).digest("base64url");
const token = `${head}.${body}.${sig}`;
fs.writeFileSync(path.join(dataDir, "bench60-cookie.txt"), token, { mode: 0o600 });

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
db.exec("DELETE FROM combos");
db.exec("DELETE FROM usageHistory");
db.exec("DELETE FROM apiKeys");

const TS = "2026-12-26T10:00:00.000Z";

// apiKeys: 6 aktif + 1 nonaktif + 1 nilai aneh (JS: isActive !== false).
const insKey = db.prepare(
  "INSERT INTO apiKeys (id, key, name, machineId, isActive, createdAt) " +
  "VALUES (?, ?, ?, ?, ?, ?)");
for (let i = 0; i < 8; i++) {
  insKey.run(`bench-key-${i}`, `hash:bench60-${i}`, `Bench Key ${i}`, "m1",
    i === 6 ? 0 : i === 7 ? 2 : 1, new Date(Date.UTC(2026, 11, 26, 0, 0, i)).toISOString());
}

const providers = ["groq", "gemini", "antigravity"];
const insCat = db.prepare(
  "INSERT INTO freeCatalog (provider, modelId, displayName, source, status, " +
  "rpmLimit, rpdLimit, tpmLimit, tpdLimit, capabilities, routable, " +
  "createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
const addCat = (provider, modelId, displayName, status, routable = 1) =>
  insCat.run(provider, modelId, displayName, "manual", status,
    60, 1000, 100000, 1000000, '["chat"]', routable, TS, TS);

const insHealth = db.prepare(
  "INSERT INTO yurHealthRollup (provider, model, connectionId, bucketHour, source, " +
  "requests, successes, failures, latencySumMs, latencyCount, latLt500, latLt1000, " +
  "latLt2000, latLt5000, latLt15000, latGte15000, lastError, lastStatus, updatedAt) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
const addHealth = (provider, model, source, bucketHour, requests, successes,
  failures, buckets, lastStatus = "ok", connectionId = "c1") => {
  const latCount = buckets.reduce((a, b) => a + b, 0);
  insHealth.run(provider, model, connectionId, bucketHour, source,
    requests, successes, failures, latCount * 120, latCount,
    ...buckets, null, lastStatus, TS);
};

const hour = Math.floor(Date.now() / 3600000);
const H_FUT = hour + 5;
const H_FUT2 = hour + 6;
const bucketSets = [
  [1, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 0],
  [0, 0, 1, 0, 0, 0],
  [0, 0, 0, 1, 0, 0],
  [0, 0, 0, 0, 1, 0],
  [0, 0, 0, 0, 0, 1],
];

// 48 model ber-health (16 per provider) + katalog aktif/routable untuk
// quotaShared pools.
for (let i = 0; i < 48; i++) {
  const provider = providers[i % providers.length];
  const model = `bench-model-${String(i).padStart(2, "0")}`;
  addCat(provider, model, `Bench Model ${i}`, "active", 1);
  const requests = 20 + (i % 27);
  const failures = i % 5;
  const successes = requests - failures;
  const pattern = bucketSets[i % bucketSets.length];
  const buckets = pattern.map((k) => k * requests);
  addHealth(provider, model, "traffic", H_FUT, requests, successes, failures,
    buckets, "ok");
  if (i % 5 === 0) {
    addHealth(provider, model, "traffic", H_FUT2, 10, 10, 0,
      [10, 0, 0, 0, 0, 0], "ok", "c2");
  }
  if (i % 2 === 0) {
    addHealth(provider, model, "probe", H_FUT, 5, 4, 1,
      [5, 0, 0, 0, 0, 0], "ok");
  }
  if (i === 47) {
    addHealth(provider, model, "chaos", H_FUT2, 999, 999, 0,
      [0, 0, 0, 0, 0, 999], "ok", "c-chaos");
  }
}

// Entri katalog yang tidak boleh menjadi anggota pool.
addCat("groq", "inactive-model", "Inactive", "inactive", 1);
addCat("groq", "nonroutable-model", "Nonroutable", "active", 0);
addCat("gemini", "extra-model-1", "Extra 1", "active", 1);
addHealth("gemini", "extra-model-1", "traffic", H_FUT, 8, 8, 0,
  [8, 0, 0, 0, 0, 0], "ok");
addCat("gemini", "extra-model-2", "Extra 2", "active", 1);
addHealth("gemini", "extra-model-2", "traffic", H_FUT, 9, 4, 5,
  [9, 0, 0, 0, 0, 0], "ok");
addCat("antigravity", "extra-ag", "Extra AG", "active", 1);
addHealth("antigravity", "extra-ag", "traffic", H_FUT, 7, 7, 0,
  [7, 0, 0, 0, 0, 0], "error");

// Masking: kunci unik; palsu/quarantined diblokir dari pool, curiga tetap.
const insMask = db.prepare(
  "INSERT INTO yurMaskingStatus (provider, model, verdict, score, lastScanAt, quarantined) " +
  "VALUES (?, ?, ?, ?, ?, ?)");
const addMask = (provider, model, verdict, quarantined = 0) =>
  insMask.run(provider, model, verdict, 80, TS, quarantined);
addMask("groq", "bench-model-03", "palsu");
addMask("groq", "bench-model-06", "asli", 1);
addMask("groq", "bench-model-09", "curiga");
addMask("groq", "inactive-model", "palsu");
addMask("gemini", "bench-model-01", "palsu");
addMask("gemini", "bench-model-04", "curiga");
addMask("antigravity", "bench-model-02", "palsu");
addMask("antigravity", "extra-ag", "asli");

// Combos.
const insCombo = db.prepare(
  "INSERT INTO combos (id, name, kind, models, createdAt, updatedAt) " +
  "VALUES (?, ?, ?, ?, ?, ?)");
let comboSeq = 0;
const addCombo = (id, name, kind, models) => {
  const at = new Date(Date.UTC(2026, 11, 26, 0, 0, comboSeq++)).toISOString();
  insCombo.run(id, name, kind, JSON.stringify(models), at, at);
};
const P = (i) => `bench-model-${String(i).padStart(2, "0")}`;
for (let i = 0; i < 12; i++) {
  const models = [
    `groq/${P(i * 3 % 48)}`,
    `gemini/${P((i * 3 + 1) % 48)}`,
    `ag/${P((i * 3 + 2) % 48)}`,
    `openrouter/missing-${i}`,
  ];
  addCombo(`c-${i}`, `Combo ${i}`, i % 6 === 5 ? "" : "llm", models);
}
// combo-ref (case beda), nested, dan siklus.
addCombo("c-ref", "Ref Main", "llm",
  [{ type: "combo-ref", combo: "combo 0" }, `groq/${P(0)}`, `GROQ/${P(0)}`]);
addCombo("c-nest", "Ref Nested", "llm",
  [{ type: "combo-ref", combo: "Ref Main" }, `gemini/${P(1)}`]);
addCombo("c-cycle", "Cycle A", "llm",
  [{ type: "combo-ref", combo: "Cycle B" }, `antigravity/${P(2)}`]);
addCombo("c-cycle-b", "Cycle B", "llm",
  [{ type: "combo-ref", combo: "Cycle A" }, `groq/${P(3)}`]);
// Virtual (tidak dihitung totalCombos).
addCombo("c-img", "Image Virtual", "image", [`gemini/${P(4)}`]);
addCombo("c-audio", "Audio Virtual", "audio", [`groq/${P(5)}`]);
// quotaShared pools (lowercase prefix, tanpa slash).
addCombo("c-qs-groq", "quotaShared-groq", "llm", ["whatever/ignored"]);
addCombo("c-qs-gemini", "quotaShared-gemini", "llm", ["whatever/ignored"]);
addCombo("c-qs-ag", "quotaShared-ag", "llm", ["whatever/ignored"]);
addCombo("c-qs-slash", "quotaShared-groq/x", "llm", ["whatever/ignored"]);
addCombo("c-qs-unknown", "quotaShared-unknown", "llm", ["whatever/ignored"]);
addCombo("c-empty", "Empty Models", "llm", []);
addCombo("c-bare", "Bare Models", "llm", [`${P(6)}`, `groq/${P(7)}`]);

// usageHistory hari ini vs kemarin.
const startDay = new Date();
startDay.setHours(0, 0, 0, 0);
const todayTs = new Date(Math.max(startDay.getTime() + 1000,
  Date.now() - 5000)).toISOString();
const yesterdayTs = new Date(startDay.getTime() - 3600000).toISOString();
const insUsage = db.prepare(
  "INSERT INTO usageHistory (timestamp, provider, model, connectionId, apiKey, " +
  "endpoint, promptTokens, completionTokens, cost, status, tokens) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
for (let i = 0; i < 30; i++) {
  const provider = providers[i % providers.length];
  const model = P(i);
  insUsage.run(todayTs, provider, model, null, null, "/v1/chat/completions",
    100 + i, 20 + (i % 7), 0.001 * (i + 1), "ok", null);
}
insUsage.run(todayTs, null, "bare-model", null, null, null,
  10, 5, 0.25, "ok", '{"prompt_tokens":7,"completion_tokens":3}');
for (let i = 0; i < 10; i++) {
  insUsage.run(yesterdayTs, providers[i % providers.length], P(i), null, null,
    "/v1/chat/completions", 9000, 9000, 99, "ok", null);
}

db.close();
console.log(
  `fixture ok dataDir=${dataDir} token=${path.join(dataDir, "bench60-cookie.txt")}`);
