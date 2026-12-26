// Fixture Bench Batch #46 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: {"requireLogin":false}
//   - kv: yur sessionVersion=3, revokedSessions={}
//   - HOME/.codewhale/config.toml: config CodeWhale dengan tabel tools/openai
//     (base_url localhost:20129), nested table, array campuran, multiline.
//   - HOME/.forge/config.toml: config ForgeCode dengan model, models.default,
//     providers.yurrouter dan dotted key.
//   - HOME/.jcode/config.toml: config jcode dengan 100 provider
//     (providers.provider-000 .. provider-099); salah satunya memakai
//     base_url localhost:20129 sehingga hasYurRouter=true.
//
// Jalankan terhadap DB yang sudah dimigrasi oleh boot pertama custom-server.js.
// HENTIKAN server sebelum menjalankan fixture supaya tidak ada race, lalu boot
// server baru (RSS bersih) dengan HOME yang sama untuk kedua target.
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch46-fixture.mjs \
//     /tmp/bench46/data/db/data.sqlite /tmp/bench46/home

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbfile = process.argv[2];
const home = process.argv[3];
if (!dbfile || !home) {
  console.error("usage: node bench-batch46-fixture.mjs <path-ke-data.sqlite> <home-dir>");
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

const codewhaleConfig = `# CodeWhale config - managed by YurRouter
model = "yurrouter/codewhale-model"
"2" = "dua"
"10" = "sepuluh"

[tools]
enabled = true
max_retries = 2

[openai]
base_url = "http://localhost:20129/v1"
api_key = "fixture-api-key"
model = "yurrouter/model"

[nested]
a.b = 1
nums = [1, 1.0, 1.5, 1e3, -0.0, 0x10, 0o7, 0b101, 1_000]
inline = { x = 1, y = { "2" = "b", "1" = "a" } }
esc = "tab\\there\\u00e9"
lit = 'raw\\path'
ml = """
line1
line2"""

[[servers]]
name = "satu"

[[servers]]
name = "dua"
`;

const forgeConfig = `# ForgeCode config - managed by YurRouter
model = "forge-model"
"10" = 10
"2" = 2

[models.default]
provider = "yurrouter"
base_url = "http://localhost:20129/v1"

[providers.yurrouter]
type = "openai"
a.b.c = 3
a.b.d = 4
`;

const jcodeProviders = [];
for (let i = 0; i < 100; i++) {
  const id = String(i).padStart(3, "0");
  jcodeProviders.push(
    `[providers.provider-${id}]\n` +
    `type = "openai-compatible"\n` +
    `base_url = "${i === 42 ? "http://localhost:20129/v1" : `https://api.example.invalid/${id}/v1`}"\n` +
    `models = ["model-a", "model-b", { name = "model-c" }]\n` +
    `extra = { retries = ${i % 5}, enabled = ${i % 2 === 0} }\n`,
  );
}
const jcodeConfig = `# Jcode config - managed by YurRouter
"10" = "sepuluh"
"2" = "dua"
default_provider = "provider-042"

${jcodeProviders.join("\n")}`;

const cwDir = path.join(home, ".codewhale");
const forgeDir = path.join(home, ".forge");
const jcodeDir = path.join(home, ".jcode");
fs.mkdirSync(cwDir, { recursive: true });
fs.mkdirSync(forgeDir, { recursive: true });
fs.mkdirSync(jcodeDir, { recursive: true });
const cwPath = path.join(cwDir, "config.toml");
const forgePath = path.join(forgeDir, "config.toml");
const jcodePath = path.join(jcodeDir, "config.toml");
fs.writeFileSync(cwPath, codewhaleConfig);
fs.writeFileSync(forgePath, forgeConfig);
fs.writeFileSync(jcodePath, jcodeConfig);

console.log(
  "fixture ok",
  codewhaleConfig.length,
  forgeConfig.length,
  jcodeConfig.length,
  cwPath,
  forgePath,
  jcodePath,
  db.prepare("select count(*) c from kv").get().c,
);
db.close();
