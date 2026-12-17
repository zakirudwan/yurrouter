#!/usr/bin/env node
// Cek konten tersembunyi (adaptasi selektif OmniRoute CI hidden-content):
// zero-width + bidi control di file teks ter-track. Huruf RTL sah aman,
// hanya karakter kontrol yang ditandai. BOM di awal file ditoleransi.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const BAD = /[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/; // ZWNJ/ZWJ (U+200C/D) sah di teks Persia/emoji
const SKIP = /(^|\/)(package-lock\.json|.*\.min\.(js|css)|.*\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|mp3|mp4|zip|tgz|sqlite.*))$/i;

const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);

let hits = 0;
for (const file of files) {
  if (SKIP.test(file)) continue;
  let text;
  try { text = readFileSync(file, "utf8"); } catch { continue; }
  if (text.includes("\0")) continue;
  text.split("\n").forEach((line, i) => {
    const probe = i === 0 && line.charCodeAt(0) === 0xFEFF ? line.slice(1) : line;
    if (BAD.test(probe)) {
      console.error(`${file}:${i + 1}: hidden unicode control character`);
      hits++;
    }
  });
}
if (hits) { console.error(`${hits} hidden-content hit(s)`); process.exit(1); }
console.log("hidden-content check OK");
