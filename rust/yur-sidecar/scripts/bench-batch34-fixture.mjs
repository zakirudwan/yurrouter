// Fixture SQLite Bench Batch #34 (dipakai bersama oleh Node dan sidecar Rust):
//   - 5000 baris yurRoutingLog live dalam 30 hari terakhir (semua tier
//     ringan/menengah/berat, sebagian eskalasi + gagal, JSON kolom realistis)
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={},
//     routing:config (default eksplisit), autotune:history (5 entri)
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch34-fixture.mjs \
//     /tmp/bench34/data/db/data.sqlite

import { DatabaseSync } from "node:sqlite";

const dbfile = process.argv[2];
if (!dbfile) {
  console.error("usage: node bench-batch34-fixture.mjs <path-ke-data.sqlite>");
  process.exit(2);
}

const db = new DatabaseSync(dbfile);
db.exec(
  "PRAGMA journal_mode = WAL; DELETE FROM yurRoutingLog; DELETE FROM settings; " +
  "INSERT INTO settings (id, data) VALUES (1, '{\"requireLogin\":false}');",
);
db.exec("CREATE TABLE IF NOT EXISTS kv (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key));");

const nowMs = Date.now();
const history = [];
for (let i = 0; i < 5; i++) {
  history.push({
    field: i % 2 === 0 ? "lightMax" : "heavyMin",
    from: i % 2 === 0 ? 40 : 70,
    to: i % 2 === 0 ? 45 : 65,
    reason: i % 2 === 0
      ? "Hanya 4% request ringan naik tingkat dan gagal <10% — ambang ringan bisa dinaikkan (lebih hemat)."
      : "40% request menengah naik ke berat — skor aturan meremehkan tugas menengah.",
    at: new Date(nowMs - (i + 1) * 86400000).toISOString(),
    samples: 5000 - i * 37,
  });
}
const routingConfig = {
  lightMax: 40,
  heavyMin: 70,
  autoTuneMode: "suggest",
  autoTuneMinSamples: 50,
  autoTuneMaxStep: 5,
};
const setKv = db.prepare("INSERT OR REPLACE INTO kv VALUES ('yur', ?, ?)");
setKv.run("sessionVersion", "3");
setKv.run("revokedSessions", "{}");
setKv.run("routing:config", JSON.stringify(routingConfig));
setKv.run("autotune:history", JSON.stringify(history));

const ins = db.prepare(`INSERT INTO yurRoutingLog
  (createdAt, mode, sessionId, apiKeyHash, promptChars, score, tier, strategy,
   reasons, steps, chosenModel, actualModel, candidates, escalations, outcome,
   latencyMs, costMicroUsd, shadowDiffers, judge)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
db.exec("BEGIN");
for (let i = 0; i < 5000; i++) {
  const tier = i % 10 < 4 ? "light" : i % 10 < 8 ? "medium" : "heavy";
  const escalated = (tier === "light" && i % 3 === 0) ||
    (tier === "medium" && i % 11 === 0) ||
    (tier === "heavy" && i % 23 === 0);
  const outcome = i % 97 === 0 ? "all_failed"
    : i % 131 === 0 ? "no_candidate"
    : i % 53 === 0 ? "error" : "ok";
  const provider = `prov-${i % 7}`;
  const model = `model-${i % 13}`;
  const chosen = `${provider}/${model}`;
  // i=0 terbaru, i=4999 ~28,9 hari lalu: seluruhnya di dalam jendela 30 hari
  // dengan margin aman dari batas sejak.
  const createdAt = new Date(nowMs - (i + 1) * 500000).toISOString();
  ins.run(
    createdAt, "live", `s${i % 100}`, `h${i % 50}`, 100 + (i % 500),
    50 + (i % 40), tier, i % 4 === 0 ? "ladder" : "direct",
    JSON.stringify([{ k: "skor", v: i % 10 }, { k: "biaya", v: i % 5 }]),
    JSON.stringify([{ step: 1, ms: 10 + (i % 50) }]),
    chosen, chosen,
    JSON.stringify([
      { model: chosen, tier, reason: "dipilih" },
      { model: `prov-${(i + 1) % 7}/model-${(i + 1) % 13}`, tier: "sedang", whyNot: "skor lebih rendah" },
    ]),
    escalated ? JSON.stringify([{ from: tier, to: tier === "light" ? "medium" : "heavy", reason: "naik tingkat" }]) : "[]",
    outcome, 20 + (i % 300), i % 100, 0,
    i % 5 === 0 ? JSON.stringify({ model: "j", tier: "abu", cached: false }) : "null",
  );
}
db.exec("COMMIT");
console.log(
  "fixture ok",
  db.prepare("select count(*) c from yurRoutingLog").get().c,
  db.prepare("select count(*) c from kv").get().c,
);
db.close();
