// YurRouter Fase 3 (kandidat 13) — pencatat Security Log + Audit Log.
//
// Port perilaku halaman 9RouterX web/src/components/security/ (MIT):
// peristiwa keamanan (login gagal, auth ditolak, pemblokiran) dan audit
// aktivitas (siapa mengubah apa) dalam satu ring buffer in-memory berbatas.
// Sengaja BUKAN tabel DB baru di fase ini: log hilang saat restart —
// dicatat sebagai batasan; persistensi menyusul bila flag dihidupkan.
//
// Digate flag `securityLog` (default OFF): saat mati, record* no-op dan
// API/halaman menjawab 503. Field mirip rahasia (token/password/secret/
// apiKey/authorization/cookie) selalu diredaksi sebelum disimpan.

import { isEnabled } from "./featureFlags.js";

export const SECURITY_LOG_MAX = 1000;
export const SECURITY_SEVERITIES = ["info", "warn", "critical"];
export const SECURITY_KINDS = ["security", "audit"];

const SECRET_KEY_RE = /(token|password|secret|api[-_]?key|authorization|cookie|credential)/i;

let entries = [];
let nextId = 1;

/** Redaksi rekursif field mirip rahasia (murni). */
export function redactSecurityDetail(value, depth = 0) {
  if (value == null || depth > 4) return value ?? null;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactSecurityDetail(v, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_RE.test(k) ? "[diredaksi]" : redactSecurityDetail(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "string") return value.slice(0, 500);
  return value;
}

function normalizeSeverity(severity, type) {
  if (SECURITY_SEVERITIES.includes(severity)) return severity;
  const t = String(type || "");
  if (/breach|critical|blocked|brute/i.test(t)) return "critical";
  if (/fail|denied|unauthorized|rejected/i.test(t)) return "warn";
  return "info";
}

/**
 * Catat satu event. opts.enabled / opts.now hanya untuk test.
 * @returns entri tersimpan, atau null bila flag mati.
 */
export function recordSecurityEvent(input = {}, opts = {}) {
  const enabled = opts.enabled ?? isEnabled("securityLog");
  if (!enabled) return null;
  const kind = SECURITY_KINDS.includes(input.kind) ? input.kind : "security";
  const entry = {
    id: nextId++,
    at: new Date(opts.now ?? Date.now()).toISOString(),
    kind,
    type: String(input.type || "event").slice(0, 120),
    severity: normalizeSeverity(input.severity, input.type),
    actor: input.actor ? String(input.actor).slice(0, 120) : null,
    ip: input.ip ? String(input.ip).slice(0, 64) : null,
    detail: redactSecurityDetail(input.detail ?? null),
  };
  entries.push(entry);
  if (entries.length > SECURITY_LOG_MAX) entries = entries.slice(-SECURITY_LOG_MAX);
  return entry;
}

/** Audit = perubahan konfigurasi/aksi operator (kind "audit"). */
export function recordAuditEvent(input = {}, opts = {}) {
  return recordSecurityEvent({ ...input, kind: "audit" }, opts);
}

/** Daftar terbaru dulu, dengan filter kind/severity dan batas. */
export function listSecurityEvents({ kind = null, severity = null, limit = 100 } = {}) {
  const cap = Math.min(Math.max(1, Math.floor(limit) || 100), SECURITY_LOG_MAX);
  return entries
    .filter((e) => (!kind || e.kind === kind) && (!severity || e.severity === severity))
    .slice(-cap)
    .reverse();
}

/** Ringkasan hitungan untuk kepala halaman. */
export function securityLogSummary() {
  const counts = { critical: 0, warn: 0, info: 0 };
  const kinds = { security: 0, audit: 0 };
  for (const e of entries) {
    counts[e.severity] += 1;
    kinds[e.kind] += 1;
  }
  return { counts, kinds, total: entries.length };
}

export function clearSecurityEvents() {
  const n = entries.length;
  entries = [];
  return n;
}
