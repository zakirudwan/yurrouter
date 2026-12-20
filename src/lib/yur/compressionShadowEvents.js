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
    const dir = opts.dir || COMPRESSION_SHADOW_DIR;
    const maxBytes = opts.maxBytes || MAX_FILE_BYTES;
    const { file, rotated } = filesFor(dir);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    try {
      const stat = fs.statSync(file);
      if (stat.size > maxBytes) fs.renameSync(file, rotated);
    } catch { /* belum ada file */ }
    const line = JSON.stringify({ ts: Date.now(), ...event }) + "\n";
    fs.appendFile(file, line, () => {});
  } catch { /* abaikan: shadow tidak boleh merusak request */ }
}

export function readCompressionShadowEvents(opts = {}) {
  const dir = opts.dir || COMPRESSION_SHADOW_DIR;
  const { file, rotated } = filesFor(dir);
  const events = [];
  for (const f of [rotated, file]) {
    try {
      if (!fs.existsSync(f)) continue;
      for (const line of fs.readFileSync(f, "utf8").split("\n")) {
        if (!line) continue;
        try {
          const ev = JSON.parse(line);
          if (opts.sinceMs && ev.ts < opts.sinceMs) continue;
          events.push(ev);
        } catch { /* lewati baris rusak */ }
      }
    } catch { /* abaikan */ }
  }
  events.sort((a, b) => a.ts - b.ts);
  return opts.limit ? events.slice(-opts.limit) : events;
}
