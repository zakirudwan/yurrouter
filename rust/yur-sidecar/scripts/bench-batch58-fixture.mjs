// Fixture Bench Batch #58 (dipakai bersama oleh Node dan sidecar Rust):
//   - settings: requireLogin=true.
//   - kv yur: sessionVersion=3, revokedSessions={}.
//   - jwt-secret tetap + cookie auth_token penuh (totpVerified) ditulis ke
//     <dataDir>/bench58-cookie.txt.
//   - providerConnections: 44 koneksi beragam (41 eligible, 3 tidak eligible):
//     provider usage-supported dengan authType oauth / mcode-lease / apikey,
//     name panjang ber-token 32+ (ter-mask), providerSpecificData beragam,
//     priority 0/NULL/duplikat/negatif, isActive 0/1, provider di luar
//     USAGE_SUPPORTED_PROVIDERS.
//
// Jalankan terhadap dataDir yang DB-nya SUDAH dimigrasi oleh boot pertama
// custom-server.js (HENTIKAN server dulu, lalu boot ulang Node + sidecar
// dengan DATA_DIR yang sama).
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch58-fixture.mjs /home/boxd/bench58/data

import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("usage: node bench-batch58-fixture.mjs <data-dir>");
  process.exit(2);
}
const resolvedDataDir = path.resolve(dataDir);
const dedicatedBenchDir =
  path.basename(resolvedDataDir) === "data" &&
  path.basename(path.dirname(resolvedDataDir)).startsWith("bench58");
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

const JWT_SECRET = "bench58-secret-0123456789abcdef0123456789";
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, "jwt-secret"), JWT_SECRET, { mode: 0o600 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = b64({ alg: "HS256", typ: "JWT" });
const body = b64({
  iat: now, exp: now + 24 * 3600, authenticated: true,
  jti: "bench58-jti", sv: 3, totpVerified: true,
});
const sig = crypto.createHmac("sha256", JWT_SECRET)
  .update(`${head}.${body}`).digest("base64url");
const token = `${head}.${body}.${sig}`;
fs.writeFileSync(path.join(dataDir, "bench58-cookie.txt"), token, { mode: 0o600 });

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
const ins = db.prepare(
  "INSERT INTO providerConnections (id, provider, authType, name, email, " +
  "priority, isActive, data, createdAt, updatedAt) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
const created = "2026-12-20T01:00:00.000Z";
const updated = "2026-12-20T02:00:00.000Z";
const add = (id, provider, authType, name, email, priority, isActive, data) =>
  ins.run(id, provider, authType, name, email, priority, isActive,
    JSON.stringify(data), created, updated);

// 12 koneksi codex (oauth) campuran aktif/nonaktif
for (let i = 0; i < 12; i++) {
  add(`c-codex-${i}`, "codex", "oauth",
    i === 0 ? "abcdefgh12345678abcdefgh12345678" : `Codex Akun ${i}`,
    `codex-${i}@example.com`, i % 4 === 0 ? null : i, i % 3 === 0 ? 0 : 1, {
      idToken: "id-token",
      refreshToken: "refresh-token",
      providerSpecificData: {
        chatgptAccountId: `acc-${i}`,
        chatgptPlanType: i % 2 === 0 ? "plus" : "pro",
        baseUrl: "https://chatgpt.example/v1",
        username: `codex-user-${i}`,
        extra: "dibuang",
      },
    });
}
// 8 koneksi groq (apikey)
for (let i = 0; i < 8; i++) {
  add(`c-groq-${i}`, "groq", "apikey", `Groq Akun ${i}`,
    i % 2 === 0 ? `groq-${i}@example.com` : null, i, i % 4 === 1 ? 0 : 1, {
      apiKey: "gsk-rahasia",
      providerSpecificData: {
        baseUrl: "https://groq.example/v1",
        region: ["us-east", "sg", "eu"][i % 3],
        extra: "dibuang",
      },
    });
}
// 6 koneksi ollama (apikey)
for (let i = 0; i < 6; i++) {
  add(`c-ollama-${i}`, "ollama", "apikey", `Ollama ${i}`, null,
    10 + i, 1, {
      providerSpecificData: { baseUrl: "http://127.0.0.1:11434", region: "lokal" },
    });
}
// 4 koneksi antigravity (mcode-lease / oauth)
for (let i = 0; i < 4; i++) {
  add(`c-antigravity-${i}`, "antigravity",
    i % 2 === 0 ? "mcode-lease" : "oauth", `Antigravity ${i}`, null,
    -2 + i, i % 2, {
      providerSpecificData: { region: "jp", projectId: `proj-${i}` },
    });
}
// 3 koneksi deepseek (apikey) + 3 kiro (apikey)
for (let i = 0; i < 3; i++) {
  add(`c-deepseek-${i}`, "deepseek", "apikey", `DeepSeek ${i}`, null,
    5 + i, 1, {
      apiKey: "sk-rahasia",
      providerSpecificData: { region: "id" },
    });
  add(`c-kiro-${i}`, "kiro", "apikey", null, null, 7 + i, i % 2, {
    apiKey: "kiro-rahasia",
    displayName: `Kiro ${i}`,
    globalPriority: i,
    providerSpecificData: {
      baseUrl: "https://kiro.example/v1",
      profileArn: "arn:aws:codewhisperer:profile/x",
      authMethod: "idc",
      authKind: "sso",
      apiKey: "dibuang",
    },
  });
}
// 3 koneksi tidak eligible (provider di luar daftar / authType salah)
// + 1 koneksi cursor mcode-lease yang ELIGIBLE (lease melewati cek apiKey).
add("c-openai", "openai", "oauth", "OpenAI OAuth", null, 1, 1, {});
add("c-claude-key", "claude", "apikey", "Claude Key", null, 1, 1, {
  apiKey: "claude-rahasia",
  providerSpecificData: { region: "us" },
});
add("c-unknown", "foo", "oauth", "Foo OAuth", null, 1, 1, {});
add("c-cursor-lease", "cursor", "mcode-lease", "Cursor Lease", null, 1, 1, {
  providerSpecificData: { region: "us" },
});
// 4 koneksi codex/oauth dengan idToken kosong (bukan target backfill)
for (let i = 0; i < 4; i++) {
  add(`c-codex-notoken-${i}`, "codex", "oauth", `Codex NoToken ${i}`,
    `notoken-${i}@example.com`, 30 + i, 1, {
      idToken: "",
      providerSpecificData: { chatgptAccountId: `acc-nt-${i}` },
    });
}

db.close();
console.log(
  `fixture ok dataDir=${dataDir} token=${path.join(dataDir, "bench58-cookie.txt")}`);
