// Fixture SQLite Bench Batch #33 (dipakai bersama oleh Node dan sidecar Rust):
//   - 2000 baris yurRoutingLog (2/3 live, 1/3 shadow, id 1..2000)
//   - yurHealthRollup untuk 7 provider x 13 model, 3 bucket jam terakhir
//     (sumber traffic; satu bucket chaos tambahan yang harus diabaikan)
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch33-fixture.mjs \
//     /tmp/bench33/data/db/data.sqlite

import { DatabaseSync } from "node:sqlite";

const dbfile = process.argv[2];
if (!dbfile) {
  console.error("usage: node bench-batch33-fixture.mjs <path-ke-data.sqlite>");
  process.exit(2);
}

const db = new DatabaseSync(dbfile);
db.exec(
  "PRAGMA journal_mode = WAL; DELETE FROM yurRoutingLog; DELETE FROM yurHealthRollup; " +
  "DELETE FROM settings; " +
  "INSERT INTO settings (id, data) VALUES (1, '{\"requireLogin\":false}');",
);
db.exec("CREATE TABLE IF NOT EXISTS kv (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key));");
db.exec("INSERT OR REPLACE INTO kv VALUES ('yur','sessionVersion','3'),('yur','revokedSessions','{}');");

const ins = db.prepare(`INSERT INTO yurRoutingLog
  (createdAt, mode, sessionId, apiKeyHash, promptChars, score, tier, strategy,
   reasons, steps, chosenModel, actualModel, candidates, escalations, outcome,
   latencyMs, costMicroUsd, shadowDiffers, judge)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const insH = db.prepare(`INSERT INTO yurHealthRollup
  (provider, model, connectionId, bucketHour, source, requests, successes,
   failures, latencySumMs, latencyCount, latLt500, latLt1000, latLt2000,
   latLt5000, latLt15000, latGte15000, lastError, lastStatus, updatedAt)
  VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
db.exec("BEGIN");
const nowHour = Math.floor(Date.now() / 3600000);
const nowIso = new Date().toISOString();
for (let p = 0; p < 7; p++) {
  for (let m = 0; m < 13; m++) {
    for (let b = 1; b <= 3; b++) {
      const reqs = 20 + ((p * 13 + m + b) % 40);
      const fails = (p + m + b) % 4;
      insH.run(
        `prov-${p}`, `model-${m}`, nowHour - b, "traffic", reqs, reqs - fails,
        fails, reqs * 50, reqs, Math.floor(reqs / 2), Math.floor(reqs / 4),
        Math.floor(reqs / 8), 0, 0, 0, null, fails > 0 && b === 1 ? "error" : "ok", nowIso,
      );
    }
    insH.run(
      `prov-${p}`, `model-${m}`, nowHour, "chaos", 999, 0, 999, 99999, 999,
      999, 0, 0, 0, 0, 0, "chaos error", "error", nowIso,
    );
  }
}
for (let i = 0; i < 2000; i++) {
  const mode = i % 3 === 0 ? "shadow" : "live";
  const provider = `prov-${i % 7}`;
  const model = `model-${i % 13}`;
  const chosen = `${provider}/${model}`;
  ins.run(
    new Date(Date.UTC(2026, 11, 20) + i * 1000).toISOString(), mode, `s${i % 100}`,
    `h${i % 50}`, 100 + (i % 500), 50 + (i % 40), i % 2 ? "ringan" : "sedang",
    i % 4 === 0 ? "ladder" : "direct",
    JSON.stringify([{ k: "skor", v: i % 10 }, { k: "biaya", v: i % 5 }]),
    JSON.stringify([{ step: 1, ms: 10 + (i % 50) }]),
    chosen, chosen,
    JSON.stringify([
      { model: chosen, tier: "ringan", reason: "dipilih" },
      { model: `prov-${(i + 1) % 7}/model-${(i + 1) % 13}`, tier: "sedang", whyNot: "skor lebih rendah" },
      { model: `prov-${(i + 2) % 7}/model-${(i + 2) % 13}`, tier: "berat", whyNot: "biaya lebih tinggi" },
    ]),
    "[]", i % 11 === 0 ? "error" : "ok", 20 + (i % 300), i % 100,
    mode === "shadow" ? (i % 2) : 0, i % 5 === 0 ? JSON.stringify({ model: "j", tier: "abu", cached: false }) : "null",
  );
}
db.exec("COMMIT");
console.log(
  "fixture ok",
  db.prepare("select count(*) c from yurRoutingLog").get().c,
  db.prepare("select count(*) c from yurHealthRollup").get().c,
);
db.close();
