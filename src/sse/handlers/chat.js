import "open-sse/index.js";

import {
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError,
  extractApiKey,
  resolveValidApiKey,
} from "../services/auth.js";
import { handleAntigravityQuotaError, clearAntigravityStrikes } from "../services/antigravityQuota.js";
import { getSettings } from "@/lib/localDb";
import { resolvePinnedConnectionId } from "@/lib/yur/connectionPin.js";
import { getModelInfo, getComboModels, getComboExpansion } from "../services/model.js";
import { handleChatCore } from "open-sse/handlers/chatCore.js";
import { DEFAULT_HEADROOM_URL } from "@/lib/headroom/detect";
import { getTransform as getPxpipeTransform } from "@/lib/pxpipe/loader.js";
import { ensurePxpipeReady } from "@/lib/pxpipe/boot.js";
import { appendPxpipeEvent } from "@/lib/pxpipe/events.js";
import { appendCompressionShadowEvent } from "@/lib/yur/compressionShadowEvents.js";
import { randomUUID } from "node:crypto";
import { errorResponse, unavailableResponse, errorResponseWithComboDiagnostics, attachComboDiagnostics } from "open-sse/utils/error.js";
import {
  createComboInvocationId,
  startComboTrace,
  recordSkippedTargets,
  getComboTrace,
  deleteComboTrace,
  summarizeSkippedTargets,
} from "open-sse/services/comboDecisionTrace.js";
import { upstreamResponseHeaders } from "open-sse/utils/upstreamHeaders.js";
import { hasNoReplay } from "open-sse/utils/noReplay.js";
import { handleComboChat, handleFusionChat, detectRequiredCapabilities } from "open-sse/services/combo.js";
import { augmentModelsWithCapacityAdapter, withCapacityAdapterStripping, getActiveAdapterStrategy } from "open-sse/services/capacityAdapter.js";
import { handleBypassRequest } from "open-sse/utils/bypassHandler.js";
import { HTTP_STATUS, MAX_MODEL_NAME_LENGTH } from "open-sse/config/runtimeConfig.js";
import { detectFormatByEndpoint } from "open-sse/translator/formats.js";
import { resolveSessionIdentity } from "open-sse/utils/sessionManager.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken, refreshConnectionCredentials } from "../services/tokenRefresh.js";
import { getProjectIdForConnection } from "open-sse/services/projectId.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";
import { getKeyAccessContext, enforceKeyAccess, filterAdapterModels, comboAllowedPredicate } from "../services/keyAccess.js";
import { resolveSmartChoice } from "../services/systemoneRouter.js";
import { enforceV1RateLimit, estimateChatTokens } from "@/lib/yur/rateLimit.js";
import { enforceV1KeyQuota } from "@/lib/yur/keyQuota.js";
import { maskRequestBody, setMaskContext, getMaskContext } from "@/lib/yur/piiMasking.js";
import { triggerAutoPromote } from "@/lib/yur/autoPromote.js";
import { isEnabled as isYurFeatureEnabled } from "@/lib/yur/featureFlags.js";
import { filterMaskedModelStrings, validateConnectionPin } from "@/lib/yur/scanGuard.js";
import {
  createYurShieldChatSession,
  getYurShieldChatSession,
  planYurShieldChatRequest,
  evaluateYurShieldAttempt,
  finalizeYurShieldAttemptAudit,
  resolveYurShieldTrustForModel,
  getYurShieldUnmaskCtx,
} from "@/lib/yur/yurshield/integration.js";

// Scan2/4: strict pin hanya panggilan internal (symbol tidak bisa
// dipalsukan klien). Field strict dari eksternal — termasuk dashboard
// BasicChat (auth-skip saja, BUKAN internal) — diabaikan/dibuang;
// pin OmniRoute non-strict (header/preferredConnectionId) tetap lama.
function strictPinOf(body, clientRawRequest) {
  if (!clientRawRequest?.[INTERNAL_CALL]) return null;
  if (body?.strictPreferredConnectionId === null
    || body?.strictPreferredConnectionId === undefined) return null;
  return validateConnectionPin(body.strictPreferredConnectionId);
}

// Enforcement masking KANONIK: string mentah saja bisa dilewati alias
// model ("fakealias" -> provx/fake-1) dan prefix node ("px/fake-1" ->
// node-px/fake-1), jadi tiap kandidat diresolusi getModelInfo dulu dan
// dicek dalam bentuk mentah + kanonik provider/model. Nama combo
// (provider null) dipertahankan — anggotanya disaring di ekspansi/
// nested, dan choke point handleSingleModelChat menjaga sisanya.
// Map tak terbaca = fail-open (perilaku routing lama).
async function filterMaskedMembers(models) {
  try {
    const { getMaskingStatusMapSync } = await import("@/lib/db/index.js");
    const maskingMap = getMaskingStatusMapSync();
    const kept = [];
    const dropped = [];
    const suspect = [];
    for (const m of models || []) {
      const candidates = [m];
      try {
        const info = await getModelInfo(m);
        if (info?.provider && info?.model) candidates.push(`${info.provider}/${info.model}`);
      } catch { /* resolusi gagal = cek bentuk mentah saja */ }
      const r = filterMaskedModelStrings(candidates, maskingMap);
      if (r.dropped.length) dropped.push(m);
      else {
        kept.push(m);
        if (r.suspect.length) suspect.push(m);
      }
    }
    return { kept, dropped, suspect };
  } catch {
    return { kept: [...models], dropped: [], suspect: [] };
  }
}

/** Cek palsu/quarantined untuk kandidat yang SUDAH kanonik. */
async function isMaskingBlocked(candidates) {
  try {
    const { getMaskingStatusMapSync } = await import("@/lib/db/index.js");
    return filterMaskedModelStrings(candidates, getMaskingStatusMapSync()).dropped.length > 0;
  } catch {
    return false;
  }
}

async function allowMaskedDirectEnabled() {
  try {
    const { getRoutingConfig } = await import("@/lib/yur/routingConfig.js");
    return (await getRoutingConfig())?.allowMaskedDirect === true;
  } catch {
    return false;
  }
}

function maskingQuarantineResponse(modelStr, diagnostics = null) {
  const message = `Model "${modelStr}" terkarantina masking (palsu) — scan ulang / lepas manual dari halaman Scan`;
  if (diagnostics) {
    return errorResponseWithComboDiagnostics(
      HTTP_STATUS.FORBIDDEN,
      message,
      diagnostics,
      null,
      "model_masking_quarantine",
    );
  }
  return errorResponse(
    HTTP_STATUS.FORBIDDEN,
    message,
    null,
    "model_masking_quarantine",
  );
}

/**
 * Diagnostik terminal combo untuk target yang dilewati SEBELUM dispatch
 * (masking/key rule) — melengkapi jejak comboDecisionTrace tanpa mengubah
 * bentuk error yang sudah ada.
 */
function preDispatchComboDiagnostics(traceId, { comboName, strategy, poolSize, terminalReason, attemptOrder = [] }) {
  const trace = traceId ? getComboTrace(traceId) : null;
  const attempts = Array.isArray(attemptOrder) ? attemptOrder : [];
  return {
    comboName: comboName || null,
    strategy: strategy || null,
    poolSize: Number.isFinite(poolSize) ? poolSize : 0,
    attempted: attempts.length,
    attemptOrder: attempts,
    terminalReason,
    skippedTargets: summarizeSkippedTargets(trace),
  };
}

function pinnedUnavailableResponse() {
  return errorResponse(
    409,
    "Akun terpin tidak tersedia untuk scan ini",
    null,
    "pinnedConnectionUnavailable",
  );
}

/**
 * Fase C (item 28+30) — saring model menurut aturan routing key
 * (maxPower / allowTiers). Power dibaca dari tangga (loadLadderEntries);
 * model yang tidak ada di tangga = fail-open (boleh — jangan blokir
 * model yang tak dikenal). Identitas dikanonikalisasi (alias ag/… →
 * antigravity/…) supaya cocok dengan kunci tangga.
 * @returns {Promise<{kept: string[], dropped: {model, reason}[]}>}
 */
async function filterModelsByKeyRules(models, rules) {
  if (!rules || (rules.maxPower === undefined && !rules.allowTiers?.length)) {
    return { kept: [...models], dropped: [] };
  }
  let powerByModel = new Map();
  try {
    const { loadLadderEntries } = await import("@/lib/yur/ladder.js");
    const { canonicalProviderId } = await import("@/sse/services/comboSteps.js");
    const entries = await loadLadderEntries().catch(() => []);
    for (const e of entries || []) {
      powerByModel.set(e.modelStr, e.power);
      const [p, ...rest] = String(e.modelStr).split("/");
      powerByModel.set(`${canonicalProviderId(p)}/${rest.join("/")}`, e.power);
    }
  } catch { /* tangga gagal dibaca = fail-open semua */ }
  const { tierOfPower } = await import("@/lib/yur/scorer.js");
  const kept = [];
  const dropped = [];
  for (const m of models) {
    let power = powerByModel.get(m);
    if (power === undefined) {
      try {
        const info = await getModelInfo(m);
        if (info?.provider && info.model) power = powerByModel.get(`${info.provider}/${info.model}`);
      } catch { /* abaikan */ }
    }
    if (power === undefined) { kept.push(m); continue; }
    if (rules.maxPower !== undefined && power > rules.maxPower) {
      dropped.push({ model: m, reason: `power ${power} > maxPower ${rules.maxPower}` });
      continue;
    }
    if (rules.allowTiers?.length && !rules.allowTiers.includes(tierOfPower(power))) {
      dropped.push({ model: m, reason: `tingkat ${tierOfPower(power)} tidak diizinkan key ini` });
      continue;
    }
    kept.push(m);
  }
  return { kept, dropped };
}

/**
 * YurRouter Fase F (item 32) — hook chaos mode. SATU titik logis
 * (dipanggil dari tiap cabang dispatch di handleChat, sesudah auth +
 * resolusi combo/key, sebelum model mana pun dipanggil): bila chaos
 * aktif untuk combo/key request ini, kembalikan respons sintetis
 * TANPA memanggil upstream sama sekali. Fail-open: hook gagal = null
 * (request jalan normal). Pencatatan memakai source='chaos' langsung
 * ke rollup — BUKAN via recordModelFailure — supaya chaos tidak
 * menambah consecutiveFailures, memicu notifikasi, atau membuat model
 * dilewati routing.
 * @returns {Promise<Response|null>} respons sintetis, atau null bila chaos tidak aktif
 */
/**
 * M4 — notifikasi combo bermasalah dengan dedup seperti notify() di
 * modelHealth.js: SATU notifikasi aktif + SATU event webhook per combo
 * sampai pulih (lihat resolveComboTroubled). Tanpa ini setiap request
 * ke combo yang semua anggotanya tidak sehat mengirim webhook baru.
 * Fire-and-forget, fail-open.
 */
async function notifyComboTroubled({ comboName, members }) {
  const dedupKey = `combo|${comboName}|troubled`;
  try {
    const { findActiveNotification, createNotification } = await import("@/lib/db/index.js");
    const existing = await findActiveNotification(dedupKey);
    if (existing) return existing;
    const title = `Combo bermasalah: ${comboName}`;
    const message = `Semua anggota combo ${comboName} sedang tidak sehat (${members.join(", ")}). Routing tetap mencoba semua anggota (fail-open).`;
    const row = await createNotification({ kind: "combo_troubled", provider: "combo", model: comboName, title, message, dedupKey });
    const { emitYurEvent } = await import("@/lib/yur/webhookBus.js");
    emitYurEvent({
      event: "combo.troubled", kind: "combo_troubled", provider: "combo", model: comboName,
      title, message, status: "active", dedupKey,
    }).catch(() => {});
    return row;
  } catch {
    return null;
  }
}

/** Tutup notifikasi combo.troubled yang masih aktif (combo sudah pulih). */
async function resolveComboTroubled(comboName) {
  try {
    const { resolveNotifications } = await import("@/lib/db/index.js");
    await resolveNotifications({ provider: "combo", model: comboName, kind: "combo_troubled" });
  } catch { /* abaikan */ }
}

function chaosTargetOf(modelStr) {
  const [p, ...rest] = String(modelStr).split("/");
  return rest.length ? { provider: p, model: rest.join("/") } : { provider: "combo", model: String(modelStr) };
}

async function maybeRunChaos({ comboName, targets, comboStrategies, keyRules, sessionId, apiKey, startedAt, promptChars = null }) {
  try {
    const { getRoutingConfig } = await import("@/lib/yur/routingConfig.js");
    const chaos = await import("@/lib/yur/chaos.js");
    const routingCfg = await getRoutingConfig().catch(() => null);
    const resolved = chaos.resolveChaos({ config: routingCfg, comboName, comboStrategies, keyRules });
    if (!resolved.active) return null;
    const { scenario } = resolved;
    // M4: skenario `slow` menunda DULU — pencatatan di bawah mengukur
    // latensi SETELAH tunda, supaya latensi tidak underreported 3 detik.
    if (scenario === "slow") await chaos.sleep(chaos.CHAOS_SLOW_DELAY_MS);
    // M4: bila tidak ada target, jangan tulis sampel rollup
    // `provider="combo"` (bukan model nyata) — chaos tetap mengembalikan
    // respons sintetis seperti biasa.
    const targetList = targets?.length ? targets : [];
    // Satu sampel per target, source='chaos' (dikeluarkan dari agregasi
    // kesehatan item 19 + peringkat gratis item 14).
    try {
      const { recordHealthSample } = await import("@/lib/yur/healthCollector.js");
      const latencyMs = chaos.chaosDelayMs(scenario);
      for (const t of targetList) {
        await recordHealthSample({ provider: t.provider, model: t.model, ok: false, latencyMs: latencyMs || null, errorKind: `chaos:${scenario}`, source: "chaos" });
      }
    } catch { /* pencatatan chaos gagal = tetap kembalikan respons chaos */ }
    // Satu baris log routing (mode "chaos", strategi chaos:<skenario>).
    try {
      const { saveRoutingDecision } = await import("@/lib/db/index.js");
      const { hashApiKey } = await import("@/lib/yur/smartRouting.js");
      await saveRoutingDecision({
        mode: "chaos", sessionId,
        apiKeyHash: apiKey ? hashApiKey(apiKey) : "local",
        promptChars, score: null, tier: null,
        strategy: `chaos:${scenario}`,
        reasons: [`${resolved.reason} — respons sintetis, upstream tidak dipanggil`],
        steps: [{ type: "chaos", scenario, source: resolved.source }],
        chosenModel: comboName, actualModel: null,
        candidates: targetList.map((t) => ({ tier: null, model: `${t.provider}/${t.model}`, reason: "tidak dipanggil — chaos" })),
        escalations: null, outcome: "failed",
        latencyMs: Date.now() - (startedAt || Date.now()), costMicroUsd: null, judge: null,
      });
    } catch { /* log gagal = non-fatal */ }
    log.info("CHAT", `Chaos mode (${resolved.source}): "${comboName}" → skenario ${scenario} — upstream tidak dipanggil`);
    return chaos.buildChaosResponse(scenario);
  } catch {
    return null;
  }
}

/**
 * Handle chat completion request
 * Supports: OpenAI, Claude, Gemini, OpenAI Responses API formats
 * Format detection and translation handled by translator
 */
// Penanda panggilan internal in-process (probe/scan dashboard yang sudah
// login). Symbol tidak bisa dipalsukan lewat JSON/header klien.
export const INTERNAL_CALL = Symbol("yur-internal-call");
export async function handleChat(request, clientRawRequest = null, opts = null) {
  const chatStarted = Date.now();
  // U1 shadow: requestId UUID di-mint SEKALI per request klien;
  // attemptSeq naik tiap dispatch (combo/fallback/rotasi akun).
  // Pasangan ini kunci join event shadow <-> usageHistory.
  // SELALU aktif walau flag compressionShadow OFF (hanya snapshot/
  // event yang mati saat OFF) — disengaja untuk gate join.
  const requestCtx = { requestId: randomUUID(), attemptSeq: 0 };
  let body;
  try {
    body = await request.json();
  } catch {
    log.warn("CHAT", "Invalid JSON body");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  }

  // Tolak model non-string dan nama model > 512 karakter dari body.model atau
  // header X-Route-Model sebelum auth/DB/upstream (adaptasi OmniRoute 0a6415cf89).
  const rawModel = body?.model;
  if (rawModel !== undefined && rawModel !== null && typeof rawModel !== "string") {
    log.warn("CHAT", "Rejecting request with a non-string model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "model: Expected a string");
  }
  const requestedNames = [rawModel, request.headers.get("x-route-model")];
  if (requestedNames.some((name) => typeof name === "string" && name.length > MAX_MODEL_NAME_LENGTH)) {
    log.warn("CHAT", "Rejecting request with a model name that is too long");
    return errorResponse(
      HTTP_STATUS.BAD_REQUEST,
      `model: Expected at most ${MAX_MODEL_NAME_LENGTH} characters`,
    );
  }

  // Build clientRawRequest for logging (if not provided)
  if (!clientRawRequest) {
    const url = new URL(request.url);
    clientRawRequest = {
      endpoint: url.pathname,
      body,
      headers: Object.fromEntries(request.headers.entries())
    };
  }
  // Claude Code marks a 1M-context request as `<model>[1m]`; the marker matches
  // no combo, alias or provider/model pair, so it must not reach resolution.
  // The capability travels in the anthropic-beta header, forwarded as-is.
  const { model: modelStr, contextMarker } = stripModelContextMarker(body.model);
  if (contextMarker) body.model = modelStr;

  const session = resolveSessionIdentity({ headers: clientRawRequest?.headers, body });
  const sessionId = session?.sessionId || null;

  // Request summary is emitted as the unified "▶" line in chatCore (has fmt/thinking/account)

  // Log API key (masked)
  const authHeader = request.headers.get("Authorization");
  let apiKey = extractApiKey(request);
  if (authHeader && apiKey) {
    const masked = log.maskKey(apiKey);
    log.debug("AUTH", `API Key: ${masked}`);
  } else {
    log.debug("AUTH", "No API key provided (local mode)");
  }

  // Enforce API key if enabled in settings. Semua kandidat key
  // divalidasi (Bearer > x-api-key > x-goog > ?key): Bearer basi tidak
  // memblokir x-api-key valid (Claude Code 2.1.353).
  const settings = await getSettings();
  // Resolve SELALU (walau requireApiKey mati / panggilan internal):
  // identitas hilir — usage chatCore, hashApiKey shadow/combo/direct,
  // chaos, fairshare/pipeline, smart — wajib key valid pertama, bukan
  // kandidat pertama yang bisa basi. Tanpa key valid = null (lokal).
  const resolvedApiKey = apiKey ? await resolveValidApiKey(request) : null;
  if (settings.requireApiKey && !clientRawRequest?.[INTERNAL_CALL] && opts?.skipApiKeyAuth !== true) {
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

  // YurRouter Fase 9 — rate limit /v1 per API key (rpm + tpm estimasi).
  // Dijalankan SETELAH auth (hanya key valid yang di-limit; tanpa key =
  // mode lokal, tidak di-limit) dan SEBELUM bypass/combo agar semua trafik
  // /v1 terhitung. Dashboard/login tidak lewat sini.
  const rateLimited = await enforceV1RateLimit(request, {
    endpoint: "chat",
    estimatedTokens: estimateChatTokens(body),
  });
  if (rateLimited) return rateLimited;
  const quotaExceededRes = await enforceV1KeyQuota(request);
  if (quotaExceededRes) return quotaExceededRes;

  if (!modelStr) {
    log.warn("CHAT", "Missing model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  }

  // Internal = HANYA symbol INTERNAL_CALL (probe/scan). Dashboard
  // BasicChat memakai opts.skipApiKeyAuth: melewati cek API key saja,
  // masking + strict tetap berlaku seperti klien eksternal.
  const isInternalCall = !!clientRawRequest?.[INTERNAL_CALL];
  let strictPinId = null;
  try {
    strictPinId = strictPinOf(body, clientRawRequest);
  } catch (e) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, e?.message || "strictPreferredConnectionId tidak valid");
  }
  if (!isInternalCall && body && "strictPreferredConnectionId" in body) {
    body.strictPreferredConnectionId = undefined;
  }

  // Per-key access control: a restricted key may call only its listed combos and
  // models. Checked once on the requested target, before bypass, combo expansion
  // and any credential lookup; an allowed combo grants the members it routes to.
  const keyAccess = await getKeyAccessContext(request);
  const keyAccessDenied = await enforceKeyAccess(keyAccess, modelStr);
  if (keyAccessDenied) return keyAccessDenied;

  // YurShield Batch 3 — sesi per-request: gate aktivasi (kunci
  // `yurshieldEnabled` harus ada dan bukan false), ekstraksi + pembuangan
  // header override, dan keputusan planning untuk cache bypass. Bila
  // aktif, masking legacy PII di bawah dilewati (strict menang).
  const yurshieldSession = createYurShieldChatSession({
    body,
    request,
    clientRawRequest,
    settings,
    modelStr,
    persistAudit: opts?.persistYurShieldAudit !== false,
  });

  // Fase S (item 18) — masking PII (opt-in, default mati). Mutasi body
  // IN-PLACE supaya clientRawRequest.body (referensi sama) ikut termask:
  // log, judge, cache, dan upstream hanya melihat teks bermask. Peta
  // placeholder hidup di WeakMap per objek body (aman untuk request
  // bersamaan) dan diambil lagi di handleSingleModelChat untuk unmask
  // respons. Fail-open: masking gagal = lanjut tanpa mask.
  try {
    if (settings.piiMaskingEnabled && !yurshieldSession) {
      const piiCtx = maskRequestBody(body, settings.piiMaskingCustomPatterns);
      if (piiCtx) setMaskContext(body, piiCtx);
    }
  } catch { /* masking gagal = lanjut tanpa mask */ }

  // YurRouter Fase F (item 34) — kompresi konteks minimal (opt-in,
  // default MATI). SATU titik hook: tepat setelah masking PII, sebelum
  // dispatch (smart/combo/direct) — body dimutasi in-place seperti
  // masking, jadi clientRawRequest.body (referensi sama) ikut
  // terkompres dan semua jalur downstream melihat body yang sama.
  // Precedence: per-combo > per-key > global (lihat
  // resolveContextCompression). Fail-open: config/modul gagal dibaca
  // atau kompresi gagal = lanjut tanpa kompresi, request tidak mati.
  try {
    const { getRoutingConfig } = await import("@/lib/yur/routingConfig.js");
    const { resolveContextCompression, compressChatBody } = await import("@/lib/yur/contextCompression.js");
    const routingCfg = await getRoutingConfig().catch(() => null);
    const compression = resolveContextCompression({
      config: routingCfg,
      comboName: modelStr,
      comboStrategies: settings.comboStrategies,
      keyRules: keyAccess?.rules,
      // Header bypass token-saver mematikan kompresi konteks juga.
      headers: clientRawRequest?.headers || null,
    });
    if (compression.enabled) {
      const res = compressChatBody(body, compression);
      if (res.changed) {
        log.info("CHAT", `Kompresi konteks (${compression.source}/${compression.mode}): ${res.stats.charsBefore} → ${res.stats.charsAfter} karakter (~${res.stats.estTokensBefore} → ~${res.stats.estTokensAfter} token estimasi, ${res.stats.savedChars} dihemat)`);
      }
    }
  } catch { /* kompresi gagal = lanjut tanpa kompresi */ }

  // Bypass naming/warmup requests before combo rotation to avoid wasting rotation slots
  const userAgent = request?.headers?.get("user-agent") || "";
  const bypassResponse = handleBypassRequest(body, modelStr, userAgent, !!settings.ccFilterNaming);
  if (bypassResponse) return bypassResponse.response || bypassResponse;

  // YurRouter Fase 4 (worker A) — wiring pipeline: circuit breaker,
  // guardrails, response cache, fairshare, RTK, Persona. Semua flag
  // default OFF: bila tidak ada flag pipeline yang menyala, modul
  // pipeline tidak di-import sama sekali dan perilaku lama persis.
  // Guardrails/cache/RTK/Persona juga butuh opt-in per combo di
  // settings.comboStrategies[modelStr].pipeline; fairshare per API
  // key (settings.fairshare, default shadow); breaker per target.
  // Urutan: auth (di atas) → guardrails inbound → cache lookup →
  // fairshare → pilih target → breaker → RTK/Persona → dispatch →
  // guardrails outbound → cache store → metrics (ctx.finish).
  // YurShield planning: tentukan trust (provider aktual untuk direct,
  // unknown untuk combo/smart) dan apakah response cache harus di-bypass.
  if (yurshieldSession) {
    let ysPlanProvider = null;
    let ysPlanModel = null;
    try {
      const ysModelInfo = await getModelInfo(modelStr);
      ysPlanProvider = ysModelInfo?.provider || null;
      ysPlanModel = ysPlanProvider
        ? `${ysPlanProvider}/${ysModelInfo?.model || modelStr}`
        : null;
    } catch { /* resolusi gagal → trust unknown */ }
    planYurShieldChatRequest(yurshieldSession, {
      providerId: ysPlanProvider,
      model: ysPlanModel,
      credentials: null,
    });
  }

  let pipelineCtx = null;
  if (["circuitBreaker", "guardrails", "responseCache", "fairshare", "rtk", "persona", "gcf", "webExecutors", "promptCache"]
    .some((name) => isYurFeatureEnabled(name))) {
    try {
      const { beginChatPipeline } = await import("@/lib/yur/chatPipeline.js");
      pipelineCtx = beginChatPipeline({
        body,
        comboName: modelStr,
        comboStrategies: settings.comboStrategies,
        settings,
        apiKey,
        keyId: keyAccess?.keyId || (isYurFeatureEnabled("persona") ? (await import("../services/keyAccess.js").then(m=>m.getApiKeyIdentity(request)).catch(()=>null))?.keyId || null : null),
        stream: body.stream === true,
        headers: clientRawRequest?.headers || null,
        yurshieldBypassCache: yurshieldSession?.bypassCache === true,
      });
    } catch { pipelineCtx = null; /* pipeline gagal dimuat = perilaku lama */ }
  }
  if (pipelineCtx?.blocked) {
    return errorResponse(pipelineCtx.blocked.status, pipelineCtx.blocked.error);
  }
  if (pipelineCtx?.cacheHit) {
    log.info("CHAT", `Response cache hit untuk "${modelStr}" — upstream tidak dipanggil`);
    return pipelineCtx.cachedResponse();
  }
  const finishPipeline = async (res) => (pipelineCtx ? pipelineCtx.finish(res) : res);

  const requiredCapabilities = detectRequiredCapabilities(body);

  // YurRouter Fase 7 — Smart Routing (combo virtual auto/smart): klasifikasi
  // aturan + tangga power + eskalasi. Disuntik callModel agar tidak ada
  // import siklik ke handleChat dari modul routing.
  if (modelStr === "auto/smart") {
    if (strictPinId) return pinnedUnavailableResponse();
    // Fase F (item 32): chaos hook — sesudah auth/resolusi key,
    // sebelum smart routing memanggil model mana pun.
    const chaosResSmart = await maybeRunChaos({
      comboName: modelStr, targets: [chaosTargetOf(modelStr)],
      comboStrategies: settings.comboStrategies, keyRules: keyAccess?.rules,
      sessionId, apiKey, startedAt: chatStarted,
      promptChars: JSON.stringify(body?.messages || body?.input || "").length,
    });
    if (chaosResSmart) return chaosResSmart;
    const { handleSmartChat } = await import("@/lib/yur/smartRouting.js");
    return finishPipeline(await handleSmartChat({
      body,
      request,
      clientRawRequest,
      apiKey,
      sessionId,
      log,
      // M3: teruskan aturan key yang sudah dimuat (keyAccess.rules) supaya
      // judge + klasifikasi smart memakai konteks key yang benar.
      keyRules: keyAccess?.rules || null,
      yurshieldBypassCache: yurshieldSession?.bypassCache === true,
      callModel: (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, null, pipelineCtx, requestCtx, yurshieldSession),
    }));
  }

  // YurRouter Fase 7 — Shadow Mode: untuk request BUKAN auto/smart, rekam
  // apa yang AKAN dipilih smart routing vs yang benar-benar jalan.
  // Fire-and-forget (fail-open): tidak boleh memperlambat request.
  try {
    const { evaluateShadow, hashApiKey, SMART_COMBO } = await import("@/lib/yur/smartRouting.js");
    if (modelStr !== SMART_COMBO) {
      const shadowHeaders = {};
      try {
        if (typeof request?.headers?.entries === "function") {
          for (const [k, v] of request.headers.entries()) shadowHeaders[k.toLowerCase()] = v;
        }
      } catch { /* abaikan */ }
      evaluateShadow({
        body,
        actualModel: modelStr,
        sessionId,
        apiKeyHash: hashApiKey(apiKey),
        endpoint: clientRawRequest?.endpoint || "",
        headers: shadowHeaders,
      }).catch(() => {});
    }
  } catch { /* shadow gagal = non-fatal */ }

  // Check if model is a combo (has multiple models with fallback).
  // Fase C (item 22): nama combo polos (tanpa "/") di-ekspansi lewat
  // getComboExpansion — combo-ref diratakan, wildcard diresolusi; jejak
  // ekspansi dicatat ke log (item 23 mempersistensinya ke yurRoutingLog).
  // Nama berslash (auto/free, auto/image, auto/tts) tetap lewat
  // getComboModels (resolusi dinamis masing-masing).
  const comboAllowed = await comboAllowedPredicate(keyAccess);
  let comboModels = null;
  let comboExpansion = null;
  if (!modelStr.includes("/")) {
    comboExpansion = await getComboExpansion(modelStr, { isComboAllowed: comboAllowed || undefined });
    comboModels = comboExpansion?.members?.length ? comboExpansion.members : null;
    if (comboExpansion && !comboModels) {
      const why = (comboExpansion.warnings || []).join("; ") || "tidak ada anggota yang bisa dipakai";
      log.warn("CHAT", `Combo "${modelStr}" kosong setelah ekspansi: ${why}`);
      return errorResponse(HTTP_STATUS.BAD_REQUEST, `Combo "${modelStr}" tidak punya anggota yang bisa dipakai: ${why}`);
    }
    if (comboExpansion?.expansion?.length) {
      log.info("CHAT", `Combo "${modelStr}" ekspansi: ${comboExpansion.expansion.map((e) => `${e.via ? `${e.via} → ` : ""}${e.combo}`).join(", ")}`);
    }
    if (comboExpansion?.warnings?.length) {
      log.info("CHAT", `Combo "${modelStr}" peringatan ekspansi: ${comboExpansion.warnings.join("; ")}`);
    }
  } else {
    comboModels = await getComboModels(modelStr, { isComboAllowed: comboAllowed || undefined });
  }
  if (comboModels) {
    if (strictPinId) return pinnedUnavailableResponse();
    // Check for combo-specific strategy first, fallback to global
    const comboStrategies = settings.comboStrategies || {};
    const comboSpecificStrategy = comboStrategies[modelStr]?.fallbackStrategy;
    // Fase C (item 20): combo virtual quotaShared-* SELALU memakai
    // strategi quota-share (tidak ada setelan per-combo untuk combo
    // virtual; pilihan combo eksplisit tidak digerbang flag Routing).
    const comboStrategy = modelStr.startsWith("quotaShared-")
      ? "quota-share"
      : (comboSpecificStrategy || settings.comboStrategy || "fallback");
    // Jejak keputusan combo: hanya dibuat bila ada target yang dibuang
    // sebelum dispatch (jalur normal tanpa skip = nol alokasi trace).
    let comboTraceId = null;
    const ensureComboTrace = () => {
      if (!comboTraceId) {
        comboTraceId = createComboInvocationId();
        startComboTrace(comboTraceId, { strategy: comboStrategy, comboName: modelStr });
      }
      return comboTraceId;
    };
    let augmentedModels = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, settings), comboModels);
    const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m));
    // Scan2/4 D: anggota combo palsu/quarantined dibuang; semua
    // palsu = tolak. Probe/scan internal bypass (verifikasi ulang).
    if (!isInternalCall) {
      const masked = await filterMaskedMembers(augmentedModels);
      if (masked.dropped.length) {
        log.info("CHAT", `Combo "${modelStr}": buang anggota palsu/karantina [${masked.dropped.join(", ")}]`);
        recordSkippedTargets(ensureComboTrace(), "masking_quarantine", masked.dropped);
        if (!masked.kept.length) {
          const diagnostics = preDispatchComboDiagnostics(comboTraceId, {
            comboName: modelStr,
            strategy: comboStrategy,
            poolSize: comboModels.length,
            terminalReason: "all_targets_skipped",
          });
          deleteComboTrace(comboTraceId);
          return maskingQuarantineResponse(modelStr, diagnostics);
        }
        augmentedModels = masked.kept;
      }
    }
    // YurRouter Fase 6: lewati anggota combo yang sedang bermasalah
    // (mati / kuota habis / auth gagal / rate limit segar — lihat
    // modelHealth.isRoutable). Fail-open: bila semua tersaring, coba semua.
    let routableModels = augmentedModels;
    let healthSkipped = [];
    try {
      const { filterUnhealthyModels } = await import("@/lib/yur/modelHealth.js");
      routableModels = await filterUnhealthyModels(augmentedModels);
      healthSkipped = augmentedModels.filter((m) => !routableModels.includes(m));
      if (healthSkipped.length) {
        log.info("CHAT", `Combo "${modelStr}": lewati model bermasalah [${healthSkipped.join(", ")}]`);
        recordSkippedTargets(ensureComboTrace(), "availability", healthSkipped);
        // Fase D (item 36): SEMUA anggota combo tidak sehat -> combo
        // bermasalah (routing fail-open ke semua anggota). Satu event.
        if (healthSkipped.length >= augmentedModels.length && augmentedModels.length > 0) {
          // M4: dedup seperti notify() di modelHealth.js.
          notifyComboTroubled({ comboName: modelStr, members: healthSkipped }).catch(() => {});
        } else {
          // Sebagian anggota pulih -> tutup notifikasi troubled yang aktif.
          resolveComboTroubled(modelStr).catch(() => {});
        }
      } else {
        // Semua anggota sehat -> tutup notifikasi troubled yang aktif.
        resolveComboTroubled(modelStr).catch(() => {});
      }
    } catch { /* health gagal dibaca = coba semua */ }
    // Fase C (item 28+30): aturan routing key (maxPower/allowTiers) —
    // buang anggota yang key ini tidak boleh pakai. Bila semua terbuang,
    // tolak 403 (bukan fail-open ke model terlarang).
    let keyRuleDropped = [];
    if (keyAccess?.rules && (keyAccess.rules.maxPower !== undefined || keyAccess.rules.allowTiers?.length)) {
      const { kept, dropped } = await filterModelsByKeyRules(routableModels, keyAccess.rules);
      keyRuleDropped = dropped;
      if (dropped.length) {
        log.info("CHAT", `Combo "${modelStr}": aturan key "${keyAccess.keyName}" membuang [${dropped.map((d) => `${d.model} (${d.reason})`).join(", ")}]`);
        recordSkippedTargets(ensureComboTrace(), "key_rule", dropped.map((d) => d.model));
      }
      if (!kept.length) {
        const diagnostics = preDispatchComboDiagnostics(comboTraceId, {
          comboName: modelStr,
          strategy: comboStrategy,
          poolSize: comboModels.length,
          terminalReason: "all_targets_skipped",
        });
        deleteComboTrace(comboTraceId);
        return errorResponseWithComboDiagnostics(
          HTTP_STATUS.FORBIDDEN,
          `Key "${keyAccess.keyName}" tidak boleh memakai anggota combo "${modelStr}" (${dropped.map((d) => d.reason).join("; ")})`,
          diagnostics,
        );
      }
      routableModels = kept;
    }

    // Fase F (item 32): chaos hook — sesudah ekspansi combo + aturan
    // key, sebelum strategi/fusion/dispatch memanggil anggota mana pun.
    const chaosResCombo = await maybeRunChaos({
      comboName: modelStr, targets: routableModels.map(chaosTargetOf),
      comboStrategies: settings.comboStrategies, keyRules: keyAccess?.rules,
      sessionId, apiKey, startedAt: chatStarted,
      promptChars: JSON.stringify(body?.messages || body?.input || "").length,
    });
    if (chaosResCombo) return chaosResCombo;

    // Fase C (item 23): SEMUA combo menulis satu baris log (mode "combo")
    // — bukan cuma strategi baru. Satu request = satu baris (cabang
    // nested tidak mencatat sendiri). Perekam percobaan anggota untuk
    // steps + whyNot di route-explain.
    const comboStarted = Date.now();
    const comboAttempts = [];
    const recordAttempt = (res, model) => {
      comboAttempts.push({ model, ok: !!res?.ok, status: res?.status ?? null });
      return res;
    };
    let strategyPick = null;
    let effectiveComboStrategy = comboStrategy;
    let comboWinner = null;
    const recordComboDecision = async (comboRes) => {
      try {
        const { saveRoutingDecision } = await import("@/lib/db/index.js");
        const { hashApiKey } = await import("@/lib/yur/smartRouting.js");
        const promptText = JSON.stringify(body?.messages || body?.input || "");
        const isFreePool = modelStr === "auto/free";
        const strategy = isFreePool ? "free-pool" : (strategyPick ? comboStrategy : effectiveComboStrategy);
        const winner = comboWinner;
        // Alasan: strategi baru membawa reasons-nya; strategi lama
        // dirangkai dari urutan + apa yang dilewati (kesehatan / aturan
        // key / peringatan ekspansi).
        let reasons;
        if (strategyPick?.reasons?.length) reasons = [...strategyPick.reasons];
        else {
          reasons = [`${strategy}: urutan [${routableModels.join(", ")}]`];
          if (healthSkipped.length) reasons.push(`lewati model bermasalah: ${healthSkipped.join(", ")}`);
          if (keyRuleDropped.length) reasons.push(`aturan key membuang: ${keyRuleDropped.map((d) => `${d.model} (${d.reason})`).join(", ")}`);
          if (isFreePool) reasons.push("free-pool: anggota dinamis dari katalog free (provider berkoneksi aktif)");
          if (strategy === "fusion") reasons.push("fusion: panel paralel + judge — jawaban digabung");
        }
        if (comboExpansion?.warnings?.length) reasons.push(`peringatan ekspansi: ${comboExpansion.warnings.join("; ")}`);
        // Langkah: jalur ekspansi combo-ref + tiap percobaan anggota.
        const steps = [
          ...(comboExpansion?.expansion || []).map((e) => ({ type: "expand", combo: e.combo, via: e.via || null })),
          ...comboAttempts.map((a) => ({ type: "attempt", model: a.model, outcome: a.ok ? "success" : "failed", status: a.status })),
        ];
        // Alternatif + whyNot: strategi baru membawa whyNot-nya; sisanya
        // diturunkan dari percobaan (gagal / tidak dicoba).
        const attempted = new Map(comboAttempts.map((a) => [a.model, a]));
        let alternatives;
        if (strategyPick?.alternatives?.length) {
          alternatives = strategyPick.alternatives.map((a) => ({ tier: null, model: a.model, reason: a.whyNot }));
        } else {
          alternatives = routableModels
            .filter((m) => m !== winner)
            .map((m) => {
              const att = attempted.get(m);
              let reason;
              if (strategy === "fusion") reason = att && !att.ok ? `gagal di panel (HTTP ${att.status ?? "?"})` : "panel paralel — jawaban digabung judge";
              else if (att && !att.ok) reason = `dicoba dan gagal (HTTP ${att.status ?? "?"})`;
              else if (att?.ok) reason = "dicoba dan berhasil, tapi bukan pemenang";
              else reason = winner ? `tidak dicoba — ${winner} sudah menjawab` : "tidak dicoba";
              return { tier: null, model: m, reason };
            });
        }
        await saveRoutingDecision({
          mode: "combo", sessionId,
          apiKeyHash: apiKey ? hashApiKey(apiKey) : "local",
          promptChars: promptText.length, score: null, tier: null,
          strategy, reasons, steps,
          chosenModel: strategyPick?.ordered?.[0] || routableModels[0] || null,
          actualModel: winner || null,
          candidates: alternatives,
          escalations: null,
          outcome: winner ? "success" : (comboRes?.ok ? "success" : "failed"),
          latencyMs: Date.now() - comboStarted, costMicroUsd: null, judge: null,
        });
      } catch { /* log gagal = non-fatal */ }
    };

    if (comboStrategy === "fusion") {
      log.info("CHAT", `Combo "${modelStr}" with ${routableModels.length} models (strategy: fusion)`);
      const fusionRes = await handleFusionChat({
        body,
        models: routableModels,
        handleSingleModel: (b, m, isPanel) => {
          let cleanRawReq = clientRawRequest;
          if (isPanel && clientRawRequest) {
            const { tools, tool_choice, ...cleanBody } = clientRawRequest.body || {};
            cleanRawReq = { ...clientRawRequest, body: cleanBody };
          }
          return handleSingleModelChat(b, m, cleanRawReq, request, apiKey, null, pipelineCtx, requestCtx, yurshieldSession).then((res) => recordAttempt(res, m));
        },
        log,
        comboName: modelStr,
        judgeModel: comboStrategies[modelStr]?.judgeModel,
        tuning: comboStrategies[modelStr]?.fusionTuning,
      });
      const fusionFinal = await finishPipeline(fusionRes);
      await recordComboDecision(fusionFinal).catch(() => {});
      if (!fusionFinal.ok) {
        const diagnostics = preDispatchComboDiagnostics(comboTraceId, {
          comboName: modelStr,
          strategy: comboStrategy,
          poolSize: routableModels.length,
          attemptOrder: comboAttempts.map((a) => ({ target: a.model, status: a.status })),
          terminalReason: "all_failed",
        });
        deleteComboTrace(comboTraceId);
        return await attachComboDiagnostics(fusionFinal, diagnostics);
      }
      deleteComboTrace(comboTraceId);
      return fusionFinal;
    }

    const comboStickyLimit = settings.comboStickyRoundRobinLimit;
    const comboCfg = comboStrategies[modelStr] || {};
    // Fase C (item 24): strategi registry — strategi baru mengurutkan
    // ulang anggota combo (pick + alasan) SEBELUM handleComboChat; yang
    // lalu jalan dengan "fallback" mengikuti urutan itu. Strategi lama
    // tidak berubah. Alasan pick dicatat ke yurRoutingLog (mode "combo")
    // setelah eksekusi (item 23: SEMUA combo dicatat, bukan cuma baru).
    if (!["fallback", "round-robin", "smart", "fusion"].includes(comboStrategy)) {
      try {
        const { resolveComboStrategy } = await import("@/lib/yur/strategies.js");
        const resolved = await resolveComboStrategy(comboStrategy, routableModels, { source: "combo" });
        strategyPick = resolved.pick;
        effectiveComboStrategy = resolved.effectiveStrategy;
        if (strategyPick) {
          routableModels = resolved.ordered;
          log.info("CHAT", `Combo "${modelStr}" strategi ${comboStrategy}: urutan [${routableModels.join(", ")}] — ${strategyPick.reasons.join("; ")}`);
        }
      } catch (e) {
        log.warn("CHAT", `Combo "${modelStr}" strategi ${comboStrategy} gagal di-resolusi (${e?.message || e}) — pakai urutan apa adanya`);
      }
    }
    // Fase B: afinitas prompt-cache — hanya strategi fallback (strategi
    // lain punya urutannya sendiri: round-robin/smart/fusion/registry).
    // Prefix sama -> anggota combo yang sama di depan, supaya prompt
    // cache upstream tetap hangat. Nonaktif = urutan apa adanya.
    if (pipelineCtx?.config?.promptCache?.active && effectiveComboStrategy === "fallback") {
      try {
        const ordered = pipelineCtx.orderTargets(routableModels);
        if (ordered.length === routableModels.length) routableModels = ordered;
      } catch { /* afinitas gagal = urutan lama */ }
    }
    // Fase C (item 20): strategi quota-share — tiap percobaan model
    // mereservasi token pool secara atomik (fail-open bila gagal).
    let singleHandler = (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, null, pipelineCtx, requestCtx, yurshieldSession);
    if (strategyPick?.strategy === "quota-share" && !strategyPick.disabled) {
      try {
        const { withQuotaReservation } = await import("@/lib/yur/quotaPool.js");
        singleHandler = withQuotaReservation(singleHandler, { body, comboName: modelStr, log });
      } catch { /* pembungkus gagal dimuat = lanjut tanpa reservasi */ }
    }
    // Fase C (item 23): rekam tiap percobaan anggota (untuk steps/whyNot).
    const recordingHandler = (b, m) => singleHandler(b, m).then((res) => recordAttempt(res, m));
    log.info("CHAT", `Combo "${modelStr}" with ${routableModels.length} models (strategy: ${effectiveComboStrategy}${strategyPick ? `, pick: ${comboStrategy}` : ""}, sticky: ${comboStickyLimit})`);
    const comboRes = await handleComboChat({
      body,
      models: routableModels,
      piiUnmask: yurshieldSession ? getYurShieldUnmaskCtx(yurshieldSession) : (getMaskContext(body) || null),
      resolveYurShieldTrust: yurshieldSession
        ? (m) => resolveYurShieldTrustForModel(yurshieldSession, m, getModelInfo)
        : null,
      handleSingleModel: withCapacityAdapterStripping(
        recordingHandler,
        adapterAdded
      ),
      log,
      comboName: modelStr,
      comboStrategy: effectiveComboStrategy,
      comboStickyLimit,
      sessionId,
      smartPolicy: comboCfg.smartPolicy || "smart",
      sessionSticky: comboCfg.sessionSticky !== false,
      confidenceThreshold: typeof comboCfg.confidenceThreshold === "number" ? comboCfg.confidenceThreshold : 0.8,
      resolveSmartChoice: effectiveComboStrategy === "smart"
        ? (b, m) => resolveSmartChoice({
            body: b,
            models: m,
            routerModel: comboCfg.routerModel,
            log,
          })
        : null,
      comboTraceId,
      comboDiagnostics: true,
      // Fase C (item 21): pemenang combo memicu evaluasi auto-promote
      // (fire-and-forget, di-throttle di autoPromote.js).
      onWin: (win) => { comboWinner = win.model || win.modelStr || comboWinner; triggerAutoPromote(win.comboName); },
    });
    deleteComboTrace(comboTraceId);
    const comboFinal = await finishPipeline(comboRes);
    await recordComboDecision(comboFinal).catch(() => {});
    return comboFinal;
  }

  // Fase C (item 23): model langsung juga menulis satu baris log
  // (strategi "direct") supaya route-explain jalan untuk semua jalur.
  // Satu request = satu baris: jalur combo di atas sudah mencatat, jadi
  // pencatatan di sini hanya untuk jalur model tunggal (termasuk
  // capacity-adapter, yang dicatat sebagai direct + catatan adapter).
  const recordDirectDecision = async ({ res, attempts = [], members = null, note = null }) => {
    try {
      const { saveRoutingDecision } = await import("@/lib/db/index.js");
      const { hashApiKey } = await import("@/lib/yur/smartRouting.js");
      const promptText = JSON.stringify(body?.messages || body?.input || "");
      const reasons = ["model diminta langsung oleh client — tanpa pemilihan router"];
      if (note) reasons.push(note);
      const steps = [
        { type: "direct", model: modelStr },
        ...attempts.map((a) => ({ type: "attempt", model: a.model, outcome: a.ok ? "success" : "failed", status: a.status })),
      ];
      const attempted = new Map(attempts.map((a) => [a.model, a]));
      const candidates = (members || [])
        .filter((m) => m !== modelStr)
        .map((m) => {
          const att = attempted.get(m);
          const reason = att && !att.ok ? `dicoba dan gagal (HTTP ${att.status ?? "?"})` : att?.ok ? "dicoba dan berhasil, tapi bukan pemenang" : "tidak dicoba — model sebelumnya sudah menjawab";
          return { tier: null, model: m, reason };
        });
      await saveRoutingDecision({
        mode: "live", sessionId, apiKeyHash: apiKey ? hashApiKey(apiKey) : "local",
        promptChars: promptText.length, score: null, tier: null,
        strategy: "direct", reasons, steps,
        chosenModel: modelStr, actualModel: modelStr,
        candidates,
        escalations: null,
        outcome: res?.ok ? "success" : "failed",
        latencyMs: Date.now() - chatStarted, costMicroUsd: null, judge: null,
      });
    } catch { /* log gagal = non-fatal */ }
  };

  // Single model request — may still switch to a capacity-adapter model if the
  // target lacks a capability the request needs (e.g. no vision, request has an image).
  // Fase C (item 28+30): aturan routing key (maxPower/allowTiers) untuk
  // model langsung — tolak 403 bila target melanggar (bukan fail-open).
  if (keyAccess?.rules && (keyAccess.rules.maxPower !== undefined || keyAccess.rules.allowTiers?.length)) {
    const { kept, dropped } = await filterModelsByKeyRules([modelStr], keyAccess.rules);
    if (!kept.length) {
      return errorResponse(HTTP_STATUS.FORBIDDEN, `Key "${keyAccess.keyName}" tidak boleh memakai model "${modelStr}" (${dropped.map((d) => d.reason).join("; ")})`);
    }
  }
  // Fase F (item 32): chaos hook — sesudah aturan key, sebelum model
  // langsung (atau capacity-adapter) dipanggil.
  const chaosResDirect = await maybeRunChaos({
    comboName: modelStr, targets: [chaosTargetOf(modelStr)],
    comboStrategies: settings.comboStrategies, keyRules: keyAccess?.rules,
    sessionId, apiKey, startedAt: chatStarted,
    promptChars: JSON.stringify(body?.messages || body?.input || "").length,
  });
  if (chaosResDirect) return chaosResDirect;
  // Scan2/4 D: request langsung model palsu = 403, kecuali config
  // allowMaskedDirect dibuka pemilik / probe internal.
  if (!isInternalCall) {
    const masked = await filterMaskedMembers([modelStr]);
    if (masked.dropped.length && !(await allowMaskedDirectEnabled())) {
      return maskingQuarantineResponse(modelStr);
    }
  }
  let soloAugmented = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter([modelStr], requiredCapabilities, settings), [modelStr]);
  // Scan2/4 D: adapter capacity palsu/quarantined dibuang (model asli
  // tetap — gerbang direct di atas yang memutuskan nasibnya, termasuk
  // allowMaskedDirect). Probe internal bypass seperti jalur lain.
  if (!isInternalCall && soloAugmented.length > 1) {
    const adapterCandidates = soloAugmented.filter((m) => m !== modelStr);
    const maskedAdapter = await filterMaskedMembers(adapterCandidates);
    if (maskedAdapter.dropped.length) {
      log.info("CHAT", `Capacity adapter: buang adapter palsu/karantina [${maskedAdapter.dropped.join(", ")}]`);
      soloAugmented = soloAugmented.filter((m) => !maskedAdapter.dropped.includes(m));
    }
  }
  if (strictPinId && soloAugmented.length > 1) return pinnedUnavailableResponse();
  if (soloAugmented.length > 1) {
    const adapterAdded = soloAugmented.filter((m) => m !== modelStr);
    log.info("CHAT", `Capacity adapter for [${[...requiredCapabilities].join(",")}] on "${modelStr}" → trying ${soloAugmented.join(", ")}`);
    const adapterAttempts = [];
    const adapterRes = await handleComboChat({
      body,
      models: soloAugmented,
      piiUnmask: yurshieldSession ? getYurShieldUnmaskCtx(yurshieldSession) : (getMaskContext(body) || null),
      resolveYurShieldTrust: yurshieldSession
        ? (m) => resolveYurShieldTrustForModel(yurshieldSession, m, getModelInfo)
        : null,
      handleSingleModel: withCapacityAdapterStripping(
        (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, null, pipelineCtx, requestCtx, yurshieldSession).then((res) => {
          adapterAttempts.push({ model: m, ok: !!res?.ok, status: res?.status ?? null });
          return res;
        }),
        adapterAdded
      ),
      log,
      comboName: modelStr,
      comboStrategy: getActiveAdapterStrategy(requiredCapabilities, settings)
    });
    const adapterFinal = await finishPipeline(adapterRes);
    await recordDirectDecision({
      res: adapterFinal, attempts: adapterAttempts, members: soloAugmented,
      note: `capacity adapter (${[...requiredCapabilities].join(",")}): ${modelStr} → [${soloAugmented.join(", ")}]`,
    }).catch(() => {});
    return adapterFinal;
  }

  const directRes = await handleSingleModelChat(body, modelStr, clientRawRequest, request, apiKey, contextMarker ? `${modelStr.slice(modelStr.indexOf("/") + 1)}[${contextMarker}]` : null, pipelineCtx, requestCtx, yurshieldSession);
  const directFinal = await finishPipeline(directRes);
  await recordDirectDecision({ res: directFinal }).catch(() => {});
  return directFinal;
}

/**
 * Handle single model chat request
 */
async function handleSingleModelChat(body, modelStr, clientRawRequest = null, request = null, apiKey = null, requestedModel = null, pipelineCtx = null, requestCtx = null, yurshieldSession = null) {
  const ysSession = yurshieldSession || getYurShieldChatSession(body);
  const ysUnmaskCtx = () =>
    (ysSession ? getYurShieldUnmaskCtx(ysSession) : null) || getMaskContext(body) || null;
  const modelInfo = await getModelInfo(modelStr);

  // If provider is null, this might be a combo name - check and handle
  if (!modelInfo.provider) {
    // Fase C (item 22): cabang combo NESTED memakai resolver yang sama
    // (getComboExpansion) — siklus/kedalaman dijaga di resolver, bukan
    // di dua tempat. Keputusan akses dibuat pada target luar; di sini
    // ekspansi tetap memakai predikat key supaya ref ke combo yang
    // tidak diizinkan tidak lolos lewat jalur nested.
    const nestedKeyAccess = await getKeyAccessContext(request);
    const nestedAllowed = await comboAllowedPredicate(nestedKeyAccess);
    const nestedExpansion = modelStr.includes("/")
      ? null
      : await getComboExpansion(modelStr, { isComboAllowed: nestedAllowed || undefined });
    const comboModels = nestedExpansion
      ? (nestedExpansion.members.length ? nestedExpansion.members : null)
      : await getComboModels(modelStr, { isComboAllowed: nestedAllowed || undefined });
    if (nestedExpansion && !comboModels) {
      const why = (nestedExpansion.warnings || []).join("; ") || "tidak ada anggota yang bisa dipakai";
      log.warn("CHAT", `Combo "${modelStr}" kosong setelah ekspansi: ${why}`);
      return errorResponse(HTTP_STATUS.BAD_REQUEST, `Combo "${modelStr}" tidak punya anggota yang bisa dipakai: ${why}`);
    }
    if (comboModels) {
      let nestedStrictPin = null;
      try { nestedStrictPin = strictPinOf(body, clientRawRequest); } catch { nestedStrictPin = null; }
      if (nestedStrictPin) return pinnedUnavailableResponse();
      const chatSettings = await getSettings();
      // Check for combo-specific strategy first, fallback to global
      const comboStrategies = chatSettings.comboStrategies || {};
      const comboSpecificStrategy = comboStrategies[modelStr]?.fallbackStrategy;
      // Fase C (item 20): quotaShared-* selalu quota-share (lihat cabang utama).
      const comboStrategy = modelStr.startsWith("quotaShared-")
        ? "quota-share"
        : (comboSpecificStrategy || chatSettings.comboStrategy || "fallback");
      const requiredCapabilities = detectRequiredCapabilities(body);
      // Nested combo (a combo member that is itself a combo): the access decision
      // was made on the outer target; only drop adapter models the key may not call.
      const keyAccess = nestedKeyAccess;
      let nestedTraceId = null;
      const ensureNestedTrace = () => {
        if (!nestedTraceId) {
          nestedTraceId = createComboInvocationId();
          startComboTrace(nestedTraceId, { strategy: comboStrategy, comboName: modelStr });
        }
        return nestedTraceId;
      };
      let augmentedModels = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, chatSettings), comboModels);
      const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m));
      if (!clientRawRequest?.[INTERNAL_CALL]) {
        const masked = await filterMaskedMembers(augmentedModels);
        if (masked.dropped.length) {
          recordSkippedTargets(ensureNestedTrace(), "masking_quarantine", masked.dropped);
          if (!masked.kept.length) {
            const diagnostics = preDispatchComboDiagnostics(nestedTraceId, {
              comboName: modelStr,
              strategy: comboStrategy,
              poolSize: comboModels.length,
              terminalReason: "all_targets_skipped",
            });
            deleteComboTrace(nestedTraceId);
            return maskingQuarantineResponse(modelStr, diagnostics);
          }
          augmentedModels = masked.kept;
        }
      }
      // Fase C (item 28+30): aturan routing key juga di jalur nested.
      let nestedRoutable = augmentedModels;
      if (keyAccess?.rules && (keyAccess.rules.maxPower !== undefined || keyAccess.rules.allowTiers?.length)) {
        const { kept, dropped } = await filterModelsByKeyRules(augmentedModels, keyAccess.rules);
        if (dropped.length) {
          log.info("CHAT", `Combo "${modelStr}" (nested): aturan key "${keyAccess.keyName}" membuang [${dropped.map((d) => `${d.model} (${d.reason})`).join(", ")}]`);
          recordSkippedTargets(ensureNestedTrace(), "key_rule", dropped.map((d) => d.model));
        }
        if (!kept.length) {
          const diagnostics = preDispatchComboDiagnostics(nestedTraceId, {
            comboName: modelStr,
            strategy: comboStrategy,
            poolSize: comboModels.length,
            terminalReason: "all_targets_skipped",
          });
          deleteComboTrace(nestedTraceId);
          return errorResponseWithComboDiagnostics(
            HTTP_STATUS.FORBIDDEN,
            `Key "${keyAccess.keyName}" tidak boleh memakai anggota combo "${modelStr}" (${dropped.map((d) => d.reason).join("; ")})`,
            diagnostics,
          );
        }
        nestedRoutable = kept;
      }

      if (comboStrategy === "fusion") {
        log.info("CHAT", `Combo "${modelStr}" with ${nestedRoutable.length} models (strategy: fusion)`);
        const nestedFusionRes = await handleFusionChat({
          body,
          models: nestedRoutable,
          handleSingleModel: (b, m, isPanel) => {
            let cleanRawReq = clientRawRequest;
            if (isPanel && clientRawRequest) {
              const { tools, tool_choice, ...cleanBody } = clientRawRequest.body || {};
              cleanRawReq = { ...clientRawRequest, body: cleanBody };
            }
            return handleSingleModelChat(b, m, cleanRawReq, request, apiKey, null, pipelineCtx, requestCtx, ysSession);
          },
          log,
          comboName: modelStr,
          judgeModel: comboStrategies[modelStr]?.judgeModel,
          tuning: comboStrategies[modelStr]?.fusionTuning,
        });
        if (!nestedFusionRes.ok) {
          const diagnostics = preDispatchComboDiagnostics(nestedTraceId, {
            comboName: modelStr,
            strategy: comboStrategy,
            poolSize: nestedRoutable.length,
            terminalReason: "all_failed",
          });
          deleteComboTrace(nestedTraceId);
          return await attachComboDiagnostics(nestedFusionRes, diagnostics);
        }
        deleteComboTrace(nestedTraceId);
        return nestedFusionRes;
      }

      const comboStickyLimit = chatSettings.comboStickyRoundRobinLimit;
      const comboCfg = comboStrategies[modelStr] || {};
      const nestedSession = resolveSessionIdentity({ headers: clientRawRequest?.headers, body });
      const nestedSessionId = nestedSession?.sessionId || null;
      // Fase C (item 24): strategi baru juga mengurutkan di jalur nested
      // (tanpa pencatatan keputusan — log dimiliki cabang combo utama).
      let nestedEffectiveStrategy = comboStrategy;
      let nestedModels = nestedRoutable;
      let nestedPick = null;
      if (!["fallback", "round-robin", "smart", "fusion"].includes(comboStrategy)) {
        try {
          const { resolveComboStrategy } = await import("@/lib/yur/strategies.js");
          const resolved = await resolveComboStrategy(comboStrategy, nestedRoutable, { source: "combo" });
          nestedModels = resolved.ordered;
          nestedEffectiveStrategy = resolved.effectiveStrategy;
          nestedPick = resolved.pick;
          if (resolved.pick) log.info("CHAT", `Combo "${modelStr}" (nested) strategi ${comboStrategy}: urutan [${nestedModels.join(", ")}]`);
        } catch { /* gagal resolusi = urutan apa adanya */ }
      }
      // Fase C (item 20): reservasi kuota juga di jalur nested.
      let nestedHandler = (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, null, pipelineCtx, requestCtx, ysSession);
      if (nestedPick?.strategy === "quota-share" && !nestedPick.disabled) {
        try {
          const { withQuotaReservation } = await import("@/lib/yur/quotaPool.js");
          nestedHandler = withQuotaReservation(nestedHandler, { body, comboName: modelStr, log });
        } catch { /* lanjut tanpa reservasi */ }
      }
      log.info("CHAT", `Combo "${modelStr}" with ${nestedModels.length} models (strategy: ${nestedEffectiveStrategy}, sticky: ${comboStickyLimit})`);
      const nestedComboRes = await handleComboChat({
        body,
        models: nestedModels,
        piiUnmask: ysSession ? getYurShieldUnmaskCtx(ysSession) : (getMaskContext(body) || null),
        resolveYurShieldTrust: ysSession
          ? (m) => resolveYurShieldTrustForModel(ysSession, m, getModelInfo)
          : null,
        handleSingleModel: withCapacityAdapterStripping(
          nestedHandler,
          adapterAdded
        ),
        log,
        comboName: modelStr,
        comboStrategy: nestedEffectiveStrategy,
        comboStickyLimit,
        sessionId: nestedSessionId,
        smartPolicy: comboCfg.smartPolicy || "smart",
        sessionSticky: comboCfg.sessionSticky !== false,
        confidenceThreshold: typeof comboCfg.confidenceThreshold === "number" ? comboCfg.confidenceThreshold : 0.8,
        resolveSmartChoice: nestedEffectiveStrategy === "smart"
          ? (b, m) => resolveSmartChoice({
              body: b,
              models: m,
              routerModel: comboCfg.routerModel,
              log,
            })
          : null,
        comboTraceId: nestedTraceId,
        comboDiagnostics: true,
        // Fase C (item 21): pemenang combo (nested) juga memicu evaluasi.
        onWin: (win) => triggerAutoPromote(win.comboName),
      });
      deleteComboTrace(nestedTraceId);
      return nestedComboRes;
    }
    log.warn("CHAT", "Invalid model format", { model: modelStr });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");
  }

  const { provider, model } = modelInfo;

  // Scan2/4 D choke point: sesudah resolusi kanonik, SEMUA jalur
  // (direct alias/prefix, anggota combo/nested, smart, adapter) yang
  // sampai ke model palsu/quarantined ditolak di sini — filter daftar
  // di hulu membuang anggota combo lebih dulu supaya fallback jalan,
  // titik ini pertahanan terakhirnya. Bypass hanya probe internal
  // (symbol) atau config allowMaskedDirect pemilik.
  if (!clientRawRequest?.[INTERNAL_CALL]
    && await isMaskingBlocked([modelStr, `${provider}/${model}`])
    && !(await allowMaskedDirectEnabled())) {
    return maskingQuarantineResponse(modelStr);
  }

  // Session identity for account stickiness (Fase 2): the same CLI session
  // keeps the account it already used while that account stays healthy.
  const chatSession = resolveSessionIdentity({ headers: clientRawRequest?.headers, body });
  const chatSessionId = chatSession?.sessionId || null;

  // Extract userAgent from request
  const userAgent = request?.headers?.get("user-agent") || "";

  // Try with available accounts (fallback on errors)
  const excludeConnectionIds = new Set();
  // Exclusion proxy-pool per turn (9RouterX): pool hasil rotasi yang
  // sudah gagal turn ini tidak dipilih lagi fallback berikutnya.
  const excludedProxyPoolIds = new Set();
  let lastError = null;
  let lastStatus = null;
  let lastErrorCode = null;
  let lastHeaders = null;

  while (true) {
    let strictPinId = null;
    try { strictPinId = strictPinOf(body, clientRawRequest); } catch { strictPinId = null; }
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { requestedModel: requestedModel || model, sessionId: chatSessionId, preferredConnectionId: resolvePinnedConnectionId(request?.headers, body), strictPreferredConnectionId: strictPinId, excludeProxyPoolIds: excludedProxyPoolIds });

    // All accounts unavailable
    if (!credentials || credentials.allRateLimited) {
      if (credentials?.pinnedUnavailable) {
        const denied = credentials.pinnedUnavailable;
        log.warn("CHAT", `[${provider}/${model}] pin strict tidak tersedia [409 ${denied.code}] — nol rotasi`);
        return errorResponse(denied.status || 409, denied.message, null, denied.code);
      }
      // Penolakan permanen terkarantina: teruskan 403 + kode apa
      // adanya, tanpa 503/retry-after, upstream tidak dicoba lagi.
      if (credentials?.permanentDenied) {
        const denied = credentials.permanentDenied;
        log.warn("CHAT", `[${provider}/${model}] permanen ditolak [${denied.status} ${denied.code}] — terkarantina sampai config berubah`);
        return errorResponse(denied.status, denied.message, null, denied.code);
      }
      if (credentials?.allRateLimited) {
        const errorMsg = lastError || credentials.lastError || "Unavailable";
        const status = HTTP_STATUS.SERVICE_UNAVAILABLE;
        log.warn("CHAT", `[${provider}/${model}] ${errorMsg} (${credentials.retryAfterHuman})`);
        return unavailableResponse(status, `[${provider}/${model}] ${errorMsg}`, credentials.retryAfter, credentials.retryAfterHuman, lastHeaders, ysUnmaskCtx());
      }
      if (excludeConnectionIds.size === 0) {
        log.warn("AUTH", `No active credentials for provider: ${provider}`);
        return errorResponse(HTTP_STATUS.NOT_FOUND, `No active credentials for provider: ${provider}`);
      }
      log.warn("CHAT", "No more accounts available", { provider });
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable", lastHeaders, lastErrorCode, ysUnmaskCtx());
    }

    // Account selection shown in the unified "▶" line (acc:...)
    const refreshedCredentials = await checkAndRefreshToken(provider, credentials);

    // Ensure real project ID is available for providers that need it (P0 fix: cold miss)
    if ((provider === "antigravity" || provider === "gemini-cli") && !refreshedCredentials.projectId) {
      const pid = await getProjectIdForConnection(credentials.connectionId, refreshedCredentials.accessToken, provider);
      if (pid) {
        refreshedCredentials.projectId = pid;
        // Persist to DB in background so subsequent requests have it immediately
        updateProviderCredentials(credentials.connectionId, { projectId: pid }).catch(() => { });
      }
    }

    // YurShield Batch 3: evaluasi per percobaan dengan trust/credentials/
    // connectionId aktual. Body asli tidak dimutasi; body yang dikirim
    // adalah hasil masking/minimisasi/canary. Bila diblokir → 403
    // `yurshield_blocked` (audit sudah dicatat).
    const yurshieldAttempt = ysSession
      ? evaluateYurShieldAttempt(ysSession, {
          providerId: provider,
          model: `${provider}/${model}`,
          credentials: refreshedCredentials,
          connectionId: credentials.connectionId,
          apiKey:
            refreshedCredentials.apiKey ||
            refreshedCredentials.accessToken ||
            credentials.apiKey ||
            credentials.accessToken ||
            "",
        })
      : null;
    if (yurshieldAttempt?.blocked) {
      return yurshieldAttempt.response;
    }

    // Use shared chatCore
    const chatSettings = await getSettings();
    // PXPIPE self-heal: pipeline aktif tapi modul belum siap (install boot
    // gagal / baru dinyalakan) → picu install+load di latar, request ini
    // tetap fail-open tanpa kompresi. ensurePxpipeReady punya singleton +
    // cooldown kegagalan, jadi aman dipanggil per request.
    const pxpipeTransform = chatSettings.pxpipeEnabled ? await getPxpipeTransform() : null;
    if (chatSettings.pxpipeEnabled && !pxpipeTransform) {
      ensurePxpipeReady(chatSettings).catch(() => {});
    }
    const providerThinking = (chatSettings.providerThinking || {})[provider] || null;
    // Fase 4: SATU fungsi coba-satu-target (pipelineCtx.tryTarget) —
    // circuit breaker allow/record + RTK lalu Persona membungkus
    // dispatch ini; jalur single DAN combo sama-sama lewat sini
    // karena keduanya memanggil handleSingleModelChat. Tanpa
    // pipelineCtx (semua flag OFF) dispatch jalan persis seperti lama.
    const dispatchOnce = async (bodyForTarget, promptInjection = null) => handleChatCore({
      // U1 shadow: attempt baru tiap dispatch; flag default OFF
      // (threading requestId tetap jalan saat OFF, lihat di atas).
      requestId: requestCtx?.requestId || null,
      attemptSeq: requestCtx ? ++requestCtx.attemptSeq : null,
      compressionShadowEnabled: isYurFeatureEnabled("compressionShadow"),
      onCompressionShadowEvent: appendCompressionShadowEvent,
      promptInjection,
      body: { ...bodyForTarget, preferredConnectionId: undefined, strictPreferredConnectionId: undefined, model: `${provider}/${model}` },
      modelInfo: { provider, model },
      credentials: refreshedCredentials,
      log,
      // Untuk percobaan bermask, log hanya boleh melihat salinan yang sudah
      // bermask (header override YurShield sudah dibuang di salinan ini).
      clientRawRequest: yurshieldAttempt?.clientRawRequest || clientRawRequest,
      connectionId: credentials.connectionId,
      userAgent,
      apiKey,
      ccFilterNaming: !!chatSettings.ccFilterNaming,
      rtkEnabled: pipelineCtx?.rtkActive ? false : !!chatSettings.rtkEnabled,
      headroomEnabled: !!chatSettings.headroomEnabled,
      headroomUrl: chatSettings.headroomUrl || DEFAULT_HEADROOM_URL,
      headroomCompressUserMessages: !!chatSettings.headroomCompressUserMessages,
      headroomTimeoutMs: chatSettings.headroomTimeoutMs,
      cavemanEnabled: !!chatSettings.cavemanEnabled,
      cavemanLevel: chatSettings.cavemanLevel || "full",
      ponytailEnabled: !!chatSettings.ponytailEnabled,
      ponytailLevel: chatSettings.ponytailLevel || "full",
      customPromptEnabled: !!chatSettings.customPromptEnabled,
      customPrompt: chatSettings.customPrompt || "",
      // Fase S (item 18): konteks unmask respons (null bila masking mati
      // / tidak ada PII) — diambil dari WeakMap per objek body.
      piiUnmask: ysUnmaskCtx(),
      reaAllowEnabled: !!chatSettings.reaAllowEnabled,
      pxpipeEnabled: !!chatSettings.pxpipeEnabled,
      pxpipeMinChars: chatSettings.pxpipeMinChars,
      pxpipeTimeoutMs: chatSettings.pxpipeTimeoutMs,
      pxpipeTransform,
      onPxpipeEvent: appendPxpipeEvent,
      providerThinking,
      // Per-provider user overrides (custom headers / connect timeout) from settings
      providerOverrides: (chatSettings.providerOverrides || {})[provider] || null,
      // Detect source format by endpoint + body
      sourceFormatOverride: request?.url ? detectFormatByEndpoint(new URL(request.url).pathname, body) : null,
      // Pintu tunggal refresh bound-DB (single-flight + adopsi DB +
      // CAS persist) untuk retry 401 di chatCore; persist tidak lagi
      // lewat onCredentialsRefreshed tanpa CAS.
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
        // "Consecutive" strikes: a success clears the breaker for this pair.
        clearAntigravityStrikes(credentials.connectionId, model);
      }
    });
    let result = pipelineCtx
      ? await pipelineCtx.tryTarget(
        { targetKey: `${provider}/${model}`, modelIds: [modelStr], body: yurshieldAttempt?.body || body },
        dispatchOnce,
      )
      : await dispatchOnce(yurshieldAttempt?.body || body);

    // Tutup audit percobaan ini (canary echo dideteksi dari respons; stream
    // dibungkus scanner pass-through bila canary aktif).
    if (yurshieldAttempt?.attempt) {
      try {
        const finalizedResponse = await finalizeYurShieldAttemptAudit({
          session: ysSession,
          attempt: yurshieldAttempt.attempt,
          response: result?.response || null,
        });
        if (finalizedResponse && finalizedResponse !== result?.response) {
          result = { ...result, response: finalizedResponse };
        }
      } catch { /* audit gagal = respons tetap jalan */ }
    }

    // Breaker terbuka: akun TIDAK salah — jangan markAccountUnavailable,
    // langsung 503 supaya combo lanjut ke anggota berikutnya.
    if (result.breakerBlocked) {
      log.warn("CHAT", `[${provider}/${model}] circuit breaker terbuka — target dilewati`);
      return errorResponse(
        HTTP_STATUS.SERVICE_UNAVAILABLE,
        result.error,
        result.retryAfterMs > 0
          ? { "Retry-After": String(Math.ceil(result.retryAfterMs / 1000)) }
          : null,
      );
    }

    if (result.success) return result.response;

    // No-replay custom node ambigu: berhenti tanpa
    // markAccountUnavailable/cooldown dan tanpa akun berikut.
    if (hasNoReplay(result.response)) {
      log.warn("CHAT", `[${provider}/${model}] no-replay (${result.status}) — loop akun berhenti`);
      return result.response;
    }

    // Antigravity 409/429: refresh live quota to get exact resetAt before locking
    let quotaResetMs = null;
    let resetsAtMs = result.resetsAtMs;
    if (provider === "antigravity" && (result.status === 409 || result.status === 429)) {
      quotaResetMs = await handleAntigravityQuotaError(
        credentials.connectionId, result.status, model,
        refreshedCredentials.accessToken, credentials.providerSpecificData
      );
      if (quotaResetMs) resetsAtMs = quotaResetMs;
    }

    // Exhausted Antigravity model is blocked only in RAM cache until upstream resetAt.
    // Do not persist a modelLock_* for this path.
    const shouldFallback = provider === "antigravity" && quotaResetMs
      ? true
      : (await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model, resetsAtMs, result.errorCode || null)).shouldFallback;

    if (shouldFallback && strictPinId) {
      // Pin strict: upstream gagal = berhenti di akun itu, nol
      // fallback akun lain (hasil scan harus milik akun terpin).
      log.warn("FALLBACK", `⇄ ACC:${credentials.connectionName} UNAVAILABLE (${result.status}) — pin strict, tidak rotasi`);
      return result.response;
    }
    if (shouldFallback) {
      log.warn("FALLBACK", `⇄ ACC:${credentials.connectionName} UNAVAILABLE (${result.status}) → NEXT ACCOUNT`);
      excludeConnectionIds.add(credentials.connectionId);
      // Hanya pool hasil ROTASI yang di-exclude; binding per-koneksi/
      // single proxyPoolId tetap milik akunnya.
      if (credentials.providerSpecificData?.connectionProxyPoolRotated === true
        && credentials.providerSpecificData?.connectionProxyPoolId) {
        excludedProxyPoolIds.add(credentials.providerSpecificData.connectionProxyPoolId);
      }
      lastError = result.error;
      lastStatus = result.status;
      lastErrorCode = result.errorCode || null;
      lastHeaders = upstreamResponseHeaders(result.response?.headers);
      continue;
    }

    return result.response;
  }
}
