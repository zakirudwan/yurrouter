// Sink event kompresi shadow U1: JSONL rotasi 5MB, fire-and-forget,
// cermin src/lib/pxpipe/events.js tapi file terpisah
// (DATA_DIR/compression-shadow/events.jsonl) supaya gate join tidak
// tercampur statistik pxpipe. Statistik tidak boleh merusak request:
// semua error ditelan.
import fs from "fs";
import path from "path";
import { DATA_DIR } from "../dataDir.js";

export const COMPRESSION_SHADOW_DIR = path.join(DATA_DIR, "compression-shadow");
const MAX_FILE_BYTES = 5 * 1024 * 1024;

function filesFor(dir) {
  return {
    file: path.join(dir, "events.jsonl"),
    rotated: path.join(dir, "events.jsonl.1"),
  };
}

export function appendCompressionShadowEvent(event, opts = {}) {
  try {
    const o = opts && typeof opts === "object" ? opts : {};
    const dir = o.dir || COMPRESSION_SHADOW_DIR;
    const maxBytes = o.maxBytes || MAX_FILE_BYTES;
    const { file, rotated } = filesFor(dir);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    try {
      const stat = fs.statSync(file);
      if (stat.size > maxBytes) fs.renameSync(file, rotated);
    } catch { /* belum ada file */ }
    // Array/primitif/null bukan event: ditolak, tidak ditulis
    // (spread array jadi baris {0:...,ts} sampah di JSONL).
    if (!event || typeof event !== "object" || Array.isArray(event)) return;
    // ts sink = waktu append, tidak boleh ditimpa ts dari event
    // (reader sinceMs mengandalkan ts ini).
    const line = JSON.stringify({ ...event, ts: Date.now() }) + "\n";
    fs.appendFile(file, line, () => {});
  } catch { /* abaikan: shadow tidak boleh merusak request */ }
}

export function readCompressionShadowEvents(opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const dir = o.dir || COMPRESSION_SHADOW_DIR;
  const { file, rotated } = filesFor(dir);
  const events = [];
  for (const f of [rotated, file]) {
    try {
      if (!fs.existsSync(f)) continue;
      for (const line of fs.readFileSync(f, "utf8").split("\n")) {
        if (!line) continue;
        try {
          const ev = JSON.parse(line);
          // Baris null/primitif/array bukan event: lewati, jangan
          // sampai sort/sinceMs melempar.
          if (!ev || typeof ev !== "object" || Array.isArray(ev)) continue;
          if (typeof ev.ts !== "number" || !Number.isFinite(ev.ts)) ev.ts = 0;
          if (o.sinceMs && ev.ts < o.sinceMs) continue;
          events.push(ev);
        } catch { /* lewati baris rusak */ }
      }
    } catch { /* abaikan */ }
  }
  events.sort((a, b) => a.ts - b.ts);
  // Limit hanya berlaku bila angka positif finite; negatif/NaN/
  // non-angka diabaikan (slice(-(-1)) membuang dari depan).
  const limit = typeof o.limit === "number" && Number.isFinite(o.limit) && o.limit > 0
    ? Math.floor(o.limit)
    : null;
  return limit ? events.slice(-limit) : events;
}
