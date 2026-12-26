// YurShield Batch 2 — audit log metadata-only dengan skema tertutup.
//
// Aturan (disetujui 26 Des 2026 07:15 WIB):
// - Hanya METADATA: tidak pernah prompt, body, nilai secret, atau peta
//   placeholder. Field di luar daftar tertutup dibuang.
// - Setiap entri punya `id` dan `at` (ISO 8601).
// - `connectionIdHash` = sha256 hex slice(0,16) dengan prefix tetap
//   (konvensi `hashApiKey` di src/lib/yur/smartRouting.js:59-62).
// - Ring buffer in-memory max 1000 entri + JSONL berputar di
//   `getDataDir()/yurshield-audit.jsonl` (5 MiB x 5 file, retensi 30 hari).
// - Jalur baca (API) wajib dashboard-auth; modul ini tidak menangani auth.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "@/lib/dataDir.js";
import {
  DECISIONS,
  REASON_CODES,
  REASON_CODE_VALUES,
  YURSHIELD_TYPES,
} from "./constants.js";
import {
  YURSHIELD_AUDIT_MAX_FILE_BYTES,
  YURSHIELD_AUDIT_MAX_FILES,
  YURSHIELD_AUDIT_RETENTION_DAYS,
  YURSHIELD_AUDIT_RING_MAX,
  YURSHIELD_MINIMIZE_MODES,
  YURSHIELD_TRUST_LEVELS,
} from "./settings.js";

export const YURSHIELD_AUDIT_FILE_NAME = "yurshield-audit.jsonl";
export const YURSHIELD_CONNECTION_HASH_PREFIX = "yurshield-connection:";

/** Field skema audit tertutup — hanya ini yang pernah disimpan/dikembalikan. */
export const YURSHIELD_AUDIT_FIELDS = Object.freeze([
  "id",
  "at",
  "mode",
  "providerId",
  "model",
  "connectionIdHash",
  "trust",
  "trustSource",
  "decision",
  "reasonCode",
  "detectedTypes",
  "maskedCount",
  "overrideUsed",
  "canaryEcho",
  "minimization",
]);

export const TRUST_SOURCES = Object.freeze(["explicit", "local", "remote_base_url", "default"]);

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DETECTED_TYPES = 32;

/** Hash id koneksi: sha256 hex 16 char dengan prefix tetap, tanpa id mentah. */
export function hashConnectionId(connectionId) {
  if (connectionId === null || connectionId === undefined) return null;
  const raw = String(connectionId);
  if (!raw) return null;
  return crypto
    .createHash("sha256")
    .update(`${YURSHIELD_CONNECTION_HASH_PREFIX}${raw}`)
    .digest("hex")
    .slice(0, 16);
}

function clampString(value, max) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

function sanitizeDetectedTypes(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    if (!YURSHIELD_TYPES.includes(item)) continue;
    if (out.includes(item)) continue;
    out.push(item);
    if (out.length >= MAX_DETECTED_TYPES) break;
  }
  return out;
}

function sanitizeMaskedCount(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const n = Math.floor(value);
  return n > 0 ? Math.min(n, 1_000_000_000) : 0;
}

/**
 * Proyeksikan input mentah ke skema audit tertutup. Murni.
 * @param {object} input
 * @param {{ id?: number, now?: number }} [opts]
 */
export function sanitizeYurShieldAuditEntry(input, opts = {}) {
  const src = input && typeof input === "object" ? input : {};
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const at =
    typeof src.at === "string" && !Number.isNaN(Date.parse(src.at))
      ? new Date(src.at).toISOString()
      : new Date(now).toISOString();

  const decision = Object.values(DECISIONS).includes(src.decision)
    ? src.decision
    : DECISIONS.BLOCKED;
  let reasonCode = REASON_CODE_VALUES.includes(src.reasonCode)
    ? src.reasonCode
    : REASON_CODES.BLOCKED_SCAN_ERROR;
  // Konsistensi: keputusan blocked tidak boleh membawa reason non-blocked
  // dan sebaliknya (fail-closed).
  if (decision === DECISIONS.BLOCKED && !reasonCode.startsWith("blocked_")) {
    reasonCode = REASON_CODES.BLOCKED_SCAN_ERROR;
  }
  if (decision !== DECISIONS.BLOCKED && reasonCode.startsWith("blocked_")) {
    reasonCode = REASON_CODES.MASKED;
  }

  const connectionIdHash =
    typeof src.connectionIdHash === "string" && /^[0-9a-f]{16}$/i.test(src.connectionIdHash)
      ? src.connectionIdHash.toLowerCase()
      : null;

  const trust = YURSHIELD_TRUST_LEVELS.includes(src.trust) ? src.trust : "unknown";
  const trustSource = TRUST_SOURCES.includes(src.trustSource) ? src.trustSource : "default";
  const minimization = YURSHIELD_MINIMIZE_MODES.includes(src.minimization)
    ? src.minimization
    : "off";
  const canaryEcho = typeof src.canaryEcho === "boolean" ? src.canaryEcho : null;

  const id =
    typeof opts.id === "number" && Number.isFinite(opts.id) && opts.id > 0
      ? Math.floor(opts.id)
      : typeof src.id === "number" && Number.isFinite(src.id) && src.id > 0
        ? Math.floor(src.id)
        : 0;

  return Object.freeze({
    id,
    at,
    mode: src.mode === "strict" ? "strict" : "strict",
    providerId: clampString(src.providerId, 160),
    model: clampString(src.model, 200),
    connectionIdHash,
    trust,
    trustSource,
    decision,
    reasonCode,
    detectedTypes: Object.freeze(sanitizeDetectedTypes(src.detectedTypes)),
    maskedCount: sanitizeMaskedCount(src.maskedCount),
    overrideUsed: src.overrideUsed === true,
    canaryEcho,
    minimization,
  });
}

// ─── Ring buffer in-memory ────────────────────────────────────────────────

let ring = [];
let nextAuditId = 1;
const lastPruneAt = new Map();

/** @param {object} input @param {{ now?: number }} [opts] */
export function recordYurShieldAuditToRing(input, opts = {}) {
  const entry = sanitizeYurShieldAuditEntry(input, { now: opts.now, id: nextAuditId });
  const withId = Object.freeze({ ...entry, id: nextAuditId++ });
  ring.push(withId);
  if (ring.length > YURSHIELD_AUDIT_RING_MAX) {
    ring = ring.slice(-YURSHIELD_AUDIT_RING_MAX);
  }
  return withId;
}

export function getYurShieldAuditRing() {
  return ring.slice();
}

export function clearYurShieldAuditForTest() {
  ring = [];
  nextAuditId = 1;
  lastPruneAt.clear();
}

// ─── File JSONL berputar ──────────────────────────────────────────────────

export function defaultYurShieldAuditFilePath() {
  return path.join(getDataDir(), YURSHIELD_AUDIT_FILE_NAME);
}

function rotateFiles(filePath, maxFiles) {
  // active = filePath; backup = `${filePath}.1` .. `.${maxFiles - 1}`
  const maxBackups = Math.max(0, maxFiles - 1);
  if (maxBackups === 0) {
    try { fs.unlinkSync(filePath); } catch { /* ignore */ }
    return;
  }
  try { fs.unlinkSync(`${filePath}.${maxBackups}`); } catch { /* ignore */ }
  for (let i = maxBackups - 1; i >= 1; i--) {
    const from = `${filePath}.${i}`;
    const to = `${filePath}.${i + 1}`;
    try {
      if (fs.existsSync(from)) fs.renameSync(from, to);
    } catch { /* ignore */ }
  }
  try {
    if (fs.existsSync(filePath)) fs.renameSync(filePath, `${filePath}.1`);
  } catch { /* ignore */ }
}

function parseAuditLines(raw) {
  const out = [];
  for (const line of String(raw || "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") out.push(parsed);
    } catch {
      /* baris rusak diabaikan */
    }
  }
  return out;
}

/**
 * Tambahkan satu entri JSONL, rotasi bila ukuran aktif + baris baru melebihi
 * batas (5 MiB default). Backup maksimal maxFiles-1 (total 5 file).
 */
export function appendYurShieldAuditLine(entry, opts = {}) {
  const filePath = opts.filePath || defaultYurShieldAuditFilePath();
  const maxFileBytes = opts.maxFileBytes ?? YURSHIELD_AUDIT_MAX_FILE_BYTES;
  const maxFiles = Math.max(1, opts.maxFiles ?? YURSHIELD_AUDIT_MAX_FILES);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const line = `${JSON.stringify(entry)}\n`;
  const lineBytes = Buffer.byteLength(line, "utf8");
  let currentSize = 0;
  try {
    currentSize = fs.statSync(filePath).size;
  } catch {
    currentSize = 0;
  }
  if (currentSize > 0 && currentSize + lineBytes > maxFileBytes) {
    rotateFiles(filePath, maxFiles);
  }
  fs.appendFileSync(filePath, line, { encoding: "utf8", mode: 0o600 });
  return { filePath, bytes: lineBytes };
}

/**
 * Buang baris lebih tua dari retensi (default 30 hari) dari file aktif.
 * Mengembalikan jumlah baris yang dibuang.
 */
export function pruneExpiredYurShieldAuditLines(opts = {}) {
  const filePath = opts.filePath || defaultYurShieldAuditFilePath();
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const retentionDays = opts.retentionDays ?? YURSHIELD_AUDIT_RETENTION_DAYS;
  const cutoff = now - retentionDays * DAY_MS;
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return 0;
  }
  const lines = raw.split("\n").filter((line) => line.trim());
  const kept = [];
  let removed = 0;
  for (const line of lines) {
    let entry = null;
    try { entry = JSON.parse(line); } catch { entry = null; }
    const ts = entry && typeof entry.at === "string" ? Date.parse(entry.at) : NaN;
    if (!entry || Number.isNaN(ts) || ts < cutoff) {
      removed += 1;
      continue;
    }
    kept.push(line);
  }
  if (removed > 0) {
    const tmp = `${filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, kept.length ? `${kept.join("\n")}\n` : "", {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmp, filePath);
  }
  return removed;
}

/**
 * Rekam satu entri audit ke ring buffer + JSONL.
 * opts: { now, filePath, persist (default true), maxFileBytes, maxFiles }
 */
export function recordYurShieldAudit(input, opts = {}) {
  const entry = recordYurShieldAuditToRing(input, opts);
  if (opts.persist === false) return entry;
  const filePath = opts.filePath || defaultYurShieldAuditFilePath();
  try {
    const now = typeof opts.now === "number" ? opts.now : Date.now();
    const last = lastPruneAt.get(filePath);
    if (last === undefined || now - last >= 60 * 60 * 1000) {
      try {
        pruneExpiredYurShieldAuditLines({
          filePath,
          now,
          retentionDays: opts.retentionDays,
        });
      } catch { /* prune bersifat housekeeping */ }
      lastPruneAt.set(filePath, now);
    }
    appendYurShieldAuditLine(entry, {
      filePath,
      maxFileBytes: opts.maxFileBytes,
      maxFiles: opts.maxFiles,
    });
  } catch {
    /* audit tidak boleh menjatuhkan jalur request; ring tetap menyimpan */
  }
  return entry;
}

/** Baca file audit (terbaru dulu), sudah ter-filter retensi. Untuk restart/API. */
export function readYurShieldAuditFile(opts = {}) {
  const filePath = opts.filePath || defaultYurShieldAuditFilePath();
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const retentionDays = opts.retentionDays ?? YURSHIELD_AUDIT_RETENTION_DAYS;
  const cutoff = now - retentionDays * DAY_MS;
  const maxFiles = Math.max(1, opts.maxFiles ?? YURSHIELD_AUDIT_MAX_FILES);
  const files = [];
  for (let i = maxFiles - 1; i >= 1; i--) files.push(`${filePath}.${i}`);
  files.push(filePath);
  const out = [];
  for (const f of files) {
    let raw;
    try { raw = fs.readFileSync(f, "utf8"); } catch { continue; }
    for (const entry of parseAuditLines(raw)) {
      const ts = typeof entry.at === "string" ? Date.parse(entry.at) : NaN;
      if (Number.isNaN(ts) || ts < cutoff) continue;
      out.push(entry);
    }
  }
  // urutkan terbaru dulu (id menaik per proses; at sebagai tie-breaker)
  out.sort((a, b) => {
    const ta = Date.parse(a.at);
    const tb = Date.parse(b.at);
    if (ta !== tb) return tb - ta;
    return (b.id || 0) - (a.id || 0);
  });
  return out;
}

/**
 * Daftar audit untuk API baca.
 * opts: { limit=100, offset=0, decision, providerId, reasonCode, trust,
 *         filePath, now, source: "auto"|"ring"|"file" }
 */
export function listYurShieldAudit(opts = {}) {
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const retentionDays = opts.retentionDays ?? YURSHIELD_AUDIT_RETENTION_DAYS;
  const cutoff = now - retentionDays * DAY_MS;
  const limitRaw = Number(opts.limit);
  const limit = Math.min(
    Math.max(1, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 100),
    YURSHIELD_AUDIT_RING_MAX
  );
  const offsetRaw = Number(opts.offset);
  const offset = Math.max(0, Number.isFinite(offsetRaw) ? Math.floor(offsetRaw) : 0);

  const source = opts.source || "auto";
  let all;
  if (source === "file" || (source === "auto" && ring.length === 0)) {
    all = readYurShieldAuditFile({
      filePath: opts.filePath,
      now,
      retentionDays,
      maxFiles: opts.maxFiles,
    });
  } else {
    all = ring
      .filter((e) => {
        const ts = Date.parse(e.at);
        return !Number.isNaN(ts) && ts >= cutoff;
      })
      .slice()
      .reverse();
  }

  const filtered = all.filter((e) => {
    if (opts.decision && e.decision !== opts.decision) return false;
    if (opts.providerId && e.providerId !== opts.providerId) return false;
    if (opts.reasonCode && e.reasonCode !== opts.reasonCode) return false;
    if (opts.trust && e.trust !== opts.trust) return false;
    return true;
  });

  return {
    entries: filtered.slice(offset, offset + limit),
    total: filtered.length,
    limit,
    offset,
  };
}
