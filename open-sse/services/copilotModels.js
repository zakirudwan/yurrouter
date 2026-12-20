/**
 * GitHub Copilot model catalog fetcher.
 *
 * Calls Copilot's `GET /models` endpoint to get the live catalog for an
 * authenticated account, so `/v1/models` reflects what the account can
 * actually use (e.g. newly shipped `claude-opus-4.8`, `gpt-5.5`) instead of
 * the hand-maintained static registry, which inevitably lags behind.
 *
 * Returns chat-capable models the account's policy allows. Embeddings and
 * disabled models are filtered out.
 */

import { fetchOAuth, CAP_JSON_BYTES } from "../../src/shared/utils/ssrfGuard.js";
import { GITHUB_COPILOT } from "../config/appConstants.js";
import { refreshCopilotToken } from "./tokenRefresh.js";
import { refreshConnectionCredentials as coreRefreshConnectionCredentials } from "./refreshConnectionCredentials.js";

const MODELS_URL = "https://api.githubcopilot.com/models";
const FETCH_TIMEOUT_MS = 10_000;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes per credential

/** @type {Map<string, { expiresAt: number, models: any[] }>} */
const catalogCache = new Map();

function cacheKey(credentials) {
  return credentials?.providerSpecificData?.copilotToken
    || credentials?.accessToken
    || "copilot-anonymous";
}

function buildHeaders(token) {
  return {
    "Authorization": `Bearer ${token}`,
    "Content-Type": "application/json",
    "Copilot-Integration-Id": "vscode-chat",
    "editor-version": `vscode/${GITHUB_COPILOT.VSCODE_VERSION}`,
    "editor-plugin-version": `copilot-chat/${GITHUB_COPILOT.COPILOT_CHAT_VERSION}`,
    "user-agent": GITHUB_COPILOT.USER_AGENT,
    "x-github-api-version": GITHUB_COPILOT.API_VERSION,
  };
}

async function fetchCatalogRaw(token, signal) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetchOAuth(MODELS_URL, {
      method: "GET",
      headers: buildHeaders(token),
      cache: "no-store",
      signal: signal || controller.signal,
    }, { maxBytes: CAP_JSON_BYTES, timeoutMs: FETCH_TIMEOUT_MS });
    if (!response.ok) {
      const err = new Error(`Copilot /models returned ${response.status}`);
      err.status = response.status;
      throw err;
    }
    const data = await response.json();
    return Array.isArray(data?.data) ? data.data : [];
  } finally {
    clearTimeout(timeoutId);
  }
}

// Keep only chat models the account is allowed to use. The static registry
// surfaced disabled/embedding entries inconsistently; here we trust upstream.
function expandCatalog(raw) {
  const seen = new Set();
  const models = [];
  for (const m of raw) {
    if (!m || typeof m !== "object") continue;
    if (m.capabilities?.type !== "chat") continue;
    if (m.policy && m.policy.state !== "enabled") continue;
    const id = m.id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, name: m.name || id });
  }
  return models;
}

/**
 * Resolve the live Copilot model catalog for a connection.
 *
 * @param {object} credentials Connection record (accessToken, refreshToken,
 *   providerSpecificData {copilotToken, copilotTokenExpiresAt}).
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh] Bypass the per-credential cache.
 * @param {object}  [options.log] Logger.
 * @param {function} [options.refreshConnectionCredentials] Bound gate DB
 *   (adopsi DB + persist CAS) suntikan caller src. CAS expected adalah
 *   refresh token GitHub di DB (core pintu), bukan copilotToken baru.
 *   Tanpa suntikan, core pintu mengunci flight + persist lewat
 *   onCredentialsRefreshed (tanpa CAS standalone).
 * @param {function} [options.onCredentialsRefreshed] Persist fallback
 *   standalone saja; tidak dipanggil bila gate bound disuntik.
 * @returns {Promise<{ models: object[] } | null>}
 */
export async function resolveCopilotModels(credentials, options = {}) {
  const token = credentials?.providerSpecificData?.copilotToken || credentials?.accessToken;
  if (!token) {
    options.log?.debug?.("COPILOT_MODELS", "No copilotToken/accessToken; skipping live fetch");
    return null;
  }

  const key = cacheKey(credentials);
  const now = Date.now();
  if (!options.forceRefresh) {
    const cached = catalogCache.get(key);
    if (cached && cached.expiresAt > now) {
      return { models: cached.models };
    }
  }

  let raw;
  try {
    raw = await fetchCatalogRaw(token, options.signal);
  } catch (err) {
    // A 401/403 means the Copilot token is stale — refresh from the GitHub
    // access token lewat pintu tunggal (purpose "copilot": waiter beda
    // tujuan dari flight access-token tidak berbagi hasil) dan retry.
    const canRefresh = err && (err.status === 401 || err.status === 403)
      && (credentials.accessToken || credentials.connectionId || credentials.id);
    if (!canRefresh) {
      options.log?.warn?.("COPILOT_MODELS", `Live model fetch failed: ${err?.message || err}`);
      return null;
    }
    options.log?.info?.("COPILOT_MODELS", `Got ${err.status}; refreshing Copilot token via single gate`);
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
        out = await refreshGate("github", gateCreds, {
          force: true,
          purpose: "copilot",
          log: options.log,
          refreshFn: (current) => refreshCopilotToken(current.accessToken).then((r) => (r ? { copilotToken: r.token, copilotTokenExpiresAt: r.expiresAt, providerSpecificData: { copilotToken: r.token, copilotTokenExpiresAt: r.expiresAt } } : null)),
        });
      } catch (e) {
        options.log?.warn?.("COPILOT_MODELS", `Token refresh via gate failed: ${e?.message || e}`);
        return null;
      }
      const nextToken = out?.credentials?.providerSpecificData?.copilotToken;
      if (!out?.refreshed || !nextToken) {
        options.log?.warn?.("COPILOT_MODELS", "Token refresh did not return a token");
        return null;
      }
      // Mutasi in-place psd supaya caller konsisten dengan token pintu
      // (hasil refresh atau adopsi pemenang CAS).
      if (!credentials.providerSpecificData) credentials.providerSpecificData = {};
      credentials.providerSpecificData.copilotToken = nextToken;
      const nextExpiry = out.credentials.providerSpecificData.copilotTokenExpiresAt;
      if (nextExpiry) credentials.providerSpecificData.copilotTokenExpiresAt = nextExpiry;
      if (out.credentials.accessToken) credentials.accessToken = out.credentials.accessToken;
      try {
        raw = await fetchCatalogRaw(nextToken, options.signal);
        break;
      } catch (err2) {
        // CAS kalah (casApplied false) tapi token pemenang pun ditolak
        // 401/403: SATU flight kedua force purpose sama dari kredensial
        // pemenang, lalu retry katalog terakhir. Batas 2 flight + 3
        // fetch katalog. casApplied true + ditolak -> null.
        if ((err2?.status === 401 || err2?.status === 403) && out.casApplied === false && flight === 0) {
          gateCreds = out.credentials;
          continue;
        }
        options.log?.warn?.("COPILOT_MODELS", `Retry after refresh failed: ${err2?.message || err2}`);
        return null;
      }
    }
    if (!raw) return null;
  }

  const models = expandCatalog(raw);
  if (!models.length) return null;

  catalogCache.set(key, { expiresAt: now + CACHE_TTL_MS, models });
  return { models };
}

export function clearCopilotModelCache() {
  catalogCache.clear();
}
