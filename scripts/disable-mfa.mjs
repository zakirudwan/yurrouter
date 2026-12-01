// YurRouter Fase S (item 27a) — CLI darurat: nonaktifkan TOTP.
//
// Dipakai bila authenticator + kode pemulihan hilang DAN env
// YUR_DISABLE_MFA tidak bisa dipakai (mis. server jauh).
// Menghapus state TOTP dari tabel kv (scope dashboardMfa).
//
//   DATA_DIR=/home/hatch/.yurrouter node scripts/disable-mfa.js [--force]
//
// Tanpa --force, skrip minta konfirmasi ketik "YA". DATA_DIR default
// ~/.yurrouter. Skrip ini standalone (node:sqlite bawaan Node) — tidak
// memakai alias @/ supaya bisa jalan dari mana saja.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const dataDir = process.env.DATA_DIR || path.join(os.homedir(), ".yurrouter");
const dbFile = path.join(dataDir, "db", "data.sqlite");

if (!fs.existsSync(dbFile)) {
  console.error(`Database tidak ditemukan: ${dbFile}`);
  process.exit(1);
}

async function confirm() {
  if (process.argv.includes("--force")) return true;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => rl.question("Nonaktifkan TOTP dashboard? Ketik YA untuk lanjut: ", resolve));
  rl.close();
  return answer.trim().toUpperCase() === "YA";
}

if (!(await confirm())) {
  console.log("Dibatalkan — TOTP tetap aktif.");
  process.exit(0);
}

const db = new DatabaseSync(dbFile);
const row = db.prepare(`SELECT value FROM kv WHERE scope = ? AND key = ?`).get("dashboardMfa", "state");
if (!row) {
  console.log("TOTP memang belum pernah diaktifkan (tidak ada state).");
} else {
  db.prepare(`DELETE FROM kv WHERE scope = ? AND key = ?`).run("dashboardMfa", "state");
  console.log("TOTP dinonaktifkan. Login berikutnya hanya butuh password — segera enroll ulang.");
}
db.close();
