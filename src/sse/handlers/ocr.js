import {
  getProviderCredentials, markAccountUnavailable, clearAccountError,
  extractApiKey, resolveValidApiKey,
} from "../services/auth.js";
import { enforceV1RateLimit } from "@/lib/yur/rateLimit.js";
import { enforceV1KeyQuota } from "@/lib/yur/keyQuota.js";
import { resolvePinnedConnectionId } from "@/lib/yur/connectionPin.js";
import { getSettings } from "@/lib/localDb";
import { AI_PROVIDERS, resolveProviderId } from "@/shared/constants/providers.js";
import { runOcr, OCR_MAX_BYTES } from "open-sse/handlers/ocrCore.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { proxyOptionsFromCredentials } from "@/shared/utils/ssrfGuard.js";
import * as log from "../utils/logger.js";
import { getKeyAccessContext, enforceKeyAccessProvider } from "../services/keyAccess.js";
import { guardYurShieldNonChatMedia } from "@/lib/yur/yurshield/integration.js";

// POST /v1/ocr — gaya Mistral {model:"provider/model", document:{...}}.
// Provider OCR OmniRoute (ocr-space/llamaparse/datalab/unstructured/nutrient),
// BYOK, hanya dipanggil eksplisit (tidak masuk auto-routing chat).
export async function handleOcr(request) {
  // Cap body sebelum parse: data-URL 10MB -> base64 ~13,4MB + overhead.
  const len = Number(request.headers.get("content-length") || 0);
  if (len > OCR_MAX_BYTES * 1.4 + 65536) {
    return errorResponse(413, "Document too large");
  }
  let body;
  try {
    // Baca stream dengan cap byte (chunked/CL bohong tidak bisa bypass).
    const cap = OCR_MAX_BYTES * 1.4 + 65536;
    const reader = request.body?.getReader();
    if (!reader) throw new Error("no body");
    const chunks = []; let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > cap) { await reader.cancel().catch(() => {}); return errorResponse(413, "Document too large"); }
      chunks.push(value);
    }
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  }
  const modelInput = body.model;
  if (!modelInput || typeof modelInput !== "string" || !modelInput.includes("/")) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: model (provider/model)");
  }
  const slash = modelInput.indexOf("/");
  const providerId = resolveProviderId(modelInput.slice(0, slash)) || modelInput.slice(0, slash);
  const model = modelInput.slice(slash + 1);
  const provider = AI_PROVIDERS[providerId];
  if (!provider?.ocrConfig) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, `Provider ${providerId} does not support OCR`);
  }
  if (provider.ocrConfig.models?.length && !provider.ocrConfig.models.includes(model)) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, `Unknown OCR model ${model} for ${providerId} (valid: ${provider.ocrConfig.models.join(", ")})`);
  }

  const apiKey = extractApiKey(request);
  const settings = await getSettings();
  if (settings.requireApiKey) {
    if (!apiKey) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    if (!(await resolveValidApiKey(request))) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
  }
  const rateLimited = await enforceV1RateLimit(request, { endpoint: "ocr" });
  if (rateLimited) return rateLimited;
  const quotaExceeded = await enforceV1KeyQuota(request, { countRequest: true });
  if (quotaExceeded) return quotaExceeded;
  const keyAccessCtx = await getKeyAccessContext(request);
  const denied = await enforceKeyAccessProvider(keyAccessCtx, providerId, null, []);
  if (denied) return denied;

  // YurShield Batch 3: dokumen OCR adalah media — hanya provider trusted yang
  // boleh menerima; provider untrusted/bansos → 403 blocked_media.
  {
    const ysMedia = guardYurShieldNonChatMedia({
      providerId,
      model: `${providerId}/${model}`,
      settings,
      request,
      source: "ocr",
    });
    if (ysMedia.blocked) return ysMedia.response;
  }

  const lockKey = `ocr:${providerId}`;
  const exclude = new Set();
  let lastError = null, lastStatus = null;
  while (true) {
    // Batch C1: model asli ditegakkan allowlist/disabled-nya lewat
    // enforcementModel; kunci lock/karantina/rotasi tetap semu
    // ocr:<provider> (nol migrasi). Penolakan permanen di bawah
    // diteruskan apa adanya — nol upstream, nol lock.
    const credentials = await getProviderCredentials(providerId, exclude, lockKey, {
      preferredConnectionId: resolvePinnedConnectionId(request.headers, body),
      enforcementModel: model,
    });
    if (!credentials || credentials.allRateLimited) {
      if (credentials?.permanentDenied) {
        const denied = credentials.permanentDenied;
        return errorResponse(denied.status, denied.message, null, denied.code);
      }
      if (credentials?.allRateLimited) {
        return unavailableResponse(lastStatus || 503, `[${providerId}] ${lastError || credentials.lastError || "Unavailable"}`,
          credentials.retryAfter, credentials.retryAfterHuman);
      }
      if (exclude.size === 0) return errorResponse(HTTP_STATUS.BAD_REQUEST, `No credentials for provider: ${providerId}`);
      return errorResponse(lastStatus || 503, lastError || "All accounts unavailable");
    }
    try {
      const result = await runOcr({
        providerId, cfg: provider.ocrConfig, model,
        apiKey: credentials.apiKey || credentials.accessToken,
        document: body.document || {},
        proxyOptions: proxyOptionsFromCredentials(credentials),
        signal: request.signal,
      });
      await clearAccountError(credentials.connectionId, credentials, lockKey).catch(() => {});
      return Response.json(result);
    } catch (e) {
      const status = e.status || 502;
      if (status === 400 || status === 413) return errorResponse(status, e.message);
      // Error job/dokumen (timeout polling, no-text, 5xx upstream) bukan
      // kesalahan kredensial: jangan resubmit berbayar ke akun lain.
      if (![401, 403, 429].includes(status)) return errorResponse(status, `[${providerId}] ${e.message}`);
      lastError = e.message; lastStatus = status;
      const { shouldFallback } = await markAccountUnavailable(
        credentials.connectionId, status, e.message, providerId, lockKey, null, e.errorCode || null);
      if (!shouldFallback) return errorResponse(status, `[${providerId}] ${e.message}`);
      exclude.add(credentials.connectionId);
    }
  }
}
