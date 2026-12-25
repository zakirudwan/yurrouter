import { ERROR_TYPES, DEFAULT_ERROR_MESSAGES } from "../config/errorConfig.js";
import { resolveRetryAfterMs } from "../services/accountRotation.js";
import { classifyPermanentModelError } from "../services/accountFallback.js";
import { isComboSkipReason } from "../services/comboDecisionTrace.js";
import { redactErrorPaths, stripRecognizedErrorStackTail } from "./errorPathRedaction.js";

// ─── Error wire bersih (upstream2) ────────────────────────────────
// Titik tunggal sanitasi pesan error yang sampai ke client: redact
// userinfo URL kredensial, assignment token/api-key/password/
// authorization, Bearer/Basic, kunci sk-*, email upstream, path
// filesystem, ekor stack; cap panjang. Status/kode/retry-after dan
// pesan normal (model_not_allowed, token limit) utuh.
// URUTAN: sanitasi DULU, baru unmask placeholder PII klien — email
// asli klien selamat (placeholder bukan email saat sanitasi), email
// + kredensial upstream ter-redact dalam pesan yang sama.
const ERROR_MESSAGE_CAP = 2000;
// Kode error wire hanya pola aman; selain itu (termasuk berbentuk
// kunci sk-*) diganti kode generik per status.
const ERROR_CODE_RE = /^[A-Za-z0-9_.-]{1,64}$/;
export function validErrorCode(errorCode) {
  if (typeof errorCode !== "string" || !ERROR_CODE_RE.test(errorCode)) return null;
  if (/^sk-/i.test(errorCode)) return null;
  return errorCode;
}
function isEmailLocalChar(code) {
  return (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x2e || code === 0x5f || code === 0x25 || code === 0x2b || code === 0x2d;
}
function isEmailDomainChar(code) {
  return (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x2e || code === 0x2d;
}
function isAsciiLetter(code) {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}
// Pencocokan email O(n): regex `[A-Za-z0-9._%+-]+@...` backtracking
// kuadratik pada 150k karakter tanpa `@` (event loop tertahan ~20 detik).
// Dipindai sekali kiri-kanan dari setiap `@`; hasil sama untuk email sah.
function redactEmailAddresses(text) {
  let out = "";
  let copyStart = 0;
  let index = 0;
  while (index < text.length) {
    if (text.charCodeAt(index) !== 0x40) {
      index++;
      continue;
    }
    let localStart = index;
    while (localStart > copyStart && isEmailLocalChar(text.charCodeAt(localStart - 1))) localStart--;
    if (localStart === index) {
      index++;
      continue;
    }
    let matchEnd = -1;
    let cursor = index + 1;
    while (cursor < text.length && isEmailDomainChar(text.charCodeAt(cursor))) {
      if (text.charCodeAt(cursor) === 0x2e && cursor > index + 1) {
        let letterEnd = cursor + 1;
        while (letterEnd < text.length && isAsciiLetter(text.charCodeAt(letterEnd))) letterEnd++;
        if (letterEnd - (cursor + 1) >= 2) matchEnd = letterEnd;
      }
      cursor++;
    }
    if (matchEnd < 0) {
      index++;
      continue;
    }
    out += text.slice(copyStart, localStart) + "[redacted-email]";
    copyStart = matchEnd;
    index = matchEnd;
  }
  return out + text.slice(copyStart);
}
export function sanitizeErrorMessage(message, piiUnmask = null) {
  let out = typeof message === "string" ? message : String(message ?? "");
  // Ekor stack saja: "at fn (file:line:col)" / "at path:line".
  // Baris sah "at capacity, try later" tidak ikut terbuang.
  // Pengenalan frame linear-time (errorPathRedaction) supaya teks error
  // sangat panjang tidak memicu backtracking regex.
  out = out.split("\n").map((line) => {
    const kept = stripRecognizedErrorStackTail(line);
    if (kept === line) return line;
    return kept.trim() === "" ? null : kept;
  }).filter((line) => line !== null).join("\n");
  out = out.replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[redacted]@");
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]");
  // Assignment termasuk JSON berkutip: "api_key": "…" / 'password': '…'.
  // Nilai numerik murni untuk kunci token persis (token:8192 = limit)
  // bukan rahasia dan dipertahankan; kunci lain tetap ter-redact.
  out = out.replace(
    /(["']?)\b(access[-_]token|refresh[-_]token|client[-_]secret|api[-_]?key|x-api-key|authorization|auth[-_]token|password|passwd|secret|token|pwd)\1(\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}\]]+)/gi,
    (whole, quote, key, sep, value) => {
      if (key.toLowerCase() === "token" && /^\d+$/.test(value)) return whole;
      return `${quote}${key}${quote}${sep}[redacted]`;
    },
  );
  out = out.replace(/\bsk-[A-Za-z0-9_-]{3,}\b/g, "[redacted]");
  out = redactEmailAddresses(out);
  // Path absolut diganti linear-time; URL dan rute API dipertahankan
  // (redactErrorPaths upstream OmniRoute bfdfdba58a). Marker path mengikuti
  // upstream: "<path>".
  out = redactErrorPaths(out);
  out = out.replace(/\n{3,}/g, "\n\n").trim();
  if (out.length > ERROR_MESSAGE_CAP) out = `${out.slice(0, ERROR_MESSAGE_CAP)}…`;
  // Unmask SESUDAH sanitasi (lihat urutan di atas).
  const map = piiUnmask?.map;
  if (map && typeof map.entries === "function" && map.size) {
    const entries = [...map.entries()].sort((a, b) => b[0].length - a[0].length);
    for (const [placeholder, original] of entries) {
      if (out.includes(placeholder)) out = out.split(placeholder).join(String(original));
    }
  }
  return out;
}

/**
 * Build OpenAI-compatible error response body
 * @param {number} statusCode - HTTP status code
 * @param {string} message - Error message
 * @returns {object} Error response object
 */
function buildSanitizedErrorBody(statusCode, sanitizedMessage, errorCode = null) {
  const errorInfo = ERROR_TYPES[statusCode] ||
    (statusCode >= 500
      ? { type: "server_error", code: "internal_server_error" }
      : { type: "invalid_request_error", code: "" });

  return {
    error: {
      message: sanitizedMessage || DEFAULT_ERROR_MESSAGES[statusCode] || "An error occurred",
      type: errorInfo.type,
      // Kode terstruktur upstream pola aman diteruskan (mis.
      // model_not_allowed); pola lain/rahasia -> generik per status.
      code: validErrorCode(errorCode) || errorInfo.code
    }
  };
}
export function buildErrorBody(statusCode, message, errorCode = null, piiUnmask = null) {
  return buildSanitizedErrorBody(statusCode, sanitizeErrorMessage(message, piiUnmask), errorCode);
}

// ─── Diagnostik combo (skipped targets) ───────────────────────────
// Adaptasi OmniRoute open-sse/utils/error.ts (MIT License, Copyright (c) 2026
// Cheaper Inference - Diego Souza; lihat LICENSE-OMNIROUTE). Diagnostik adalah
// batas containment rahasia: hanya field allowlisted + string yang sudah
// disanitasi yang boleh keluar ke body error klien.
function clampDiagStr(value, max = 128) {
  if (typeof value !== "string") return "";
  return sanitizeErrorMessage(value).slice(0, max);
}

function toDiagCount(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/**
 * Proyeksi allowlist diagnostik combo. Alasan skip di luar
 * COMBO_SKIP_REASONS dibuang; target/string dijepit dan disanitasi.
 * @param {object} diagnostics
 * @returns {{comboName: string, strategy: string|null, poolSize: number, attempted: number, attemptOrder: Array<{target: string, status: number|null}>, terminalReason: string, skippedTargets?: Array<{reason: string, targets: string[]}>}}
 */
export function sanitizeComboDiagnostics(diagnostics) {
  const d = diagnostics && typeof diagnostics === "object" ? diagnostics : {};
  const out = {
    comboName: clampDiagStr(d.comboName, 128),
    strategy: d.strategy == null ? null : clampDiagStr(String(d.strategy), 64),
    poolSize: toDiagCount(d.poolSize),
    attempted: toDiagCount(d.attempted),
    attemptOrder: (Array.isArray(d.attemptOrder) ? d.attemptOrder : [])
      .slice(0, 64)
      .map((a) => ({
        target: clampDiagStr(a?.target, 128),
        status: Number.isInteger(a?.status) ? a.status : null,
      })),
    terminalReason: clampDiagStr(d.terminalReason, 200),
  };
  if (Array.isArray(d.skippedTargets) && d.skippedTargets.length > 0) {
    const groups = [];
    for (const g of d.skippedTargets.slice(0, 32)) {
      if (!isComboSkipReason(g?.reason)) continue;
      const targets = (Array.isArray(g?.targets) ? g.targets : [])
        .slice(0, 32)
        .map((t) => clampDiagStr(t, 128))
        .filter(Boolean);
      if (targets.length > 0) groups.push({ reason: g.reason, targets });
    }
    if (groups.length > 0) out.skippedTargets = groups;
  }
  return out;
}

function stripRetryHeadersForPermanent(statusCode, headers, errorCode) {
  if (!headers || !classifyPermanentModelError(statusCode, validErrorCode(errorCode))) return headers;
  const copy = { ...headers };
  for (const key of Object.keys(copy)) {
    const lower = key.toLowerCase();
    if (lower === "retry-after" || lower === "x-should-retry"
      || /^anthropic-ratelimit-.*-reset$/.test(lower)) delete copy[key];
  }
  return copy;
}

/**
 * Error response standar + field `diagnostics` tersanitasi di body
 * (field tambahan, backward-compatible dengan parser error OpenAI-style).
 * @param {number} statusCode
 * @param {string} message
 * @param {object} diagnostics
 * @param {object|null} extraHeaders
 * @param {string|null} errorCode
 * @param {Map|null} piiUnmask
 * @returns {Response}
 */
export function errorResponseWithComboDiagnostics(
  statusCode,
  message,
  diagnostics,
  extraHeaders = null,
  errorCode = null,
  piiUnmask = null
) {
  const safe = sanitizeComboDiagnostics(diagnostics);
  const body = buildSanitizedErrorBody(statusCode, sanitizeErrorMessage(message, piiUnmask), errorCode);
  body.diagnostics = safe;
  const headers = stripRetryHeadersForPermanent(statusCode, extraHeaders, errorCode);
  return new Response(JSON.stringify(body), {
    status: statusCode,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      ...headers
    }
  });
}

/**
 * Tempelkan `diagnostics` ke respons error JSON yang sudah jadi (mis. respons
 * anggota combo yang dikembalikan apa adanya). Status dan header asli
 * dipertahankan; respons 2xx atau non-JSON dikembalikan tanpa perubahan.
 * Fail-open: gagal parse = respons asli.
 * @param {Response} response
 * @param {object} diagnostics
 * @returns {Promise<Response>}
 */
export async function attachComboDiagnostics(response, diagnostics) {
  try {
    if (!response || response.ok) return response;
    const contentType = response.headers?.get?.("content-type") || "";
    if (!contentType.toLowerCase().includes("application/json")) return response;
    const body = await response.clone().json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return response;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new Response(JSON.stringify({
      ...body,
      diagnostics: sanitizeComboDiagnostics(diagnostics),
    }), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    return response;
  }
}

/**
 * Create error Response object (for non-streaming)
 * @param {number} statusCode - HTTP status code
 * @param {string} message - Error message
 * @returns {Response} HTTP Response object
 */
function errorResponseFromSanitized(statusCode, sanitizedMessage, extraHeaders = null, errorCode = null) {
  // Penolakan permanen: jangan teruskan sinyal "coba lagi nanti"
  // (retry-after / x-should-retry / anthropic-ratelimit-*-reset) —
  // itu menyuruh klien mencoba lagi model yang pasti ditolak.
  // Header ratelimit lain (mis. *-status) tetap diteruskan.
  const headers = stripRetryHeadersForPermanent(statusCode, extraHeaders, errorCode);
  return new Response(JSON.stringify(buildSanitizedErrorBody(statusCode, sanitizedMessage, errorCode)), {
    status: statusCode,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      ...headers
    }
  });
}
export function errorResponse(statusCode, message, extraHeaders = null, errorCode = null, piiUnmask = null) {
  return errorResponseFromSanitized(
    statusCode,
    sanitizeErrorMessage(message, piiUnmask),
    extraHeaders,
    errorCode
  );
}

/**
 * Write error to SSE stream (for streaming)
 * @param {WritableStreamDefaultWriter} writer - Stream writer
 * @param {number} statusCode - HTTP status code
 * @param {string} message - Error message
 */
export async function writeStreamError(writer, statusCode, message, errorCode = null, piiUnmask = null) {
  const errorBody = buildErrorBody(statusCode, message, errorCode, piiUnmask);
  const encoder = new TextEncoder();
  await writer.write(encoder.encode(`data: ${JSON.stringify(errorBody)}\n\n`));
}

/**
 * Kode + message terstruktur dari body error upstream JSON:
 * error.code / code (string saja) dan error.message / message /
 * error (string). Anti-spoof: teks bebas di dalam message tidak
 * pernah menjadi kode — klasifikasi permanen hanya dari field
 * terstruktur ini.
 */
function extractStructuredError(bodyText) {
  try {
    const json = JSON.parse(bodyText);
    if (!json || typeof json !== "object") return { code: null, message: null };
    const errObj = json.error && typeof json.error === "object" ? json.error : null;
    const rawCode = (errObj ? errObj.code : null) ?? json.code;
    const rawMessage = (errObj && typeof errObj.message === "string" ? errObj.message : null)
      ?? (typeof json.message === "string" ? json.message : null)
      ?? (typeof json.error === "string" ? json.error : null);
    return {
      code: validErrorCode(typeof rawCode === "string" ? rawCode.trim() : rawCode),
      message: rawMessage || null,
    };
  } catch {
    return { code: null, message: null };
  }
}

/**
 * Parse upstream provider error response
 * @param {Response} response - Fetch response from provider
 * @param {object} [executor] - Optional executor with parseError() override for provider-specific parsing
 * @returns {Promise<{statusCode: number, message: string, errorCode: string|null, resetsAtMs?: number}>}
 */
export async function parseUpstreamError(response, executor = null) {
  let bodyText = "";
  try {
    bodyText = await response.text();
  } catch {
    bodyText = "";
  }

  // A 429/503 that carries Retry-After is an explicit instruction from the
  // provider: the cooldown must follow it (Fase 2), not the backoff guess.
  // Executor-specific resetsAtMs (e.g. codex) still wins when present.
  const retryAfterMs = (response.status === 429 || response.status === 503)
    ? resolveRetryAfterMs({ headers: response.headers, bodyText })
    : null;
  const retryResetsAtMs = retryAfterMs !== null ? Date.now() + retryAfterMs : undefined;

  const structured = extractStructuredError(bodyText);

  // Let executor-specific parser extract provider-specific fields (e.g. codex resetsAtMs)
  if (executor && typeof executor.parseError === "function") {
    try {
      const parsed = executor.parseError(response, bodyText);
      if (parsed && typeof parsed === "object") {
        // REVISE P0: BaseExecutor.parseError (jalur DefaultExecutor,
        // mis. hdpl) tidak mengembalikan code dan message-nya body
        // mentah. Kode/message khusus executor menang; bila absen
        // (atau message masih body mentah), ambil yang terstruktur
        // dari bodyText — kalau tidak, 403 model_not_allowed lolos
        // sebagai error generik -> lock 120 detik + bungkus 503.
        const errorCode = validErrorCode(
          typeof parsed.code === "string" ? parsed.code.trim() : parsed.code) || structured.code;
        const customMessage = typeof parsed.message === "string"
          && parsed.message && parsed.message !== bodyText
          ? parsed.message : null;
        const msg = customMessage || structured.message || parsed.message
          || DEFAULT_ERROR_MESSAGES[response.status]
          || `Upstream error: ${response.status}`;
        return { statusCode: parsed.status || response.status, message: msg, errorCode, resetsAtMs: parsed.resetsAtMs ?? retryResetsAtMs, retryAfterMs: parsed.resetsAtMs != null ? parsed.resetsAtMs - Date.now() : retryAfterMs };
      }
    } catch { /* fall through to default parsing */ }
  }

  const finalMessage = structured.message || bodyText
    || DEFAULT_ERROR_MESSAGES[response.status]
    || `Upstream error: ${response.status}`;

  return { statusCode: response.status, message: finalMessage, errorCode: structured.code, resetsAtMs: retryResetsAtMs, retryAfterMs };
}

/**
 * Create error result for chatCore handler
 * @param {number} statusCode - HTTP status code
 * @param {string} message - Error message
 * @param {number} [resetsAtMs] - Optional precise cooldown expiry (ms epoch) for provider-specific quota errors
 * @returns {{ success: false, status: number, error: string, response: Response, resetsAtMs?: number }}
 */
export function createErrorResult(statusCode, message, resetsAtMs, extraHeaders = null, errorCode = null, piiUnmask = null) {
  // Strip sinyal retry untuk penolakan permanen ada di errorResponse.
  // Sanitasi sekali saja: hasil yang sama dipakai untuk field error dan body.
  const sanitized = sanitizeErrorMessage(message, piiUnmask);
  return {
    success: false,
    status: statusCode,
    error: sanitized,
    errorCode: validErrorCode(errorCode),
    resetsAtMs,
    response: errorResponseFromSanitized(statusCode, sanitized, extraHeaders, errorCode)
  };
}

/**
 * Create unavailable response when all accounts are rate limited
 * @param {number} statusCode - Original error status code
 * @param {string} message - Error message (without retry info)
 * @param {string} retryAfter - ISO timestamp when earliest account becomes available
 * @param {string} retryAfterHuman - Human-readable retry info e.g. "reset after 30s"
 * @returns {Response}
 */
export function unavailableResponse(statusCode, message, retryAfter, retryAfterHuman, extraHeaders = null, piiUnmask = null) {
  const retryAfterSec = Math.max(Math.ceil((new Date(retryAfter).getTime() - Date.now()) / 1000), 1);
  const msg = `${sanitizeErrorMessage(message, piiUnmask)} (${retryAfterHuman})`;
  return new Response(
    JSON.stringify({ error: { message: msg } }),
    {
      status: statusCode,
      headers: {
        ...extraHeaders,
        "Content-Type": "application/json",
        // Intentionally mis-cased to prevent duplicate headers
        "retry-after": String(retryAfterSec)
      }
    }
  );
}

/**
 * Format provider error with context
 * @param {Error} error - Original error
 * @param {string} provider - Provider name
 * @param {string} model - Model name
 * @param {number|string} statusCode - HTTP status code or error code
 * @returns {string} Formatted error message
 */
export function formatProviderError(error, provider, model, statusCode) {
  const code = statusCode || error.code || "FETCH_FAILED";
  const message = error.message || "Unknown error";
  // Expose low-level cause (e.g. UND_ERR_SOCKET, ECONNRESET, ETIMEDOUT) for diagnosing fetch failures
  const causeCode = error.cause?.code;
  const causeMsg = error.cause?.message;
  const causeStr = causeCode || causeMsg ? ` (cause: ${[causeCode, causeMsg].filter(Boolean).join(": ")})` : "";
  return `[${code}]: ${message}${causeStr}`;
}
