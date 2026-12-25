/**
 * Kiro model catalog fetcher.
 *
 * Calls AWS CodeWhisperer's `ListAvailableModels` endpoint to get the live
 * catalog for an authenticated Kiro account, then expands each upstream model
 * into yurrouter-shaped variants:
 *
 *   {upstream}                          - base model
 *   {upstream}-thinking                 - same model, thinking on at request time
 *   {upstream}-agentic                  - same model, chunked-write prompt prepended
 *   {upstream}-thinking-agentic         - both
 *
 * The `-thinking` and `-agentic` suffixes do not exist on the Kiro upstream
 * API. They are yurrouter fictions and the `openai-to-kiro` translator strips
 * them before the request leaves this process.
 *
 * The runtime UA is built to match what Kiro IDE itself sends, because the
 * upstream rejects requests with malformed `User-Agent` headers (returns 400
 * "format of value 'os/win/10 lang/js ...' is invalid").
 */

import { v4 as uuidv4 } from "uuid";
import { createHash } from "crypto";
import { refreshProviderCredentials } from "./oauthCredentialManager.js";
import { refreshConnectionCredentials as coreRefreshConnectionCredentials } from "./refreshConnectionCredentials.js";
import { buildKiroIdentityHeaders } from "../shared/kiroIdentity.js";
import { resolveDefaultProfileArn } from "../config/kiroConstants.js";
import { fetchOAuth, CAP_JSON_BYTES } from "../../src/shared/utils/ssrfGuard.js";

const DEFAULT_REGION = "us-east-1";
const FETCH_TIMEOUT_MS = 30_000;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes per credential
// The Kiro IDE stops after 10 pages (agent extension 1.1.939) — adapted from
// OmniRoute `0142b3e6` open-sse/services/kiroModels.ts.
const KIRO_CATALOG_MAX_PAGES = 10;
const AWS_REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;
// Account-bound auth methods never fall back to the shared default profileArn:
// it belongs to another account and earns 403 "bearer token invalid" — same
// rule as the Kiro request translators.
const ACCOUNT_BOUND_AUTH_METHODS = new Set(["api_key", "idc", "external_idp"]);

/** @type {Map<string, { expiresAt: number, models: any[], rawModels: any[] }>} */
const catalogCache = new Map();

function toNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function toNonNegativeInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function parsePromptCaching(value) {
  const promptCaching = asRecord(value);
  if (typeof promptCaching.supportsPromptCaching !== "boolean") return undefined;
  return {
    supportsPromptCaching: promptCaching.supportsPromptCaching,
    minimumTokensPerCacheCheckpoint: toNonNegativeInteger(
      promptCaching.minimumTokensPerCacheCheckpoint
    ),
    maximumCacheCheckpointsPerRequest: toNonNegativeInteger(
      promptCaching.maximumCacheCheckpointsPerRequest
    )
  };
}

/**
 * Strip the `-agentic` and/or `-thinking` suffixes from a synthetic id, if
 * any. Used only for display naming when a Kiro upstream id happens to look
 * synthetic (defensive).
 */
function stripSyntheticSuffixes(id) {
  let out = id;
  if (out.endsWith("-agentic")) out = out.slice(0, -"-agentic".length);
  if (out.endsWith("-thinking")) out = out.slice(0, -"-thinking".length);
  return out;
}

/**
 * Validate an AWS region before it is interpolated into the upstream host
 * (which receives the Bearer token). Mirrors the SSRF guard from 9RouterX #255.
 */
function validRegion(value) {
  const candidate = toNonEmptyString(value);
  if (!candidate) return null;
  const region = candidate.toLowerCase();
  return AWS_REGION_RE.test(region) ? region : null;
}

/**
 * Extract region from a profileArn like
 *   arn:aws:codewhisperer:us-east-1:123456789012:profile/ABC
 */
function regionFromProfileArn(profileArn) {
  if (!profileArn || typeof profileArn !== "string") return null;
  const parts = profileArn.split(":");
  if (parts.length >= 4) return validRegion(parts[3]);
  return null;
}

/**
 * Resolve the runtime region for the catalog call: the profileArn region wins
 * (that is where the Q Developer profile lives), then a validated stored
 * region, else us-east-1 (the legacy CodeWhisperer home region).
 */
function resolveCatalogRegion(credentials, profileArn) {
  return regionFromProfileArn(profileArn)
    || validRegion(credentials?.providerSpecificData?.region)
    || DEFAULT_REGION;
}

/**
 * Resolve the profileArn sent on the catalog call, following the Kiro request
 * translators: stored ARN, else the shared default for OAuth/social logins;
 * account-bound auth (api_key/idc/external_idp) never borrows the default.
 */
function resolveCatalogProfileArn(credentials) {
  const psd = credentials?.providerSpecificData || {};
  const stored = toNonEmptyString(psd.profileArn);
  if (stored) return stored;
  if (ACCOUNT_BOUND_AUTH_METHODS.has(psd.authMethod)) return "";
  return resolveDefaultProfileArn(psd.authMethod);
}

/**
 * Ordered ListAvailableModels endpoints: the region-matched Amazon Q host
 * first, then the us-east-1 home region as fallback (Kiro filters the
 * catalog by egress/profile region, so a successful short list is real).
 */
function buildCatalogEndpoints(region) {
  const endpoints = [`https://q.${region}.amazonaws.com/ListAvailableModels`];
  if (region !== DEFAULT_REGION) {
    endpoints.push(`https://q.${DEFAULT_REGION}.amazonaws.com/ListAvailableModels`);
  }
  return endpoints;
}

/**
 * Build the per-account fingerprint headers Kiro upstream validates.
 * Keyed off whatever stable identifier we have for this credential, so the
 * same account always presents the same machineId. Auth-method headers match
 * the Kiro executor/usage fetcher (API keys and external IdP tokens).
 */
function buildKiroFingerprintHeaders(credentials) {
  const authMethod = credentials?.providerSpecificData?.authMethod;
  const headers = {
    ...buildKiroIdentityHeaders(credentials, "runtime"),
    "x-amzn-kiro-agent-mode": "vibe",
    "x-amzn-codewhisperer-optout": "true",
    "amz-sdk-request": "attempt=1; max=1",
    "Accept": "application/json"
  };
  if (authMethod === "api_key") headers.TokenType = "API_KEY";
  else if (authMethod === "external_idp") headers.TokenType = "EXTERNAL_IDP";
  return headers;
}

/**
 * Build the synthetic yurrouter variant set for a single upstream Kiro model.
 *
 * Returns objects shaped for `PROVIDER_MODELS` (`{ id, name }`) so they can
 * be slotted directly into the existing model registry.
 *
 * The `auto` model is special: Kiro picks the underlying model server-side,
 * so the chunked-write `-agentic` prompt is not meaningful (the prompt
 * targets coding-agent file writes). Match CLIProxyAPIPlus and skip
 * `-agentic` / `-thinking-agentic` for `auto`.
 */
function buildVariants(upstream, displayName) {
  const safeUpstream = stripSyntheticSuffixes(upstream);
  const display = displayName || `Kiro ${safeUpstream}`;
  const isAuto = safeUpstream === "auto";

  const variants = [
    {
      id: safeUpstream,
      name: display,
      capabilities: { thinking: false, agentic: false }
    },
    {
      id: `${safeUpstream}-thinking`,
      name: `${display} (Thinking)`,
      capabilities: { thinking: true, agentic: false }
    }
  ];

  if (!isAuto) {
    variants.push({
      id: `${safeUpstream}-agentic`,
      name: `${display} (Agentic)`,
      capabilities: { thinking: false, agentic: true }
    });
    variants.push({
      id: `${safeUpstream}-thinking-agentic`,
      name: `${display} (Thinking + Agentic)`,
      capabilities: { thinking: true, agentic: true }
    });
  }

  return variants;
}

/**
 * Format the human-friendly display name for a Kiro model, including the
 * rate multiplier when it is something other than 1.0x.
 */
function formatDisplayName(modelName, modelId, rateMultiplier) {
  const base = (modelName || modelId || "Kiro").trim();
  const rate = Number(rateMultiplier);
  if (!Number.isFinite(rate) || Math.abs(rate - 1.0) < 1e-9 || rate <= 0) {
    return `Kiro ${base}`;
  }
  // Locale-independent decimal formatting.
  const rateStr = rate.toFixed(1).replace(",", ".");
  return `Kiro ${base} (${rateStr}x credit)`;
}

/**
 * Fetch one `ListAvailableModels` page. Throws an Error carrying `.status`
 * and `.body` on a non-OK response. Each page gets a fresh invocation id and
 * its own timeout; the caller's signal is forwarded.
 */
async function fetchKiroCatalogPage(url, credentials, signal) {
  const headers = {
    ...buildKiroFingerprintHeaders(credentials),
    "amz-sdk-invocation-id": uuidv4(),
    "Authorization": `Bearer ${credentials?.accessToken || ""}`
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("timeout"), FETCH_TIMEOUT_MS);
  const onOuterAbort = () => controller.abort(signal.reason);
  if (signal && typeof signal.addEventListener === "function") {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener("abort", onOuterAbort, { once: true });
  }

  try {
    const response = await fetchOAuth(url, {
      method: "GET",
      headers,
      signal: controller.signal
    }, { maxBytes: CAP_JSON_BYTES, timeoutMs: FETCH_TIMEOUT_MS });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      const err = new Error(`Kiro ListAvailableModels ${response.status}: ${text || response.statusText}`);
      err.status = response.status;
      err.body = text;
      throw err;
    }

    return await response.json();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onOuterAbort);
  }
}

/**
 * Fetch every page of one `ListAvailableModels` attempt. Returns the raw items
 * (may be empty); throws on any page error so a partial catalog is never
 * returned. Stops after KIRO_CATALOG_MAX_PAGES like the Kiro IDE.
 */
async function fetchKiroCatalogAttempt(baseUrl, profileArn, credentials, signal) {
  const items = [];
  let nextToken = null;

  for (let page = 0; page < KIRO_CATALOG_MAX_PAGES; page++) {
    const params = new URLSearchParams();
    params.set("origin", "AI_EDITOR");
    if (profileArn) params.set("profileArn", profileArn);
    if (nextToken) params.set("nextToken", nextToken);

    const data = await fetchKiroCatalogPage(`${baseUrl}?${params.toString()}`, credentials, signal);
    const pageItems = Array.isArray(data?.models)
      ? data.models
      : Array.isArray(data?.availableModels)
        ? data.availableModels
        : [];
    items.push(...pageItems);

    nextToken = toNonEmptyString(data?.nextToken);
    if (!nextToken) break;
  }

  return items;
}

/**
 * Fetch the raw model catalog from Kiro across the allowed attempts:
 * region endpoint with the resolved profileArn (when present), then each
 * endpoint (region, us-east-1) origin-only. A 401 stops immediately so the
 * existing refresh gate can run once; other errors/empty pages fall through
 * to the next attempt. Returns the first non-empty raw list.
 */
async function fetchKiroCatalogRaw(credentials, signal) {
  const profileArn = resolveCatalogProfileArn(credentials);
  const region = resolveCatalogRegion(credentials, profileArn);
  const endpoints = buildCatalogEndpoints(region);

  const attempts = [];
  if (profileArn) attempts.push({ base: endpoints[0], profileArn });
  for (const base of endpoints) attempts.push({ base, profileArn: null });

  let firstError = null;
  for (const attempt of attempts) {
    try {
      const items = await fetchKiroCatalogAttempt(attempt.base, attempt.profileArn, credentials, signal);
      if (items.length > 0) return items;
    } catch (err) {
      if (err?.status === 401 || signal?.aborted) throw err;
      if (!firstError) firstError = err;
    }
  }

  if (firstError) throw firstError;
  return [];
}

/**
 * Build a cache key scoped to the connection, auth method and egress so two
 * Kiro accounts (or plans) sharing a profile ARN never share a catalog.
 */
function cacheKey(credentials, egressKey = null) {
  const psd = credentials?.providerSpecificData || {};
  const seed =
    toNonEmptyString(credentials?.connectionId)
    || toNonEmptyString(psd.profileArn)
    || toNonEmptyString(psd.clientId)
    || toNonEmptyString(credentials?.refreshToken)
    || toNonEmptyString(credentials?.accessToken)
    || "anonymous";
  const authMethod = toNonEmptyString(psd.authMethod) || "unknown";
  const egress = toNonEmptyString(egressKey) || "";
  return createHash("sha256").update(`kiro:${authMethod}:${seed}:${egress}`).digest("hex");
}

/**
 * Resolve the live Kiro model catalog for a credential and expand each entry
 * into yurrouter variants (`-thinking`, `-agentic`, `-thinking-agentic`).
 *
 * On any error (network, 4xx, 5xx), returns `null` so callers can fall back
 * to the static catalog without taking down the dashboard or `/v1/models`.
 *
 * @param {object} credentials Connection record (accessToken, refreshToken,
 *   providerSpecificData {profileArn, authMethod, clientId, clientSecret, region})
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh] Bypass the per-credential cache.
 * @param {object}  [options.log] Logger.
 * @param {function} [options.refreshConnectionCredentials] Bound gate DB
 *   (adopsi DB + persist CAS) suntikan caller src. Tanpa suntikan, core
 *   pintu tetap mengunci flight dan persist lewat onCredentialsRefreshed
 *   (tanpa CAS standalone — jujur, bukan CAS palsu).
 * @param {function} [options.onCredentialsRefreshed] Persist fallback
 *   standalone saja; tidak dipanggil bila gate bound disuntik.
 * @returns {Promise<{ models: object[], rawModels: object[] } | null>}
 */
export async function resolveKiroModels(credentials, options = {}) {
  if (!credentials || !credentials.accessToken) {
    options.log?.debug?.("KIRO_MODELS", "No accessToken; skipping live fetch");
    return null;
  }

  const key = cacheKey(credentials, options.egressKey);
  const now = Date.now();
  if (!options.forceRefresh) {
    const cached = catalogCache.get(key);
    if (cached && cached.expiresAt > now) {
      return { models: cached.models, rawModels: cached.rawModels };
    }
  }

  let raw;
  try {
    raw = await fetchKiroCatalogRaw(credentials, options.signal);
  } catch (err) {
    const canRefresh = err && err.status === 401
      && (credentials.refreshToken || credentials.connectionId || credentials.id);
    if (!canRefresh) {
      options.log?.warn?.("KIRO_MODELS", `ListAvailableModels failed: ${err?.message || err}`);
      return null;
    }
    options.log?.info?.("KIRO_MODELS", "Got 401 from Kiro; refreshing via single gate");
    // Pintu tunggal refresh: caller src menyuntik bound gate DB
    // (adopsi DB + persist CAS); tanpa suntikan core pintu tetap
    // mengunci flight dan persist lewat onCredentialsRefreshed.
    const refreshGate = options.refreshConnectionCredentials
      || ((prov, creds, opts) => coreRefreshConnectionCredentials({
        provider: prov,
        credentials: creds,
        ...opts,
        persist: options.onCredentialsRefreshed
          ? async ({ updates }) => {
              const { existingProviderSpecificData, ...rest } = updates;
              await options.onCredentialsRefreshed(rest);
              return { applied: true };
            }
          : null,
      }));
    let gateCreds = credentials;
    raw = null;
    for (let flight = 0; flight < 2; flight++) {
      let out;
      try {
        out = await refreshGate("kiro", gateCreds, {
          force: true,
          log: options.log,
          refreshFn: (creds) => refreshProviderCredentials("kiro", creds, options.log),
        });
      } catch (e) {
        options.log?.warn?.("KIRO_MODELS", `Token refresh via gate failed: ${e?.message || e}`);
        return null;
      }
      if (!out?.refreshed || !out.credentials?.accessToken) {
        options.log?.warn?.("KIRO_MODELS", "Token refresh did not return accessToken");
        return null;
      }
      // Retry pakai kredensial pintu (hasil refresh atau adopsi
      // pemenang CAS); mutasi in-place supaya caller konsisten.
      credentials.accessToken = out.credentials.accessToken;
      if (out.credentials.refreshToken) credentials.refreshToken = out.credentials.refreshToken;
      try {
        raw = await fetchKiroCatalogRaw(out.credentials, options.signal);
        break;
      } catch (err2) {
        // CAS kalah (casApplied false) tapi token pemenang pun ditolak
        // 401: SATU flight kedua force dari kredensial pemenang, lalu
        // retry katalog terakhir. Batas 2 flight + 3 fetch katalog.
        // casApplied true + ditolak = token kita sendiri ditolak,
        // refresh lagi tidak menolong -> null.
        if (err2?.status === 401 && out.casApplied === false && flight === 0) {
          gateCreds = out.credentials;
          continue;
        }
        options.log?.warn?.("KIRO_MODELS", `Retry after refresh failed: ${err2?.message || err2}`);
        return null;
      }
    }
    if (!raw) return null;
  }

  const expanded = [];
  const seenIds = new Set();
  for (const m of raw) {
    if (!m || typeof m !== "object") continue;
    const upstreamId = toNonEmptyString(m.modelId) || toNonEmptyString(m.id);
    if (!upstreamId) continue;
    const display = formatDisplayName(m.modelName || m.name, upstreamId, m.rateMultiplier);
    const tokenLimits = asRecord(m.tokenLimits);
    // Only the upstream number. Stamping a 200k default here would be
    // persisted as the discovered window and pin an override over the
    // registry / models.dev window (e.g. claude-sonnet-5 is 1M).
    const maxInputTokens = Number(tokenLimits.maxInputTokens);
    const contextLength = Number.isFinite(maxInputTokens) && maxInputTokens > 0 ? maxInputTokens : null;
    const maxOutputTokens = Number(tokenLimits.maxOutputTokens);
    const outputTokenLimit = Number.isFinite(maxOutputTokens) && maxOutputTokens > 0 ? maxOutputTokens : null;
    const rate = Number(m.rateMultiplier);
    const rateMultiplier = Number.isFinite(rate) ? rate : 1.0;
    const promptCaching = parsePromptCaching(m.promptCaching);
    const description = typeof m.description === "string" ? m.description : "";

    for (const v of buildVariants(upstreamId, display)) {
      if (seenIds.has(v.id)) continue;
      seenIds.add(v.id);
      expanded.push({
        ...v,
        // Carry over context window + raw upstream metadata so the caller
        // (e.g. the dashboard models endpoint) can render it.
        ...(contextLength ? { contextLength } : {}),
        ...(outputTokenLimit ? { outputTokenLimit } : {}),
        rateMultiplier,
        upstreamModelId: upstreamId,
        description,
        ...(promptCaching ? { promptCaching } : {})
      });
    }
  }

  if (expanded.length === 0) {
    options.log?.warn?.("KIRO_MODELS", "ListAvailableModels returned no usable models");
    return null;
  }

  catalogCache.set(key, {
    expiresAt: now + CACHE_TTL_MS,
    models: expanded,
    rawModels: raw
  });

  return { models: expanded, rawModels: raw };
}

/**
 * Drop any cached catalog for this credential. Call this after rotating /
 * importing tokens so the next fetch is fresh.
 */
export function invalidateKiroModelCache(credentials, options = {}) {
  if (!credentials) return;
  catalogCache.delete(cacheKey(credentials, options.egressKey));
}

/**
 * Drop the entire in-memory cache. Mostly for tests / manual debug.
 */
export function clearKiroModelCache() {
  catalogCache.clear();
}
