import { ERROR_RULES, BACKOFF_CONFIG, TRANSIENT_COOLDOWN_MS } from "../config/errorConfig.js";

/**
 * Calculate exponential backoff cooldown for rate limits (429)
 * Level 1: 1s, Level 2: 2s, Level 3: 4s... → max 4 min
 * @param {number} backoffLevel - Current backoff level
 * @param {number} [baseMs] - Base delay in ms (Fase B item 17: per-provider
 *   "jeda percobaan setelah rate limit" override; default BACKOFF_CONFIG.base)
 * @returns {number} Cooldown in milliseconds
 */
export function getQuotaCooldown(backoffLevel = 0, baseMs = BACKOFF_CONFIG.base) {
  const level = Math.max(0, backoffLevel - 1);
  const base = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : BACKOFF_CONFIG.base;
  const cooldown = base * Math.pow(2, level);
  return Math.min(cooldown, BACKOFF_CONFIG.max);
}

/**
 * Check if error should trigger account fallback (switch to next account)
 * Config-driven: matches ERROR_RULES top-to-bottom (text rules first, then status)
 * @param {number} status - HTTP status code
 * @param {string} errorText - Error message text
 * @param {number} backoffLevel - Current backoff level for exponential backoff
 * @returns {{ shouldFallback: boolean, cooldownMs: number, newBackoffLevel?: number, requestScoped?: boolean }}
 *
 * `shouldFallback` answers "is the CREDENTIAL at fault?" (account rotation).
 * `requestScoped` answers "is the REQUEST itself what this member rejected?"
 * (combo rotation). They are different questions: a context overflow or a
 * validation 400 means the credential is healthy but this member cannot serve
 * this request, so combo rotation must still try the next member.
 */
export function checkFallbackError(status, errorText, backoffLevel = 0, provider = null, baseMs = BACKOFF_CONFIG.base) {
  const lowerError = errorText
    ? (typeof errorText === "string" ? errorText : JSON.stringify(errorText)).toLowerCase()
    : "";

  for (const rule of ERROR_RULES) {
    if (rule.provider && rule.provider !== provider) continue;
    // Text-based rule: match substring in error message
    if (rule.text && lowerError && lowerError.includes(rule.text)) {
      if (rule.backoff) {
        const newLevel = Math.min(backoffLevel + 1, BACKOFF_CONFIG.maxLevel);
        return { shouldFallback: true, cooldownMs: getQuotaCooldown(newLevel, baseMs), newBackoffLevel: newLevel };
      }
      return {
        shouldFallback: true,
        cooldownMs: rule.cooldownMs,
        modelScoped: Boolean(rule.modelScoped),
      };
    }

    // Status-based rule: match HTTP status code
    if (rule.status && rule.status === status) {
      if (rule.backoff) {
        const newLevel = Math.min(backoffLevel + 1, BACKOFF_CONFIG.maxLevel);
        return { shouldFallback: true, cooldownMs: getQuotaCooldown(newLevel, baseMs), newBackoffLevel: newLevel };
      }
      return { shouldFallback: true, cooldownMs: rule.cooldownMs };
    }
  }

  // Request-scoped client errors that matched no rule above: a 400 caused by the
  // request itself (context overflow, malformed body, unsupported parameter) says
  // nothing about the credential, so cooling the account down only removes a
  // healthy connection from rotation. With a single connection it is worse: every
  // later request in the window fails with a copy of this very error
  // ("all 1 accounts locked for <model> | lastError=[400]: ..."), which hides the
  // real cause from the caller and makes unrelated sessions look like they hit the
  // same limit. Hand the upstream error back for this request instead.
  // Account-scoped statuses keep their rules above (401/402/403/404/429), and the
  // text rules still win for rate-limit / quota / capacity wording.
  if (status >= 400 && status < 500 && status !== 401 && status !== 402 && status !== 403 && status !== 429) {
    return { shouldFallback: false, cooldownMs: 0, requestScoped: true };
  }

  // Default: transient cooldown for any unmatched error
  return { shouldFallback: true, cooldownMs: TRANSIENT_COOLDOWN_MS };
}

/**
 * Classify whether an upstream refusal is scoped to the model or to the
 * whole account/key (9RouterX #269, MIT — reimplemented). A model refusal
 * must not lock sibling models on a shared key; an account-wide refusal
 * (invalid key, account quota) must lock every model, otherwise each
 * sibling model keeps retrying a dead credential. Default stays "model"
 * (the previous behaviour) unless an explicit account signal is present,
 * so a model gate arriving as 401/403 never poisons the whole key.
 * @returns {"model"|"account"}
 */
const ACCOUNT_SUBJECT = "(?:account|(?:api[ _-]?)?key|organization|project|workspace)";
const ACCOUNT_LIMIT_RE = new RegExp(
  `\\ball models\\b|\\b${ACCOUNT_SUBJECT}[ _-](?:wide|level|rate[ _-]?limit|quota|limit|credits|budget)\\b` +
  `|\\b(?:limit|quota) (?:exceeded |reached )?for (?:this |the |your )?${ACCOUNT_SUBJECT}\\b`
);
const MODEL_LIMIT_RE = /\b(?:per[ -]model|model[ _-](?:specific|quota|rate[ _-]?limit|limit|capacity)|for (?:this |the |requested )model)\b/;
const ACCOUNT_CODES = new Set(["invalid_api_key", "account_quota_exceeded", "key_rate_limit_exceeded", "insufficient_quota", "token_expired", "billing_hard_limit_reached"]);
const MODEL_CODES = new Set([
  "model_rate_limit_exceeded", "model_quota_exceeded", "model_capacity_exhausted",
  "model_not_in_plan", "model_not_supported", "model_not_found", "model_access_denied",
]);

function namesRequestedModel(lower, model) {
  if (!model) return false;
  const full = String(model).toLowerCase();
  const short = full.slice(full.lastIndexOf("/") + 1);
  for (const raw of lower.split(/[\s"'`,;=()[\]{}]+/)) {
    const word = raw.replace(/[.:]+$/, "");
    if (word === full || (short && word === short)) return true;
  }
  return false;
}

export function classifyErrorScope(status, errorText, model = null) {
  const text = typeof errorText === "string" ? errorText : errorText ? JSON.stringify(errorText) : "";
  // Structured signals first: a generic message can accompany a precise code.
  try {
    const parsed = JSON.parse(text);
    const err = parsed?.error && typeof parsed.error === "object" ? parsed.error : parsed;
    const scope = String(err?.scope || "").toLowerCase();
    if (scope === "key" || scope === "api_key" || scope === "account") return "account";
    if (scope === "model") return "model";
    for (const code of [err?.code, err?.type]) {
      if (typeof code !== "string") continue;
      const c = code.toLowerCase();
      if (ACCOUNT_CODES.has(c)) return "account";
      if (MODEL_CODES.has(c)) return "model";
    }
    if (status === 429 && model && typeof err?.model === "string" &&
        err.model.toLowerCase() === String(model).toLowerCase()) return "model";
  } catch { /* not JSON — fall through to text signals */ }

  const lower = text.toLowerCase();
  if (MODEL_LIMIT_RE.test(lower) ||
      lower.includes("model_not_in_plan") || lower.includes("model is not supported") ||
      lower.includes("invalid model") || lower.includes("model not found") ||
      lower.includes("unknown model")) return "model";
  if (ACCOUNT_LIMIT_RE.test(lower) ||
      lower.includes("invalid api key") || lower.includes("invalid_api_key") ||
      lower.includes("incorrect api key") || lower.includes("api key not valid") ||
      lower.includes("insufficient_quota") || lower.includes("insufficient balance") ||
      lower.includes("billing hard limit") || lower.includes("token_expired") ||
      lower.includes("token expired")) return "account";
  // A 429/503 naming the exact requested model is a model limit even when
  // the wording is generic; whole-ID match so model-a != model-abc.
  if ((status === 429 || status === 503) && namesRequestedModel(lower, model)) return "model";
  return "model";
}

/**
 * Check if account is currently unavailable (cooldown not expired)
 */
export function isAccountUnavailable(unavailableUntil) {
  if (!unavailableUntil) return false;
  return new Date(unavailableUntil).getTime() > Date.now();
}

/**
 * Calculate unavailable until timestamp
 */
export function getUnavailableUntil(cooldownMs) {
  return new Date(Date.now() + cooldownMs).toISOString();
}

/**
 * Get the earliest rateLimitedUntil from a list of accounts
 * @param {Array} accounts - Array of account objects with rateLimitedUntil
 * @returns {string|null} Earliest rateLimitedUntil ISO string, or null
 */
export function getEarliestRateLimitedUntil(accounts) {
  let earliest = null;
  const now = Date.now();
  for (const acc of accounts) {
    if (!acc.rateLimitedUntil) continue;
    const until = new Date(acc.rateLimitedUntil).getTime();
    if (until <= now) continue;
    if (!earliest || until < earliest) earliest = until;
  }
  if (!earliest) return null;
  return new Date(earliest).toISOString();
}

/**
 * Format rateLimitedUntil to human-readable "reset after Xm Ys"
 * @param {string} rateLimitedUntil - ISO timestamp
 * @returns {string} e.g. "reset after 2m 30s"
 */
export function formatRetryAfter(rateLimitedUntil) {
  if (!rateLimitedUntil) return "";
  const diffMs = new Date(rateLimitedUntil).getTime() - Date.now();
  if (diffMs <= 0) return "reset after 0s";
  const totalSec = Math.ceil(diffMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const parts = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (s > 0 || parts.length === 0) parts.push(`${s}s`);
  return `reset after ${parts.join(" ")}`;
}

/** Prefix for model lock flat fields on connection record */
export const MODEL_LOCK_PREFIX = "modelLock_";

/** Special key used when no model is known (account-level lock) */
export const MODEL_LOCK_ALL = `${MODEL_LOCK_PREFIX}__all`;

/** Build the flat field key for a model lock */
export function getModelLockKey(model) {
  return model ? `${MODEL_LOCK_PREFIX}${model}` : MODEL_LOCK_ALL;
}

/**
 * Check if a model lock on a connection is still active.
 * Reads flat field `modelLock_${model}` (or `modelLock___all` when model=null).
 */
export function isModelLockActive(connection, model) {
  const key = getModelLockKey(model);
  const expiry = connection[key] || connection[MODEL_LOCK_ALL];
  if (!expiry) return false;
  return new Date(expiry).getTime() > Date.now();
}

/**
 * Get earliest active model lock expiry across all modelLock_* fields.
 * Used for UI cooldown display.
 */
export function getEarliestModelLockUntil(connection) {
  if (!connection) return null;
  let earliest = null;
  const now = Date.now();
  for (const [key, val] of Object.entries(connection)) {
    if (!key.startsWith(MODEL_LOCK_PREFIX) || !val) continue;
    const t = new Date(val).getTime();
    if (t <= now) continue;
    if (!earliest || t < earliest) earliest = t;
  }
  return earliest ? new Date(earliest).toISOString() : null;
}

/**
 * Build update object to set a model lock on a connection.
 */
export function buildModelLockUpdate(model, cooldownMs) {
  const key = getModelLockKey(model);
  return { [key]: new Date(Date.now() + cooldownMs).toISOString() };
}

/**
 * Build update object to clear all model locks on a connection.
 */
export function buildClearModelLocksUpdate(connection) {
  const cleared = {};
  for (const key of Object.keys(connection)) {
    if (key.startsWith(MODEL_LOCK_PREFIX)) cleared[key] = null;
  }
  return cleared;
}

/**
 * Filter available accounts (not in cooldown)
 */
export function filterAvailableAccounts(accounts, excludeId = null) {
  const now = Date.now();
  return accounts.filter(acc => {
    if (excludeId && acc.id === excludeId) return false;
    if (acc.rateLimitedUntil) {
      const until = new Date(acc.rateLimitedUntil).getTime();
      if (until > now) return false;
    }
    return true;
  });
}

/**
 * Reset account state when request succeeds
 * Clears cooldown and resets backoff level to 0
 * @param {object} account - Account object
 * @returns {object} Updated account with reset state
 */
export function resetAccountState(account) {
  if (!account) return account;
  return {
    ...account,
    rateLimitedUntil: null,
    backoffLevel: 0,
    lastError: null,
    status: "active"
  };
}

/**
 * Apply error state to account
 * @param {object} account - Account object
 * @param {number} status - HTTP status code
 * @param {string} errorText - Error message
 * @returns {object} Updated account with error state
 */
export function applyErrorState(account, status, errorText) {
  if (!account) return account;

  const backoffLevel = account.backoffLevel || 0;
  const { cooldownMs, newBackoffLevel } = checkFallbackError(status, errorText, backoffLevel);

  return {
    ...account,
    rateLimitedUntil: cooldownMs > 0 ? getUnavailableUntil(cooldownMs) : null,
    backoffLevel: newBackoffLevel ?? backoffLevel,
    lastError: { status, message: errorText, timestamp: new Date().toISOString() },
    status: "error"
  };
}
