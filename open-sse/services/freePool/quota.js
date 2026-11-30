// Free-pool quota engine (YurRouter Fase 4).
//
// Pure, dependency-free: given a quota state + the limits a provider
// publishes, it answers "may this key serve one more request?" and learns
// from 429 responses. No database, no network — the DB-backed wrapper lives
// in src/lib/db/repos/freePoolRepo.js and the request-path hooks in
// open-sse/services/freePool/service.js.
//
// Quota is tracked PER KEY: the key is (connectionId, provider, modelId) —
// one provider account's free tier is independent of another account's, so
// exhausting key A must never park key B (plan v3.5 per-key security).
//
// Windows:
// - minute: rolling 60 s window starting at the first request in it.
// - day: UTC calendar day (provider resets follow UTC by convention;
//   Claude review ronde 2: store timestamps in UTC, never WIB).
//
// Limits come from three sources, in precedence order:
// 1. learned from a 429 (Retry-After / x-ratelimit-* headers, error body)
//    — most trustworthy, it is what the provider just enforced;
// 2. the catalog seed (FreeLLMAPI snapshot limits) / owner override;
// 3. unknown (null) — displayed as "—", never treated as 0 (plan v3.4:
//    unknown values must be distinguishable from 0).
//
// A limit the provider never reported is NOT enforced locally: the router
// only skips a model when it KNOWS the quota is exhausted (counted usage
// against a known limit, or a 429 parked it until reset). Unknown-limit
// models stay routable and the 429 path teaches the engine their limits.

export const MINUTE_MS = 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

// A single Retry-After may park a model for at most 24 h. Longer values
// (or a poisoned header) would park it effectively forever; the daily
// window is the longest real free-tier reset.
export const MAX_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** @returns {object} Fresh per-key quota state (all counters zero). */
export function createQuotaState() {
  return {
    rpmUsed: 0, rpmWindowStart: 0,
    rpdUsed: 0, rpdWindowStart: 0,
    tpmUsed: 0, tpmWindowStart: 0,
    tpdUsed: 0, tpdWindowStart: 0,
    learnedRpm: null, learnedRpd: null, learnedTpm: null, learnedTpd: null,
    exhaustedUntil: null, last429At: null,
  };
}

export function utcDayStart(nowMs) {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function rollWindows(state, nowMs) {
  if (!state.rpmWindowStart || nowMs - state.rpmWindowStart >= MINUTE_MS) {
    state.rpmWindowStart = nowMs;
    state.rpmUsed = 0;
    state.tpmWindowStart = nowMs;
    state.tpmUsed = 0;
  }
  const dayStart = utcDayStart(nowMs);
  if (!state.rpdWindowStart || state.rpdWindowStart < dayStart) {
    state.rpdWindowStart = dayStart;
    state.rpdUsed = 0;
    state.tpdWindowStart = dayStart;
    state.tpdUsed = 0;
  }
  return state;
}

/**
 * Effective limit for one metric: learned (from a 429) beats catalog/owner.
 * @param {number|null|undefined} learned
 * @param {number|null|undefined} catalog
 */
export function effectiveLimit(learned, catalog) {
  if (typeof learned === "number" && learned > 0) return learned;
  if (typeof catalog === "number" && catalog > 0) return catalog;
  return null;
}

/**
 * Is this key exhausted right now?
 * @param {object} state - quota state (mutated: windows roll forward)
 * @param {{rpm?:number|null,rpd?:number|null,tpm?:number|null,tpd?:number|null}} limits - catalog/owner limits
 * @param {number} [nowMs]
 * @returns {{exhausted:boolean, reason:string|null, resetAtMs:number|null}}
 */
export function isExhausted(state, limits = {}, nowMs = Date.now()) {
  rollWindows(state, nowMs);
  if (state.exhaustedUntil && nowMs < state.exhaustedUntil) {
    return { exhausted: true, reason: "cooldown", resetAtMs: state.exhaustedUntil };
  }
  const checks = [
    ["rpm", state.rpmUsed, effectiveLimit(state.learnedRpm, limits.rpm), state.rpmWindowStart + MINUTE_MS],
    ["rpd", state.rpdUsed, effectiveLimit(state.learnedRpd, limits.rpd), utcDayStart(nowMs) + DAY_MS],
    ["tpm", state.tpmUsed, effectiveLimit(state.learnedTpm, limits.tpm), state.tpmWindowStart + MINUTE_MS],
    ["tpd", state.tpdUsed, effectiveLimit(state.learnedTpd, limits.tpd), utcDayStart(nowMs) + DAY_MS],
  ];
  for (const [metric, used, limit, resetAtMs] of checks) {
    if (limit !== null && used >= limit) {
      return { exhausted: true, reason: metric, resetAtMs };
    }
  }
  return { exhausted: false, reason: null, resetAtMs: null };
}

/**
 * Record one served request (call AFTER the provider answered 2xx).
 * Token counts come from the provider's usage block; a request with no
 * usage report still counts as 1 request against RPM/RPD.
 */
export function recordRequest(state, promptTokens = 0, completionTokens = 0, nowMs = Date.now()) {
  rollWindows(state, nowMs);
  state.rpmUsed += 1;
  state.rpdUsed += 1;
  const total = (Number(promptTokens) || 0) + (Number(completionTokens) || 0);
  state.tpmUsed += total;
  state.tpdUsed += total;
  return state;
}

// "2h7m23s" / "2m59.56s" / "45s" / "120" — durations providers put in
// headers and error bodies (Groq reports "2m59.56s", Antigravity
// "reset after 2h7m23s"). Returns milliseconds or null.
export function parseDurationText(text) {
  if (text === null || text === undefined) return null;
  if (typeof text === "number") {
    return Number.isFinite(text) && text > 0 ? Math.floor(text * 1000) : null;
  }
  const raw = String(text).trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const seconds = Number(raw);
    return Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds * 1000) : null;
  }
  const units = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000, ms: 1 };
  if (/^(?:\d+(?:\.\d+)?(?:ms|[dhms]))+$/i.test(raw)) {
    let ms = 0;
    for (const part of raw.matchAll(/(\d+(?:\.\d+)?)(ms|[dhms])/gi)) {
      ms += Number(part[1]) * units[part[2].toLowerCase()];
    }
    return ms > 0 ? Math.floor(ms) : null;
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    return diff > 0 ? diff : null;
  }
  return null;
}

// "reset after 2h7m23s" buried in an error body — same shape Fase 2 parses
// for account cooldowns (open-sse/services/accountRotation.js).
const RESET_AFTER_RE = /reset after\s*((?:\d+(?:\.\d+)?\s*(?:ms|[dhms])\s*)+)/i;

/**
 * Parse rate-limit signals from an upstream response.
 * Accepts a Headers-like ({get}) or a plain object (case-insensitive keys).
 * @returns {{retryAfterMs:number|null, rpmLimit:number|null, rpdLimit:number|null, tpmLimit:number|null, tpdLimit:number|null, resetAtMs:number|null}}
 */
export function parseRateLimitHeaders(headers, bodyText = "") {
  const out = { retryAfterMs: null, rpmLimit: null, rpdLimit: null, tpmLimit: null, tpdLimit: null, resetAtMs: null };
  if (!headers) return out;
  const get = typeof headers.get === "function"
    ? (name) => headers.get(name)
    : (name) => {
        const lower = String(name).toLowerCase();
        for (const [k, v] of Object.entries(headers)) {
          if (String(k).toLowerCase() === lower) return v;
        }
        return null;
      };
  const num = (v) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(String(v).trim());
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
  };

  out.retryAfterMs = parseDurationText(get("retry-after"));

  // x-ratelimit-limit-requests / -tokens (OpenAI, Groq, Together, …)
  out.rpmLimit = num(get("x-ratelimit-limit-requests"));
  out.tpmLimit = num(get("x-ratelimit-limit-tokens"));
  // Some providers split daily limits into their own headers.
  out.rpdLimit = num(get("x-ratelimit-limit-requests-day")) ?? num(get("x-ratelimit-limit-requests-per-day"));
  out.tpdLimit = num(get("x-ratelimit-limit-tokens-day")) ?? num(get("x-ratelimit-limit-tokens-per-day"));

  // Reset instants: seconds-until-reset, epoch, ISO date, or duration text.
  const resetRaw = get("x-ratelimit-reset-requests") ?? get("x-ratelimit-reset-tokens")
    ?? get("x-ratelimit-reset") ?? get("ratelimit-reset");
  if (resetRaw !== null && resetRaw !== undefined && String(resetRaw).trim() !== "") {
    const raw = String(resetRaw).trim();
    const asNum = Number(raw);
    if (Number.isFinite(asNum)) {
      // Epoch seconds / epoch ms / seconds-from-now, in that order of size.
      if (asNum > 1_000_000_000_000) out.resetAtMs = Math.floor(asNum);
      else if (asNum > 1_000_000_000) out.resetAtMs = Math.floor(asNum * 1000);
      else if (asNum > 0) out.resetAtMs = Date.now() + Math.floor(asNum * 1000);
    } else {
      const dur = parseDurationText(raw);
      if (dur !== null) out.resetAtMs = Date.now() + dur;
    }
  }

  // Fall back to the body text ("reset after 2h7m23s", "try again in 45s").
  if (out.retryAfterMs === null && typeof bodyText === "string" && bodyText) {
    const m = bodyText.match(RESET_AFTER_RE);
    if (m) out.retryAfterMs = parseDurationText(m[1]);
    if (out.retryAfterMs === null) {
      const again = bodyText.match(/try again in\s+((?:\d+(?:\.\d+)?\s*(?:ms|[dhms])\s*)+)/i);
      if (again) out.retryAfterMs = parseDurationText(again[1]);
    }
  }
  return out;
}

/**
 * Record a 429 (or 503-with-Retry-After) for this key.
 * Parks the key until the provider's reset instant (capped at 24 h) and
 * learns any limits the headers carried, so the NEXT request skips this
 * model instead of hitting the same wall.
 */
export function recordRateLimit(state, signals = {}, nowMs = Date.now()) {
  const { retryAfterMs = null, rpmLimit = null, rpdLimit = null, tpmLimit = null, tpdLimit = null, resetAtMs = null } = signals;
  state.last429At = nowMs;
  if (typeof rpmLimit === "number") state.learnedRpm = rpmLimit;
  if (typeof rpdLimit === "number") state.learnedRpd = rpdLimit;
  if (typeof tpmLimit === "number") state.learnedTpm = tpmLimit;
  if (typeof tpdLimit === "number") state.learnedTpd = tpdLimit;
  let until = null;
  if (typeof resetAtMs === "number" && resetAtMs > nowMs) until = resetAtMs;
  else if (typeof retryAfterMs === "number" && retryAfterMs > 0) until = nowMs + retryAfterMs;
  if (until !== null) {
    until = Math.min(until, nowMs + MAX_COOLDOWN_MS);
    state.exhaustedUntil = Math.max(state.exhaustedUntil || 0, until);
  } else if (!state.exhaustedUntil || state.exhaustedUntil <= nowMs) {
    // A bare 429 with no timing at all: park briefly (60 s) so the pool
    // moves on, instead of hammering the same key on the next request.
    state.exhaustedUntil = nowMs + 60_000;
  }
  return state;
}

/** Serialize a state for the freeQuota table (plain JSON-safe numbers). */
export function serializeState(state) {
  // NOTE: window starts are epoch MILLISECONDS (~1.8e12) — never use `| 0`
  // on them: bitwise ops truncate to signed 32-bit and corrupt the value
  // (a window start of 2026 becomes 1970, so the window looks expired and
  // the counter resets — the pool would never skip an exhausted model).
  const count = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : 0);
  const opt = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : null);
  return {
    rpmUsed: count(state.rpmUsed), rpmWindowStart: count(state.rpmWindowStart),
    rpdUsed: count(state.rpdUsed), rpdWindowStart: count(state.rpdWindowStart),
    tpmUsed: count(state.tpmUsed), tpmWindowStart: count(state.tpmWindowStart),
    tpdUsed: count(state.tpdUsed), tpdWindowStart: count(state.tpdWindowStart),
    learnedRpm: opt(state.learnedRpm), learnedRpd: opt(state.learnedRpd),
    learnedTpm: opt(state.learnedTpm), learnedTpd: opt(state.learnedTpd),
    exhaustedUntil: opt(state.exhaustedUntil), last429At: opt(state.last429At),
  };
}

export function deserializeState(row) {
  if (!row) return createQuotaState();
  const s = createQuotaState();
  for (const k of Object.keys(s)) {
    const v = row[k];
    if (typeof v === "number" && Number.isFinite(v)) s[k] = v;
  }
  return s;
}
