// YurRouter Fase 3 (kandidat 5) — circuit breaker 4-state + autoprune +
// burn-in, diadaptasi dari sistem resilience 9RouterX
// (internal/resilience/{circuitbreaker,autoprune,burnin}.go, MIT —
// atribusi di NOTICE). Implementasi ulang murni di JS, bukan salinan kode.
//
// Semua state in-memory per proses. Modul ini TIDAK terpasang ke jalur
// proxy: koordinator yang memasang hook-nya (titik integrasi dicatat di
// laporan Fase 3). Gerbang: flag "circuitBreaker" (default OFF).
// Factory menerima { enabled } eksplisit untuk test / konstruksi sadar;
// tanpa itu, enabled dibaca dinamis dari isEnabled("circuitBreaker").

import { isEnabled } from "./featureFlags.js";

export const CIRCUIT_BREAKER_FLAG = "circuitBreaker";

export function isCircuitBreakerEnabled(opts = {}) {
  return isEnabled(CIRCUIT_BREAKER_FLAG, opts);
}

function resolveEnabled(opts) {
  if (typeof opts.enabled === "function") return opts.enabled;
  if (opts.enabled !== undefined) return () => Boolean(opts.enabled);
  return () => isCircuitBreakerEnabled(opts.flagOpts || {});
}

export const BREAKER_STATES = Object.freeze({
  CLOSED: "CLOSED",
  DEGRADED: "DEGRADED",
  OPEN: "OPEN",
  HALF_OPEN: "HALF_OPEN",
});

// Hanya status ini yang dihitung sebagai kegagalan provider. 429 SENGAJA
// tidak dihitung: itu rate limit per akun/model — menghitungnya akan
// men-trip breaker untuk semua akun sehat begitu beberapa akun kena limit.
export const PROVIDER_FAILURE_STATUSES = Object.freeze([408, 500, 502, 503, 504]);
const FAILURE_SET = new Set(PROVIDER_FAILURE_STATUSES);

export function isProviderFailureStatus(status) {
  return FAILURE_SET.has(status);
}

export function isRateLimitStatus(status) {
  return status === 429;
}

/**
 * Kegagalan kredensial permanen (autoprune): 401, 402, 403 yang bodynya
 * menyebut banned/disabled/deactivated, atau body insufficient_quota.
 * 403 biasa bisa jadi rate-limit transien, jadi tidak dihitung.
 */
export function classifyPermanentFailure(status, body = "") {
  const text = String(body || "").toLowerCase();
  if (status === 401 || status === 402) return true;
  if (status === 403) {
    return text.includes("banned") || text.includes("disabled") || text.includes("deactivated");
  }
  return text.includes("insufficient_quota");
}

export const BREAKER_DEFAULTS = Object.freeze({
  failureThreshold: 5,
  resetTimeoutMs: 30_000,
  halfOpenRequests: 1,
  maxBackoffMultiplier: 8,
  backoffEscalationCount: 1,
  degradedRatio: 0.6,
});

/**
 * Satu circuit breaker (per provider / per akun-model, kunci bebas).
 * CLOSED → (≥60% ambang gagal) DEGRADED → (≥ambang) OPEN →
 * (timeout reset lewat) HALF_OPEN (probe terbatas) → sukses CLOSED,
 * gagal OPEN lagi dengan backoff berlipat (maks 8×).
 */
export function createCircuitBreaker(opts = {}) {
  const cfg = { ...BREAKER_DEFAULTS };
  for (const k of Object.keys(BREAKER_DEFAULTS)) {
    if (Number.isFinite(opts[k]) && opts[k] > 0) cfg[k] = opts[k];
  }
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const enabled = resolveEnabled(opts);
  const name = String(opts.name || "default");

  let state = BREAKER_STATES.CLOSED;
  let failureCount = 0;
  let successCount = 0;
  let openedAt = null;
  let openCycleCount = 0;
  let halfOpenRemaining = 0;
  let halfOpenAt = null;
  let lastFailureAt = null;

  const degradationThreshold = () =>
    Math.max(1, Math.floor(cfg.failureThreshold * cfg.degradedRatio));

  function effectiveTimeoutMs() {
    const steps = Math.floor(openCycleCount / cfg.backoffEscalationCount);
    const mult = Math.min(cfg.maxBackoffMultiplier, 2 ** steps);
    return cfg.resetTimeoutMs * mult;
  }

  function transition(next) {
    state = next;
    if (next === BREAKER_STATES.OPEN) {
      openedAt = now();
      halfOpenRemaining = 0;
    } else if (next === BREAKER_STATES.HALF_OPEN) {
      halfOpenRemaining = cfg.halfOpenRequests;
      halfOpenAt = now();
    } else if (next === BREAKER_STATES.CLOSED) {
      failureCount = 0;
      successCount = 0;
      openCycleCount = 0;
      openedAt = null;
    }
  }

  function allow() {
    if (!enabled()) return true;
    if (state === BREAKER_STATES.CLOSED || state === BREAKER_STATES.DEGRADED) return true;
    if (state === BREAKER_STATES.OPEN) {
      if (now() - openedAt >= effectiveTimeoutMs()) {
        transition(BREAKER_STATES.HALF_OPEN);
        halfOpenRemaining -= 1;
        if (halfOpenRemaining === 0) halfOpenAt = now();
        return true;
      }
      return false;
    }
    // HALF_OPEN
    if (halfOpenRemaining > 0) {
      halfOpenRemaining -= 1;
      if (halfOpenRemaining === 0) halfOpenAt = now();
      return true;
    }
    // Probe yang diizinkan tidak pernah melapor balik: jangan macet di
    // HALF_OPEN selamanya — anggap gagal membuktikan pulih, buka lagi.
    if (halfOpenAt != null && now() - halfOpenAt >= effectiveTimeoutMs()) {
      openCycleCount += 1;
      transition(BREAKER_STATES.OPEN);
    }
    return false;
  }

  function recordSuccess() {
    if (!enabled()) return status();
    successCount += 1;
    if (state === BREAKER_STATES.HALF_OPEN) transition(BREAKER_STATES.CLOSED);
    else if (state === BREAKER_STATES.DEGRADED && successCount >= cfg.failureThreshold) {
      transition(BREAKER_STATES.CLOSED);
    }
    return status();
  }

  function recordFailure() {
    if (!enabled()) return status();
    failureCount += 1;
    lastFailureAt = now();
    if (state === BREAKER_STATES.HALF_OPEN) {
      openCycleCount += 1;
      transition(BREAKER_STATES.OPEN);
      return status();
    }
    if (state === BREAKER_STATES.OPEN) return status();
    if (failureCount >= cfg.failureThreshold) transition(BREAKER_STATES.OPEN);
    else if (failureCount >= degradationThreshold() && state === BREAKER_STATES.CLOSED) {
      transition(BREAKER_STATES.DEGRADED);
    }
    return status();
  }

  /**
   * Catat hasil upstream dari status HTTP. 2xx = sukses; status kegagalan
   * provider (408/500/502/503/504) + 0 (transport error) = gagal;
   * 429 dan status lain TIDAK dihitung. Mengembalikan ringkasan keputusan.
   */
  function recordOutcome(statusCode) {
    const code = Number(statusCode) || 0;
    if (!enabled()) return { counted: false, kind: "disabled", state };
    if (code >= 200 && code < 300) {
      recordSuccess();
      return { counted: true, kind: "success", state };
    }
    if (code === 0 || isProviderFailureStatus(code)) {
      recordFailure();
      return { counted: true, kind: "failure", state };
    }
    return { counted: false, kind: code === 429 ? "rate_limit" : "ignored", state };
  }

  function retryAfterMs() {
    if (state !== BREAKER_STATES.OPEN || openedAt == null) return 0;
    return Math.max(0, effectiveTimeoutMs() - (now() - openedAt));
  }

  function status() {
    return {
      name,
      state,
      enabled: enabled(),
      failureCount,
      successCount,
      openCycleCount,
      retryAfterMs: retryAfterMs(),
      openedAt: openedAt == null ? null : new Date(openedAt).toISOString(),
      lastFailureAt: lastFailureAt == null ? null : new Date(lastFailureAt).toISOString(),
    };
  }

  function reset() {
    transition(BREAKER_STATES.CLOSED);
    lastFailureAt = null;
    return status();
  }

  return {
    allow,
    recordSuccess,
    recordFailure,
    recordOutcome,
    retryAfterMs,
    status,
    reset,
    get state() { return state; },
    get name() { return name; },
  };
}

// ─── Autoprune: nonaktifkan koneksi mati permanen ────────────────────────

export const AUTOPRUNE_DEFAULTS = Object.freeze({
  threshold: 3,
  windowMs: 60 * 60 * 1000,
  dryRun: true,
});

/**
 * Lacak kegagalan permanen beruntun per koneksi. Sukses me-reset hitungan;
 * kegagalan transien (429/5xx) tidak berpengaruh. Default dryRun=true:
 * hanya melaporkan wouldEvict, tidak pernah menyuruh evict — operator
 * mengamati dulu sebelum mengaktifkan eviction sungguhan.
 */
export function createAutoPruneTracker(opts = {}) {
  const threshold = Number.isFinite(opts.threshold) && opts.threshold > 0
    ? opts.threshold : AUTOPRUNE_DEFAULTS.threshold;
  const windowMs = Number.isFinite(opts.windowMs) && opts.windowMs > 0
    ? opts.windowMs : AUTOPRUNE_DEFAULTS.windowMs;
  const dryRun = opts.dryRun !== undefined ? Boolean(opts.dryRun) : AUTOPRUNE_DEFAULTS.dryRun;
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const enabled = resolveEnabled(opts);
  const conns = new Map(); // connId -> { count, firstAt, lastAt }

  function record(connId, statusCode, body = "") {
    const idle = { evict: false, wouldEvict: false, count: 0, permanent: false };
    if (!enabled() || !connId) return idle;
    const code = Number(statusCode) || 0;
    if (code >= 200 && code < 300) {
      conns.delete(connId);
      return idle;
    }
    if (!classifyPermanentFailure(code, body)) {
      return { ...idle, count: conns.get(connId)?.count || 0 };
    }
    const t = now();
    let st = conns.get(connId);
    if (!st || t - st.lastAt > windowMs) st = { count: 0, firstAt: t, lastAt: t };
    st.count += 1;
    st.lastAt = t;
    conns.set(connId, st);
    if (st.count < threshold) {
      return { evict: false, wouldEvict: false, count: st.count, permanent: true };
    }
    if (dryRun) {
      return { evict: false, wouldEvict: true, count: st.count, permanent: true };
    }
    conns.delete(connId); // koneksi yang ditambah ulang mulai dari nol
    return { evict: true, wouldEvict: true, count: st.count, permanent: true };
  }

  return {
    record,
    countOf: (connId) => conns.get(connId)?.count || 0,
    reset: () => conns.clear(),
    get size() { return conns.size; },
  };
}

// ─── Burn-in: Suspect → Heal (1-in-5) → Rescue/karantina ─────────────────

export const BURNIN_STATES = Object.freeze({
  NORMAL: "NORMAL",
  SUSPECT: "SUSPECT",
  HEAL: "HEAL",
  RESCUE: "RESCUE", // karantina: keluar rotasi sampai jendela rescue lewat
});

export const BURNIN_DEFAULTS = Object.freeze({
  suspectThreshold: 2, // kegagalan 429/5xx beruntun
  suspectWindowMs: 10 * 60 * 1000,
  healMs: 300_000,
  rescueMs: 900_000,
  healThrottle: 5, // selama HEAL hanya 1 dari 5 request yang lewat
  healClearCount: 3, // sukses beruntun selama HEAL → bersih
});

/**
 * Siklus anti-burn-in per koneksi: akun yang menumpuk kegagalan masuk
 * SUSPECT (dideprioritasikan), lalu HEAL (throttle 1-in-5), dan gagal
 * lagi selama HEAL → RESCUE/karantina penuh. Sukses selama HEAL
 * (healClearCount beruntun) membersihkan entri.
 */
export function createBurnInTracker(opts = {}) {
  const cfg = { ...BURNIN_DEFAULTS };
  for (const k of Object.keys(BURNIN_DEFAULTS)) {
    if (Number.isFinite(opts[k]) && opts[k] > 0) cfg[k] = opts[k];
  }
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const enabled = resolveEnabled(opts);
  const conns = new Map();

  function expire(connId, e, t) {
    if (e.state === BURNIN_STATES.SUSPECT && t - e.stateAt >= cfg.healMs) {
      e.state = BURNIN_STATES.HEAL;
      e.stateAt = t;
      e.healCount = 0;
      e.healOK = 0;
    } else if (e.state === BURNIN_STATES.HEAL && t - e.stateAt >= cfg.healMs) {
      conns.delete(connId);
      return null;
    } else if (e.state === BURNIN_STATES.RESCUE && t - e.stateAt >= cfg.rescueMs) {
      e.state = BURNIN_STATES.SUSPECT;
      e.stateAt = t;
      e.failures = 0;
    }
    return e;
  }

  /**
   * Keputusan dispatch: { allow, deprioritize, state }.
   * SUSPECT tetap allow tapi deprioritize (taruh di ekor rotasi);
   * HEAL allow 1-in-healThrottle; RESCUE tidak allow sama sekali.
   */
  function dispatchDecision(connId) {
    const open = { allow: true, deprioritize: false, state: BURNIN_STATES.NORMAL };
    if (!enabled() || !connId) return open;
    let e = conns.get(connId);
    if (!e) return open;
    e = expire(connId, e, now());
    if (!e) return open;
    if (e.state === BURNIN_STATES.RESCUE) {
      return { allow: false, deprioritize: true, state: e.state };
    }
    if (e.state === BURNIN_STATES.HEAL) {
      e.healCount += 1;
      const allow = e.healCount % cfg.healThrottle === 1;
      return { allow, deprioritize: !allow, state: e.state };
    }
    if (e.state === BURNIN_STATES.SUSPECT) {
      return { allow: true, deprioritize: true, state: e.state };
    }
    return open;
  }

  function shouldDispatch(connId) {
    return dispatchDecision(connId).allow;
  }

  function record(connId, statusCode) {
    if (!enabled() || !connId) return statusOf(connId);
    const code = Number(statusCode) || 0;
    const success = code >= 200 && code < 300;
    const t = now();
    let e = conns.get(connId);
    if (!e) {
      if (!success && (code === 429 || code >= 500)) {
        conns.set(connId, {
          state: BURNIN_STATES.NORMAL, failures: 1, windowStart: t,
          healCount: 0, healOK: 0, stateAt: t,
        });
      }
      return statusOf(connId);
    }
    e = expire(connId, e, t);
    if (!e) return statusOf(connId);

    if (success) {
      e.failures = 0;
      if (e.state === BURNIN_STATES.HEAL) {
        e.healOK += 1;
        if (e.healOK >= cfg.healClearCount) conns.delete(connId);
      } else if (e.state === BURNIN_STATES.NORMAL) {
        conns.delete(connId);
      }
      return statusOf(connId);
    }
    if (code !== 429 && code < 500) return statusOf(connId);

    if (e.state === BURNIN_STATES.NORMAL) {
      if (t - e.windowStart > cfg.suspectWindowMs) {
        e.failures = 1;
        e.windowStart = t;
      } else {
        e.failures += 1;
      }
      if (e.failures >= cfg.suspectThreshold) {
        e.state = BURNIN_STATES.SUSPECT;
        e.stateAt = t;
      }
    } else if (e.state === BURNIN_STATES.HEAL) {
      e.state = BURNIN_STATES.RESCUE;
      e.stateAt = t;
      e.healOK = 0;
    } else {
      e.failures += 1; // SUSPECT/RESCUE: tetap, timer yang mengeluarkan
    }
    return statusOf(connId);
  }

  function statusOf(connId) {
    const e = conns.get(connId);
    if (!e) return { connId, state: BURNIN_STATES.NORMAL, failures: 0 };
    return { connId, state: e.state, failures: e.failures, healOK: e.healOK };
  }

  return {
    dispatchDecision,
    shouldDispatch,
    record,
    statusOf,
    reset: () => conns.clear(),
    get size() { return conns.size; },
  };
}

// ─── Registry singleton (digerbang flag) ─────────────────────────────────

const MAX_REGISTRY_KEYS = 4096;
const registry = new Map();

/** Breaker per kunci (mis. "provider" atau "provider/model" / connId). */
export function breakerFor(key, opts = {}) {
  const k = String(key || "default");
  let b = registry.get(k);
  if (!b) {
    if (registry.size >= MAX_REGISTRY_KEYS) {
      registry.delete(registry.keys().next().value);
    }
    b = createCircuitBreaker({ ...opts, name: k });
    registry.set(k, b);
  }
  return b;
}

export function allBreakerStatuses() {
  return [...registry.values()].map((b) => b.status());
}

export function resetAllBreakers() {
  for (const b of registry.values()) b.reset();
  registry.clear();
}

const defaultAutoPrune = createAutoPruneTracker();
const defaultBurnIn = createBurnInTracker();

export function autoPruneRecord(connId, statusCode, body = "") {
  return defaultAutoPrune.record(connId, statusCode, body);
}

export function burnInRecord(connId, statusCode) {
  return defaultBurnIn.record(connId, statusCode);
}

export function burnInDecision(connId) {
  return defaultBurnIn.dispatchDecision(connId);
}
