import {
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError,
  extractApiKey,
  resolveValidApiKey,
} from "../services/auth.js";
import { enforceV1RateLimit } from "@/lib/yur/rateLimit.js";
import { enforceV1KeyQuota } from "@/lib/yur/keyQuota.js";
import { resolvePinnedConnectionId } from "@/lib/yur/connectionPin.js";
import { getSettings, getCombos } from "@/lib/localDb";
import { AI_PROVIDERS, resolveProviderId } from "@/shared/constants/providers.js";
import { handleSearchCore } from "open-sse/handlers/search/index.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import { handleComboChat, getComboModelsFromData } from "open-sse/services/combo.js";
import { expandComboByName } from "../services/comboSteps.js";
import { getKeyAccessContext, enforceKeyAccessProvider, comboAllowedPredicate } from "../services/keyAccess.js";
import { guardYurShieldNonChat } from "@/lib/yur/yurshield/integration.js";

/**
 * Handle web search request for the SSE/Next.js server.
 * Provider IS the model (no model field). Mirrors handleEmbeddings auth + fallback flow.
 *
 * @param {Request} request
 */
export async function handleSearch(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    log.warn("SEARCH", "Invalid JSON body");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  }

  const url = new URL(request.url);
  // Accept either `provider` or `model` (UI sends `model` since provider IS the model for webSearch)
  const providerInput = body.provider || body.model;
  const query = body.query;

  log.request("POST", `${url.pathname} | ${providerInput}`);

  // Log API key (masked)
  const apiKey = extractApiKey(request);
  if (apiKey) {
    log.debug("AUTH", `API Key: ${log.maskKey(apiKey)}`);
  } else {
    log.debug("AUTH", "No API key provided (local mode)");
  }

  // Enforce API key if enabled in settings
  const settings = await getSettings();
  if (settings.requireApiKey) {
    if (!apiKey) {
      log.warn("AUTH", "Missing API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    }
    const valid = await resolveValidApiKey(request);
    if (!valid) {
      log.warn("AUTH", "Invalid API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
    }
  }
  // YurRouter Fase 9 — rate limit /v1 per API key (hanya key valid; tanpa key = mode lokal).
  const rateLimited = await enforceV1RateLimit(request, { endpoint: "search" });
  if (rateLimited) return rateLimited;
  const quotaExceededRes = await enforceV1KeyQuota(request,{countRequest:true});
  if (quotaExceededRes) return quotaExceededRes;

  if (!providerInput || typeof providerInput !== "string") {
    log.warn("SEARCH", "Missing provider/model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: provider (or model)");
  }

  if (!query || typeof query !== "string" || !query.trim()) {
    log.warn("SEARCH", "Missing query");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: query");
  }

  // Combo expansion: providerInput may be a combo name → run fallback/round-robin across providers.
  // Fase C (item 22): ekspansi combo-ref lewat resolver yang sama dengan
  // chat (getComboModelsFromData hanya lookup datar legacy); wildcard
  // dimatikan di sini karena anggotanya provider, bukan model chat.
  const combos = await getCombos();
  const rawComboModels = getComboModelsFromData(providerInput, combos);
  const keyAccessCtx = await getKeyAccessContext(request);
  const searchAllowed = await comboAllowedPredicate(keyAccessCtx);
  const searchExpansion = rawComboModels
    ? await expandComboByName(providerInput, { combos, isComboAllowed: searchAllowed || undefined, allowWildcard: false })
    : null;
  const comboModels = searchExpansion?.members?.length ? searchExpansion.members : null;
  if (searchExpansion?.warnings?.length) {
    log.info("SEARCH", `Combo "${providerInput}" peringatan ekspansi: ${searchExpansion.warnings.join("; ")}`);
  }

  // Per-key access control: the provider IS the model here, so a
  // restricted key needs the provider id (or the combo) on its list.
  const keyAccessDenied = await enforceKeyAccessProvider(keyAccessCtx, providerInput, comboModels, searchExpansion?.blocked || []);
  if (keyAccessDenied) return keyAccessDenied;

  // YurShield Batch 3: guard non-chat (mask query, blok media/kredensial).
  {
    const resolvedProvider =
      resolveProviderId(providerInput) ||
      (providerInput.includes("/") ? providerInput.split("/")[0] : null);
    const ysGuard = guardYurShieldNonChat({
      body,
      providerId: resolvedProvider,
      model: providerInput,
      settings,
      request,
      source: "search",
    });
    if (ysGuard.blocked) return ysGuard.response;
    if (ysGuard.active && ysGuard.body) body = ysGuard.body;
  }

  if (comboModels) {
    const comboStrategies = settings.comboStrategies || {};
    const comboStrategy = comboStrategies[providerInput]?.fallbackStrategy || settings.comboStrategy || "fallback";
    const comboStickyLimit = settings.comboStickyRoundRobinLimit;
    log.info("SEARCH", `Combo "${providerInput}" with ${comboModels.length} providers (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
    return handleComboChat({
      body,
      models: comboModels,
      handleSingleModel: (b, m) => handleSingleProviderSearch(b, m, request, apiKey, settings),
      log,
      comboName: providerInput,
      comboStrategy,
      comboStickyLimit
    });
  }

  return handleSingleProviderSearch(body, providerInput, request, apiKey, settings);
}

async function handleSingleProviderSearch(body, providerInput, request, apiKey, settings) {
  const query = body.query;
  const providerId = resolveProviderId(providerInput);
  const resolvedProvider = AI_PROVIDERS[providerId];

  if (!resolvedProvider) {
    log.warn("SEARCH", "Unknown provider", { provider: providerInput });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, `Unknown provider: ${providerInput}`);
  }

  const providerConfig = resolvedProvider.searchConfig;
  const supportsSearch = !!providerConfig || !!resolvedProvider.searchViaChat;

  if (!supportsSearch) {
    log.warn("SEARCH", "Provider does not support web search", { provider: providerId });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, `Provider ${providerId} does not support web search`);
  }

  if (providerInput !== providerId) {
    log.info("ROUTING", `${providerInput} → ${providerId}`);
  } else {
    log.info("ROUTING", `Provider: ${providerId}`);
  }

  // Sanitized body forwarded to core
  const coreBody = {
    query: query.trim(),
    provider: providerId,
    max_results: body.max_results,
    search_type: body.search_type,
    country: body.country,
    language: body.language,
    time_range: body.time_range,
    offset: body.offset,
    domain_filter: body.domain_filter,
    content_options: body.content_options,
    provider_options: body.provider_options
  };

  // Batch C3: searchViaChat (tanpa searchConfig) menegakkan model
  // registry-nya lewat enforcementModel — klien tidak bisa menyuntik
  // model (coreBody tersanitasi, defaultModel dari registry).
  // Dedicated searchConfig hanya digerbangi disabled kanonik
  // 'search'; enabledModels kurasi tetap exempt.
  const searchLockKey = `websearch:${providerId}`;
  const gateOptions = !providerConfig && resolvedProvider.searchViaChat?.defaultModel
    ? { enforcementModel: resolvedProvider.searchViaChat.defaultModel }
    : { disabledGateModel: "search" };
  const credentialOptions = () => ({
    preferredConnectionId: resolvePinnedConnectionId(request.headers, body),
    ...gateOptions,
  });

  // No-auth providers (e.g. searxng) bypass credential lookup, tapi
  // cek disabled eksplisit dulu: bypass tidak boleh mengakali
  // disabledModels 'search'. Hanya permanentDenied yang memblokir;
  // hasil lain (virtual/null) mempertahankan bypass asal.
  if (resolvedProvider.noAuth) {
    const gate = await getProviderCredentials(
      providerId, new Set(), searchLockKey, credentialOptions());
    if (gate?.permanentDenied) {
      const denied = gate.permanentDenied;
      return errorResponse(denied.status, denied.message, null, denied.code);
    }
    log.info("AUTH", `\x1b[32m${providerId} no-auth mode\x1b[0m`);
    const result = await handleSearchCore({
      body: coreBody,
      provider: resolvedProvider,
      providerConfig,
      credentials: null,
      log
    });
    if (result.success) return result.response;
    return result.response;
  }

  // Credential + fallback loop
  const excludeConnectionIds = new Set();
  let lastError = null;
  let lastStatus = null;

  // Credential fallback: some search providers reuse the API key of a related
  // chat provider (e.g. ollama-search reuses the `ollama` chat key, zai-search
  // reuses the `glm` chat key). When the search provider has no own connection,
  // fall back to the linked provider's credentials.
  const fallbackProviderId = resolvedProvider.credentialFallback;

  // Lock scope searchLockKey (di atas): tanpa itu markAccountUnavailable
  // menulis lock akun `__all` yang di jalur credentialFallback ikut
  // mematikan kunci chat bersama. Kunci sama dibaca getProviderCredentials.

  while (true) {
    // Provider that actually owns the connection in use — differs from
    // providerId once we fall back, and error locks must be attributed to it.
    let credentialProviderId = providerId;
    let credentials = await getProviderCredentials(providerId, excludeConnectionIds, searchLockKey, credentialOptions());

    // Fall back to the related chat provider's credentials when this search
    // provider has none of its own (one key, chat + search). Hanya saat
    // null: permanentDenied (disabled/allowlist) TIDAK fallback —
    // disabled di provider asal tetap 403, tidak diakali lewat
    // provider terkait. Gate yang sama berlaku di provider fallback.
    if (!credentials && fallbackProviderId) {
      credentials = await getProviderCredentials(fallbackProviderId, excludeConnectionIds, searchLockKey, credentialOptions());
      if (credentials) {
        credentialProviderId = fallbackProviderId;
        log.info("AUTH", `\x1b[32m${providerId} reusing ${fallbackProviderId} credentials\x1b[0m`);
      }
    }

    if (!credentials || credentials.allRateLimited) {
      if (credentials?.permanentDenied) {
        const denied = credentials.permanentDenied;
        return errorResponse(denied.status, denied.message, null, denied.code);
      }
      if (credentials?.allRateLimited) {
        const errorMsg = lastError || credentials.lastError || "Unavailable";
        const status = lastStatus || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        log.warn("SEARCH", `[${providerId}] ${errorMsg} (${credentials.retryAfterHuman})`);
        return unavailableResponse(status, `[${providerId}] ${errorMsg}`, credentials.retryAfter, credentials.retryAfterHuman);
      }
      if (excludeConnectionIds.size === 0) {
        log.error("AUTH", `No credentials for provider: ${providerId}`);
        return errorResponse(HTTP_STATUS.BAD_REQUEST, `No credentials for provider: ${providerId}`);
      }
      log.warn("SEARCH", "No more accounts available", { provider: providerId });
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable");
    }

    log.info("AUTH", `\x1b[32mUsing ${providerId} account: ${credentials.connectionName}\x1b[0m`);

    const refreshedCredentials = await checkAndRefreshToken(providerId, credentials);

    const result = await handleSearchCore({
      body: coreBody,
      provider: resolvedProvider,
      providerConfig,
      credentials: refreshedCredentials,
      log,
      onCredentialsRefreshed: async (newCreds) => {
        await updateProviderCredentials(credentials.connectionId, {
          accessToken: newCreds.accessToken,
          refreshToken: newCreds.refreshToken,
          providerSpecificData: newCreds.providerSpecificData,
          testStatus: "active"
        });
      },
      onRequestSuccess: async () => {
        await clearAccountError(credentials.connectionId, credentials);
      }
    });

    if (result.success) return result.response;

    const { shouldFallback } = await markAccountUnavailable(credentials.connectionId, result.status, result.error, credentialProviderId, searchLockKey, null, result.errorCode || null);

    if (shouldFallback) {
      log.warn("AUTH", `Account ${credentials.connectionName} unavailable (${result.status}), trying fallback`);
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      continue;
    }

    return result.response;
  }
}
