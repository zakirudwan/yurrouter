// YurShield Batch 3 — integrasi chat/streaming/tool-call/combo/cache/logging/
// non-chat. Modul ini menyatukan:
// - gerbang aktivasi chat (hanya aktif bila kunci `yurshieldEnabled` ada
//   di settings dan bukan false; runtime nyata selalu punya kunci itu dari
//   settingsRepo, sedangkan mock test lama yang tidak mengenal YurShield
//   tidak terseret ke mode strict);
// - sesi per-request (WeakMap per objek body) yang menyimpan konteks mask,
//   canary, hasil planning, dan audit per percobaan;
// - planning policy (trust unknown untuk combo/smart, provider aktual
//   untuk direct) untuk keputusan cache bypass;
// - evaluasi per percobaan (trust/credentials/connectionId aktual), masking
//   body tanpa memutasi body asli, canary inject + deteksi echo, minimisasi;
// - guard non-chat (mask teks, blok media/binary, blok URL fetch invalid
//   setelah masking → blocked_fetch_url_invalid).

import {
  HEADER_OVERRIDE,
  DECISIONS,
  REASON_CODES,
} from "./constants.js";
import {
  normalizeYurShieldSettings,
  YURSHIELD_MINIMIZE_MODES,
} from "./settings.js";
import {
  evaluateYurShieldPolicy,
  yurShieldBlockedResponse,
  resolveRegistryBaseUrls,
} from "./policy.js";
import { resolveProviderTrust } from "./trust.js";
import { createYurShieldMaskContext } from "./masking.js";
import { recordYurShieldAudit, hashConnectionId } from "./audit.js";
import {
  extractYurShieldOverrideToken,
} from "./overrides.js";
import {
  deriveYurShieldCanaryId,
  injectCanaryIntoBody,
  detectCanaryEcho,
} from "./canary.js";
import { applyYurShieldContextBudget } from "./minimize.js";

const chatSessions = new WeakMap();

/**
 * Gerbang aktivasi YurShield untuk jalur chat/non-chat.
 * Hanya true bila `yurshieldEnabled` ada sebagai own-property dan bukan
 * `false`. Runtime nyata (settingsRepo) selalu mengisi semua 8 kunci;
 * mock test lama yang tidak menyebut kunci YurShield tetap berperilaku
 * seperti sebelumnya.
 */
export function isYurShieldChatActive(settings) {
  if (!settings || typeof settings !== "object") return false;
  if (!Object.prototype.hasOwnProperty.call(settings, "yurshieldEnabled")) return false;
  return settings.yurshieldEnabled !== false;
}

/** Alias eksplisit untuk pemanggil non-chat. */
export const isYurShieldActive = isYurShieldChatActive;

/** Hapus header override YurShield dari objek header (case-insensitive). */
export function stripYurShieldOverrideHeader(headers) {
  if (!headers || typeof headers !== "object") return headers;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === HEADER_OVERRIDE) delete headers[key];
  }
  return headers;
}

function extractOverrideFromClientRaw(clientRawRequest) {
  return extractYurShieldOverrideToken({ headers: clientRawRequest?.headers });
}

/** Resolusi trust untuk satu provider/koneksi (dipakai planning & non-chat). */
export function resolveYurShieldTrust({
  providerId = null,
  credentials = null,
  settings = null,
} = {}) {
  return resolveProviderTrust({
    providerId: typeof providerId === "string" ? providerId : "",
    credentials: credentials || null,
    registryBaseUrls: resolveRegistryBaseUrls(providerId),
    settings: normalizeYurShieldSettings(settings),
  });
}

function createEmptySessionCtx(nonce) {
  const ctx = createYurShieldMaskContext({ nonce });
  return ctx;
}

/** Gabungkan konteks policy ke ctx sesi (in-place, agar referensi stabil). */
function mergeIntoSessionCtx(session, ctx) {
  if (!ctx || !ctx.map || ctx.map.size === 0) return;
  const target = session.mergedCtx;
  if (!target || !target.map) {
    session.mergedCtx = ctx;
    return;
  }
  for (const [ph, original] of ctx.map.entries()) {
    if (!target.map.has(ph)) target.map.set(ph, original);
    if (!target.reverse.has(original)) target.reverse.set(original, ph);
    if (ph.length > target.maxPlaceholderLen) target.maxPlaceholderLen = ph.length;
  }
  for (const [type, count] of Object.entries(ctx.detectedCounts || {})) {
    if (!target.detectedCounts[type]) {
      target.detectedCounts[type] = 0;
      target.detectedTypes.push(type);
    }
    target.detectedCounts[type] += count;
  }
  target.maskedCount += ctx.maskedCount || 0;
  for (const [type, count] of Object.entries(ctx.counters || {})) {
    target.counters[type] = Math.max(target.counters[type] || 0, count);
  }
}

/**
 * Buat sesi YurShield untuk satu request chat.
 * Mengembalikan null bila YurShield tidak aktif (mock settings lama).
 */
export function createYurShieldChatSession({
  body,
  request = null,
  clientRawRequest = null,
  settings = null,
  modelStr = null,
  nonce = undefined,
  now = undefined,
  persistAudit = true,
} = {}) {
  if (!isYurShieldChatActive(settings)) return null;
  if (!body || typeof body !== "object") return null;
  const normalized = normalizeYurShieldSettings(settings);
  const overrideToken =
    extractYurShieldOverrideToken(request) || extractOverrideFromClientRaw(clientRawRequest);
  // Header override tidak boleh diteruskan/dilog sesudah diekstrak.
  if (clientRawRequest?.headers) stripYurShieldOverrideHeader(clientRawRequest.headers);

  const session = {
    active: true,
    body,
    request,
    clientRawRequest,
    modelStr,
    settings: normalized,
    rawSettings: settings,
    overrideToken: overrideToken || null,
    nonce: typeof nonce === "string" && nonce ? nonce : undefined,
    persistAudit: persistAudit !== false,
    now,
    mergedCtx: createEmptySessionCtx(nonce),
    planning: null,
    bypassCache: false,
    attempts: [],
    lastAttempt: null,
    lastDecision: null,
    lastTrust: null,
    lastAudit: null,
    canaryId: null,
    canaryEcho: null,
    overrideUsed: false,
  };
  chatSessions.set(body, session);
  return session;
}

/** Ambil sesi YurShield untuk objek body (null bila tidak ada). */
export function getYurShieldChatSession(body) {
  if (!body || typeof body !== "object") return null;
  return chatSessions.get(body) || null;
}

function recordPendingAudit(session, pendingAudit, canaryEcho = null, nowOverride = undefined) {
  if (!pendingAudit) return null;
  const entry = recordYurShieldAudit(
    { ...pendingAudit, canaryEcho },
    {
      now: typeof nowOverride === "number" ? nowOverride : session.now,
      persist: session.persistAudit,
    }
  );
  session.lastAudit = entry;
  return entry;
}

/**
 * Evaluasi planning (tanpa audit, tanpa konsumsi override).
 * Trust: provider aktual untuk direct, unknown untuk combo/smart.
 *
 * @returns {{ trust: object, decision: string, reasonCode: string,
 *             bypassCache: boolean }}
 */
export function planYurShieldChatRequest(
  session,
  { providerId = null, model = null, credentials = null, now = undefined } = {}
) {
  if (!session?.active) {
    return {
      trust: null,
      decision: DECISIONS.ALLOW,
      reasonCode: REASON_CODES.ALLOWED_CLEAN,
      bypassCache: false,
    };
  }
  const evalNow = typeof now === "number" ? now : session.now;
  const trust = resolveYurShieldTrust({
    providerId,
    credentials,
    settings: session.settings,
  });
  let decision = DECISIONS.ALLOW;
  let reasonCode = REASON_CODES.ALLOWED_CLEAN;
  try {
    const result = evaluateYurShieldPolicy({
      body: session.body,
      providerId,
      model,
      credentials,
      settings: session.settings,
      nonce: session.nonce,
      now: evalNow,
      overrideToken: null,
      request: null,
      deferAudit: true,
      minimization: "off",
    });
    decision = result.decision;
    reasonCode = result.reasonCode;
  } catch {
    decision = DECISIONS.BLOCKED;
    reasonCode = REASON_CODES.BLOCKED_SCAN_ERROR;
  }
  // Cache bypass:
  // - trusted → boleh cache (body mentah, tidak ada masking);
  // - sensitif/blocked → SELALU bypass;
  // - untrusted bersih → ikut setelan yurshieldBypassCache (default true).
  let bypassCache = false;
  if (trust.level !== "trusted") {
    if (decision !== DECISIONS.ALLOW) bypassCache = true;
    else bypassCache = session.settings.yurshieldBypassCache !== false;
  }
  session.planning = {
    trust,
    decision,
    reasonCode,
    bypassCache,
  };
  session.bypassCache = bypassCache;
  return session.planning;
}

/**
 * Evaluasi YurShield untuk satu percobaan (provider/koneksi aktual).
 * Tidak memutasi body asli. Mengembalikan keputusan + body siap kirim.
 */
export function evaluateYurShieldAttempt(
  session,
  {
    providerId = null,
    model = null,
    credentials = null,
    connectionId = null,
    apiKey = null,
    now = undefined,
  } = {}
) {
  if (!session?.active) {
    return {
      active: false,
      blocked: false,
      body: session?.body ?? null,
      ctx: null,
      trust: null,
      decision: DECISIONS.ALLOW,
      reasonCode: REASON_CODES.ALLOWED_CLEAN,
      pendingAudit: null,
      canaryId: null,
      minimization: "off",
      overrideUsed: false,
      clientRawRequest: session?.clientRawRequest || null,
    };
  }
  const evalNow = typeof now === "number" ? now : session.now;
  const trust = resolveYurShieldTrust({
    providerId,
    credentials,
    settings: session.settings,
  });

  // 1) Minimisasi konteks (opt-in) per trust aktual.
  const minimizeResult = applyYurShieldContextBudget(session.body, {
    settings: session.settings,
    trustLevel: trust.level,
    mode: session.settings.yurshieldMinimizeContext,
  });
  const minimization = YURSHIELD_MINIMIZE_MODES.includes(minimizeResult.mode)
    ? minimizeResult.mode
    : "off";

  // 2) Policy strict (masking, block, override). Audit ditunda agar
  //    canaryEcho bisa diisi dari respons aktual.
  const policyResult = evaluateYurShieldPolicy({
    body: minimizeResult.body,
    providerId,
    model,
    credentials,
    connectionId,
    settings: session.settings,
    nonce: session.nonce,
    now: evalNow,
    overrideToken: session.overrideToken,
    persistAudit: session.persistAudit,
    deferAudit: true,
    minimization,
  });

  const attempt = {
    providerId: providerId || null,
    model: model || null,
    connectionId: connectionId || credentials?.id || null,
    trust,
    decision: policyResult.decision,
    reasonCode: policyResult.reasonCode,
    overrideUsed: policyResult.overrideUsed === true,
    minimization,
    minimized: minimizeResult.changed === true,
    pendingAudit: policyResult.pendingAudit || null,
    canaryId: null,
    finalized: false,
  };
  if (policyResult.blocked) {
    attempt.audit = recordPendingAudit(session, attempt.pendingAudit, null, evalNow);
    attempt.finalized = true;
  }
  session.attempts.push(attempt);
  session.lastAttempt = attempt;
  session.lastDecision = policyResult.decision;
  session.lastTrust = trust.level;
  if (policyResult.overrideUsed) session.overrideUsed = true;

  if (policyResult.blocked) {
    return {
      active: true,
      blocked: true,
      decision: policyResult.decision,
      reasonCode: policyResult.reasonCode,
      trust,
      body: null,
      ctx: null,
      mergedCtx: session.mergedCtx,
      overrideUsed: policyResult.overrideUsed === true,
      result: policyResult,
      response: yurShieldBlockedResponse(policyResult.reasonCode),
      pendingAudit: attempt.pendingAudit,
      canaryId: null,
      minimization,
      attempt,
      clientRawRequest: session.clientRawRequest,
    };
  }

  // 3) Canary (opt-in, off by default) disisipkan ke body yang dikirim.
  let finalBody = policyResult.body;
  let canaryId = null;
  if (session.settings.yurshieldCanaryInject === true) {
    canaryId = deriveYurShieldCanaryId({
      providerId: providerId || "",
      connectionId: connectionId || credentials?.id || "",
      apiKey: apiKey || credentials?.apiKey || "",
      now: evalNow,
    });
    finalBody = injectCanaryIntoBody(finalBody, canaryId);
    attempt.canaryId = canaryId;
    session.canaryId = canaryId;
  }

  if (policyResult.ctx) mergeIntoSessionCtx(session, policyResult.ctx);

  // Salinan clientRawRequest untuk logging: body yang dikirim (bermask
  // bila untrusted), header override sudah dibuang.
  let attemptRawRequest = session.clientRawRequest;
  if (session.clientRawRequest && typeof session.clientRawRequest === "object") {
    const headers = session.clientRawRequest.headers
      ? { ...session.clientRawRequest.headers }
      : session.clientRawRequest.headers;
    stripYurShieldOverrideHeader(headers);
    attemptRawRequest = {
      ...session.clientRawRequest,
      body: finalBody,
      headers,
    };
  }

  return {
    active: true,
    blocked: false,
    decision: policyResult.decision,
    reasonCode: policyResult.reasonCode,
    trust,
    body: finalBody,
    ctx: policyResult.ctx || null,
    mergedCtx: session.mergedCtx,
    overrideUsed: policyResult.overrideUsed === true,
    result: policyResult,
    response: null,
    pendingAudit: attempt.pendingAudit,
    canaryId,
    minimization,
    attempt,
    clientRawRequest: attemptRawRequest,
  };
}

/**
 * Selesaikan audit satu percobaan yang sudah di-dispatch.
 * Bila canary aktif, deteksi echo di respons (non-stream: clone().text();
 * stream: TransformStream pass-through yang memindai byte tanpa buffer).
 * Mengembalikan Response (mungkin dibungkus wrapper pemindai).
 */
export async function finalizeYurShieldAttemptAudit({
  session,
  attempt,
  response = null,
  now = undefined,
} = {}) {
  if (!session || !attempt || !attempt.pendingAudit || attempt.finalized) {
    return response;
  }
  const evalNow = typeof now === "number" ? now : session.now;

  // Tanpa canary: catat langsung.
  if (!attempt.canaryId) {
    attempt.audit = recordPendingAudit(session, attempt.pendingAudit, null, evalNow);
    attempt.finalized = true;
    return response;
  }

  const canaryId = attempt.canaryId;
  const contentType = String(response?.headers?.get?.("content-type") || "").toLowerCase();
  const isStream = contentType.includes("text/event-stream");

  if (!response || !response.body) {
    attempt.audit = recordPendingAudit(session, attempt.pendingAudit, false, evalNow);
    attempt.finalized = true;
    return response;
  }

  if (!isStream) {
    let text = "";
    try {
      text = await response.clone().text();
    } catch {
      text = "";
    }
    const echoed = detectCanaryEcho(text, canaryId);
    attempt.audit = recordPendingAudit(session, attempt.pendingAudit, echoed, evalNow);
    attempt.finalized = true;
    session.canaryEcho = echoed;
    return response;
  }

  // Streaming: pindai byte sambil meneruskan chunk apa adanya.
  let found = false;
  let pending = "";
  const decoder = new TextDecoder();
  const scanStream = new TransformStream({
    transform(chunk, controller) {
      if (!found) {
        try {
          const text = pending + decoder.decode(chunk, { stream: true });
          if (detectCanaryEcho(text, canaryId)) {
            found = true;
            pending = "";
          } else {
            // Simpan ekor secukupnya untuk marker yang terbelah antar-chunk.
            pending = text.slice(-canaryId.length - 32);
          }
        } catch {
          /* scan gagal = anggap tidak echo */
        }
      }
      controller.enqueue(chunk);
    },
    flush() {
      if (!attempt.finalized) {
        attempt.audit = recordPendingAudit(session, attempt.pendingAudit, found, evalNow);
        attempt.finalized = true;
        session.canaryEcho = found;
      }
    },
  });
  const wrappedBody = response.body.pipeThrough(scanStream);
  return new Response(wrappedBody, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * Resolusi trust per model untuk aturan combo (trusted → untrusted dilarang).
 * Memakai trust percobaan yang sudah tercatat untuk model itu bila ada,
 * selain itu resolusi registry/eksplisit tanpa credentials.
 *
 * @returns {Promise<"trusted"|"bansos"|"unknown"|null>}
 */
export async function resolveYurShieldTrustForModel(session, modelStr, getModelInfo = null) {
  if (!session?.active || typeof modelStr !== "string" || !modelStr) return null;
  let providerId = modelStr.includes("/") ? modelStr.split("/")[0] || null : null;
  if (typeof getModelInfo === "function") {
    try {
      const info = await getModelInfo(modelStr);
      if (info?.provider) providerId = info.provider;
    } catch { /* pakai prefix mentah */ }
  }
  for (let i = session.attempts.length - 1; i >= 0; i -= 1) {
    const a = session.attempts[i];
    if (!a?.trust?.level) continue;
    if (a.model === modelStr) return a.trust.level;
    if (providerId && a.providerId === providerId) return a.trust.level;
  }
  const trust = resolveYurShieldTrust({
    providerId,
    credentials: null,
    settings: session.settings,
  });
  return trust?.level || null;
}

/**
 * Konteks unmask gabungan untuk sesi YurShield (referensi hidup: map diisi
 * per percobaan; pemanggil awal tetap melihat hasil akhir).
 */
export function getYurShieldUnmaskCtx(session) {
  if (!session?.active) return null;
  return session.mergedCtx || null;
}

/** Catat audit blokir non-chat / fetch invalid (metadata-only). */
export function recordYurShieldAuditForNonChat({
  providerId = null,
  model = null,
  credentials = null,
  connectionId = null,
  settings = null,
  decision = DECISIONS.BLOCKED,
  reasonCode = REASON_CODES.BLOCKED_SCAN_ERROR,
  detectedTypes = [],
  maskedCount = 0,
  overrideUsed = false,
  canaryEcho = null,
  minimization = "off",
  now = undefined,
  persistAudit = true,
} = {}) {
  if (!isYurShieldActive(settings)) return null;
  const trust = resolveYurShieldTrust({ providerId, credentials, settings });
  return recordYurShieldAudit(
    {
      mode: "strict",
      providerId: typeof providerId === "string" && providerId ? providerId : null,
      model: typeof model === "string" ? model : null,
      connectionIdHash: hashConnectionId(connectionId ?? credentials?.id ?? null),
      trust: trust.level,
      trustSource: trust.source,
      decision,
      reasonCode,
      detectedTypes,
      maskedCount,
      overrideUsed,
      canaryEcho,
      minimization: YURSHIELD_MINIMIZE_MODES.includes(minimization) ? minimization : "off",
    },
    { now, persist: persistAudit }
  );
}

/**
 * Guard non-chat berbasis body JSON: mask teks, blok media/kredensial sesuai
 * policy strict. Mengembalikan `{ active, allowed, blocked, body, ctx, ... }`.
 */
export function guardYurShieldNonChat({
  body,
  providerId = null,
  model = null,
  credentials = null,
  connectionId = null,
  settings = null,
  request = null,
  source = "nonchat",
  fetchUrl = false,
  now = undefined,
  persistAudit = true,
} = {}) {
  if (!isYurShieldActive(settings)) {
    return {
      active: false,
      allowed: true,
      blocked: false,
      source,
      body,
      ctx: null,
      result: null,
      response: null,
      reasonCode: null,
      overrideUsed: false,
      audit: null,
    };
  }
  // Audit ditunda agar keputusan final (termasuk validasi URL setelah masking)
  // tercatat sekali saja.
  const policyResult = evaluateYurShieldPolicy({
    body,
    providerId,
    model,
    credentials,
    connectionId,
    settings,
    request,
    now,
    persistAudit,
    deferAudit: true,
    minimization: "off",
  });

  let decision = policyResult.decision;
  let reasonCode = policyResult.reasonCode;
  let finalBody = policyResult.body;
  let blocked = policyResult.blocked === true;

  // Fetch URL harus tetap URL valid sesudah masking; placeholder di URL =
  // blocked_fetch_url_invalid (fail-closed).
  if (!blocked && fetchUrl) {
    const urlValue = finalBody?.url;
    let valid = typeof urlValue === "string" && urlValue.trim().length > 0;
    if (valid) {
      try {
        new URL(urlValue);
      } catch {
        valid = false;
      }
    }
    if (!valid) {
      blocked = true;
      decision = DECISIONS.BLOCKED;
      reasonCode = REASON_CODES.BLOCKED_FETCH_URL_INVALID;
      finalBody = null;
    }
  }

  const pending = policyResult.pendingAudit
    ? {
      ...policyResult.pendingAudit,
      decision,
      reasonCode,
    }
    : null;
  const audit = pending
    ? recordYurShieldAudit(pending, {
      now: typeof now === "number" ? now : undefined,
      persist: persistAudit !== false,
    })
    : null;

  if (blocked) {
    return {
      active: true,
      allowed: false,
      blocked: true,
      source,
      body: null,
      ctx: null,
      result: policyResult,
      audit,
      response: yurShieldBlockedResponse(reasonCode),
      reasonCode,
      overrideUsed: policyResult.overrideUsed === true,
    };
  }
  return {
    active: true,
    allowed: true,
    blocked: false,
    source,
    body: finalBody,
    ctx: policyResult.ctx || null,
    result: policyResult,
    audit,
    response: null,
    reasonCode,
    overrideUsed: policyResult.overrideUsed === true,
  };
}

/**
 * Apakah struktur body mengandung input media/binary (inlineData/fileData/
 * audio/image/file/dokumen) yang harus diblokir untuk provider untrusted.
 */
export function containsYurShieldMedia(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 64) return false;
  if (Array.isArray(value)) {
    return value.some((v) => containsYurShieldMedia(v, depth + 1));
  }
  for (const [k, v] of Object.entries(value)) {
    if (
      k === "inlineData" || k === "fileData" || k === "inline_data" || k === "file_data"
      || k === "image_url" || k === "input_image" || k === "image"
      || k === "audio" || k === "input_audio" || k === "audio_url"
      || k === "video" || k === "video_url" || k === "file" || k === "document" || k === "pdf"
    ) {
      if (v !== undefined && v !== null && v !== "") return true;
    }
    if (containsYurShieldMedia(v, depth + 1)) return true;
  }
  return false;
}

/**
 * Guard non-chat untuk media/binary (formData, file, dokumen OCR, audio).
 * Trust adalah satu-satunya pengecualian: provider trusted lokal masih boleh
 * menerima media; untrusted/bansos → 403 blocked_media.
 */
export function guardYurShieldNonChatMedia({
  providerId = null,
  model = null,
  credentials = null,
  connectionId = null,
  settings = null,
  source = "nonchat",
  now = undefined,
  persistAudit = true,
} = {}) {
  if (!isYurShieldActive(settings)) {
    return {
      active: false,
      allowed: true,
      blocked: false,
      source,
      response: null,
      reasonCode: null,
      trust: null,
      audit: null,
    };
  }
  const trust = resolveYurShieldTrust({ providerId, credentials, settings });
  if (trust.level === "trusted") {
    return {
      active: true,
      allowed: true,
      blocked: false,
      source,
      response: null,
      reasonCode: null,
      trust,
      audit: null,
    };
  }
  const audit = recordYurShieldAuditForNonChat({
    providerId,
    model,
    credentials,
    connectionId,
    settings,
    decision: DECISIONS.BLOCKED,
    reasonCode: REASON_CODES.BLOCKED_MEDIA,
    detectedTypes: ["MEDIA"],
    maskedCount: 0,
    overrideUsed: false,
    canaryEcho: null,
    minimization: "off",
    now,
    persistAudit,
  });
  return {
    active: true,
    allowed: false,
    blocked: true,
    source,
    response: yurShieldBlockedResponse(REASON_CODES.BLOCKED_MEDIA),
    reasonCode: REASON_CODES.BLOCKED_MEDIA,
    trust,
    audit,
  };
}
