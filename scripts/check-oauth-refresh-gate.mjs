#!/usr/bin/env node
// Grep-gate pintu tunggal refresh OAuth.
//
// Jalur refresh kredensial koneksi WAJIB lewat
// refreshConnectionCredentials (single-flight per koneksi + adopsi RT
// terbaru dari DB + retry di dalam flight + persist CAS). Panggilan
// refresh langsung di luar pintu adalah bypass yang dulu membuat tiga
// lock tidak saling kenal + 401 chatCore tanpa lock.
//
// Dilarang di src/ + open-sse/ (di luar allowlist di bawah):
//   .refreshCredentials(        executor refresh langsung
//   refreshProviderCredentials( oauthCredentialManager langsung
//   refreshTokenByProvider(     provider refresh langsung
//   refreshWithRetry(           retry di luar flight
// Pengecualian sah: baris `refreshFn:` (refresh sungguhan yang disuntik
// KE pintu), definisi/wrapper layer refresh itu sendiri, dan allowlist
// legacy eksplisit beralasan.
//
// Usage: node scripts/check-oauth-refresh-gate.mjs [rootDir]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.argv[2] || join(fileURLToPath(new URL(".", import.meta.url)), "..");

// File yang memang layer refresh (definisi/wrapper/pintu), bukan caller.
const LAYER_FILES = new Set([
  "open-sse/services/refreshConnectionCredentials.js",
  "open-sse/services/oauthCredentialManager.js",
  "open-sse/services/tokenRefresh.js",
  "src/sse/services/tokenRefresh.js",
]);

// Legacy yang belum dimigrasi — eksplisit + alasan, bukan diam-diam.
// Batch berikutnya: migrasi dua ini lalu hapus dari allowlist.
const LEGACY_ALLOWLIST = new Map([
  [
    "src/app/api/providers/[id]/test/testUtils.js",
    "provider test manual: cabang fetch sendiri per provider, hasil tidak dipersist sebagai refresh koneksi reguler",
  ],
  [
    "open-sse/services/grokCliModels.js",
    "fetch models grok-cli tanpa jaminan connectionId/DB; persist lewat onCredentialsRefreshed caller",
  ],
]);

const FORBIDDEN = [
  /\.refreshCredentials\s*\(/,
  /(?<![\w.])refreshProviderCredentials\s*\(/,
  /(?<![\w.])refreshTokenByProvider\s*\(/,
  /(?<![\w.])refreshWithRetry\s*\(/,
];

function* walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) yield* walk(full);
    else if (entry.endsWith(".js") || entry.endsWith(".mjs")) yield full;
  }
}

const violations = [];
for (const base of ["src", "open-sse"]) {
  for (const file of walk(join(root, base))) {
    const rel = relative(root, file).split(sep).join("/");
    if (LAYER_FILES.has(rel) || LEGACY_ALLOWLIST.has(rel)) continue;
    // Executor adalah implementasi refreshFn itu sendiri.
    if (rel.startsWith("open-sse/executors/")) continue;
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
      // Refresh sungguhan yang disuntik ke pintu tunggal.
      if (/refreshFn\s*:/.test(line)) return;
      for (const pattern of FORBIDDEN) {
        if (pattern.test(line)) {
          violations.push(`${rel}:${i + 1}: ${trimmed}`);
          break;
        }
      }
    });
  }
}

if (violations.length > 0) {
  console.error("oauth-refresh-gate FAIL: jalur refresh langsung di luar pintu tunggal:");
  for (const v of violations) console.error(`  ${v}`);
  console.error(
    "Pakai refreshConnectionCredentials (src/sse/services/tokenRefresh.js) " +
      "dengan refreshFn, atau tambahkan allowlist beralasan di scripts/check-oauth-refresh-gate.mjs.",
  );
  process.exit(1);
}

console.log("oauth-refresh-gate OK: semua jalur refresh koneksi lewat pintu tunggal");
