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
import { getSettings } from "@/lib/localDb";
import { getModelInfo, getComboModels } from "../services/model.js";
import { getKeyAccessContext, enforceKeyAccess, comboAllowedPredicate } from "../services/keyAccess.js";
import { handleComboChat } from "open-sse/services/combo.js";
import { handleEmbeddingsCore } from "open-sse/handlers/embeddingsCore.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken, refreshConnectionCredentials } from "../services/tokenRefresh.js";
import { saveRequestUsage } from "@/lib/usageDb.js";
import { guardYurShieldNonChat } from "@/lib/yur/yurshield/integration.js";

function exactEmbeddingUsage(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.estimated === true) return null;
  const promptTokens = raw.prompt_tokens ?? raw.input_tokens;
  const completionTokens = raw.completion_tokens ?? raw.output_tokens ?? 0;
  const totalTokens = raw.total_tokens;
  if (!Number.isSafeInteger(promptTokens) || promptTokens <= 0 || completionTokens !== 0 || totalTokens !== promptTokens) return null;
  return { prompt_tokens: promptTokens, completion_tokens: 0, total_tokens: totalTokens };
}

/**
 * Handle embeddings request for the SSE/Next.js server.
 * Follows the same auth + fallback pattern as handleChat.
 *
 * @param {Request} request
 */
export async function handleEmbeddings(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    log.warn("EMBEDDINGS", "Invalid JSON body");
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
  const rateLimited = await enforceV1RateLimit(request, { endpoint: "embeddings" });
  if (rateLimited) return rateLimited;
  const quotaExceededRes = await enforceV1KeyQuota(request);
  if (quotaExceededRes) return quotaExceededRes;

  if (!modelStr) {
    log.warn("EMBEDDINGS", "Missing model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  }

  if (!body.input) {
    log.warn("EMBEDDINGS", "Missing input");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: input");
  }

  // Per-key access control: requested target, before combo expansion
  // (same gate as TTS/image). An allowed combo grants its members when
  // reached through the combo; a restricted key without the combo is
  // denied before any credential lookup or upstream call.
  const keyAccessCtx = await getKeyAccessContext(request);
  const keyAccessDenied = await enforceKeyAccess(keyAccessCtx, modelStr);
  if (keyAccessDenied) return keyAccessDenied;

  // YurShield Batch 3: guard non-chat (mask teks, blok media/kredensial).
  {
    const ysModelInfo = await getModelInfo(modelStr).catch(() => null);
    const ysGuard = guardYurShieldNonChat({
      body,
      providerId: ysModelInfo?.provider || null,
      model: modelStr,
      settings,
      request,
      source: "embeddings",
    });
    if (ysGuard.blocked) return ysGuard.response;
    if (ysGuard.active && ysGuard.body) body = ysGuard.body;
  }

  const ctx = {
    request,
    apiKey,
    url,
    preferredConnectionId: resolvePinnedConnectionId(request.headers, body),
  };

  // Combo expansion: model may be a combo name → run fallback/round-robin
  // across models (same machinery as TTS/image). Rate limit, quota and
  // auth above run once per request, never per seat.
  // Only a plain combo name enters this branch: cross-modality virtual
  // combos (auto/image, auto/tts, auto/free, quotaShared-*) resolve to
  // chat/media members and must keep the single-model 400 here instead of
  // expanding into embeddings seats.
  const isPlainComboName = typeof modelStr === "string"
    && !modelStr.includes("/")
    && !modelStr.startsWith("quotaShared-");
  // Defense-in-depth (chat pattern): nested combo-refs re-check the key's
  // allow list during expansion, not only at the enforceKeyAccess gate.
  const comboAllowed = isPlainComboName ? await comboAllowedPredicate(keyAccessCtx) : null;
  const comboModels = isPlainComboName
    ? await getComboModels(modelStr, { isComboAllowed: comboAllowed || undefined })
    : null;
  if (comboModels) {
    const comboStrategies = settings.comboStrategies || {};
    const comboStrategy = comboStrategies[modelStr]?.fallbackStrategy || settings.comboStrategy || "fallback";
    const comboStickyLimit = settings.comboStickyRoundRobinLimit;
    log.info("EMBEDDINGS", `Combo "${modelStr}" with ${comboModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
    return handleComboChat({
      body,
      models: comboModels,
      handleSingleModel: (b, m) => handleSingleModelEmbeddings(b, m, ctx),
      log,
      comboName: modelStr,
      comboStrategy,
      comboStickyLimit,
      // Capability auto-switch reorders by chat capabilities (vision/tools);
      // embeddings seats must keep combo order.
      autoSwitch: false,
    });
  }

  return handleSingleModelEmbeddings(body, modelStr, ctx);
}

async function handleSingleModelEmbeddings(body, modelStr, ctx) {
  const { apiKey, url, preferredConnectionId } = ctx;
  const modelInfo = await getModelInfo(modelStr);
  if (!modelInfo.provider) {
    log.warn("EMBEDDINGS", "Invalid model format", { model: modelStr });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");
  }

  const { provider, model } = modelInfo;

  if (modelStr !== `${provider}/${model}`) {
    log.info("ROUTING", `${modelStr} → ${provider}/${model}`);
  } else {
    log.info("ROUTING", `Provider: ${provider}, Model: ${model}`);
  }

  // Credential + fallback loop (mirrors handleChat)
  const excludeConnectionIds = new Set();
  let lastError = null;
  let lastStatus = null;

  while (true) {
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { preferredConnectionId });

    // All accounts unavailable
    if (!credentials || credentials.allRateLimited) {
      if (credentials?.permanentDenied) {
        const denied = credentials.permanentDenied;
        return errorResponse(denied.status, denied.message, null, denied.code);
      }
      if (credentials?.allRateLimited) {
        const errorMsg = lastError || credentials.lastError || "Unavailable";
        const status = lastStatus || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        log.warn("EMBEDDINGS", `[${provider}/${model}] ${errorMsg} (${credentials.retryAfterHuman})`);
        return unavailableResponse(status, `[${provider}/${model}] ${errorMsg}`, credentials.retryAfter, credentials.retryAfterHuman);
      }
      if (excludeConnectionIds.size === 0) {
        log.error("AUTH", `No credentials for provider: ${provider}`);
        return errorResponse(HTTP_STATUS.BAD_REQUEST, `No credentials for provider: ${provider}`);
      }
      log.warn("EMBEDDINGS", "No more accounts available", { provider });
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable");
    }

    log.info("AUTH", `\x1b[32mUsing ${provider} account: ${credentials.connectionName}\x1b[0m`);

    const refreshedCredentials = await checkAndRefreshToken(provider, credentials);

    const result = await handleEmbeddingsCore({
      body: { ...body, model: `${provider}/${model}` },
      modelInfo: { provider, model },
      credentials: refreshedCredentials,
      log,
      // Bound gate DB (adopsi DB + persist CAS) untuk retry 401.
      refreshConnectionCredentials,
      onCredentialsRefreshed: async (newCreds) => {
        await updateProviderCredentials(credentials.connectionId, {
          ...newCreds,
          existingProviderSpecificData: credentials.providerSpecificData,
          testStatus: "active"
        });
      },
      onRequestSuccess: async () => {
        await clearAccountError(credentials.connectionId, credentials, model);
      }
    });

    if (result.success) {
      const usage = exactEmbeddingUsage(result.usage);
      if (usage) {
        saveRequestUsage({
          provider,
          model,
          connectionId: credentials.connectionId,
          apiKey,
          endpoint: url.pathname,
          tokens: usage,
          status: "success",
        }).catch(() => {});
      }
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
