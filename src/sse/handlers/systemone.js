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
import { getSettings, getCustomModels } from "@/lib/localDb";
import { getModelInfo } from "../services/model.js";
import { getKeyAccessContext, enforceKeyAccessResolved } from "../services/keyAccess.js";
import { handleSystemoneCore, validateSystemonePayload } from "open-sse/handlers/systemoneCore.js";
import REGISTRY from "open-sse/providers/registry/index.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import * as log from "../utils/logger.js";
import { checkAndRefreshToken } from "../services/tokenRefresh.js";
import { saveRequestUsage } from "@/lib/usageDb.js";
import { guardYurShieldNonChat } from "@/lib/yur/yurshield/integration.js";

/**
 * Handle System One (Jev) decision requests for the Next.js server.
 * Follows the same auth + account-fallback pattern as handleEmbeddings.
 *
 * @param {Request} request
 */
export async function handleSystemone(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    log.warn("SYSTEMONE", "Invalid JSON body");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  }

  const url = new URL(request.url);
  const modelStr = body.model;

  log.request("POST", `${url.pathname} | ${modelStr}`);

  // Log API key (masked)
  let apiKey = extractApiKey(request);
  if (apiKey) {
    log.debug("AUTH", `API Key: ${log.maskKey(apiKey)}`);
  } else {
    log.debug("AUTH", "No API key provided (local mode)");
  }

  // Enforce API key if enabled in settings
  const settings = await getSettings();
  // Resolve SELALU (walau requireApiKey mati): identitas usage hilir
  // wajib key valid pertama, bukan kandidat pertama yang bisa basi.
  // Tanpa key valid = null (lokal).
  const resolvedApiKey = apiKey ? await resolveValidApiKey(request) : null;
  if (settings.requireApiKey) {
    if (!apiKey) {
      log.warn("AUTH", "Missing API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    }
    if (!resolvedApiKey) {
      log.warn("AUTH", "Invalid API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
    }
  }
  apiKey = resolvedApiKey?.key || null;
  // YurRouter Fase 9 — rate limit /v1 per API key (hanya key valid; tanpa key = mode lokal).
  const rateLimited = await enforceV1RateLimit(request, { endpoint: "systemone" });
  if (rateLimited) return rateLimited;
  const quotaExceededRes = await enforceV1KeyQuota(request);
  if (quotaExceededRes) return quotaExceededRes;

  if (!modelStr) {
    log.warn("SYSTEMONE", "Missing model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  }
  if (body.state === undefined || body.state === null) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: state");
  }

  const modelInfo = await getModelInfo(modelStr);
  if (!modelInfo.provider) {
    log.warn("SYSTEMONE", "Invalid model format", { model: modelStr });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");
  }

  const { provider, model } = modelInfo;

  // Resolve optional custom-model upstreamModelId (e.g. Cloudflare decision models registered via /api/models/custom).
  let customUpstreamModelId = null;
  try {
    const entry = REGISTRY.find((r) => r.id === provider || r.alias === provider);
    const acceptedAliases = new Set([provider, entry?.id, entry?.alias, entry?.uiAlias, ...(entry?.aliases || [])].filter(Boolean));
    const customModels = await getCustomModels();
    const hit = customModels.find(
      (c) => c && c.type === "systemone" && acceptedAliases.has(c.providerAlias) && c.id === model
        && typeof c.upstreamModelId === "string" && c.upstreamModelId.trim()
    );
    if (hit) customUpstreamModelId = hit.upstreamModelId.trim();
  } catch {
    // DB unreadable: fall back to static registry metadata
  }

  const payloadError = validateSystemonePayload(body, provider, model);
  if (payloadError) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, payloadError);
  }

  // Per-key access control: checked before any credential lookup.
  const keyAccessDenied = await enforceKeyAccessResolved(await getKeyAccessContext(request), modelStr, provider, model);
  if (keyAccessDenied) return keyAccessDenied;

  // YurShield Batch 3: guard non-chat (mask state/questions/fields, blok
  // media/kredensial) sebelum dikirim ke provider.
  {
    const ysGuard = guardYurShieldNonChat({
      body,
      providerId: provider,
      model: `${provider}/${model}`,
      settings,
      request,
      source: "systemone",
    });
    if (ysGuard.blocked) return ysGuard.response;
    if (ysGuard.active && ysGuard.body) body = ysGuard.body;
  }

  if (modelStr !== `${provider}/${model}`) {
    log.info("ROUTING", `${modelStr} → ${provider}/${model}`);
  } else {
    log.info("ROUTING", `Provider: ${provider}, Model: ${model}`);
  }

  // Credential + fallback loop (mirrors handleEmbeddings)
  const excludeConnectionIds = new Set();
  let lastError = null;
  let lastStatus = null;

  while (true) {
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { preferredConnectionId: resolvePinnedConnectionId(request.headers, body) });

    // All accounts unavailable
    if (!credentials || credentials.allRateLimited) {
      if (credentials?.permanentDenied) {
        const denied = credentials.permanentDenied;
        return errorResponse(denied.status, denied.message, null, denied.code);
      }
      if (credentials?.allRateLimited) {
        const errorMsg = lastError || credentials.lastError || "Unavailable";
        const status = lastStatus || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        log.warn("SYSTEMONE", `[${provider}/${model}] ${errorMsg} (${credentials.retryAfterHuman})`);
        return unavailableResponse(status, `[${provider}/${model}] ${errorMsg}`, credentials.retryAfter, credentials.retryAfterHuman);
      }
      if (excludeConnectionIds.size === 0) {
        log.error("AUTH", `No credentials for provider: ${provider}`);
        return errorResponse(HTTP_STATUS.BAD_REQUEST, `No credentials for provider: ${provider}`);
      }
      log.warn("SYSTEMONE", "No more accounts available", { provider });
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable");
    }

    log.info("AUTH", `\x1b[32mUsing ${provider} account: ${credentials.connectionName}\x1b[0m`);

    const refreshedCredentials = await checkAndRefreshToken(provider, credentials);

    const result = await handleSystemoneCore({
      body,
      modelInfo: { provider, model, ...(customUpstreamModelId ? { upstreamModelId: customUpstreamModelId } : {}) },
      credentials: refreshedCredentials,
      log,
      onRequestSuccess: async () => {
        await clearAccountError(credentials.connectionId, credentials, model);
      }
    });

    if (result.success) {
      if (result.usage) {
        saveRequestUsage({
          provider,
          model,
          connectionId: credentials.connectionId,
          apiKey,
          endpoint: url.pathname,
          tokens: {
            ...result.usage,
            total_tokens: result.usage.prompt_tokens + result.usage.completion_tokens,
          },
          status: "success",
        }).catch(() => {});
      }
      return result.response;
    }

    // Error request-scoped nonRetryable (mis. Blocked URL: redirect refused):
    // kembalikan respons apa adanya tanpa mengunci akun atau mencoba akun lain.
    if (result.nonRetryable) {
      log.warn("SYSTEMONE", `[${provider}/${model}] ${result.error} (non-retryable)`);
      return result.response;
    }

    const { shouldFallback } = await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model, null, result.errorCode || null);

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
