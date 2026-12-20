import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { testProxyUrl } from "@/lib/network/proxyTest";
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider, AI_PROVIDERS } from "@/shared/constants/providers";
import { getDefaultModel } from "open-sse/config/providerModels.js";
import { ANTIGRAVITY_IDE_USER_AGENT } from "open-sse/providers/shared.js";
import { probeBedrockCredentials } from "open-sse/executors/bedrock.js";
import { resolveOllamaLocalHost, PROVIDERS } from "open-sse/config/providers.js";
import { CODEX_CLI_VERSION } from "open-sse/config/appConstants.js";
import { GROK_CLI_PAGER_USER_AGENT, GROK_CLI_VERSION } from "open-sse/config/grokCli.js";
import {
  NOUS_CHAT_COMPLETIONS_URL,
  NOUS_VALIDATION_MODEL,
  createNousApiKeyProbe,
  getNousApiKeyValidationError,
  isNousApiKeyAccepted,
} from "open-sse/services/nous.js";
import { shouldRefreshCredentials } from "open-sse/services/oauthCredentialManager.js";
import { refreshConnectionCredentials } from "@/sse/services/tokenRefresh.js";
import {
  ANTIGRAVITY_CONFIG,
  KILOCODE_CONFIG,
  KIMCHI_CONFIG,
} from "@/lib/oauth/constants/oauth";
import { buildClineHeaders } from "@/shared/utils/clineAuth";
import { hasWebIdentityProbe, fetchWebIdentity } from "open-sse/services/webIdentity.js";
import { fetchConfiguredTransport, assertPublicUrlResolved, assertPublicHostResolved, connectGuardModeForUrl } from "@/shared/utils/ssrfGuard.js";
import { capBodyStream, readBodyTextCapped } from "open-sse/utils/proxyShared.js";

// Cap body probe bersama (streaming + cancel reader): probe text/json
// tidak pernah menelan body tak terbatas dari upstream.
export const PROBE_MAX_BYTES = 8 * 1024 * 1024;
export async function readProbeText(res, maxBytes = PROBE_MAX_BYTES) {
  return readBodyTextCapped(res, maxBytes, "probe response body");
}
export async function readProbeJson(res, maxBytes = PROBE_MAX_BYTES) {
  const text = await readProbeText(res, maxBytes);
  return text ? JSON.parse(text) : null;
}
export async function cancelProbeBody(res) {
  try { await res?.body?.cancel?.(); } catch { /* abaikan */ }
}
import { applyCommandCodeProviderSessionHeader } from "open-sse/shared/commandCodeHeaders.js";
import { createHash } from "node:crypto";

// CommandCode Provider API mewajibkan CommandCode-Session-Id stabil
// per percakapan (23 Des 2026). Probe saved-connection bukan
// percakapan, jadi sesinya diturunkan deterministik dari hash kunci —
// helper yang sama dengan validate route — dan hanya dipasang bila
// URL probe cocok predikat Provider API (node custom yang menunjuk
// api.commandcode.ai/provider/v1); host lain tidak disentuh.
function withCommandCodeValidateSession(headers, url, apiKey) {
  const session = `validate-${createHash("sha256").update(String(apiKey ?? "")).digest("hex").slice(0, 16)}`;
  return applyCommandCodeProviderSessionHeader({ ...headers }, url, session);
}

// OAuth provider test endpoints
const OAUTH_TEST_CONFIG = {
  claude: { checkExpiry: true, refreshable: true },
  codex: {
    url: "https://chatgpt.com/backend-api/codex/responses",
    method: "POST",
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    extraHeaders: { "Content-Type": "application/json", "originator": "codex_cli_rs", "User-Agent": `codex_cli_rs/${CODEX_CLI_VERSION}` },
    // Minimal invalid body — triggers fast 400 without consuming quota
    body: JSON.stringify({ model: "gpt-5.3-codex", input: [], stream: false, store: false }),
    // 400 (bad request) means auth succeeded; only 401/403 means token is bad
    acceptStatuses: [400],
    refreshable: true,
  },
  "gemini-cli": {
    url: "https://www.googleapis.com/oauth2/v1/userinfo?alt=json",
    method: "GET",
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    refreshable: true,
  },
  antigravity: {
    url: "https://www.googleapis.com/oauth2/v1/userinfo?alt=json",
    method: "GET",
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    refreshable: true,
  },
  github: {
    url: "https://api.github.com/user",
    method: "GET",
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    extraHeaders: { "User-Agent": "YurRouter", "Accept": "application/vnd.github+json" },
  },
  iflow: {
    // iFlow getUserInfo requires accessToken as query param, not header
    buildUrl: (token) => `https://iflow.cn/api/oauth/getUserInfo?accessToken=${encodeURIComponent(token)}`,
    method: "GET",
    noAuth: true,
  },
  kiro: { checkExpiry: true, refreshable: true },
  qoder: {
    // Test by hitting Qoder's userinfo endpoint with the device token.
    // refreshable: false because the device-flow refresh endpoint returns
    // 403 for our flow (users re-login when expired). No checkExpiry —
    // we want the actual URL probe to run so revoked tokens surface.
    url: "https://openapi.qoder.sh/api/v1/userinfo",
    method: "GET",
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    refreshable: false,
  },
  "qoder-cn": {
    // Same shape as intl qoder, CN host.
    url: "https://openapi.qoder.com.cn/api/v1/userinfo",
    method: "GET",
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    refreshable: false,
  },
  kimi: { checkExpiry: true, refreshable: true },
  "kimi-coding": { checkExpiry: true, refreshable: true },
  cursor: { tokenExists: true },
  kilocode: {
    url: `${KILOCODE_CONFIG.apiBaseUrl}/api/profile`,
    method: "GET",
    authHeader: "Authorization",
    authPrefix: "Bearer ",
  },
  cline: { refreshable: true },
  gitlab: {
    // Test by hitting the GitLab user API — requires api or read_user scope
    url: "https://gitlab.com/api/v4/user",
    method: "GET",
    authHeader: "Authorization",
    authPrefix: "Bearer ",
  },
  "codebuddy-cn": { tokenExists: true },
  // codebuddy-intl uses the same JWT token structure as codebuddy-cn
  // (access + refresh token pair, ~1-year expiry) — same test strategy (#4232).
  "codebuddy-intl": { tokenExists: true },
  kimchi: {
    url: KIMCHI_CONFIG.validationUrl || "https://api.cast.ai/v1/llm/openai/supported-providers",
    method: "GET",
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    extraHeaders: {
      Accept: "application/json",
      "User-Agent": "kimchi/0.1.40",
    },
    refreshable: false,
  },
  // Grok CLI / Grok Build — probe /v1/user (no inference quota). Headers mirror official CLI.
  "grok-cli": {
    url: PROVIDERS["grok-cli"]?.userUrl || "https://cli-chat-proxy.grok.com/v1/user",
    method: "GET",
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    extraHeaders: {
      Accept: "application/json",
      ...(PROVIDERS["grok-cli"]?.headers || {
        "User-Agent": GROK_CLI_PAGER_USER_AGENT,
        "x-xai-token-auth": "xai-grok-cli",
        "x-grok-client-identifier": "grok-pager",
        "x-grok-client-version": GROK_CLI_VERSION,
      }),
    },
    refreshable: true,
    // Subscription spending-limit is not an auth failure — token is fine, credits aren't.
    // Accept 402 so the connection stays "active" with a warning (same idea as Codex 400).
    acceptStatuses: [402],
    softFailMessage: {
      402: "Connected, but Grok Build credits are exhausted (spending limit). Add credits or upgrade SuperGrok.",
    },
  },
  // Muse Code subscription — probe /v1/models with the minted LLM|… key
  "muse": {
    url: "https://api.meta.ai/v1/models",
    method: "GET",
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    extraHeaders: { "x-api-version": "1.0.0" },
    refreshable: false,
  },
  nous: {
    url: NOUS_CHAT_COMPLETIONS_URL,
    method: "POST",
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    extraHeaders: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: NOUS_VALIDATION_MODEL,
      messages: [{ role: "user", content: "ping" }],
      max_tokens: 1,
      stream: false,
    }),
    refreshable: true,
    useApiKey: true,
  },
};

/**
 * Classify an OAuth probe response as success / soft-success / hard-fail.
 * Soft success (e.g. 402 spending-limit on Grok CLI) means auth works but the
 * account cannot spend — keep connection active and surface a warning.
 * Exported for unit tests.
 */
export function classifyOAuthProbeResult(res, config, bodyText = "") {
  if (!res) return { valid: false, error: "No response", soft: false };
  const status = res.status;
  const accepted = res.ok || (config?.acceptStatuses && config.acceptStatuses.includes(status));
  if (!accepted) {
    if (status === 401) return { valid: false, error: "Token invalid or revoked", soft: false };
    if (status === 403) return { valid: false, error: "Access denied", soft: false };
    return { valid: false, error: `API returned ${status}`, soft: false };
  }

  // Soft success only when the provider configured an explicit message for this
  // status (e.g. Grok CLI 402 spending-limit). Codex-style acceptStatuses:[400]
  // stays silent success — 400 there only proves auth, not a user-facing warning.
  if (!res.ok && config?.acceptStatuses?.includes(status)) {
    const softMap = config.softFailMessage || {};
    if (softMap[status]) {
      return { valid: true, error: softMap[status], soft: true };
    }
    return { valid: true, error: null, soft: false };
  }

  return { valid: true, error: null, soft: false };
}

export async function probeClineAccessToken(accessToken, effectiveProxy = null, localCaller = false) {
  // Jalur guard sama probe lain: timeout 15s, pin direct, proxy/relay
  // diteruskan, redirect manual + strip kredensial cross-origin.
  return fetchWithConnectionProxy("https://api.cline.bot/api/v1/users/me", {
    method: "GET",
    headers: buildClineHeaders(accessToken, {
      Accept: "application/json",
    }),
  }, effectiveProxy, localCaller);
}

const CLOUD_CODE_ASSIST_TEST_URL = "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
const CLOUD_CODE_ASSIST_TEST_BODY = JSON.stringify({
  metadata: {
    ideType: "IDE_UNSPECIFIED",
    platform: "PLATFORM_UNSPECIFIED",
    pluginType: "GEMINI",
  },
});

function parseProviderErrorMessage(bodyText, fallback) {
  if (!bodyText) return fallback;
  try {
    const parsed = JSON.parse(bodyText);
    const message = parsed?.error?.message || parsed?.message || parsed?.error;
    if (typeof message === "string" && message.trim()) return message.trim();
    if (message) return JSON.stringify(message);
  } catch {
    // fall through
  }
  return bodyText.trim() || fallback;
}

async function probeCloudCodeAssistAccess(connection, accessToken, effectiveProxy = null, localCaller = false) {
  const userAgent = connection.provider === "antigravity"
    ? (ANTIGRAVITY_CONFIG.loadCodeAssistUserAgent || ANTIGRAVITY_IDE_USER_AGENT)
    : "google-api-nodejs-client/9.15.1 gemini-cli/0.34.0";

  const res = await fetchWithConnectionProxy(CLOUD_CODE_ASSIST_TEST_URL, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "User-Agent": userAgent,
    },
    body: CLOUD_CODE_ASSIST_TEST_BODY,
  }, effectiveProxy, localCaller);

  if (res.ok) return { valid: true, error: null };

  const bodyText = await readProbeText(res).catch(() => "");
  return {
    valid: false,
    error: parseProviderErrorMessage(bodyText, `API returned ${res.status}`),
    status: res.status,
  };
}

// Provider yang refresh-nya didukung jalur test manual. Refresh-nya
// sendiri TIDAK lagi fetch token langsung di sini: semua lewat bound
// gate refreshConnectionCredentials (single-flight per koneksi +
// adopsi RT terbaru DB + persist CAS), refreshFn default gate adalah
// refreshProviderCredentials layer refresh — implementasi per provider
// yang sama dengan jalur chat (gemini/claude/kiro/cline termasuk).
const REFRESHABLE_TEST_PROVIDERS = new Set([
  "gemini-cli", "antigravity", "codex", "grok-cli", "xai", "nous",
  "claude", "kiro", "cline",
]);

async function refreshOAuthToken(connection) {
  const provider = connection.provider;
  if (!connection.refreshToken) return null;
  if (!REFRESHABLE_TEST_PROVIDERS.has(provider)) return null;

  try {
    const out = await refreshConnectionCredentials(
      provider,
      { ...connection, connectionId: connection.id },
      { force: true },
    );
    if (!out?.refreshed || !out.credentials) return null;
    const creds = out.credentials;
    return {
      accessToken: creds.accessToken,
      refreshToken: creds.refreshToken,
      apiKey: creds.apiKey,
      idToken: creds.idToken,
      expiresAt: creds.expiresAt,
      expiresIn: creds.expiresIn,
      lastRefreshAt: creds.lastRefreshAt,
      providerSpecificData: creds.providerSpecificData,
    };
  } catch (err) {
    console.log(`Error refreshing ${provider} token:`, err.message);
    return null;
  }
}

function isTokenExpired(connection) {
  return shouldRefreshCredentials(connection.provider, connection);
}

async function testOAuthConnection(connection, effectiveProxy = null, localCaller = false) {
  const config = OAUTH_TEST_CONFIG[connection.provider];
  if (!config) return { valid: false, error: "Provider test not supported", refreshed: false };
  if (!connection.accessToken) return { valid: false, error: "No access token", refreshed: false };

  // Cursor uses protobuf API - can only verify token exists, not test endpoint
  if (config.tokenExists) {
    return { valid: true, error: null, refreshed: false, newTokens: null };
  }

  let accessToken = config.useApiKey ? (connection.apiKey || connection.accessToken) : connection.accessToken;
  let refreshed = false;
  let newTokens = null;

  const tokenExpired = isTokenExpired(connection);
  if (config.refreshable && tokenExpired && connection.refreshToken) {
    const tokens = await refreshOAuthToken(connection);
    if (tokens) {
      accessToken = config.useApiKey ? (tokens.apiKey || tokens.accessToken) : tokens.accessToken;
      refreshed = true;
      newTokens = tokens;
    } else {
      return { valid: false, error: "Token expired and refresh failed", refreshed: false };
    }
  }

  if (config.checkExpiry) {
    if (refreshed) return { valid: true, error: null, refreshed, newTokens };
    if (tokenExpired) return { valid: false, error: "Token expired", refreshed: false };
    return { valid: true, error: null, refreshed: false, newTokens: null };
  }

  if (connection.provider === "gemini-cli" || connection.provider === "antigravity") {
    const initial = await probeCloudCodeAssistAccess(connection, accessToken, effectiveProxy, localCaller);
    if (initial.valid) return { valid: true, error: null, refreshed, newTokens };

    if (initial.status === 401 && config.refreshable && !refreshed && connection.refreshToken) {
      const tokens = await refreshOAuthToken(connection);
      if (tokens?.accessToken) {
        const retry = await probeCloudCodeAssistAccess(connection, tokens.accessToken, effectiveProxy, localCaller);
        if (retry.valid) return { valid: true, error: null, refreshed: true, newTokens: tokens };
        return { valid: false, error: retry.error, refreshed: true, newTokens: tokens };
      }
      return { valid: false, error: "Token invalid or revoked", refreshed: false };
    }

    return { valid: false, error: initial.error, refreshed };
  }

  if (connection.provider === "cline") {
    const tryProbe = async (token) => {
      const res = await probeClineAccessToken(token, effectiveProxy, localCaller);
      await cancelProbeBody(res);
      if (res.ok) return { valid: true, error: null, refreshed, newTokens };
      if (res.status === 401) return { valid: false, error: "Token invalid or revoked", refreshed };
      if (res.status === 403) return { valid: false, error: "Access denied", refreshed };
      return { valid: false, error: `API returned ${res.status}`, refreshed };
    };

    // Error probe (termasuk Blocked redirect SSRF) = valid false +
    // pesan error, bukan throw keluar / bukan token-invalid (tidak
    // memicu refresh): semantik validitas sama cabang generik.
    try {
      const initial = await tryProbe(accessToken);
      if (initial.valid || initial.error !== "Token invalid or revoked" || !connection.refreshToken) {
        return initial;
      }

      const tokens = await refreshOAuthToken(connection);
      if (!tokens?.accessToken) {
        return { valid: false, error: "Token invalid or revoked", refreshed: false };
      }

      refreshed = true;
      newTokens = tokens;
      accessToken = tokens.accessToken;
      return await tryProbe(accessToken);
    } catch (err) {
      return { valid: false, error: err.message, refreshed };
    }
  }

  try {
    const testUrl = config.buildUrl ? config.buildUrl(accessToken) : config.url;
    const headers = config.noAuth
      ? { ...config.extraHeaders }
      : { [config.authHeader]: `${config.authPrefix}${accessToken}`, ...config.extraHeaders };
    const fetchOpts = { method: config.method, headers };
    if (config.body) fetchOpts.body = config.body;
    const res = await fetchWithConnectionProxy(testUrl, fetchOpts, effectiveProxy, localCaller);
    const bodyText = !res.ok ? await readProbeText(res).catch(() => "") : (await cancelProbeBody(res), "");

    const classified = classifyOAuthProbeResult(res, config, bodyText);
    if (classified.valid) {
      return {
        valid: true,
        // soft success surfaces warning text without marking connection error
        error: classified.soft ? classified.error : null,
        warning: classified.soft ? classified.error : null,
        refreshed,
        newTokens,
      };
    }

    if (res.status === 401 && config.refreshable && !refreshed && connection.refreshToken) {
      const tokens = await refreshOAuthToken(connection);
      if (tokens) {
        const retryToken = config.useApiKey ? (tokens.apiKey || tokens.accessToken) : tokens.accessToken;
        const retryUrl = config.buildUrl ? config.buildUrl(retryToken) : testUrl;
        const retryHeaders = config.noAuth
          ? { ...config.extraHeaders }
          : { [config.authHeader]: `${config.authPrefix}${retryToken}`, ...config.extraHeaders };
        const retryOpts = { method: config.method, headers: retryHeaders };
        if (config.body) retryOpts.body = config.body;
        const retryRes = await fetchWithConnectionProxy(retryUrl, retryOpts, effectiveProxy, localCaller);
        const retryBody = !retryRes.ok ? await readProbeText(retryRes).catch(() => "") : (await cancelProbeBody(retryRes), "");
        const retryClassified = classifyOAuthProbeResult(retryRes, config, retryBody);
        if (retryClassified.valid) {
          return {
            valid: true,
            error: retryClassified.soft ? retryClassified.error : null,
            warning: retryClassified.soft ? retryClassified.error : null,
            refreshed: true,
            newTokens: tokens,
          };
        }
      }
      return { valid: false, error: "Token invalid or revoked", refreshed: false };
    }

    return { valid: false, error: classified.error, refreshed };
  } catch (err) {
    return { valid: false, error: err.message, refreshed };
  }
}

export async function fetchWithConnectionProxy(url, options = {}, effectiveProxy = null, localCaller = false) {
  if (!options.signal) {
    options = { ...options, signal: AbortSignal.timeout(15000) };
  }
  const maxBytes = Number(options.maxResponseBytes) > 0
    ? Number(options.maxResponseBytes) : PROBE_MAX_BYTES;
  const capResponse = (res) => {
    if (!res?.body || typeof res.body.getReader !== "function") return res;
    const capped = capBodyStream(res.body, maxBytes, "probe response body");
    return res instanceof Response
      ? new Response(capped, { status: res.status, statusText: res.statusText, headers: res.headers })
      : { ...res, body: capped };
  };
  // Hop sesudah yang pertama via proxy tidak fallback direct tanpa pin.
  let hopCount = 0;
  const withHopFallback = (init) => ({
    ...init,
    ...(hopCount++ > 0 ? { directFallback: "error" } : {}),
  });
  // SSRF3c: transport langsung/proxy eksplisit wajib connectGuard
  // per hop (pin dispatcher menang bila ada): caller remote
  // public-only, lokal non-metadata (LAN sah, rebind metadata
  // tetap diblokir di connect-time).
  const withConnectGuard = (u, init) => ({
    ...init,
    ...(init.dispatcher ? {} : {
      connectGuard: !localCaller ? "public-only" : connectGuardModeForUrl(u),
    }),
  });
  // Caller remote tidak boleh menembak baseUrl privat tersimpan (SSRF);
  // caller lokal tetap bisa tes self-hosted LAN/localhost. Redirect di
  // semua jalur (langsung/relay/proxy) manual lewat helper: hop beda
  // origin wajib publik + kredensial dicabut cross-origin.
  // requirePublicInitial=!localCaller: bukan cuma URL awal — SEMUA hop
  // (termasuk same-origin) direvalidasi DNS strict, jadi host publik
  // yang rebind ke privat di hop berikutnya tetap diblokir remote.
  const requirePublicInitial = !localCaller;
  const { proxyAwareFetch } = await import("open-sse/utils/proxyFetch.js");
  if (effectiveProxy?.vercelRelayUrl) {
    // Relay URL sendiri adalah target fetch server (proxyAwareFetch
    // POST ke sana): remote tidak boleh mengarahkannya ke LAN/metadata
    // walau URL provider-nya publik. Lokal tetap boleh relay LAN.
    if (!localCaller) await assertPublicUrlResolved(effectiveProxy.vercelRelayUrl, { strictDns: true });
    return capResponse(await fetchConfiguredTransport(url, options, {
      transport: (u, i) => proxyAwareFetch(u, withHopFallback(i), { vercelRelayUrl: effectiveProxy.vercelRelayUrl }),
      requirePublicInitial,
      crossOriginCredentialBody: "reject",
    }));
  }
  if (effectiveProxy?.strictProxy === true
      && (effectiveProxy.proxyPoolId || effectiveProxy.connectionProxyPoolId)
      && !(effectiveProxy.connectionProxyEnabled && effectiveProxy.connectionProxyUrl)) {
    throw Object.assign(
      new Error("[ProxyFetch] Proxy required but none resolved (strictProxy=true)"),
      { nonRetryable: true, code: "PROXY_CONFIG" });
  }
  if (!effectiveProxy?.connectionProxyEnabled || !effectiveProxy?.connectionProxyUrl) {
    // Langsung: global fetch (ter-patch proxyAwareFetch di proses server,
    // menghormati env proxy) — helper tetap manual-redirect + strip.
    // Batch 2: hop wajib publik DIPIN (pinPublicHops) menutup TOCTOU
    // executor/test jalur direct; via relay/proxy pin tidak bisa
    // dikomposisi (residual resolusi di relay/proxy, literal+DNS
    // classifier tetap jalan di proxyFetch/relay).
    return capResponse(await fetchConfiguredTransport(url, options, {
      transport: (u, i) => fetch(u, withConnectGuard(u, i)),
      requirePublicInitial,
      pinPublicHops: true,
      crossOriginCredentialBody: "reject",
    }));
  }
  return capResponse(await fetchConfiguredTransport(url, options, {
    transport: (u, i) => proxyAwareFetch(u, withConnectGuard(u, withHopFallback(i)), {
      connectionProxyEnabled: true,
      connectionProxyUrl: effectiveProxy.connectionProxyUrl,
      connectionNoProxy: effectiveProxy.connectionNoProxy || "",
      proxyPoolId: effectiveProxy.proxyPoolId || effectiveProxy.connectionProxyPoolId || null,
      strictProxy: effectiveProxy.strictProxy === true,
    }),
    requirePublicInitial,
    crossOriginCredentialBody: "reject",
  }));
}

async function testApiKeyConnection(connection, effectiveProxy = null, localCaller = false) {
  if (isOpenAICompatibleProvider(connection.provider)) {
    const modelsBase = connection.providerSpecificData?.baseUrl;
    if (!modelsBase) return { valid: false, error: "Missing base URL" };
    try {
      const modelsUrl = `${modelsBase.replace(/\/$/, "")}/models`;
      const res = await fetchWithConnectionProxy(modelsUrl, {
        headers: withCommandCodeValidateSession(
          { "Authorization": `Bearer ${connection.apiKey}` },
          modelsUrl,
          connection.apiKey,
        ),
      }, effectiveProxy, localCaller);
      return { valid: res.ok, error: res.ok ? null : "Invalid API key or base URL" };
    } catch (err) {
      return { valid: false, error: err.message };
    }
  }

  if (isAnthropicCompatibleProvider(connection.provider)) {
    let modelsBase = connection.providerSpecificData?.baseUrl;
    if (!modelsBase) return { valid: false, error: "Missing base URL" };
    try {
      modelsBase = modelsBase.replace(/\/$/, "");
      if (modelsBase.endsWith("/messages")) modelsBase = modelsBase.slice(0, -9);
      const messagesUrl = `${modelsBase}/v1/messages`;
      const model = connection.defaultModel || "claude-3-haiku-20240307";
      const res = await fetchWithConnectionProxy(messagesUrl, {
        method: "POST",
        headers: withCommandCodeValidateSession({
          "x-api-key": connection.apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
          "Authorization": `Bearer ${connection.apiKey}`,
        }, messagesUrl, connection.apiKey),
        body: JSON.stringify({
          model,
          max_tokens: 1,
          messages: [{ role: "user", content: "test" }],
        }),
      }, effectiveProxy, localCaller);
      // 400/529 still confirms key accepted; only 401/403 = bad key
      const valid = res.status !== 401 && res.status !== 403;
      return { valid, error: valid ? null : "Invalid API key or base URL" };
    } catch (err) {
      return { valid: false, error: err.message };
    }
  }

  // AWS-signed providers (Bedrock): without this every Test ends in the switch's default,
  // "Provider test not supported", and marks a working connection as errored.
  if (AI_PROVIDERS[connection.provider]?.credentialForm === "aws") {
    try {
      return await probeBedrockCredentials(
        connection,
        (url, options) => fetchWithConnectionProxy(url, options, effectiveProxy, localCaller),
      );
    } catch (err) {
      return { valid: false, error: err.message };
    }
  }

  // Web-cookie providers: a session probe (identity/lightweight endpoint) is the
  // only meaningful test — the generic key probes have no way to read a cookie
  // header. An inconclusive probe keeps the connection active so a network
  // hiccup cannot mark a healthy session as broken.
  if (hasWebIdentityProbe(connection.provider)) {
    const identity = await fetchWebIdentity(connection.provider, connection.apiKey || "", { effectiveProxy, localCaller });
    if (identity.status === "valid") return { valid: true, error: null };
    if (identity.status === "invalid") return { valid: false, error: identity.error };
    return { valid: true, error: `Could not verify the session: ${identity.error}` };
  }

  try {
    switch (connection.provider) {
      case "commandcode": {
        const res = await fetchWithConnectionProxy(
          "https://api.commandcode.ai/alpha/whoami?limits=1",
          {
            headers: {
              Authorization: `Bearer ${connection.apiKey}`,
              Accept: "application/json",
            },
          },
          effectiveProxy, localCaller,
        );
        const valid = res.ok;
        return {
          valid,
          error: valid
            ? null
            : res.status === 401 || res.status === 403
              ? "Invalid API key"
              : `Command Code API error (${res.status})`,
        };
      }
      case "cloudflare-ai": {
        const psd = connection.providerSpecificData || {};
        const accountId = psd.accountId;
        if (!accountId) return { valid: false, error: "Missing Account ID" };
        const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`;
        const res = await fetchWithConnectionProxy(url, {
          method: "POST",
          headers: { "Authorization": `Bearer ${connection.apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model: getDefaultModel("cloudflare-ai"), messages: [{ role: "user", content: "test" }], max_tokens: 1 }),
        }, effectiveProxy, localCaller);
        const valid = res.status !== 401 && res.status !== 403 && res.status !== 404;
        return { valid, error: valid ? null : "Invalid API token or Account ID" };
      }
      case "azure": {
        const psd = connection.providerSpecificData || {};
        const endpoint = (psd.azureEndpoint || "").replace(/\/$/, "");
        const deployment = psd.deployment || "gpt-4";
        const apiVersion = psd.apiVersion || "2024-10-01-preview";
        const url = `${endpoint}/openai/deployments/${deployment}/chat/completions?api-version=${apiVersion}`;
        const headers = { "api-key": connection.apiKey, "Content-Type": "application/json" };
        if (psd.organization) headers["OpenAI-Organization"] = psd.organization;
        const res = await fetchWithConnectionProxy(url, {
          method: "POST", headers,
          body: JSON.stringify({ messages: [{ role: "user", content: "test" }], max_completion_tokens: 1 }),
        }, effectiveProxy, localCaller);
        const valid = res.status !== 401 && res.status !== 403;
        return { valid, error: valid ? null : "Invalid API key or Azure configuration" };
      }
      case "openai": {
        const res = await fetchWithConnectionProxy("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "vercel-ai-gateway": {
        const res = await fetchWithConnectionProxy("https://ai-gateway.vercel.sh/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "anthropic": {
        const res = await fetchWithConnectionProxy("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: { "x-api-key": connection.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-3-haiku-20240307", max_tokens: 1, messages: [{ role: "user", content: "test" }] }),
        }, effectiveProxy, localCaller);
        const valid = res.status !== 401;
        return { valid, error: valid ? null : "Invalid API key" };
      }
      case "gemini": {
        const res = await fetchWithConnectionProxy("https://generativelanguage.googleapis.com/v1/models", { headers: { "x-goog-api-key": connection.apiKey } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "openrouter": {
        const res = await fetchWithConnectionProxy("https://openrouter.ai/api/v1/auth/key", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "nous": {
        // /models is public on Nous; a minimal chat request is required to
        // distinguish an accepted Portal key from an arbitrary Bearer value.
        const probe = createNousApiKeyProbe(connection.apiKey);
        const res = await fetchWithConnectionProxy(probe.url, {
          ...probe.options,
          signal: AbortSignal.timeout(8000),
        }, effectiveProxy, localCaller);
        const valid = isNousApiKeyAccepted(res.status);
        return {
          valid,
          error: valid ? null : getNousApiKeyValidationError(res.status),
        };
      }
      case "glm": {
        const res = await fetchWithConnectionProxy("https://api.z.ai/api/anthropic/v1/messages", {
          method: "POST",
          headers: { "x-api-key": connection.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ model: "glm-4.7", max_tokens: 1, messages: [{ role: "user", content: "test" }] }),
        }, effectiveProxy, localCaller);
        const valid = res.status !== 401 && res.status !== 403;
        return { valid, error: valid ? null : "Invalid API key" };
      }
      case "glm-cn": {
        const res = await fetchWithConnectionProxy("https://open.bigmodel.cn/api/coding/paas/v4/chat/completions", {
          method: "POST",
          headers: { "Authorization": `Bearer ${connection.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "glm-4.7", max_tokens: 1, messages: [{ role: "user", content: "test" }] }),
        }, effectiveProxy, localCaller);
        const valid = res.status !== 401 && res.status !== 403;
        return { valid, error: valid ? null : "Invalid API key" };
      }
      case "minimax":
      case "minimax-cn": {
        const endpoints = { minimax: "https://api.minimax.io/anthropic/v1/messages", "minimax-cn": "https://api.minimaxi.com/anthropic/v1/messages" };
        const res = await fetchWithConnectionProxy(endpoints[connection.provider], {
          method: "POST",
          headers: { "x-api-key": connection.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ model: "minimax-m2", max_tokens: 1, messages: [{ role: "user", content: "test" }] }),
        }, effectiveProxy, localCaller);
        const valid = res.status !== 401 && res.status !== 403;
        return { valid, error: valid ? null : "Invalid API key" };
      }
      case "kimi": {
        const res = await fetchWithConnectionProxy("https://api.kimi.com/coding/v1/messages", {
          method: "POST",
          headers: { "x-api-key": connection.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ model: "kimi-latest", max_tokens: 1, messages: [{ role: "user", content: "test" }] }),
        }, effectiveProxy, localCaller);
        const valid = res.status !== 401 && res.status !== 403;
        return { valid, error: valid ? null : "Invalid API key" };
      }
      case "alicode":
      case "alicode-intl":
      case "alims-intl": {
        // Aliyun Coding Plan uses OpenAI-compatible API; alims-intl uses Model Studio compatible-mode
        const aliBaseUrl = connection.provider === "alicode-intl"
          ? "https://coding-intl.dashscope.aliyuncs.com/v1/chat/completions"
          : connection.provider === "alims-intl"
          ? "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions"
          : "https://coding.dashscope.aliyuncs.com/v1/chat/completions";
        const res = await fetchWithConnectionProxy(aliBaseUrl, {
          method: "POST",
          headers: { "Authorization": `Bearer ${connection.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ model: getDefaultModel(connection.provider), max_tokens: 1, messages: [{ role: "user", content: "test" }] }),
        }, effectiveProxy, localCaller);
        const valid = res.status !== 401 && res.status !== 403;
        return { valid, error: valid ? null : "Invalid API key" };
      }
      case "volcengine-ark":
      case "byteplus": {
        const res = await fetchWithConnectionProxy(PROVIDERS[connection.provider]?.baseUrl, {
          method: "POST",
          headers: { "Authorization": `Bearer ${connection.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ model: getDefaultModel(connection.provider), max_tokens: 1, messages: [{ role: "user", content: "test" }] }),
        }, effectiveProxy, localCaller);
        const valid = res.status !== 401 && res.status !== 403;
        return { valid, error: valid ? null : "Invalid API key" };
      }
      case "deepseek": {
        const res = await fetchWithConnectionProxy("https://api.deepseek.com/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "groq": {
        const res = await fetchWithConnectionProxy("https://api.groq.com/openai/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "mistral": {
        const res = await fetchWithConnectionProxy("https://api.mistral.ai/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "xai": {
        const res = await fetchWithConnectionProxy("https://api.x.ai/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "nvidia": {
        const res = await fetchWithConnectionProxy("https://integrate.api.nvidia.com/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "perplexity": {
        const res = await fetchWithConnectionProxy("https://api.perplexity.ai/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "together": {
        const res = await fetchWithConnectionProxy("https://api.together.xyz/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "fireworks": {
        const res = await fetchWithConnectionProxy("https://api.fireworks.ai/inference/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "cerebras": {
        const res = await fetchWithConnectionProxy("https://api.cerebras.ai/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "cohere": {
        const res = await fetchWithConnectionProxy("https://api.cohere.ai/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "nebius": {
        const res = await fetchWithConnectionProxy("https://api.studio.nebius.ai/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "siliconflow": {
        const res = await fetchWithConnectionProxy("https://api.siliconflow.com/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "hyperbolic": {
        const res = await fetchWithConnectionProxy("https://api.hyperbolic.xyz/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "tokenharbor":
      case "dahl":
      case "atria":
      case "agnes":
      case "bai":
      case "muse":
      case "runcrate":
      case "synthetic": {
        const cfg = PROVIDERS[connection.provider];
        const res = await fetchWithConnectionProxy(cfg.validateUrl, { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "ollama": {
        const res = await fetchWithConnectionProxy("https://ollama.com/api/tags", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "ollama-local": {
        const host = resolveOllamaLocalHost(connection);
        const res = await fetchWithConnectionProxy(`${host}/api/tags`, {}, null, localCaller);
        return { valid: res.ok, error: res.ok ? null : `Ollama not reachable at ${host}` };
      }
      case "deepgram": {
        const res = await fetchWithConnectionProxy("https://api.deepgram.com/v1/projects", { headers: { Authorization: `Token ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "assemblyai": {
        const res = await fetchWithConnectionProxy("https://api.assemblyai.com/v1/account", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "nanobanana": {
        const res = await fetchWithConnectionProxy("https://api.nanobananaapi.ai/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "fal-ai": {
        const res = await fetchWithConnectionProxy("https://api.fal.ai/v1/models?limit=1", { headers: { Authorization: `Key ${connection.apiKey}` } }, effectiveProxy, localCaller);
        const valid = res.status !== 401 && res.status !== 403;
        return { valid, error: valid ? null : "Invalid API key" };
      }
      case "chutes": {
        const res = await fetchWithConnectionProxy("https://llm.chutes.ai/v1/models", { headers: { Authorization: `Bearer ${connection.apiKey}` } }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "grok-web": {
        const token = connection.apiKey.startsWith("sso=") ? connection.apiKey.slice(4) : connection.apiKey;
        const randomHex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");
        const statsigId = Buffer.from("e:TypeError: Cannot read properties of null (reading 'children')").toString("base64");
        const res = await fetchWithConnectionProxy("https://grok.com/rest/app-chat/conversations/new", {
          method: "POST",
          headers: {
            Accept: "*/*", "Content-Type": "application/json",
            Cookie: `sso=${token}`, Origin: "https://grok.com", Referer: "https://grok.com/",
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36",
            "x-statsig-id": statsigId, "x-xai-request-id": crypto.randomUUID(),
            traceparent: `00-${randomHex(16)}-${randomHex(8)}-00`,
          },
          body: JSON.stringify({ temporary: true, modelName: "grok-4", message: "ping", fileAttachments: [], imageAttachments: [], disableSearch: false, enableImageGeneration: false, sendFinalMetadata: true }),
        }, effectiveProxy, localCaller);
        const valid = res.status !== 401 && res.status !== 403;
        return { valid, error: valid ? null : "Invalid SSO cookie" };
      }
      case "perplexity-web": {
        let sessionToken = connection.apiKey;
        if (sessionToken.startsWith("__Secure-next-auth.session-token=")) sessionToken = sessionToken.slice("__Secure-next-auth.session-token=".length);
        const res = await fetchWithConnectionProxy("https://www.perplexity.ai/api/auth/session", {
          method: "GET",
          headers: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36",
            Cookie: `__Secure-next-auth.session-token=${sessionToken}`,
          },
        }, effectiveProxy, localCaller);
        if (!res.ok) return { valid: false, error: "Invalid session cookie" };
        const data = await readProbeJson(res).catch(() => null);
        const valid = !!(data && data.user);
        return { valid, error: valid ? null : "Session expired — re-paste cookie" };
      }
      case "opencode": {
        const res = await fetchWithConnectionProxy("https://opencode.ai/zen/v1/models", {
          headers: { Authorization: "Bearer public", "User-Agent": "opencode/1.18.31" },
        }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "OpenCode free tier unavailable" };
      }
      case "opencode-go": {
        const res = await fetchWithConnectionProxy("https://opencode.ai/inference/go/openai/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${connection.apiKey}` },
          body: JSON.stringify({ model: getDefaultModel("opencode-go"), messages: [{ role: "user", content: "ping" }], max_tokens: 1, stream: false }),
        }, effectiveProxy, localCaller);
        const valid = res.status !== 401 && res.status !== 403;
        return { valid, error: valid ? null : "Invalid API key" };
      }
      case "xiaomi-mimo":
      case "xiaomi-tokenplan": {
        const baseUrls = { "xiaomi-mimo": "https://api.xiaomimimo.com/v1", "xiaomi-tokenplan": "https://token-plan-sgp.xiaomimimo.com/v1" };
        const res = await fetchWithConnectionProxy(`${baseUrls[connection.provider]}/models`, {
          headers: { Authorization: `Bearer ${connection.apiKey}` },
        }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "blackbox": {
        const baseUrl = PROVIDERS["blackbox"]?.baseUrl?.replace(/\/chat\/completions$/, "") || "https://api.blackbox.ai/v1";
        const res = await fetchWithConnectionProxy(`${baseUrl}/models`, {
          headers: { Authorization: `Bearer ${connection.apiKey}` },
        }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key" };
      }
      case "qoder":
      case "qoder-cn": {
        // PAT (pt-...) exchange → job token. A successful exchange proves the PAT.
        const exchangeUrl = provider === "qoder-cn"
          ? "https://openapi.qoder.com.cn/api/v1/jobToken/exchange"
          : "https://openapi.qoder.sh/api/v1/jobToken/exchange";
        const raw = connection.apiKey || "";
        const pat = raw.startsWith("pt-") ? raw : `pt-${raw}`;
        const exRes = await fetchWithConnectionProxy(
          exchangeUrl,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
              "Cosy-Version": "1.0.1",
              "Cosy-ClientType": "5",
            },
            body: JSON.stringify({ personal_token: pat }),
          },
          effectiveProxy, localCaller,
        );
        return { valid: exRes.ok, error: exRes.ok ? null : "Invalid Personal Access Token" };
      }
case "llm7": {
        const baseUrl = connection.providerSpecificData?.baseUrl || "https://api.llm7.io/v1";
        const res = await fetchWithConnectionProxy(`${baseUrl.replace(/\/$/, "")}/models`, {
          headers: { Authorization: `Bearer ${connection.apiKey}` },
        }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key or base URL" };
      }
      case "sensenova":
      case "sensenova-intl": {
        // China and international sites are separate providers; each registry entry owns its host.
        const validateUrl = PROVIDERS[connection.provider]?.validateUrl;
        if (!validateUrl) return { valid: false, error: "Provider test not supported" };
        const res = await fetchWithConnectionProxy(validateUrl, {
          method: "GET",
          headers: {
            Authorization: "Bearer " + connection.apiKey,
            Accept: "application/json",
          },
        }, effectiveProxy, localCaller);
        const valid = res.ok;
        return {
          valid,
          error: valid ? null : res.status === 401 || res.status === 403
            ? "Invalid API key"
            : `SenseNova API error (${res.status})`,
        };
      }
      case "kimchi": {
        // Dual-auth: same validation endpoint as the OAuth flow — the token (API key
        // or OAuth access token) is sent as Authorization: Bearer.
        const url = KIMCHI_CONFIG.validationUrl || "https://api.cast.ai/v1/llm/openai/supported-providers";
        const res = await fetchWithConnectionProxy(url, {
          method: "GET",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${connection.apiKey}`,
            "User-Agent": "kimchi/0.1.40",
          },
        }, effectiveProxy, localCaller);
        return { valid: res.ok, error: res.ok ? null : "Invalid API key", refreshed: false };
      }
      default:
        return { valid: false, error: "Provider test not supported" };
    }
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

/**
 * Test a single connection by ID, update DB, and return result.
 */
export async function testSingleConnection(id, { localCaller = false } = {}) {
  const connection = await getProviderConnectionById(id);
  if (!connection) return { valid: false, error: "Connection not found", latencyMs: 0, testedAt: new Date().toISOString() };

  const effectiveProxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});

  if (effectiveProxy.connectionProxyEnabled && effectiveProxy.connectionProxyUrl && !effectiveProxy.vercelRelayUrl) {
    if (!localCaller) {
      try { await assertPublicHostResolved(effectiveProxy.connectionProxyUrl, { strictDns: true }); }
      catch { return { valid: false, error: "Proxy URL not allowed", latencyMs: 0, testedAt: new Date().toISOString() }; }
    }
    const proxyResult = await testProxyUrl({ proxyUrl: effectiveProxy.connectionProxyUrl, localCaller });
    if (!proxyResult.ok) {
      const proxyError = proxyResult.error || `Proxy test failed with status ${proxyResult.status}`;
      await updateProviderConnection(id, {
        testStatus: "error",
        lastError: proxyError,
        lastErrorAt: new Date().toISOString(),
      });
      return { valid: false, error: proxyError, latencyMs: 0, testedAt: new Date().toISOString() };
    }
  }

  const start = Date.now();
  let result;

  if (connection.authType === "apikey" || connection.authType === "cookie") {
    result = await testApiKeyConnection(connection, effectiveProxy, localCaller);
  } else {
    result = await testOAuthConnection(connection, effectiveProxy, localCaller);
  }

  const latencyMs = Date.now() - start;

  // Soft success (e.g. Grok CLI 402 spending-limit): credentials are good, account is
  // out of credits. Keep testStatus active; surface the message as lastError so the
  // dashboard can show a warning without marking the connection broken.
  const softWarning = result.valid && (result.warning || result.error);
  const updateData = {
    testStatus: result.valid ? "active" : "error",
    lastError: result.valid ? (softWarning || null) : result.error,
    lastErrorAt: result.valid
      ? softWarning
        ? new Date().toISOString()
        : null
      : new Date().toISOString(),
  };

  await updateProviderConnection(id, updateData);

  return { valid: result.valid, error: result.error, refreshed: !!result.refreshed, latencyMs, testedAt: new Date().toISOString() };
}
