import {
  extractApiKey, resolveValidApiKey,
  getProviderCredentials, markAccountUnavailable,
} from "../services/auth.js";
import { enforceV1RateLimit } from "@/lib/yur/rateLimit.js";
import { enforceV1KeyQuota } from "@/lib/yur/keyQuota.js";
import { resolvePinnedConnectionId } from "@/lib/yur/connectionPin.js";
import { getSettings } from "@/lib/localDb";
import { getModelInfo, getComboModels } from "../services/model.js";
import { getKeyAccessContext, enforceKeyAccess } from "../services/keyAccess.js";
import { handleTtsCore } from "open-sse/handlers/ttsCore.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { handleComboChat } from "open-sse/services/combo.js";
import * as log from "../utils/logger.js";
import { guardYurShieldNonChat } from "@/lib/yur/yurshield/integration.js";

// Derived from providers.js: any TTS provider not noAuth requires stored credentials
const CREDENTIALED_PROVIDERS = new Set(
  Object.entries(AI_PROVIDERS)
    .filter(([, p]) => p.serviceKinds?.includes("tts") && !p.noAuth && p.ttsConfig?.authType !== "none")
    .map(([id]) => id)
);

export async function handleTts(request, opts = null) {
  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  }

  const url = new URL(request.url);
  const modelStr = body.model;
  const responseFormat = url.searchParams.get("response_format") || body.response_format || "mp3"; // mp3 (default) | json
  const language = body.language || ""; // Optional language hint (currently used by Gemini)
  const style = body.style || ""; // Optional style/voice instructions (e.g. Xiaomi MiMo)
  log.request("POST", `${url.pathname} | ${modelStr} | format=${responseFormat}${language ? ` | lang=${language}` : ""}`);

  const settings = await getSettings();
  if (settings.requireApiKey && opts?.internal !== true) {
    const apiKey = extractApiKey(request);
    if (!apiKey) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    const valid = await resolveValidApiKey(request);
    if (!valid) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
  }
  // YurRouter Fase 9 — rate limit /v1 per API key (hanya key valid; tanpa key = mode lokal).
  const rateLimited = await enforceV1RateLimit(request, { endpoint: "audio-speech" });
  if (rateLimited) return rateLimited;
  const quotaExceededRes = await enforceV1KeyQuota(request,{countRequest:true});
  if (quotaExceededRes) return quotaExceededRes;

  if (!modelStr) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  if (!body.input) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: input");

  // Per-key access control: requested target, before combo expansion.
  const keyAccessDenied = await enforceKeyAccess(await getKeyAccessContext(request), modelStr);
  if (keyAccessDenied) return keyAccessDenied;

  // YurShield Batch 3: guard non-chat (mask input teks, blok media/kredensial).
  {
    const ysModelInfo = await getModelInfo(modelStr).catch(() => null);
    const ysGuard = guardYurShieldNonChat({
      body,
      providerId: ysModelInfo?.provider || null,
      model: modelStr,
      settings,
      request,
      source: "tts",
    });
    if (ysGuard.blocked) return ysGuard.response;
    if (ysGuard.active && ysGuard.body) body = ysGuard.body;
  }

  // Combo expansion: model may be a combo name → run fallback/round-robin across models
  const comboModels = await getComboModels(modelStr);
  if (comboModels) {
    const comboStrategies = settings.comboStrategies || {};
    const comboStrategy = comboStrategies[modelStr]?.fallbackStrategy || settings.comboStrategy || "fallback";
    const comboStickyLimit = settings.comboStickyRoundRobinLimit;
    log.info("TTS", `Combo "${modelStr}" with ${comboModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
    return handleComboChat({
      body,
      models: comboModels,
      handleSingleModel: (b, m) => handleSingleModelTts(b, m, responseFormat, language, style, resolvePinnedConnectionId(request.headers, body)),
      log,
      comboName: modelStr,
      comboStrategy,
      comboStickyLimit,
    });
  }

  return handleSingleModelTts(body, modelStr, responseFormat, language, style, resolvePinnedConnectionId(request.headers, body));
}

async function handleSingleModelTts(body, modelStr, responseFormat, language, style, preferredConnectionId = null) {
  const modelInfo = await getModelInfo(modelStr);
  if (!modelInfo.provider) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");

  const { provider, model } = modelInfo;
  log.info("ROUTING", `Provider: ${provider}, Voice: ${model}`);

  // noAuth providers — no credential needed. Node openai-compatible
  // (YurRouter Fase 7: stub / endpoint OpenAI-format) punya API key +
  // baseUrl tersimpan, jadi diperlakukan sebagai credentialed seperti
  // jalur image (yang default-nya credentialed).
  if (!CREDENTIALED_PROVIDERS.has(provider) && !provider.startsWith("openai-compatible-")) {
    const result = await handleTtsCore({ provider, model, input: body.input, responseFormat, language, style });
    if (result.success) return result.response;
    return errorResponse(result.status || HTTP_STATUS.BAD_GATEWAY, result.error || "TTS failed");
  }

  // Credentialed providers — fallback loop (same pattern as embeddings)
  const excludeConnectionIds = new Set();
  let lastError = null;
  let lastStatus = null;

  while (true) {
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { preferredConnectionId });

    if (!credentials || credentials.allRateLimited) {
      if (credentials?.permanentDenied) {
        const denied = credentials.permanentDenied;
        return errorResponse(denied.status, denied.message, null, denied.code);
      }
      if (credentials?.allRateLimited) {
        const msg = lastError || credentials.lastError || "Unavailable";
        const status = lastStatus || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        return unavailableResponse(status, `[${provider}/${model}] ${msg}`, credentials.retryAfter, credentials.retryAfterHuman);
      }
      if (excludeConnectionIds.size === 0) {
        if (provider === "ollama-local") {
          const result = await handleTtsCore({ provider, model, input: body.input, credentials: null, responseFormat, language, style });
          if (result.success) return result.response;
          return errorResponse(result.status || HTTP_STATUS.BAD_GATEWAY, result.error || "TTS failed");
        }
        return errorResponse(HTTP_STATUS.BAD_REQUEST, `No credentials for provider: ${provider}`);
      }
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable");
    }

    log.info("AUTH", `\x1b[32mUsing ${provider} account: ${credentials.connectionName}\x1b[0m`);

    const result = await handleTtsCore({ provider, model, input: body.input, credentials, responseFormat, language, style, options: body });

    if (result.success) return result.response;

    const { shouldFallback } = await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model, null, result.errorCode || null);
    if (shouldFallback) {
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      continue;
    }
    return result.response || errorResponse(result.status, result.error);
  }
}
