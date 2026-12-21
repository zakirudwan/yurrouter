// Sink event kompresi shadow U1: JSONL rotasi 5MB, fire-and-forget,
// cermin src/lib/pxpipe/events.js tapi file terpisah
// (DATA_DIR/compression-shadow/events.jsonl) supaya gate join tidak
// tercampur statistik pxpipe. Statistik tidak boleh merusak request:
// semua error ditelan.
//
// Hardening REVISE U2: field sah pun disaring charset/cap seperti
// builder (provider 64/model 128/format 32/requestId 64, scope +
// estimator enum) — canary di field sah yang melanggar tidak lolos
// verbatim. Dir/file existing di-chmod best-effort 0700/0600.
//
// Hardening U2 (temuan spec C R2): sink dulu menyebar objek apa pun
// ({...event}) — permukaan bocor prompt/secret bila caller salah.
// Sekarang allowlist key-set event U1 ditegakkan di sink: key asing
// DIBUANG (bukan menolak event sah yang tercemar satu key), event
// tanpa satu pun key sah ditolak, stages/notes disanitasi dalam,
// baris >64KB ditolak. Dir baru 0700, file baru 0600. Perilaku
// event sah dari builder tidak berubah.
import fs from "fs";
import path from "path";
import { DATA_DIR } from "../dataDir.js";

export const COMPRESSION_SHADOW_DIR = path.join(DATA_DIR, "compression-shadow");
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_LINE_BYTES = 64 * 1024;

const EVENT_KEYS = new Set([
  "v", "requestId", "attemptSeq", "provider", "model", "format",
  "scope", "notes", "estimator", "baselineChars", "baselineTokensEst",
  "stages", "finalChars", "finalTokensEst", "grossSavedTokensEst",
  "overheadTokensEst", "netSavedTokensEst", "netSavedPct",
]);
const STAGE_KEYS = new Set(["rtk", "headroom", "injections", "pxpipe"]);
const STAGE_FIELD_KEYS = new Set([
  "applied", "charsBefore", "charsAfter", "deltaChars",
  "tokensBeforeEst", "tokensAfterEst", "deltaTokensEst",
  "grossSavedTokensEst", "overheadTokensEst", "netSavedTokensEst",
  "charAggregate", "imageCount", "reason",
]);
const NOTE_ENUM = new Set([
  "rtk_pipeline_pre_dispatch_not_measured",
  "gcf_pre_dispatch_not_measured",
  "persona_pre_dispatch_not_measured",
  "rtk_cursor_pre_translate_not_measured",
]);

const ID_CAPS = { provider: 64, model: 128, format: 32, requestId: 64 };
const SCOPE_ENUM = new Set(["post_translate_chatcore"]);
const ESTIMATOR_ENUM = new Set(["chars4-v1"]);

function cleanIdField(value, cap) {
  return typeof value === "string"
    && value.length >= 1 && value.length <= cap
    && /^[A-Za-z0-9][A-Za-z0-9._\-/:+@\[\]]*$/.test(value)
    ? value : undefined;
}

function cleanScalar(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean" || value === null) return value;
  if (typeof value === "string") return value.length <= 256 ? value : undefined;
  return undefined;
}

function sanitizeStage(stage) {
  if (!stage || typeof stage !== "object" || Array.isArray(stage)) return undefined;
  const out = {};
  for (const [key, value] of Object.entries(stage)) {
    if (!STAGE_FIELD_KEYS.has(key)) continue;
    if (key === "reason") {
      out.reason = typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value)
        ? value : null;
      continue;
    }
    const clean = cleanScalar(value);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

// Kembalikan event tersanitasi, atau null bila tidak ada satu pun
// key sah (objek asing murni seperti {prompt, apiKey}).
export function sanitizeCompressionShadowEvent(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) return null;
  const out = {};
  for (const [key, value] of Object.entries(event)) {
    if (!EVENT_KEYS.has(key)) continue;
    if (key === "notes") {
      out.notes = Array.isArray(value)
        ? [...new Set(value.filter((n) => NOTE_ENUM.has(n)))] : [];
      continue;
    }
    if (key === "stages") {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const stages = {};
      for (const [stageKey, stage] of Object.entries(value)) {
        if (!STAGE_KEYS.has(stageKey)) continue;
        const clean = sanitizeStage(stage);
        if (clean) stages[stageKey] = clean;
      }
      out.stages = stages;
      continue;
    }
    if (key in ID_CAPS) {
      const clean = cleanIdField(value, ID_CAPS[key]);
      if (clean !== undefined) out[key] = clean;
      continue;
    }
    if (key === "scope" || key === "estimator") {
      const allowed = key === "scope" ? SCOPE_ENUM : ESTIMATOR_ENUM;
      if (allowed.has(value)) out[key] = value;
      continue;
    }
    const clean = cleanScalar(value);
    if (clean !== undefined) out[key] = clean;
  }
  return Object.keys(out).length ? out : null;
}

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
    // Array/primitif/null + objek asing murni bukan event: ditolak
    // sebelum menyentuh filesystem.
    const clean = sanitizeCompressionShadowEvent(event);
    if (!clean) return;
    // ts sink = waktu append, tidak boleh ditimpa ts dari event
    // (reader sinceMs mengandalkan ts ini).
    const line = JSON.stringify({ ...clean, ts: Date.now() }) + "\n";
    if (Buffer.byteLength(line) > MAX_LINE_BYTES) return;
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    // Dir/file existing pun dirapikan best-effort; gagal chmod
    // tidak boleh merusak append/request.
    try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
    try {
      const stat = fs.statSync(file);
      if (stat.size > maxBytes) fs.renameSync(file, rotated);
      else try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
    } catch { /* belum ada file */ }
    try { fs.chmodSync(rotated, 0o600); } catch { /* belum ada */ }
    fs.appendFile(file, line, { mode: 0o600 }, () => {});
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
