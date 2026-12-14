/**
 * Account rotation core (YurRouter Fase 2).
 *
 * Pure, dependency-light selection + cooldown helpers shared by the
 * request path (`src/sse/services/auth.js`) and the error path
 * (`open-sse/utils/error.js`). Everything here is deterministic given its
 * inputs so it can be unit-tested without a database or network.
 *
 * What 9Router already had (kept, not re-implemented):
 * - fill-first (priority order) and round-robin with a sticky
 *   consecutive-use limit (`consecutiveUseCount` / `lastUsedAt` on the
 *   connection record), per-model locks (`modelLock_<model>`) and
 *   exponential backoff on 429 (`open-sse/services/accountFallback.js`).
 *
 * What Fase 2 adds here (ported concepts from n9router's Token Rotate,
 * re-implemented for the in-router path — NOT the MITM + DNS port):
 * - `least-used` strategy: pick the account with the lowest persisted
 *   `usageCount` (n9router's token pool only had round-robin / sticky;
 *   least-used is new, it balances long-lived quota instead of recency).
 * - sticky-per-session: a session that already used an account keeps it
 *   while it stays healthy (n9router "sticky" was most-recently-used
 *   first; here the pin is keyed by the client session id so two
 *   concurrent CLI sessions do not steal each other's account).
 * - Retry-After honoured on 429/503: the upstream `retry-after` header
 *   (seconds or HTTP-date) — and, as a fallback, Antigravity-style
 *   "reset after 2h7m23s" body text — becomes the exact cooldown
 *   instead of the exponential-backoff guess.
 * - single-flight refresh: concurrent refreshes for the same connection
 *   share one in-flight promise (`singleFlight`), so two refreshes can
 *   never race and invalidate each other's rotating refresh token.
 */

import { MEMORY_CONFIG } from "../config/runtimeConfig.js";

// ─── Retry-After parsing ────────────────────────────────────────────────────

/** Maximum cooldown a single Retry-After value may impose (30 min). */
export const MAX_RETRY_AFTER_MS = 30 * 60 * 1000;

/**
 * Parse a `Retry-After` header value into milliseconds.
 * Accepts delay-seconds ("120", 120) and HTTP-date
 * ("Wed, 21 Oct 2026 07:28:00 GMT"). Returns null when unparseable,
 * zero, or negative.
 *
 * @param {string|number|null|undefined} value
 * @param {number} [nowMs]
 * @returns {number|null}
 */
export function parseRetryAfterMs(value, nowMs = Date.now()) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    return Math.min(Math.floor(value * 1000), MAX_RETRY_AFTER_MS);
  }
  const raw = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const seconds = Number(raw);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    return Math.min(Math.floor(seconds * 1000), MAX_RETRY_AFTER_MS);
  }
  const dateMs = Date.parse(raw);
  if (!Number.isFinite(dateMs)) return null;
  const diff = dateMs - nowMs;
  if (diff <= 0) return null;
  return Math.min(diff, MAX_RETRY_AFTER_MS);
}

/** "reset after 2h7m23s" — Antigravity quota-error wording (cf. n9router parseQuotaCooldown). */
const RESET_AFTER_RE = /reset after\s*(?:(\d+)\s*h)?(?:(\d+)\s*m)?(?:(\d+)\s*s)?/i;

/**
 * Parse "reset after 2h7m23s"-style text into milliseconds.
 * @param {string|null|undefined} text
 * @returns {number|null}
 */
export function parseResetAfterText(text) {
  if (!text || typeof text !== "string") return null;
  const match = text.match(RESET_AFTER_RE);
  if (!match) return null;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  const ms = (hours * 3600 + minutes * 60 + seconds) * 1000;
  if (ms <= 0) return null;
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

/**
 * Resolve the cooldown an upstream error response asks for.
 * Priority: `retry-after` header, then "reset after …" in the body text.
 * Returns null when the response carries no usable value.
 *
 * @param {{ headers?: { get?: Function }|Map|null, bodyText?: string|null }} input
 * @param {number} [nowMs]
 * @returns {number|null}
 */
export function resolveRetryAfterMs(input = {}, nowMs = Date.now()) {
  const headers = input?.headers || null;
  let headerValue = null;
  try {
    if (headers && typeof headers.get === "function") {
      headerValue = headers.get("retry-after") ?? headers.get("Retry-After") ?? null;
    } else if (headers && typeof headers === "object") {
      const entries = headers instanceof Map ? [...headers.entries()] : Object.entries(headers);
      for (const [k, v] of entries) {
        if (String(k).toLowerCase() === "retry-after") { headerValue = v; break; }
      }
    }
  } catch {
    headerValue = null;
  }
  const fromHeader = parseRetryAfterMs(headerValue, nowMs);
  if (fromHeader !== null) return fromHeader;
  return parseResetAfterText(input?.bodyText || null);
}

// ─── Session stickiness (in-memory pins) ────────────────────────────────────

const SESSION_PIN_TTL_MS = MEMORY_CONFIG?.sessionTtlMs || 2 * 60 * 60 * 1000;
const MAX_SESSION_PINS = 1000;
const sessionPins = new Map(); // key → { connectionId, expiresAtMs }

/** Evict expired pins; drop the oldest when over the cap. */
function pruneSessionPins(nowMs) {
  for (const [key, pin] of sessionPins) {
    if (pin.expiresAtMs <= nowMs) sessionPins.delete(key);
  }
  while (sessionPins.size > MAX_SESSION_PINS) {
    sessionPins.delete(sessionPins.keys().next().value);
  }
}

function sessionPinKey(provider, model, sessionId) {
  return `${provider || ""}::${model || ""}::${sessionId}`;
}

export function getSessionPin(provider, model, sessionId, nowMs = Date.now()) {
  if (!sessionId) return null;
  pruneSessionPins(nowMs);
  const pin = sessionPins.get(sessionPinKey(provider, model, sessionId));
  if (!pin || pin.expiresAtMs <= nowMs) return null;
  return pin.connectionId;
}

export function setSessionPin(provider, model, sessionId, connectionId, nowMs = Date.now()) {
  if (!sessionId || !connectionId) return;
  pruneSessionPins(nowMs);
  sessionPins.set(sessionPinKey(provider, model, sessionId), {
    connectionId,
    expiresAtMs: nowMs + SESSION_PIN_TTL_MS,
  });
}

export function clearSessionPin(provider, model, sessionId) {
  if (!sessionId) return;
  sessionPins.delete(sessionPinKey(provider, model, sessionId));
}

/** Test/maintenance hook: drop all pins. */
export function clearAllSessionPins() {
  sessionPins.clear();
}

// ─── Account selection ──────────────────────────────────────────────────────

const VALID_STRATEGIES = new Set(["fill-first", "round-robin", "least-used"]);

function toMs(value) {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function comparePriority(a, b) {
  return (a.priority ?? 999) - (b.priority ?? 999);
}

/** Most-recently-used first; never-used accounts sort last. */
function sortByMostRecent(list) {
  return [...list].sort((a, b) => {
    const aMs = toMs(a.lastUsedAt);
    const bMs = toMs(b.lastUsedAt);
    if (aMs === null && bMs === null) return comparePriority(a, b);
    if (aMs === null) return 1;
    if (bMs === null) return -1;
    if (aMs !== bMs) return bMs - aMs;
    return comparePriority(a, b);
  });
}

/** Least-recently-used first; never-used accounts sort before used ones. */
function sortByLeastRecent(list) {
  return [...list].sort((a, b) => {
    const aMs = toMs(a.lastUsedAt);
    const bMs = toMs(b.lastUsedAt);
    if (aMs === null && bMs === null) return comparePriority(a, b);
    if (aMs === null) return -1;
    if (bMs === null) return 1;
    if (aMs !== bMs) return aMs - bMs;
    return comparePriority(a, b);
  });
}

/**
 * Pick one account from an already-filtered list of available connections
 * (cooldown / model-lock / exclusion filtering stays in the caller).
 *
 * Returns `{ connection, persist }` where `persist` is the bookkeeping the
 * caller must write back to the connection record (or null when the
 * strategy tracks nothing — fill-first writes nothing, like before).
 * `persist` always carries a fresh `lastUsedAt`; the caller stamps it.
 *
 * Session stickiness: when `sessionId` is given and a live pin points at
 * an available account, that account wins regardless of strategy. A pin
 * whose account is no longer available is dropped and selection falls
 * through to the strategy. The picked account is (re-)pinned.
 *
 * @param {Array<object>} availableConnections — available, priority-ordered
 * @param {{ strategy?: string, stickyLimit?: number, sessionId?: string|null, provider?: string|null, model?: string|null, nowMs?: number }} [options]
 * @returns {{ connection: object|null, persist: object|null }}
 */
export function pickRotationAccount(availableConnections, options = {}) {
  const nowMs = options.nowMs || Date.now();
  if (!Array.isArray(availableConnections) || availableConnections.length === 0) {
    return { connection: null, persist: null };
  }
  const strategy = VALID_STRATEGIES.has(options.strategy) ? options.strategy : "fill-first";
  const stickyLimit = Number.isFinite(options.stickyLimit) && options.stickyLimit > 0
    ? Math.floor(options.stickyLimit)
    : 3;
  const { sessionId = null, provider = null, model = null } = options;
  const stamp = new Date(nowMs).toISOString();

  // ── 1. Session pin wins while the pinned account stays available ──
  if (sessionId) {
    const pinnedId = getSessionPin(provider, model, sessionId, nowMs);
    if (pinnedId) {
      const pinned = availableConnections.find((c) => c.id === pinnedId);
      if (pinned) {
        const persist = strategy === "fill-first"
          ? null
          : { lastUsedAt: stamp, usageCount: (pinned.usageCount || 0) + 1 };
        return { connection: pinned, persist };
      }
      clearSessionPin(provider, model, sessionId);
    }
  }

  let connection;
  let persist;

  if (strategy === "round-robin") {
    // Stay with the most-recently-used account while it is inside its
    // sticky window (same semantics as the pre-Fase-2 implementation),
    // otherwise advance to the least-recently-used account.
    const byRecency = sortByMostRecent(availableConnections);
    const current = byRecency[0];
    const currentCount = current?.consecutiveUseCount || 0;
    if (current?.lastUsedAt && currentCount < stickyLimit) {
      connection = current;
      persist = {
        lastUsedAt: stamp,
        consecutiveUseCount: currentCount + 1,
        usageCount: (current.usageCount || 0) + 1,
      };
    } else {
      connection = sortByLeastRecent(availableConnections)[0];
      persist = {
        lastUsedAt: stamp,
        consecutiveUseCount: 1,
        usageCount: (connection.usageCount || 0) + 1,
      };
    }
  } else if (strategy === "least-used") {
    // Fewest recorded uses wins; ties break by least-recent use, then priority.
    const sorted = [...availableConnections].sort((a, b) => {
      const aUse = a.usageCount || 0;
      const bUse = b.usageCount || 0;
      if (aUse !== bUse) return aUse - bUse;
      const aMs = toMs(a.lastUsedAt);
      const bMs = toMs(b.lastUsedAt);
      if (aMs === null && bMs === null) return comparePriority(a, b);
      if (aMs === null) return -1;
      if (bMs === null) return 1;
      if (aMs !== bMs) return aMs - bMs;
      return comparePriority(a, b);
    });
    connection = sorted[0];
    persist = { lastUsedAt: stamp, usageCount: (connection.usageCount || 0) + 1 };
  } else {
    // fill-first: priority order as given by the caller; no bookkeeping.
    connection = availableConnections[0];
    persist = null;
  }

  if (sessionId && connection) setSessionPin(provider, model, sessionId, connection.id, nowMs);
  return { connection, persist };
}

/**
 * Eligible-turn refund (9RouterX #274, adaptasi YurRouter — diff upstream
 * tidak dibaca, bukan port persis): `consecutiveUseCount` naik saat seleksi,
 * sebelum hasil turn diketahui. Turn yang gagal sampai akun dikunci
 * (markAccountUnavailable) tidak boleh mengonsumsi jendela sticky, jadi
 * hitungannya dikembalikan satu, lantai 0. `usageCount`/`lastUsedAt` tidak
 * disentuh: percobaan memang terjadi dan urutan recency tetap jujur.
 * fill-first/session-pin tidak menaikkan hitungan ini; refund pada akun
 * seperti itu hanya menggeser hitungan lama maks. 1 dan tetap >= 0.
 *
 * @param {object|null} connection — record koneksi terbaru
 * @returns {{ consecutiveUseCount: number }|null} patch untuk ditulis, atau
 *   null bila tidak ada yang perlu dikembalikan
 */
export function refundConsecutiveUse(connection) {
  const count = connection?.consecutiveUseCount;
  if (!Number.isFinite(count) || count <= 0) return null;
  return { consecutiveUseCount: Math.floor(count) - 1 };
}

// ─── Single-flight ──────────────────────────────────────────────────────────

/** In-flight refresh promises, keyed by connection (or provider+token). */
const refreshFlights = new Map();

/**
 * Run `fn` once per key: concurrent callers with the same key share the
 * single in-flight promise. The entry is removed on settle, so a later
 * call starts a fresh run — this is de-duplication, not caching.
 * A rejection is shared by the callers that were already waiting; each of
 * them handles it the same way it would have handled its own failure.
 *
 * @param {string} key
 * @param {Function} fn — () => Promise
 * @returns {Promise<any>}
 */
export function singleFlight(key, fn) {
  const existing = refreshFlights.get(key);
  if (existing) return existing;
  const promise = (async () => fn())();
  refreshFlights.set(key, promise);
  const cleanup = () => {
    if (refreshFlights.get(key) === promise) refreshFlights.delete(key);
  };
  promise.then(cleanup, cleanup);
  return promise;
}

/** Test/maintenance hook: drop in-flight entries (does not cancel runs). */
export function clearSingleFlight() {
  refreshFlights.clear();
}
