// Fixture Bench Batch #48 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - <cwd>/logs/translator/*: 8 file allowlist GET /api/translator/load
//     (sama untuk kedua target karena keduanya dijalankan dengan cwd = <cwd>).
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan cwd yang sama untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch48-fixture.mjs \
//     /tmp/bench48/data/db/data.sqlite /tmp/bench48/cwd

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const cwd = process.argv[3];
if (!dbfile || !cwd) {
  console.error("usage: node bench-batch48-fixture.mjs <path-ke-data.sqlite> <cwd-dir>");
  process.exit(2);
}

const db = new DatabaseSync(dbfile);
db.exec(
  "PRAGMA journal_mode = WAL; DELETE FROM settings; " +
  "INSERT INTO settings (id, data) VALUES (1, '{\"requireLogin\":false}');",
);
db.exec("CREATE TABLE IF NOT EXISTS kv (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key));");
const setKv = db.prepare("INSERT OR REPLACE INTO kv VALUES ('yur', ?, ?)");
setKv.run("sessionVersion", "3");
setKv.run("revokedSessions", "{}");

const logsDir = path.join(cwd, "logs", "translator");
fs.mkdirSync(logsDir, { recursive: true });
const files = {
  "1_req_client.json": JSON.stringify({
    model: "gpt-4o-mini",
    messages: [
      { role: "system", content: "You are a helpful assistant." },
      { role: "user", content: "Halo dari fixture bench Batch #48." },
    ],
    stream: true,
  }),
  "2_req_source.json": JSON.stringify({
    model: "claude-sonnet-4",
    system: [{ type: "text", text: "system prompt" }],
    messages: [{ role: "user", content: [{ type: "text", text: "hai" }] }],
  }),
  "3_req_openai.json": JSON.stringify({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "openai pivot" }],
    stream: true,
  }),
  "4_req_target.json": JSON.stringify({
    contents: [{ role: "user", parts: [{ text: "target format" }] }],
  }),
  "5_res_provider.txt":
    "data: {\"id\":\"chatcmpl-1\",\"choices\":[{\"delta\":{\"content\":\"Hai\"}}]}\n\ndata: [DONE]\n",
  "6_res_openai.txt":
    "data: {\"id\":\"chatcmpl-2\",\"choices\":[{\"delta\":{\"content\":\"Hai juga\"}}]}\n\ndata: [DONE]\n",
  "7_res_client.txt":
    "event: message_start\ndata: {\"type\":\"message_start\"}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n",
  "7_res_client.json": JSON.stringify({
    id: "msg_1",
    type: "message",
    role: "assistant",
    content: [{ type: "text", text: "Hai dari klien." }],
    stop_reason: "end_turn",
  }),
};
for (const [name, content] of Object.entries(files)) {
  fs.writeFileSync(path.join(logsDir, name), content, "utf8");
}
db.close();
console.log(`fixture ok ${Object.keys(files).length} file di ${logsDir}`);
