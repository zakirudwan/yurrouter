// YurShield Batch 2 — mesin kebijakan: trust → masking → block/override/audit.
//
// Alur (strict, fail-closed):
// 1. Settings dinormalisasi (default: yurshieldEnabled true, mode strict).
// 2. Trust per percobaan di-resolve: default `unknown`; hanya loopback persis
//    / `local-device` (atau pernyataan eksplisit user) yang `trusted`.
// 3. Trusted → body mentah diteruskan, keputusan `allow`, reason
//    `allowed_trusted_local` / `allowed_trusted_explicit`.
// 4. Unknown / bansos → `maskRequestBodyForYurShield` (strict, non-mutasi):
//    - scan error / melebihi batas → blocked (`blocked_scan_error` /
//      `blocked_scan_limit`)
//    - credential → blocked `blocked_credential`; bila punya token override
//      valid (single-use, 5 menit) → diturunkan menjadi `masked` (data TETAP
//      bermask), `overrideUsed: true`
//    - media → blocked `blocked_media` (tidak bisa di-mask → override tidak
//      berlaku)
//    - ada yang dimask → `masked`
//    - bersih → `allow` + `allowed_clean`
// 5. Setiap keputusan dicatat ke audit metadata-only (tanpa isi prompt/secret).
//
// Kegagalan apa pun dari detektor/masking menjadi blocked (fail-closed).

import { PROVIDERS } from "../../../../open-sse/config/providers.js";
import { errorResponse, createErrorResult } from "../../../../open-sse/utils/error.js";
import {
  DECISIONS,
  REASON_CODES,
} from "./constants.js";
import { maskRequestBodyForYurShield, YurShieldScanError } from "./masking.js";
import {
  normalizeYurShieldSettings,
  isYurShieldEnabled,
  YURSHIELD_MINIMIZE_MODES,
} from "./settings.js";
import {
  resolveProviderTrust,
  collectRegistryBaseUrls,
} from "./trust.js";
import {
  hashConnectionId,
  recordYurShieldAudit,
} from "./audit.js";
import {
  consumeYurShieldOverride,
  extractYurShieldOverrideToken,
} from "./overrides.js";

export const YURSHIELD_BLOCKED_ERROR_CODE = "yurshield_blocked";
export const YURSHIELD_BLOCKED_STATUS = 403;

/**
 * Blok yang boleh diturunkan menjadi `masked` oleh override.
 * Media/scan error/limit TIDAK bisa diturunkan (tidak ada bentuk ter-mask
 * yang aman untuk media biner atau body yang gagal dipindai).
 */
export const YURSHIELD_MASKABLE_BLOCK_REASONS = Object.freeze([
  REASON_CODES.BLOCKED_CREDENTIAL,
]);

const BLOCK_MESSAGES = Object.freeze({
  [REASON_CODES.BLOCKED_CREDENTIAL]:
    "YurShield memblokir request: terdeteksi kredensial/secret ke provider tidak terpercaya (blocked_credential).",
  [REASON_CODES.BLOCKED_MEDIA]:
    "YurShield memblokir request: media/file tidak diizinkan ke provider tidak terpercaya (blocked_media).",
  [REASON_CODES.BLOCKED_SCAN_ERROR]:
    "YurShield memblokir request: pemindaian gagal (blocked_scan_error).",
  [REASON_CODES.BLOCKED_SCAN_LIMIT]:
    "YurShield memblokir request: melebihi batas ukuran pemindaian (blocked_scan_limit).",
  [REASON_CODES.BLOCKED_FETCH_URL_INVALID]:
    "YurShield memblokir request: URL fetch tidak valid setelah masking (blocked_fetch_url_invalid).",
  [REASON_CODES.BLOCKED_STRICT_OVERRIDE]:
    "YurShield memblokir request: override raw tidak diizinkan (blocked_strict_override).",
});

/** Pesan error publik (tanpa isi prompt/secret). */
export function yurShieldBlockedMessage(reasonCode) {
  return (
    BLOCK_MESSAGES[reasonCode] ||
    `YurShield memblokir request (${reasonCode || REASON_CODES.BLOCKED_SCAN_ERROR}).`
  );
}

/** Base URL registry provider untuk resolusi trust. */
export function resolveRegistryBaseUrls(providerId) {
  if (typeof providerId !== "string" || !providerId) return [];
  const entry = PROVIDERS[providerId];
  if (!entry) return [];
  const urls = collectRegistryBaseUrls(entry);
  // PROVIDERS[entry.id] adalah transport yang sudah di-flatten, jadi
  // baseUrl top-level sudah berbentuk `entry.baseUrl`.
  if (typeof entry.baseUrl === "string" && entry.baseUrl && !urls.includes(entry.baseUrl)) {
    urls.push(entry.baseUrl);
  }
  return urls;
}

/**
 * Aturan combo: trusted → untrusted TIDAK boleh fallback.
 * Semua transisi lain boleh (dengan masking tetap diterapkan ke untrusted).
 */
export function canFallbackYurShieldTrust(fromTrust, toTrust) {
  if (fromTrust === "trusted" && toTrust !== "trusted") return false;
  return true;
}

/** Error terstruktur (selalu membawa errorCode eksplisit `yurshield_blocked`). */
export function buildYurShieldBlockedError(reasonCode) {
  return {
    status: YURSHIELD_BLOCKED_STATUS,
    errorCode: YURSHIELD_BLOCKED_ERROR_CODE,
    reasonCode: reasonCode || REASON_CODES.BLOCKED_SCAN_ERROR,
    message: yurShieldBlockedMessage(reasonCode),
  };
}

/** Response 403 siap kirim (code wire `yurshield_blocked`). */
export function yurShieldBlockedResponse(reasonCode, extraHeaders = null, piiUnmask = null) {
  return errorResponse(
    YURSHIELD_BLOCKED_STATUS,
    yurShieldBlockedMessage(reasonCode),
    extraHeaders,
    YURSHIELD_BLOCKED_ERROR_CODE,
    piiUnmask
  );
}

/** Hasil createErrorResult untuk chatCore (status 403, code yurshield_blocked). */
export function yurShieldBlockedResult(reasonCode, extraHeaders = null, piiUnmask = null) {
  return createErrorResult(
    YURSHIELD_BLOCKED_STATUS,
    yurShieldBlockedMessage(reasonCode),
    null,
    extraHeaders,
    YURSHIELD_BLOCKED_ERROR_CODE,
    piiUnmask
  );
}

function resolveConnectionIdHash(connectionId, credentials) {
  const id = connectionId ?? credentials?.id ?? null;
  return hashConnectionId(id);
}

function buildReturn({
  active,
  decision,
  reasonCode,
  trust,
  masked,
  blockedMedia,
  overrideUsed,
  audit,
}) {
  const blocked = decision === DECISIONS.BLOCKED;
  const error = blocked ? buildYurShieldBlockedError(reasonCode) : null;
  return {
    active,
    decision,
    reasonCode,
    blocked,
    allowed: !blocked,
    trust: trust || null,
    trustLevel: trust?.level ?? null,
    maskedBody: masked?.body ?? null,
    body: blocked ? null : masked?.body ?? null,
    ctx: masked?.ctx ?? null,
    detectedTypes: masked?.detectedTypes ?? [],
    detectedCounts: masked?.detectedCounts ?? {},
    maskedCount: masked?.maskedCount ?? 0,
    blockedMedia: blockedMedia === true,
    overrideUsed: overrideUsed === true,
    error,
    audit: audit || null,
  };
}

/**
 * Evaluasi YurShield untuk satu percobaan request.
 *
 * @param {object} input
 * @param {object} input.body body request asli (tidak dimutasi)
 * @param {string} [input.providerId]
 * @param {string|null} [input.model]
 * @param {object|null} [input.credentials] koneksi (providerSpecificData.baseUrl, id)
 * @param {string|null} [input.connectionId]
 * @param {string|string[]|null} [input.registryBaseUrls] override baseUrl registry
 * @param {object|null} [input.settings] settings mentah (settingsRepo)
 * @param {string|null} [input.overrideToken] token header override
 * @param {object|null} [input.request] request HTTP (untuk ambil header override)
 * @param {string} [input.nonce]
 * @param {object|null} [input.trust] hasil resolveProviderTrust (opsional, untuk cache)
 * @param {number} [input.now]
 * @param {boolean} [input.persistAudit=true]
 * @param {string} [input.auditFilePath]
 */
export function evaluateYurShieldPolicy(input = {}) {
  const now = typeof input.now === "number" ? input.now : Date.now();
  const settings = normalizeYurShieldSettings(input.settings);

  if (!isYurShieldEnabled(settings)) {
    return buildReturn({
      active: false,
      decision: DECISIONS.ALLOW,
      reasonCode: REASON_CODES.ALLOWED_CLEAN,
      trust: null,
      masked: { body: input.body },
      blockedMedia: false,
      overrideUsed: false,
      audit: null,
    });
  }

  const providerId = typeof input.providerId === "string" ? input.providerId.trim() : "";
  const model = typeof input.model === "string" ? input.model : null;
  const connectionIdHash = resolveConnectionIdHash(input.connectionId, input.credentials);

  const trust =
    input.trust && typeof input.trust === "object" && input.trust.level
      ? input.trust
      : resolveProviderTrust({
          providerId,
          credentials: input.credentials || null,
          registryBaseUrls:
            input.registryBaseUrls !== undefined
              ? input.registryBaseUrls
              : resolveRegistryBaseUrls(providerId),
          settings,
        });

  const baseAudit = {
    mode: "strict",
    providerId: providerId || null,
    model,
    connectionIdHash,
    trust: trust.level,
    trustSource: trust.source,
  };

  const canaryEchoInput = typeof input.canaryEcho === "boolean" ? input.canaryEcho : null;
  const minimizationInput = YURSHIELD_MINIMIZE_MODES.includes(input.minimization)
    ? input.minimization
    : "off";
  const deferAudit = input.deferAudit === true;
  let pendingAuditFields = null;

  const recordAudit = (fields) => {
    const full = {
      ...baseAudit,
      ...fields,
      canaryEcho:
        fields.canaryEcho !== undefined ? fields.canaryEcho : canaryEchoInput,
      minimization:
        fields.minimization !== undefined ? fields.minimization : minimizationInput,
    };
    pendingAuditFields = full;
    if (deferAudit) return null;
    if (input.persistAudit === false) {
      return recordYurShieldAudit(full, { now, persist: false });
    }
    return recordYurShieldAudit(full, {
      now,
      filePath: input.auditFilePath,
      persist: input.persistAudit !== false,
    });
  };

  const finish = (args) => {
    const result = buildReturn(args);
    if (deferAudit && pendingAuditFields) {
      result.pendingAudit = pendingAuditFields;
    }
    return result;
  };

  // ── Trusted: tidak dimask ───────────────────────────────────────────
  if (trust.level === "trusted") {
    const reasonCode =
      trust.source === "explicit"
        ? REASON_CODES.ALLOWED_TRUSTED_EXPLICIT
        : REASON_CODES.ALLOWED_TRUSTED_LOCAL;
    const audit = recordAudit({
      decision: DECISIONS.ALLOW,
      reasonCode,
      detectedTypes: [],
      maskedCount: 0,
      overrideUsed: false,
    });
    return finish({
      active: true,
      decision: DECISIONS.ALLOW,
      reasonCode,
      trust,
      masked: { body: input.body },
      blockedMedia: false,
      overrideUsed: false,
      audit,
    });
  }

  // ── Unknown / bansos: strict masking ───────────────────────────────
  let masked;
  try {
    const customPatterns =
      input.customPatterns !== undefined
        ? input.customPatterns
        : input.settings?.piiMaskingCustomPatterns;
    masked = maskRequestBodyForYurShield(input.body, {
      nonce: input.nonce,
      customPatterns,
      maxStringBytes: input.maxStringBytes,
      maxBodyBytes: input.maxBodyBytes,
    });
  } catch (err) {
    const reasonCode =
      err instanceof YurShieldScanError && err.reasonCode === REASON_CODES.BLOCKED_SCAN_LIMIT
        ? REASON_CODES.BLOCKED_SCAN_LIMIT
        : REASON_CODES.BLOCKED_SCAN_ERROR;
    const audit = recordAudit({
      decision: DECISIONS.BLOCKED,
      reasonCode,
      detectedTypes: [],
      maskedCount: 0,
      overrideUsed: false,
    });
    return finish({
      active: true,
      decision: DECISIONS.BLOCKED,
      reasonCode,
      trust,
      masked: null,
      blockedMedia: false,
      overrideUsed: false,
      audit,
    });
  }

  let decision = masked.decision;
  let reasonCode = masked.reasonCode;
  let overrideUsed = false;

  if (decision === DECISIONS.BLOCKED && YURSHIELD_MASKABLE_BLOCK_REASONS.includes(reasonCode)) {
    const token =
      input.overrideToken !== undefined
        ? input.overrideToken
        : extractYurShieldOverrideToken(input.request);
    if (token) {
      const consumed = consumeYurShieldOverride(token, {
        now,
        providerId,
        model,
      });
      if (consumed) {
        decision = DECISIONS.MASKED;
        reasonCode = REASON_CODES.MASKED;
        overrideUsed = true;
      }
    }
  }

  const audit = recordAudit({
    decision,
    reasonCode,
    detectedTypes: masked.detectedTypes || [],
    maskedCount: masked.maskedCount || 0,
    overrideUsed,
  });

  return finish({
    active: true,
    decision,
    reasonCode,
    trust,
    masked,
    blockedMedia: masked.blockedMedia,
    overrideUsed,
    audit,
  });
}
