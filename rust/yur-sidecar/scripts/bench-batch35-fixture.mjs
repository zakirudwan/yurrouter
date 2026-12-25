// Fixture SQLite Bench Batch #35 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={},
//     routing:config (autoPromoteEnabled=true, parameter hysteresis
//     realistis, 300 entri powerOverridesAuto: 180 masih aktif dalam TTL
//     24 jam, 120 sudah kedaluwarsa; plus beberapa entri rusak/non-objek)
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch35-fixture.mjs \
//     /tmp/bench35/data/db/data.sqlite

import { DatabaseSync } from "node:sqlite";

const dbfile = process.argv[2];
if (!dbfile) {
  console.error("usage: node bench-batch35-fixture.mjs <path-ke-data.sqlite>");
  process.exit(2);
}

const db = new DatabaseSync(dbfile);
db.exec(
  "PRAGMA journal_mode = WAL; DELETE FROM settings; " +
  "INSERT INTO settings (id, data) VALUES (1, '{\"requireLogin\":false}');",
);
db.exec("CREATE TABLE IF NOT EXISTS kv (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key));");

const nowMs = Date.now();
const powerOverridesAuto = {};
for (let i = 0; i < 300; i++) {
  const fresh = i < 180;
  const ageMs = fresh
    ? 60_000 + i * 470_000 // ~1 menit .. ~23 jam
    : 25 * 3_600_000 + (i - 180) * 900_000; // > 24 jam
  const key = `provider-${i % 12}/model-${i % 37}`;
  if (i % 47 === 46) {
    // entri non-objek / tanpa promotedAt valid (dibuang prune JS)
    powerOverridesAuto[`${key}-rusak`] = i % 2 === 0 ? "bukan-objek" : { power: 5 };
    continue;
  }
  powerOverridesAuto[key] = {
    power: 4 + (i % 7),
    source: "auto-promote",
    combo: `combo-${i % 19}`,
    promotedAt: new Date(nowMs - ageMs).toISOString(),
    wins: 3 + (i % 11),
    reason: `Pemenang combo dengan margin ${3 + (i % 5)} kemenangan atas #1 dan rasio sukses ${(90 + (i % 10))}%.`,
  };
}
const routingConfig = {
  lightMax: 40,
  heavyMin: 70,
  autoPromoteEnabled: true,
  autoPromoteMinWins: 3,
  autoPromoteMinRequests: 5,
  autoPromoteMinSuccessRate: 0.9,
  autoPromoteCooldownMs: 3600000,
  autoPromoteTtlMs: 86400000,
  powerOverridesAuto,
};
const setKv = db.prepare("INSERT OR REPLACE INTO kv VALUES ('yur', ?, ?)");
setKv.run("sessionVersion", "3");
setKv.run("revokedSessions", "{}");
setKv.run("routing:config", JSON.stringify(routingConfig));

console.log(
  "fixture ok",
  Object.keys(powerOverridesAuto).length,
  db.prepare("select count(*) c from kv").get().c,
);
db.close();
