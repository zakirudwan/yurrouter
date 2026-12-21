// Re-export from open-sse with local logger
import * as log from "../utils/logger.js";
import {
  getProviderConnectionById,
  updateProviderConnection,
  updateProviderConnectionIfRefreshTokenMatches,
} from "../../lib/localDb.js";
import { refreshConnectionCredentials as _refreshConnectionCredentials } from "open-sse/services/refreshConnectionCredentials.js";
import {
  getProjectIdForConnection,
  invalidateProjectId,
  removeConnection,
} from "open-sse/services/projectId.js";
import {
  TOKEN_EXPIRY_BUFFER_MS as BUFFER_MS,
  refreshAccessToken as _refreshAccessToken,
  refreshClaudeOAuthToken as _refreshClaudeOAuthToken,
  refreshGoogleToken as _refreshGoogleToken,
  refreshCodexToken as _refreshCodexToken,
  refreshIflowToken as _refreshIflowToken,
  refreshGitHubToken as _refreshGitHubToken,
  refreshCopilotToken as _refreshCopilotToken,
  getAccessToken as _getAccessToken,
  refreshTokenByProvider as _refreshTokenByProvider,
  formatProviderCredentials as _formatProviderCredentials,
  getAllAccessTokens as _getAllAccessTokens,
  refreshKiroToken as _refreshKiroToken,
  refreshNousToken as _refreshNousToken
} from "open-sse/services/tokenRefresh.js";
import {
  refreshProviderCredentials as _refreshProviderCredentials,
  shouldRefreshCredentials as _shouldRefreshCredentials,
} from "open-sse/services/oauthCredentialManager.js";

export const TOKEN_EXPIRY_BUFFER_MS = BUFFER_MS;

// ─── Re-exports wrapped with local logger ─────────────────────────────────────

export const refreshAccessToken = (provider, refreshToken, credentials) =>
  _refreshAccessToken(provider, refreshToken, credentials, log);

export const refreshClaudeOAuthToken = (refreshToken) =>
  _refreshClaudeOAuthToken(refreshToken, log);

export const refreshGoogleToken = (refreshToken, clientId, clientSecret) =>
  _refreshGoogleToken(refreshToken, clientId, clientSecret, log);

export const refreshCodexToken = (refreshToken) =>
  _refreshCodexToken(refreshToken, log);

export const refreshIflowToken = (refreshToken) =>
  _refreshIflowToken(refreshToken, log);

export const refreshGitHubToken = (refreshToken) =>
  _refreshGitHubToken(refreshToken, log);

export const refreshCopilotToken = (githubAccessToken) =>
  _refreshCopilotToken(githubAccessToken, log);

export const refreshKiroToken = (refreshToken, providerSpecificData) =>
  _refreshKiroToken(refreshToken, providerSpecificData, log);

export const refreshNousToken = (refreshToken) =>
  _refreshNousToken(refreshToken, log);

export const getAccessToken = (provider, credentials) =>
  _getAccessToken(provider, credentials, log);

export const refreshTokenByProvider = (provider, credentials) =>
  _refreshTokenByProvider(provider, credentials, log);

export const formatProviderCredentials = (provider, credentials) =>
  _formatProviderCredentials(provider, credentials, log);

export const getAllAccessTokens = (userInfo) =>
  _getAllAccessTokens(userInfo, log);

export const shouldRefreshCredentials = (provider, credentials) =>
  _shouldRefreshCredentials(provider, credentials);

// ─── Lifecycle hook ───────────────────────────────────────────────────────────

/**
 * Call this when a connection is fully closed / removed.
 * Aborts any in-flight projectId fetch and evicts its cache entry,
 * preventing the module-level Maps from accumulating stale entries.
 *
 * @param {string} connectionId
 */
export function releaseConnection(connectionId) {
  if (!connectionId) return;
  removeConnection(connectionId);
  log.debug("TOKEN_REFRESH", "Released connection resources", { connectionId });
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Compute an ISO expiry timestamp from a relative expiresIn (seconds).
 * @param {number} expiresIn
 * @returns {string}
 */
function toExpiresAt(expiresIn) {
  return new Date(Date.now() + expiresIn * 1000).toISOString();
}

function normalizeExpiresAt(expiresAt) {
  if (!expiresAt) return null;
  const date = new Date(expiresAt);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString();
}

/**
 * Providers that carry a real Google project ID.
 * @param {string} provider
 * @returns {boolean}
 */
function needsProjectId(provider) {
  return provider === "antigravity" || provider === "gemini-cli";
}

/**
 * Non-blocking: fetch the project ID for a connection after a token refresh and
 * persist it to localDb.  Invalidates the stale cached value first so the fetch
 * always retrieves a fresh one.
 *
 * @param {string} provider
 * @param {string} connectionId
 * @param {string} accessToken
 */
function _refreshProjectId(provider, connectionId, accessToken) {
  if (!needsProjectId(provider) || !connectionId || !accessToken) return;

  // Invalidate the stale cached entry so getProjectIdForConnection does a real fetch
  invalidateProjectId(connectionId);

  // Lazy resolution: Do not eagerly trigger onboardUser during background token refresh.
  // Eagerly fetching projectId across multiple accounts simultaneously triggers Google Cloud anti-abuse / rate limits.
  // Runtime handlers (e.g. chat handler) will lazily call getProjectIdForConnection() on demand.
  if (process.env.EAGER_PROJECT_ID_REFRESH === "true") {
    getProjectIdForConnection(connectionId, accessToken, provider)
      .then((projectId) => {
        if (!projectId) return;
        updateProviderCredentials(connectionId, { projectId }).catch((err) => {
          log.debug("TOKEN_REFRESH", "Failed to persist refreshed projectId", {
            connectionId,
            error: err?.message ?? err,
          });
        });
      })
      .catch((err) => {
        log.debug("TOKEN_REFRESH", "Failed to fetch projectId after token refresh", {
          connectionId,
          error: err?.message ?? err,
        });
      });
  }
}

// ─── Local-specific: persist credentials to localDb ──────────────────────────

/**
 * Persist updated credentials for a connection to localDb.
 * Only fields that are present in `newCredentials` are written.
 *
 * @param {string} connectionId
 * @param {object} newCredentials
 * @returns {Promise<boolean>}
 */
function buildCredentialUpdates(newCredentials) {
  const updates = {};

  if (newCredentials.accessToken)         updates.accessToken  = newCredentials.accessToken;
  if (newCredentials.refreshToken)        updates.refreshToken = newCredentials.refreshToken;
  if (newCredentials.apiKey)              updates.apiKey       = newCredentials.apiKey;
  if (newCredentials.idToken)             updates.idToken = newCredentials.idToken;
  if (newCredentials.lastRefreshAt)       updates.lastRefreshAt = newCredentials.lastRefreshAt;
  if (newCredentials.expiresAt)           updates.expiresAt = newCredentials.expiresAt;
  if (newCredentials.expiresIn) {
    updates.expiresAt = toExpiresAt(newCredentials.expiresIn);
    updates.expiresIn = newCredentials.expiresIn;
  } else if (newCredentials.expiresAt) {
    const expiresAt = normalizeExpiresAt(newCredentials.expiresAt);
    if (expiresAt) {
      updates.expiresAt = expiresAt;
      updates.expiresIn = Math.max(1, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
    }
  }
  if (newCredentials.providerSpecificData) {
    updates.providerSpecificData = {
      ...(newCredentials.existingProviderSpecificData || {}),
      ...newCredentials.providerSpecificData,
    };
  }
  if (newCredentials.copilotToken || newCredentials.copilotTokenExpiresAt) {
    updates.providerSpecificData = {
      ...(updates.providerSpecificData || newCredentials.existingProviderSpecificData || {}),
      ...(newCredentials.copilotToken ? { copilotToken: newCredentials.copilotToken } : {}),
      ...(newCredentials.copilotTokenExpiresAt ? { copilotTokenExpiresAt: newCredentials.copilotTokenExpiresAt } : {}),
    };
  }
  if (newCredentials.projectId)            updates.projectId = newCredentials.projectId;
  return updates;
}

export async function updateProviderCredentials(connectionId, newCredentials) {
  try {
    const updates = buildCredentialUpdates(newCredentials);
    const result = await updateProviderConnection(connectionId, updates);
    log.info("TOKEN_REFRESH", "Credentials updated in localDb", {
      connectionId,
      success: !!result
    });
    return !!result;
  } catch (error) {
    log.error("TOKEN_REFRESH", "Error updating credentials in localDb", {
      connectionId,
      error: error.message,
    });
    return false;
  }
}

// ─── Local-specific: proactive token refresh ─────────────────────────────────

/**
 * Pintu tunggal refresh kredensial koneksi (bound ke localDb):
 * single-flight per koneksi + adopsi RT terbaru dari DB + retry di
 * dalam flight + persist CAS. SEMUA jalur refresh koneksi (proaktif,
 * background, retry 401 chatCore) wajib lewat sini — lihat
 * open-sse/services/refreshConnectionCredentials.js dan grep-gate
 * scripts/check-oauth-refresh-gate.mjs.
 *
 * @param {string} provider
 * @param {object} credentials
 * @param {object} [options]
 * @param {(creds: object) => Promise<object|null>} [options.refreshFn]
 *   refresh sungguhan; default refreshProviderCredentials (oauthCredentialManager).
 *   chatCore menyuntik executor.refreshCredentials di sini.
 * @param {boolean} [options.force] abaikan cek jatuh tempo
 * @param {boolean|Function} [options.shouldRefresh]
 * @param {number} [options.maxRetries] attempt di dalam flight
 * @returns {Promise<{credentials: object, refreshed: boolean, adoptedFromDb: boolean, casApplied: boolean|null, error: string|null}>}
 */
export async function refreshConnectionCredentials(provider, credentials, options = {}) {
  return _refreshConnectionCredentials({
    provider,
    credentials,
    refreshFn: options.refreshFn
      || ((creds) => _refreshProviderCredentials(provider, creds, log)),
    loadConnection: (connectionId) => getProviderConnectionById(connectionId),
    persist: async ({ connectionId, expectedRefreshToken, updates }) => {
      // Tanpa connectionId tidak ada baris DB yang bisa di-CAS:
      // laporkan tidak teraplikasi apa adanya, jangan karang applied.
      if (!connectionId) return { applied: false, current: null };
      const result = await updateProviderConnectionIfRefreshTokenMatches(
        connectionId,
        expectedRefreshToken,
        buildCredentialUpdates(updates),
      );
      log.info("TOKEN_REFRESH", "Credentials persisted via CAS", {
        connectionId,
        applied: result.applied,
      });
      return result;
    },
    shouldRefresh: options.shouldRefresh,
    purpose: options.purpose,
    force: options.force === true,
    maxRetries: options.maxRetries ?? 1,
    retryDelayMs: options.retryDelayMs,
    log,
  });
}

/**
 * Check whether the provider token (and, for GitHub, the Copilot token) is
 * about to expire and refresh it proactively — lewat pintu tunggal
 * refreshConnectionCredentials (single-flight + adopsi DB + CAS), bukan
 * lock sendiri lagi.
 *
 * @param {string} provider
 * @param {object} credentials
 * @param {{ force?: boolean }} [options]  force=true skips the on-request lead check
 *   (used by background scheduler which applies a larger lead). Request path omits this.
 * @returns {Promise<object>} updated credentials object
 */
export async function checkAndRefreshToken(provider, credentials, options = {}) {
  const force = options?.force === true;
  const out = await refreshConnectionCredentials(provider, credentials, {
    force,
    shouldRefresh: (creds) => _shouldRefreshCredentials(provider, creds),
  });
  let creds = out.credentials;
  if (out.refreshed) {
    _refreshProjectId(provider, creds.connectionId || creds.id, creds.accessToken);
  }

  // GitHub Copilot token expiry — juga lewat pintu yang sama (flight
  // baru setelah flight access-token selesai, persist CAS yang sama).
  if (provider === "github") {
    const copilotToken = creds.providerSpecificData?.copilotToken;
    const copilotExpiresAt = creds.providerSpecificData?.copilotTokenExpiresAt
      ? creds.providerSpecificData.copilotTokenExpiresAt * 1000
      : 0;
    const remaining = copilotExpiresAt - Date.now();
    // Fail-closed: expiry sampah -> NaN, bukan bukti token hidup.
    if (!copilotToken || !Number.isFinite(remaining)
      || remaining < TOKEN_EXPIRY_BUFFER_MS) {
      const copilotOut = await refreshConnectionCredentials(provider, creds, {
        force: true,
        // Tujuan beda dari flight access-token: waiter copilot yang
        // gabung flight access tidak boleh pulang tanpa refresh-nya.
        purpose: "copilot",
        refreshFn: async (current) => {
          const result = await refreshCopilotToken(current.accessToken);
          if (!result) return null;
          return {
            copilotToken: result.token,
            copilotTokenExpiresAt: result.expiresAt,
            providerSpecificData: {
              copilotToken: result.token,
              copilotTokenExpiresAt: result.expiresAt,
            },
          };
        },
      });
      if (copilotOut.refreshed) creds = copilotOut.credentials;
    }
  }

  return creds;
}

// ─── Local-specific: combined GitHub + Copilot refresh ───────────────────────

/**
 * Refresh the GitHub OAuth token and immediately exchange it for a fresh
 * Copilot token.
 *
 * @param {object} credentials  – must contain `refreshToken`
 * @returns {Promise<object|null>} merged credentials or the raw GitHub credentials on Copilot failure
 */
export async function refreshGitHubAndCopilotTokens(credentials) {
  const newGitHubCreds = await refreshGitHubToken(credentials.refreshToken);
  if (!newGitHubCreds?.accessToken) return newGitHubCreds;

  const copilotToken = await refreshCopilotToken(newGitHubCreds.accessToken);
  if (!copilotToken) return newGitHubCreds;

  return {
    ...newGitHubCreds,
    providerSpecificData: {
      copilotToken:          copilotToken.token,
      copilotTokenExpiresAt: copilotToken.expiresAt,
    },
  };
}
