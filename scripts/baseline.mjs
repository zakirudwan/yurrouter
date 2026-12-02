// YurRouter — S0 baseline ukuran (Fase 4, 2 Des 2026).
//
// Mengukur angka nyata yang jadi patokan sebelum dashboard Svelte (S1+)
// dan addon Rust (R0+): tarball npm/cli, .next/standalone, JS dashboard
// di .next/static (total + chunk terbesar, raw + gzip per file), dan
// jumlah file registry provider.
//
// Pakai:
//   node scripts/baseline.mjs          # laporan markdown ke stdout
//   node scripts/baseline.mjs --json   # angka mentah JSON (buat CI/diff)
//
// Ukuran = jumlah byte isi file (apparent size, seperti `du -sb` tanpa
// overhead blok filesystem), jadi bisa dibandingkan antar mesin/OS.
// Gzip dihitung per file (zlib level 9) karena itu yang dikirim server
// per request — bukan gzip gabungan semua chunk sekaligus.
//
// Script ini hanya membaca; tidak membangun apa pun. Angka .next hanya
// bermakna sesudah `npm run build` di commit yang sama.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function sizeOf(files) {
  return files.reduce((sum, f) => sum + statSync(f).size, 0);
}

function dirStat(rel) {
  const files = walk(path.join(root, rel));
  return { path: rel, exists: existsSync(path.join(root, rel)), files: files.length, bytes: sizeOf(files) };
}

function fmt(bytes) {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(2)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

function gitHead() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "(bukan checkout git)";
  }
}

// --- tarball npm/cli di root (hasil `npm run cli:pack`) ---
const tarballs = readdirSync(root)
  .filter((name) => name.endsWith(".tgz"))
  .sort()
  .map((name) => {
    const st = statSync(path.join(root, name));
    return { path: name, bytes: st.size, mtime: st.mtime.toISOString() };
  });

// --- .next: standalone yang dikirim, static yang diunduh browser ---
const nextDir = dirStat(".next");
const nextCache = dirStat(".next/cache");
const standalone = dirStat(".next/standalone");
const standaloneModules = dirStat(".next/standalone/node_modules");
const staticAll = dirStat(".next/static");

const staticFiles = walk(path.join(root, ".next/static")).map((full) => ({
  rel: path.relative(root, full),
  bytes: statSync(full).size,
  ext: path.extname(full).toLowerCase(),
}));
const byExt = {};
for (const f of staticFiles) {
  byExt[f.ext] ??= { files: 0, bytes: 0 };
  byExt[f.ext].files += 1;
  byExt[f.ext].bytes += f.bytes;
}

const jsFiles = staticFiles.filter((f) => f.ext === ".js");
const jsGzipBytes = jsFiles.reduce(
  (sum, f) => sum + gzipSync(readFileSync(path.join(root, f.rel)), { level: 9 }).length,
  0,
);
const cssFiles = staticFiles.filter((f) => f.ext === ".css");
const cssGzipBytes = cssFiles.reduce(
  (sum, f) => sum + gzipSync(readFileSync(path.join(root, f.rel)), { level: 9 }).length,
  0,
);

const topJs = [...jsFiles]
  .sort((a, b) => b.bytes - a.bytes)
  .slice(0, 10)
  .map((f) => ({
    path: f.rel,
    bytes: f.bytes,
    gzipBytes: gzipSync(readFileSync(path.join(root, f.rel)), { level: 9 }).length,
  }));
const largestStatic = [...staticFiles].sort((a, b) => b.bytes - a.bytes)[0] ?? null;

// --- registry provider ---
const registryDir = path.join(root, "open-sse/providers/registry");
const registryFiles = existsSync(registryDir)
  ? readdirSync(registryDir).filter((name) => name.endsWith(".js"))
  : [];
const registry = {
  path: "open-sse/providers/registry",
  files: registryFiles.length,
  bytes: sizeOf(registryFiles.map((name) => path.join(registryDir, name))),
};

const cliApp = dirStat("cli/app");

const report = {
  generatedAt: new Date().toISOString(),
  gitHead: gitHead(),
  node: process.version,
  tarballs,
  next: {
    totalBytes: nextDir.bytes,
    totalFiles: nextDir.files,
    cacheBytes: nextCache.bytes,
    withoutCacheBytes: nextDir.bytes - nextCache.bytes,
  },
  standalone: { ...standalone, nodeModulesBytes: standaloneModules.bytes },
  cliApp,
  static: {
    ...staticAll,
    byExt,
    js: { files: jsFiles.length, bytes: sizeOf(jsFiles.map((f) => path.join(root, f.rel))), gzipBytes: jsGzipBytes },
    css: { files: cssFiles.length, bytes: sizeOf(cssFiles.map((f) => path.join(root, f.rel))), gzipBytes: cssGzipBytes },
    largestFile: largestStatic,
    topJsChunks: topJs,
  },
  registry,
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

const lines = [];
lines.push(`- Tanggal ukur: ${report.generatedAt}`);
lines.push(`- Commit: \`${report.gitHead}\` · Node ${report.node}`);
lines.push("");
lines.push("| Artefak | Ukuran | File | Catatan |");
lines.push("|---|---:|---:|---|");
for (const t of tarballs) {
  lines.push(`| Tarball \`${t.path}\` | ${fmt(t.bytes)} (${t.bytes.toLocaleString("id-ID")} B) | — | hasil \`cli:pack\` terakhir di root, mtime ${t.mtime} — bisa lebih tua dari commit di atas |`);
}
if (tarballs.length === 0) lines.push("| Tarball `*.tgz` | — | — | tidak ada di root; jalankan `npm run cli:pack` dulu |");
lines.push(`| \`.next/standalone\` | ${fmt(standalone.bytes)} | ${standalone.files} | yang benar-benar dijalankan; node_modules ${fmt(standaloneModules.bytes)} |`);
lines.push(`| \`cli/app\` | ${fmt(cliApp.bytes)} | ${cliApp.files} | salinan app di dalam paket CLI |`);
lines.push(`| \`.next\` tanpa cache | ${fmt(report.next.withoutCacheBytes)} | — | total ${fmt(nextDir.bytes)} dikurangi cache build ${fmt(nextCache.bytes)} (cache tidak dikirim) |`);
lines.push(`| \`.next/static\` (semua) | ${fmt(staticAll.bytes)} | ${staticAll.files} | yang bisa diunduh browser dashboard |`);
lines.push(`| JS dashboard (\`.next/static/**/*.js\`) | ${fmt(report.static.js.bytes)} raw · ${fmt(jsGzipBytes)} gzip | ${jsFiles.length} | gzip per file level 9 |`);
lines.push(`| CSS dashboard | ${fmt(report.static.css.bytes)} raw · ${fmt(cssGzipBytes)} gzip | ${cssFiles.length} | |`);
for (const [ext, v] of Object.entries(byExt).sort((a, b) => b[1].bytes - a[1].bytes)) {
  lines.push(`| \`.next/static\` \`${ext || "(tanpa ekstensi)"}\` | ${fmt(v.bytes)} | ${v.files} | |`);
}
lines.push(`| Registry provider \`open-sse/providers/registry/*.js\` | ${fmt(registry.bytes)} | ${registry.files} | satu file per provider |`);
lines.push("");
if (largestStatic) {
  lines.push(`File terbesar di \`.next/static\`: \`${largestStatic.rel}\` — ${fmt(largestStatic.bytes)}.`);
  lines.push("");
}
lines.push("Chunk JS terbesar:");
lines.push("");
lines.push("| Chunk | Raw | Gzip |");
lines.push("|---|---:|---:|");
for (const c of topJs) {
  lines.push(`| \`${c.path.replace(".next/static/", "")}\` | ${fmt(c.bytes)} | ${fmt(c.gzipBytes)} |`);
}
console.log(lines.join("\n"));
