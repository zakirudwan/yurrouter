#!/usr/bin/env node
// Anggaran performa YurRouter (batch D): ukur build output .next/static,
// hitung brotli+gzip per file, bandingkan target JS awal <= 70 KB brotli
// dan CSS total <= 30 KB brotli, estimasi transfer Slow 4G kasar.
//
// Pakai: node scripts/perf-budget.mjs [--strict] [--dir .next] [--quality 9] [--json]
//   --strict  exit 1 bila JS awal / CSS total lewat anggaran
//             (default: hanya lapor, exit 0; build tidak ada -> exit 2)
// Target acuan: JS awal <= 70 KB brotli, CSS <= 30 KB, LCP <= 2,5 dtk
// di Slow 4G (1,6 Mbps, RTT 150 ms). LCP asli butuh pengukuran browser;
// di sini hanya estimasi transfer: 2xRTT (koneksi+request pertama,
// keep-alive) + byte brotli JS awal+CSS terbesar lewat 1,6 Mbps.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, extname } from "node:path";
import { brotliCompressSync, gzipSync, constants as zlibConstants } from "node:zlib";

const KB = 1024;
const BUDGET_JS_INITIAL_BROTLI = 70 * KB;
const BUDGET_CSS_TOTAL_BROTLI = 30 * KB;
const SLOW4G_BITS_PER_SEC = 1.6 * 1000 * 1000;
const SLOW4G_RTT_MS = 150;

const args = process.argv.slice(2);
const strict = args.includes("--strict");
const asJson = args.includes("--json");
function argValue(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const distDir = resolve(argValue("--dir", process.env.NEXT_DIST_DIR || ".next"));
const quality = Math.min(11, Math.max(0, Number(argValue("--quality", "9")) || 9));

const staticDir = join(distDir, "static");
if (!existsSync(staticDir)) {
  console.error(`[perf-budget] Build output tidak ditemukan: ${staticDir}`);
  console.error("[perf-budget] Jalankan `npm run build` dulu, atau arahkan --dir ke dist dir lain.");
  process.exit(2);
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

// Format yang sudah terkompresi (font/gambar): brotli/gzip praktis
// tidak mengecilkan, jadi ukurannya dianggap = raw (hemat waktu ukur).
const PRECOMPRESSED = new Set([".woff2", ".woff", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".ico"]);

function measure(file) {
  const buf = readFileSync(file);
  const path = relative(distDir, file).split("\\").join("/");
  if (PRECOMPRESSED.has(extname(path).toLowerCase())) {
    return { path, raw: buf.length, brotli: buf.length, gzip: buf.length };
  }
  return {
    path,
    raw: buf.length,
    brotli: brotliCompressSync(buf, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: quality },
    }).length,
    gzip: gzipSync(buf, { level: 9 }).length,
  };
}

const files = walk(staticDir).map(measure);
const js = files.filter((f) => extname(f.path) === ".js");
const css = files.filter((f) => extname(f.path) === ".css");
const media = files.filter((f) => !js.includes(f) && !css.includes(f));

const sum = (list, key) => list.reduce((acc, f) => acc + f[key], 0);
const byBrotliDesc = (a, b) => b.brotli - a.brotli;

// JS awal = rootMainFiles dari build-manifest (webpack + framework +
// main-app, dimuat di setiap rute). polyfillFiles dikecualikan: hanya
// untuk browser lama (nomodule). Bila manifest tidak ada, fallback ke
// chunk JS terbesar sebagai pendekatan kasar.
let initialJs = [];
let initialSource = "build-manifest rootMainFiles";
try {
  const manifest = JSON.parse(readFileSync(join(distDir, "build-manifest.json"), "utf8"));
  const rootMain = Array.isArray(manifest.rootMainFiles) ? manifest.rootMainFiles : [];
  initialJs = rootMain
    .map((p) => js.find((f) => f.path === p))
    .filter(Boolean);
} catch { /* manifest tidak terbaca -> fallback di bawah */ }
if (initialJs.length === 0 && js.length > 0) {
  initialJs = [[...js].sort(byBrotliDesc)[0]];
  initialSource = "fallback: chunk JS terbesar (build-manifest tidak terbaca)";
}

const largestJs = [...js].sort(byBrotliDesc)[0] || null;
const largestCss = [...css].sort(byBrotliDesc)[0] || null;
const largestMedia = [...media].sort(byBrotliDesc)[0] || null;
// Chunk halaman rute terbesar (app/**/page-*.js) untuk gambaran rute terberat.
const pageChunks = js.filter((f) => /\/page-[^/]+\.js$/.test(f.path));
const largestPage = [...pageChunks].sort(byBrotliDesc)[0] || null;

const initialJsBrotli = sum(initialJs, "brotli");
const cssTotalBrotli = sum(css, "brotli");
const jsOver = initialJsBrotli > BUDGET_JS_INITIAL_BROTLI;
const cssOver = cssTotalBrotli > BUDGET_CSS_TOTAL_BROTLI;

// Estimasi Slow 4G: HTML tidak dihitung (tidak ada di static output).
const transferBytes = initialJsBrotli + (largestCss ? largestCss.brotli : 0);
const transferMs = (transferBytes * 8 * 1000) / SLOW4G_BITS_PER_SEC;
const lcpEstimateMs = 2 * SLOW4G_RTT_MS + transferMs;

const fmtKb = (bytes) => `${(bytes / KB).toFixed(1)} KB`;
const verdict = (over) => (over ? "LEWAT" : "OK");

const report = {
  distDir,
  brotliQuality: quality,
  budgets: { jsInitialBrotli: BUDGET_JS_INITIAL_BROTLI, cssTotalBrotli: BUDGET_CSS_TOTAL_BROTLI },
  jsInitial: { source: initialSource, files: initialJs, brotli: initialJsBrotli, over: jsOver },
  jsTotal: { count: js.length, raw: sum(js, "raw"), brotli: sum(js, "brotli"), gzip: sum(js, "gzip") },
  cssTotal: { count: css.length, raw: sum(css, "raw"), brotli: cssTotalBrotli, gzip: sum(css, "gzip"), over: cssOver },
  mediaTotal: { count: media.length, raw: sum(media, "raw"), brotli: sum(media, "brotli") },
  largestJs,
  largestCss,
  largestMedia,
  largestPageChunk: largestPage,
  slow4g: {
    mbps: 1.6,
    rttMs: SLOW4G_RTT_MS,
    transferBytesBrotli: transferBytes,
    transferMs: Math.round(transferMs),
    lcpEstimateMs: Math.round(lcpEstimateMs),
    lcpTargetMs: 2500,
  },
  topJs: [...js].sort(byBrotliDesc).slice(0, 8),
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`[perf-budget] ${distDir} (brotli q${quality}, gzip 9)`);
  console.log(`JS awal (${initialSource}, ${initialJs.length} file): brotli ${fmtKb(initialJsBrotli)} / target ${fmtKb(BUDGET_JS_INITIAL_BROTLI)} -> ${verdict(jsOver)}`);
  for (const f of initialJs) console.log(`  - ${f.path}: raw ${fmtKb(f.raw)}, brotli ${fmtKb(f.brotli)}, gzip ${fmtKb(f.gzip)}`);
  console.log(`JS total (${js.length} file): raw ${fmtKb(report.jsTotal.raw)}, brotli ${fmtKb(report.jsTotal.brotli)}, gzip ${fmtKb(report.jsTotal.gzip)}`);
  if (largestJs) console.log(`  chunk JS terbesar: ${largestJs.path} brotli ${fmtKb(largestJs.brotli)}`);
  if (largestPage) console.log(`  chunk halaman terbesar: ${largestPage.path} brotli ${fmtKb(largestPage.brotli)} (di luar JS awal)`);
  console.log(`CSS total (${css.length} file): raw ${fmtKb(report.cssTotal.raw)}, brotli ${fmtKb(cssTotalBrotli)} / target ${fmtKb(BUDGET_CSS_TOTAL_BROTLI)} -> ${verdict(cssOver)}`);
  if (largestCss) console.log(`  CSS terbesar: ${largestCss.path} raw ${fmtKb(largestCss.raw)}, brotli ${fmtKb(largestCss.brotli)}`);
  console.log(`Media/font (${media.length} file): raw ${fmtKb(report.mediaTotal.raw)}, brotli ${fmtKb(report.mediaTotal.brotli)}`);
  if (largestMedia) console.log(`  media terbesar: ${largestMedia.path} raw ${fmtKb(largestMedia.raw)}`);
  console.log(`Slow 4G (1,6 Mbps, RTT ${SLOW4G_RTT_MS} ms): transfer JS awal+CSS terbesar ${fmtKb(transferBytes)} brotli = ${Math.round(transferMs)} ms; estimasi LCP kasar ${Math.round(lcpEstimateMs)} ms / target 2500 ms (tanpa HTML, tanpa font)`);
  console.log("Top chunk JS (brotli):");
  for (const f of report.topJs) console.log(`  - ${f.path}: ${fmtKb(f.brotli)}`);
}

if (strict && (jsOver || cssOver)) {
  console.error(`[perf-budget] --strict: anggaran lewat (JS awal ${verdict(jsOver)}, CSS total ${verdict(cssOver)})`);
  process.exit(1);
}
