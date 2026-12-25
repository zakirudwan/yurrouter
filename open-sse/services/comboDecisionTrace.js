/**
 * Jejak keputusan combo (adaptasi OmniRoute open-sse/services/combo/decisionTrace.ts,
 * MIT License, Copyright (c) 2026 Cheaper Inference - Diego Souza; lihat
 * LICENSE-OMNIROUTE).
 *
 * Combo bisa membuang kandidat SEBELUM dispatch (kesehatan model, aturan key,
 * karantina masking, dsb). Tanpa jejak, error akhir combo tidak bisa
 * dibedakan dari "semua kandidat dicoba lalu gagal". Modul ini mencatat satu
 * keputusan terurut per target per pemanggilan supaya diagnostik terminal bisa
 * menyebut target mana yang dilewati dan alasannya.
 *
 * KONTRAK KEAMANAN: jejak HANYA berisi metadata routing — id pemanggilan,
 * strategi, nama combo, target provider/model, keputusan, alasan skip yang
 * allowlisted, timestamp, status terminal. Tidak pernah prompt, body
 * request/respons, header, kredensial, id akun, atau string error mentah
 * upstream.
 *
 * Alasan skip di luar allowlist adalah cacat pemanggil: keputusan tetap
 * dicatat tanpa alasan, dan tracing diagnostik tidak pernah menggagalkan request
 * yang diamati (semua fungsi fail-open).
 *
 * Retensi: in-memory terbatas (TTL + cap), bukan penyimpanan persisten.
 */
import { randomUUID } from "node:crypto";

export const COMBO_SKIP_REASONS = Object.freeze([
  "circuit_open",
  "provider_cooldown",
  "persisted_cooldown",
  "request_exhaustion",
  "model_lockout",
  "quota_cutoff",
  "context_window",
  "context_requirements",
  "availability",
  "model_not_in_catalog",
  "key_rule",
  "masking_quarantine",
  "agent_guard_refused",
  "credential_gate",
  "concurrency_cap",
  "admission_lane",
  "predictive_ttft",
  "auto_resilience_filter",
  "auto_strict_zero_cost",
  "auto_constraint_filter",
  "below_probability_floor",
  "dominated",
  "low_confidence",
  "jev_unavailable",
  "cliproxy_management_health",
]);

export const COMBO_DECISIONS = Object.freeze([
  "dispatched",
  "skipped_before_dispatch",
  "not_reached",
]);

const TRACE_TTL_MS = 30 * 60 * 1000;
const MAX_TRACES = 2000;
// Satu pemanggilan mencatat sebanyak ini keputusan; paling lama dipertahankan.
const MAX_EVENTS_PER_TRACE = 512;
const MAX_TARGET_LENGTH = 200;
const MAX_DETAIL_LENGTH = 200;

const traces = new Map();

export function isComboSkipReason(value) {
  return typeof value === "string" && COMBO_SKIP_REASONS.includes(value);
}

function isComboDecision(value) {
  return typeof value === "string" && COMBO_DECISIONS.includes(value);
}

function safeString(value, max) {
  if (typeof value !== "string") return "";
  // Buang kontrol (termasuk newline) supaya metadata tetap satu baris.
  return value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max);
}

export function createComboInvocationId() {
  return `combo-${randomUUID()}`;
}

/** Test hook: kosongkan store in-memory. */
export function resetComboTraceStore() {
  traces.clear();
}

function pruneExpired(now = Date.now()) {
  // Map menjaga urutan insertion dan semua trace memakai TTL sama: entri
  // pertama yang belum kedaluwarsa berarti sisanya juga belum. O(1) amortized.
  for (const [id, trace] of traces) {
    if (now - trace.createdAt <= TRACE_TTL_MS) break;
    traces.delete(id);
  }
}

/** Hapus jejak khusus (mis. setelah diagnostik terminal dibangun). */
export function deleteComboTrace(invocationId) {
  try {
    traces.delete(invocationId);
  } catch {
    // Fail-open.
  }
}

function evictOne() {
  // Utamakan membuang trace yang sudah final supaya pemanggilan yang masih
  // berjalan selamat saat burst; fallback ke trace tertua.
  let victim = null;
  for (const trace of traces.values()) {
    if (trace.terminal !== null && (!victim || trace.createdAt < victim.createdAt)) {
      victim = trace;
    }
  }
  if (!victim) {
    for (const trace of traces.values()) {
      if (!victim || trace.createdAt < victim.createdAt) victim = trace;
    }
  }
  if (victim) traces.delete(victim.invocationId);
}

export function startComboTrace(invocationId, meta = {}) {
  try {
    if (typeof invocationId !== "string" || !invocationId) return;
    pruneExpired();
    if (!traces.has(invocationId) && traces.size >= MAX_TRACES) evictOne();
    if (traces.has(invocationId)) return;
    traces.set(invocationId, {
      invocationId,
      createdAt: Date.now(),
      strategy: meta?.strategy == null ? null : safeString(String(meta.strategy), 64),
      comboName: meta?.comboName == null ? null : safeString(String(meta.comboName), 128),
      decisions: [],
      terminal: null,
    });
  } catch {
    // Fail-open: diagnostik tidak boleh memengaruhi routing.
  }
}

export function recordComboDecision(invocationId, entry) {
  try {
    if (typeof invocationId !== "string" || !entry || typeof entry !== "object") return;
    const trace = traces.get(invocationId);
    if (!trace) return;
    if (!isComboDecision(entry.decision)) return;
    if (trace.decisions.length >= MAX_EVENTS_PER_TRACE) {
      trace.truncated = true;
      return;
    }
    const reason = isComboSkipReason(entry.reason) ? entry.reason : undefined;
    trace.decisions.push({
      step: safeString(entry.step, 128),
      target: safeString(entry.target, MAX_TARGET_LENGTH),
      decision: entry.decision,
      reason,
      detail: entry.detail === undefined ? undefined : safeString(String(entry.detail), MAX_DETAIL_LENGTH),
      ts: Date.now(),
    });
  } catch {
    // Fail-open.
  }
}

/**
 * Catat sekumpulan target yang dilewati sebelum dispatch dengan alasan sama.
 * Target duplikat dalam satu panggilan tetap dicatat sekali per indeks.
 */
export function recordSkippedTargets(invocationId, reason, targets) {
  try {
    if (!Array.isArray(targets)) return;
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      if (typeof target !== "string" || !target) continue;
      recordComboDecision(invocationId, {
        step: `skip:${reason}:${i}:${target}`,
        target,
        decision: "skipped_before_dispatch",
        reason,
      });
    }
  } catch {
    // Fail-open.
  }
}

export function finishComboTrace(invocationId, terminal = {}) {
  try {
    const trace = traces.get(invocationId);
    if (!trace) return;
    const status = Number.isFinite(terminal?.status) ? terminal.status : null;
    trace.terminal = {
      status,
      errorClass: terminal?.errorClass == null ? null : safeString(String(terminal.errorClass), 64),
    };
  } catch {
    // Fail-open.
  }
}

/**
 * Tandai target yang tidak mendapat keputusan sebagai `not_reached`.
 * Aman dipanggil di jalur sukses maupun gagal; idempoten.
 */
export function finalizeComboTrace(invocationId, orderedTargets = []) {
  try {
    const trace = traces.get(invocationId);
    if (!trace) return null;
    const decided = new Set(trace.decisions.map((d) => d.step));
    for (const t of Array.isArray(orderedTargets) ? orderedTargets : []) {
      if (!t || decided.has(t.step)) continue;
      if (trace.decisions.length >= MAX_EVENTS_PER_TRACE) {
        trace.truncated = true;
        break;
      }
      trace.decisions.push({
        step: safeString(t.step, 128),
        target: safeString(t.target, MAX_TARGET_LENGTH),
        decision: "not_reached",
        reason: undefined,
        detail: undefined,
        ts: Date.now(),
      });
    }
    return trace;
  } catch {
    return null;
  }
}

export function getComboTrace(invocationId) {
  try {
    const trace = traces.get(invocationId);
    if (!trace) return null;
    if (Date.now() - trace.createdAt > TRACE_TTL_MS) {
      traces.delete(invocationId);
      return null;
    }
    return trace;
  } catch {
    return null;
  }
}

/**
 * Kelompokkan keputusan `skipped_before_dispatch` per alasan.
 * Murni — tidak membaca/mengubah store. Urutan grup = kemunculan pertama;
 * target duplikat dalam satu grup dibuang.
 */
export function summarizeSkippedTargets(trace) {
  if (!trace || !Array.isArray(trace.decisions)) return [];
  const byReason = new Map();
  for (const entry of trace.decisions) {
    if (entry?.decision !== "skipped_before_dispatch" || !entry.reason) continue;
    let group = byReason.get(entry.reason);
    if (!group) {
      group = { reason: entry.reason, targets: [] };
      byReason.set(entry.reason, group);
    }
    if (!group.targets.includes(entry.target)) group.targets.push(entry.target);
  }
  return Array.from(byReason.values());
}
