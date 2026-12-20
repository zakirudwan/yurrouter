#!/usr/bin/env node
// Grep-gate pintu tunggal refresh OAuth.
//
// Jalur refresh kredensial koneksi WAJIB lewat
// refreshConnectionCredentials (single-flight per koneksi + adopsi RT
// terbaru dari DB + retry di dalam flight + persist CAS). Panggilan
// refresh langsung di luar pintu adalah bypass yang dulu membuat tiga
// lock tidak saling kenal + 401 chatCore tanpa lock.
//
// Dilarang di src/ + open-sse/ (.js/.mjs/.ts/.tsx/.mts/.cts):
//   .refreshCredentials(        executor refresh langsung
//   refreshProviderCredentials( oauthCredentialManager langsung
//   refreshTokenByProvider(     provider refresh langsung
//   refreshWithRetry(           retry di luar flight
//   refreshKiroToken(           refresh kiro katalog langsung
//   refreshCopilotToken(        refresh copilot katalog langsung
//   ["refreshCredentials"](     bracket access
//   const f = e.refreshCredentials / const { refreshCredentials } = e
//                               alias/destrukturisasi untuk dipanggil nanti
//   grant_type/grantType "refresh_token" + fetch token Google langsung
//                               fetch refresh token di luar layer
// Pengecualian sah: SATU panggilan pada baris `refreshFn:` (refresh
// sungguhan yang disuntik KE pintu; panggilan kedua di baris yang sama
// tetap pelanggaran), definisi/wrapper layer refresh itu sendiri, dan
// executor (implementasi refreshFn).
//
// Batas jujur: ini grep-gate, bukan bukti semantik. Ia menangkap pola
// di atas; jalur refresh dengan nama/transport yang sama sekali baru
// tidak terdeteksi dan wajib ditambah polanya di sini.
//
// Usage: node scripts/check-oauth-refresh-gate.mjs [rootDir]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.argv[2] || join(fileURLToPath(new URL(".", import.meta.url)), "..");

// File yang memang layer refresh (definisi/wrapper/pintu/implementasi
// per provider yang dipanggil layer), bukan caller.
const LAYER_FILES = new Set([
  "open-sse/services/refreshConnectionCredentials.js",
  "open-sse/services/oauthCredentialManager.js",
  "open-sse/services/tokenRefresh.js",
  "open-sse/services/tokenRefresh/providers.js",
  "open-sse/services/tokenRefresh/dedup.js",
  "src/sse/services/tokenRefresh.js",
  "src/lib/oauth/services/kiro.js",
  "src/lib/oauth/services/xai.js",
  "src/lib/oauth/kiroExternalIdp.js",
]);

const CALL_PATTERNS = [
  /\.refreshCredentials\s*\(/g,
  /(?<![\w.])refreshProviderCredentials\s*\(/g,
  /(?<![\w.])refreshTokenByProvider\s*\(/g,
  /(?<![\w.])refreshWithRetry\s*\(/g,
  /(?<![\w.])refreshKiroToken\s*\(/g,
  /(?<![\w.])refreshCopilotToken\s*\(/g,
  /\[\s*["'](?:refreshCredentials|refreshProviderCredentials|refreshTokenByProvider|refreshWithRetry|refreshKiroToken|refreshCopilotToken)["']\s*\]\s*\(/g,
];

const ALIAS_PATTERNS = [
  // const f = e.refreshCredentials; / = refreshProviderCredentials;
  /=\s*(?:[\w$]+\s*\.\s*)?(?:refreshCredentials|refreshProviderCredentials|refreshTokenByProvider|refreshWithRetry|refreshKiroToken|refreshCopilotToken)\s*(?:[;,)\]]|$)/,
  // const { refreshCredentials } = e / const { refreshCredentials: f } = e
  /\{\s*[^}]*\b(?:refreshCredentials|refreshProviderCredentials|refreshTokenByProvider|refreshWithRetry|refreshKiroToken|refreshCopilotToken)\b[^}]*\}\s*=/,
  // const f = e["refreshCredentials"];
  /\[\s*["'](?:refreshCredentials|refreshProviderCredentials|refreshTokenByProvider|refreshWithRetry|refreshKiroToken|refreshCopilotToken)["']\s*\]\s*(?:[;,)\]]|$)/,
];

const DIRECT_TOKEN_PATTERNS = [
  /\bgrant_?type\s*:\s*["']refresh_token["']/i,
  /\bfetch\s*\([^)]*oauth2\.googleapis\.com\/token/,
];

const SCANNED_EXTENSIONS = [".js", ".mjs", ".ts", ".tsx", ".mts", ".cts"];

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
    else if (SCANNED_EXTENSIONS.some((ext) => entry.endsWith(ext))) yield full;
  }
}

const violations = [];
for (const base of ["src", "open-sse"]) {
  for (const file of walk(join(root, base))) {
    const rel = relative(root, file).split(sep).join("/");
    if (LAYER_FILES.has(rel)) continue;
    // Executor adalah implementasi refreshFn itu sendiri.
    if (rel.startsWith("open-sse/executors/")) continue;
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
      // Refresh sungguhan yang disuntik ke pintu tunggal: tepat satu
      // panggilan pada baris refreshFn: ditoleransi.
      const callCount = CALL_PATTERNS.reduce(
        (sum, pattern) => sum + [...line.matchAll(pattern)].length,
        0,
      );
      const allowedCalls = /refreshFn\s*:/.test(line) ? 1 : 0;
      if (callCount > allowedCalls) {
        violations.push(`${rel}:${i + 1}: ${trimmed}`);
        return;
      }
      if (callCount === 0) {
        for (const pattern of [...ALIAS_PATTERNS, ...DIRECT_TOKEN_PATTERNS]) {
          if (pattern.test(line)) {
            violations.push(`${rel}:${i + 1}: ${trimmed}`);
            break;
          }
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
      "dengan refreshFn, atau tambahkan file layer refresh beralasan di scripts/check-oauth-refresh-gate.mjs.",
  );
  process.exit(1);
}

console.log(
  "oauth-refresh-gate OK: tidak ada jalur refresh langsung terdeteksi di luar pintu tunggal " +
    "(grep-gate pola call/bracket/alias/grant; bukan bukti semantik)",
);
