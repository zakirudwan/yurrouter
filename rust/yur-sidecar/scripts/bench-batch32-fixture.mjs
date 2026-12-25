// Fixture SQLite Bench Batch #32 (dipakai bersama oleh Node dan sidecar Rust):
//   - 2000 baris yurRoutingLog (2/3 live, 1/3 shadow, campuran ladder/direct,
//     outcome ok/error, judge ada/tidak, id 1..2000)
//   - 100 sesi yurChatSessions + 500 pesan yurChatMessages (5 pesan/sesi)
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch32-fixture.mjs \
//     /tmp/bench32/data/db/data.sqlite

import { DatabaseSync } from "node:sqlite";

const dbfile = process.argv[2];
if (!dbfile) {
  console.error("usage: node bench-batch32-fixture.mjs <path-ke-data.sqlite>");
  process.exit(2);
}

const db = new DatabaseSync(dbfile);
db.exec(
  "PRAGMA journal_mode = WAL; DELETE FROM yurRoutingLog; DELETE FROM yurChatMessages; " +
  "DELETE FROM yurChatSessions; DELETE FROM settings; " +
  "INSERT INTO settings (id, data) VALUES (1, '{\"requireLogin\":false}');",
);
db.exec("CREATE TABLE IF NOT EXISTS kv (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key));");
db.exec("INSERT OR REPLACE INTO kv VALUES ('yur','sessionVersion','3'),('yur','revokedSessions','{}');");

const ins = db.prepare(`INSERT INTO yurRoutingLog
  (createdAt, mode, sessionId, apiKeyHash, promptChars, score, tier, strategy,
   reasons, steps, chosenModel, actualModel, candidates, escalations, outcome,
   latencyMs, costMicroUsd, shadowDiffers, judge)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
db.exec("BEGIN");
for (let i = 0; i < 2000; i++) {
  const mode = i % 3 === 0 ? "shadow" : "live";
  ins.run(
    new Date(Date.UTC(2026, 11, 20) + i * 1000).toISOString(), mode, `s${i % 100}`,
    `h${i % 50}`, 100 + (i % 500), 50 + (i % 40), i % 2 ? "ringan" : "sedang",
    i % 4 === 0 ? "ladder" : "direct",
    JSON.stringify([{ k: "skor", v: i % 10 }, { k: "biaya", v: i % 5 }]),
    JSON.stringify([{ step: 1, ms: 10 + (i % 50) }]),
    `prov-${i % 7}/model-${i % 13}`, `prov-${i % 7}/model-${i % 13}`,
    JSON.stringify([{ model: `prov-${i % 7}/model-${i % 13}`, score: 0.9 }]),
    "[]", i % 11 === 0 ? "error" : "ok", 20 + (i % 300), i % 100,
    mode === "shadow" ? (i % 2) : 0, i % 5 === 0 ? JSON.stringify({ model: "j", tier: "abu" }) : "null",
  );
}

const insS = db.prepare("INSERT INTO yurChatSessions (id,title,provider,model,createdAt,updatedAt) VALUES (?,?,?,?,?,?)");
for (let i = 0; i < 100; i++) {
  insS.run(
    `s${i}`, `Sesi benchmark ${i} dengan judul yang cukup panjang agar payload realistis`, "prov-a", "model-1",
    "2026-12-19T01:00:00.000Z", new Date(Date.UTC(2026, 11, 20) + i * 1000).toISOString(),
  );
}

const insM = db.prepare("INSERT INTO yurChatMessages (sessionId,role,content,model,latencyMs,promptTokens,completionTokens,createdAt) VALUES (?,?,?,?,?,?,?,?)");
for (let i = 0; i < 500; i++) {
  insM.run(
    `s${i % 100}`, i % 2 ? "assistant" : "user",
    `Pesan benchmark nomor ${i} berisi teks sedang untuk mengukur panjang payload respons chat.`,
    "model-1", 50 + (i % 100), 20 + (i % 50), 10 + (i % 30),
    new Date(Date.UTC(2026, 11, 20) + i * 500).toISOString(),
  );
}
db.exec("COMMIT");
console.log(
  "fixture ok",
  db.prepare("select count(*) c from yurRoutingLog").get().c,
  db.prepare("select count(*) c from yurChatSessions").get().c,
  db.prepare("select count(*) c from yurChatMessages").get().c,
);
db.close();
