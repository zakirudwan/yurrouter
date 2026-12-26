// YurShield Batch 1 — masking strict (fail-closed), terpisah dari legacy.
//
// `maskRequestBodyForYurShield(body, opts)` TIDAK memutasi body asli:
// ia membuat salinan dalam (deep clone), memindai semua teks yang dikirim
// ke provider, mengganti tiap span sensitif dengan placeholder bernonce
// `[YS:<nonce>:<TYPE>:<n>]`, dan mengembalikan:
//   { body, ctx, detectedTypes, detectedCounts, maskedCount,
//     blockedMedia, decision, reasonCode }
//
// Batas scan (melebihi = YurShieldScanError, fail-closed):
//   - MAX_STRING_BYTES (2 MiB) per string
//   - MAX_BODY_BYTES   (8 MiB) per body
//
// Keputusan:
//   - 'blocked' + 'blocked_credential' bila ada SECRET/API_KEY/TOKEN/PASSWORD
//   - 'blocked' + 'blocked_media'      bila ada media/part non-teks
//   - 'masked'  + 'masked'             bila ada yang di-mask
//   - 'allow'   + 'allowed_clean'      bila bersih
//
// Cakupan masking: messages[] (system/user/assistant/tool, termasuk
// tool_result), tool_calls[].function.arguments, function_call.arguments,
// tool_use.input, block thinking, Responses API input[] (message,
// function_call, custom_tool_call, reasoning, *_output), Gemini contents[] /
// systemInstruction, instructions, system, prompt, dan nilai string di
// dalam objek arguments (kunci JSON_DENY_KEYS dilewati). Arguments JSON
// rusak tetap di-mask sebagai teks mentah (tidak pernah dilepas).

import crypto from "node:crypto";
import {
  DECISIONS,
  JSON_DENY_KEYS,
  MAX_BODY_BYTES,
  MAX_STRING_BYTES,
  MEDIA_PART_TYPES,
  REASON_CODES,
  PLACEHOLDER_PREFIX,
} from "./constants.js";
import { detectSensitiveSpans } from "./detectors.js";

/** Error scan fail-closed (memetakan ke 403 yurshield_blocked di policy). */
export class YurShieldScanError extends Error {
  constructor(reasonCode, message, details = null) {
    super(message || `YurShield scan failed: ${reasonCode}`);
    this.name = "YurShieldScanError";
    this.reasonCode = reasonCode;
    this.details = details;
  }
}

const CREDENTIAL_TYPES = new Set([
  "SECRET",
  "API_KEY",
  "TOKEN",
  "PASSWORD",
  "BEARER_TOKEN",
  "JWT",
  "PRIVATE_KEY",
  "DB_URI",
]);
const TEXT_PART_TYPES = new Set([
  "text",
  "input_text",
  "output_text",
  "summary_text",
  "reasoning_text",
]);
const MEDIA_FIELD_KEYS = [
  "image_url",
  "input_image",
  "image",
  "audio",
  "input_audio",
  "audio_url",
  "video",
  "video_url",
  "file",
  "document",
  "pdf",
  "inlineData",
  "fileData",
  "inline_data",
  "file_data",
];

/** Buat konteks masking per-request dengan nonce acak 128-bit. */
export function createYurShieldMaskContext(opts = {}) {
  const nonce =
    typeof opts.nonce === "string" && opts.nonce
      ? opts.nonce
      : crypto.randomBytes(16).toString("hex");
  return {
    __yurshield: true,
    nonce,
    map: new Map(),
    reverse: new Map(),
    counters: {},
    maxPlaceholderLen: 0,
    detectedTypes: [],
    detectedCounts: {},
    maskedCount: 0,
  };
}

/** Apakah objek adalah konteks masking YurShield (bukan konteks legacy PII)? */
export function isYurShieldMaskContext(ctx) {
  return !!(ctx && typeof ctx === "object" && ctx.__yurshield === true);
}

function placeholderFor(ctx, type, original) {
  const existing = ctx.reverse.get(original);
  if (existing) return existing;
  const n = (ctx.counters[type] || 0) + 1;
  ctx.counters[type] = n;
  const ph = `[${PLACEHOLDER_PREFIX}:${ctx.nonce}:${type}:${n}]`;
  ctx.map.set(ph, original);
  ctx.reverse.set(original, ph);
  if (ph.length > ctx.maxPlaceholderLen) ctx.maxPlaceholderLen = ph.length;
  return ph;
}

function recordDetection(ctx, type) {
  if (!ctx.detectedCounts[type]) {
    ctx.detectedCounts[type] = 0;
    ctx.detectedTypes.push(type);
  }
  ctx.detectedCounts[type] += 1;
  ctx.maskedCount += 1;
}

function checkStringLimit(text, maxStringBytes) {
  if (typeof text !== "string") return;
  if (text.length * 3 <= maxStringBytes) {
    // Cepat: byte UTF-8 <= 3 * panjang karakter.
    return;
  }
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > maxStringBytes) {
    throw new YurShieldScanError(
      REASON_CODES.BLOCKED_SCAN_LIMIT,
      `YurShield: string exceeds ${maxStringBytes} bytes scan limit`,
      { bytes, limit: maxStringBytes }
    );
  }
}

/**
 * Mask satu teks memakai konteks YurShield. Mengembalikan teks bermask.
 * Melempar YurShieldScanError untuk limit scan.
 */
export function maskTextWithYurShieldCtx(text, ctx, opts = {}) {
  if (typeof text !== "string" || !text) return text;
  const maxStringBytes = opts.maxStringBytes ?? MAX_STRING_BYTES;
  checkStringLimit(text, maxStringBytes);
  const spans = detectSensitiveSpans(text, { customPatterns: opts.customPatterns });
  if (!spans.length) return text;
  let out = "";
  let pos = 0;
  // Cache nilai asli berulang berurutan (mis. teks berpola): placeholder
  // deterministik per nilai, jadi lookup Map tidak perlu diulang tiap span.
  let lastOriginal = null;
  let lastPlaceholder = null;
  for (const s of spans) {
    out += text.slice(pos, s.start);
    let placeholder;
    if (
      lastOriginal !== null
      && lastOriginal.length === s.end - s.start
      && text.startsWith(lastOriginal, s.start)
    ) {
      placeholder = lastPlaceholder;
    } else {
      const original = text.slice(s.start, s.end);
      placeholder = placeholderFor(ctx, s.type, original);
      lastOriginal = original;
      lastPlaceholder = placeholder;
    }
    out += placeholder;
    recordDetection(ctx, s.type);
    pos = s.end;
  }
  out += text.slice(pos);
  return out;
}

function deepClone(value, seen = new WeakSet()) {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) {
    throw new YurShieldScanError(
      REASON_CODES.BLOCKED_SCAN_ERROR,
      "YurShield: circular structure in request body"
    );
  }
  seen.add(value);
  let out;
  if (Array.isArray(value)) {
    out = value.map((v) => deepClone(v, seen));
  } else {
    out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = deepClone(v, seen);
    }
  }
  seen.delete(value);
  return out;
}

function isMediaPart(part) {
  if (!part || typeof part !== "object") return false;
  if (typeof part.type === "string" && MEDIA_PART_TYPES.has(part.type)) return true;
  for (const key of MEDIA_FIELD_KEYS) {
    if (part[key] !== undefined && part[key] !== null && part[key] !== "") return true;
  }
  return false;
}

function createState() {
  return { blockedMedia: false };
}

/** Mask nilai JSON arbitrer: string di-mask, kunci JSON_DENY_KEYS dilewati. */
function maskArbitraryValue(value, ctx, opts, state, depth = 0) {
  if (depth > 200) {
    throw new YurShieldScanError(
      REASON_CODES.BLOCKED_SCAN_ERROR,
      "YurShield: object nesting exceeds scan depth"
    );
  }
  if (typeof value === "string") {
    return maskTextWithYurShieldCtx(value, ctx, opts);
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      value[i] = maskArbitraryValue(value[i], ctx, opts, state, depth + 1);
    }
    return value;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (JSON_DENY_KEYS.has(k.toLowerCase())) continue;
      value[k] = maskArbitraryValue(v, ctx, opts, state, depth + 1);
    }
    return value;
  }
  return value;
}

/** Mask arguments tool-call: JSON valid → parse/mask/stringify; rusak → mask teks mentah. */
function maskArguments(value, ctx, opts, state) {
  if (typeof value === "string") {
    if (!value) return value;
    const trimmed = value.trimStart();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      let parsed;
      try {
        parsed = JSON.parse(value);
      } catch {
        // JSON rusak: jangan pernah dilepas mentah — mask sebagai teks.
        return maskTextWithYurShieldCtx(value, ctx, opts);
      }
      const before = JSON.stringify(parsed);
      const masked = maskArbitraryValue(parsed, ctx, opts, state);
      const after = JSON.stringify(masked);
      return after === before ? value : after;
    }
    return maskTextWithYurShieldCtx(value, ctx, opts);
  }
  if (value && typeof value === "object") {
    return maskArbitraryValue(value, ctx, opts, state);
  }
  return value;
}

function walkContentParts(parts, ctx, opts, state) {
  if (!Array.isArray(parts)) return;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (typeof part === "string") {
      parts[i] = maskTextWithYurShieldCtx(part, ctx, opts);
      continue;
    }
    if (!part || typeof part !== "object") continue;

    if (isMediaPart(part)) {
      state.blockedMedia = true;
      continue;
    }

    const type = typeof part.type === "string" ? part.type : "";
    if (TEXT_PART_TYPES.has(type)) {
      if (typeof part.text === "string") {
        part.text = maskTextWithYurShieldCtx(part.text, ctx, opts);
      }
      if (typeof part.refusal === "string") {
        part.refusal = maskTextWithYurShieldCtx(part.refusal, ctx, opts);
      }
      continue;
    }
    if (type === "thinking") {
      if (typeof part.thinking === "string") {
        part.thinking = maskTextWithYurShieldCtx(part.thinking, ctx, opts);
      }
      if (typeof part.text === "string") {
        part.text = maskTextWithYurShieldCtx(part.text, ctx, opts);
      }
      continue;
    }
    if (type === "tool_use" || type === "server_tool_use") {
      if (typeof part.input === "string") {
        part.input = maskArguments(part.input, ctx, opts, state);
      } else if (part.input && typeof part.input === "object") {
        part.input = maskArbitraryValue(part.input, ctx, opts, state);
      }
      if (typeof part.text === "string") {
        part.text = maskTextWithYurShieldCtx(part.text, ctx, opts);
      }
      continue;
    }
    if (type === "tool_result") {
      if (typeof part.content === "string") {
        part.content = maskTextWithYurShieldCtx(part.content, ctx, opts);
      } else if (Array.isArray(part.content)) {
        walkContentParts(part.content, ctx, opts, state);
      } else if (part.content && typeof part.content === "object") {
        part.content = maskArbitraryValue(part.content, ctx, opts, state);
      }
      if (typeof part.output === "string") {
        part.output = maskTextWithYurShieldCtx(part.output, ctx, opts);
      } else if (part.output !== undefined) {
        part.output = maskArbitraryValue(part.output, ctx, opts, state);
      }
      if (typeof part.text === "string") {
        part.text = maskTextWithYurShieldCtx(part.text, ctx, opts);
      }
      continue;
    }
    if (type === "refusal") {
      if (typeof part.refusal === "string") {
        part.refusal = maskTextWithYurShieldCtx(part.refusal, ctx, opts);
      }
      if (typeof part.text === "string") {
        part.text = maskTextWithYurShieldCtx(part.text, ctx, opts);
      }
      continue;
    }

    // Part tak dikenal: mask semua field teks/struktur yang dikenal.
    if (typeof part.text === "string") {
      part.text = maskTextWithYurShieldCtx(part.text, ctx, opts);
    }
    if (typeof part.thinking === "string") {
      part.thinking = maskTextWithYurShieldCtx(part.thinking, ctx, opts);
    }
    if (typeof part.refusal === "string") {
      part.refusal = maskTextWithYurShieldCtx(part.refusal, ctx, opts);
    }
    if (typeof part.input === "string") {
      part.input = maskArguments(part.input, ctx, opts, state);
    } else if (part.input && typeof part.input === "object") {
      part.input = maskArbitraryValue(part.input, ctx, opts, state);
    }
    if (typeof part.content === "string") {
      part.content = maskTextWithYurShieldCtx(part.content, ctx, opts);
    } else if (Array.isArray(part.content)) {
      walkContentParts(part.content, ctx, opts, state);
    } else if (part.content && typeof part.content === "object") {
      part.content = maskArbitraryValue(part.content, ctx, opts, state);
    }
  }
}

function walkMessage(msg, ctx, opts, state) {
  if (!msg || typeof msg !== "object") return;
  if (typeof msg.content === "string") {
    msg.content = maskTextWithYurShieldCtx(msg.content, ctx, opts);
  } else if (Array.isArray(msg.content)) {
    walkContentParts(msg.content, ctx, opts, state);
  } else if (msg.content && typeof msg.content === "object") {
    msg.content = maskArbitraryValue(msg.content, ctx, opts, state);
  }
  for (const field of ["reasoning_content", "reasoning", "thinking", "refusal"]) {
    if (typeof msg[field] === "string") {
      msg[field] = maskTextWithYurShieldCtx(msg[field], ctx, opts);
    }
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      if (!tc || typeof tc !== "object") continue;
      if (tc.function && typeof tc.function === "object") {
        if (tc.function.arguments !== undefined) {
          tc.function.arguments = maskArguments(tc.function.arguments, ctx, opts, state);
        }
      }
      if (tc.arguments !== undefined) {
        tc.arguments = maskArguments(tc.arguments, ctx, opts, state);
      }
    }
  }
  if (msg.function_call && typeof msg.function_call === "object") {
    if (msg.function_call.arguments !== undefined) {
      msg.function_call.arguments = maskArguments(
        msg.function_call.arguments,
        ctx,
        opts,
        state
      );
    }
  }
  if (msg.tool_use && typeof msg.tool_use === "object" && msg.tool_use.input !== undefined) {
    msg.tool_use.input = maskArguments(msg.tool_use.input, ctx, opts, state);
  }
}

function walkResponsesItem(item, ctx, opts, state) {
  if (typeof item === "string") {
    return maskTextWithYurShieldCtx(item, ctx, opts);
  }
  if (!item || typeof item !== "object") return item;

  if (isMediaPart(item)) {
    state.blockedMedia = true;
    return item;
  }

  const type = typeof item.type === "string" ? item.type : "";

  if (type === "function_call" || type === "custom_tool_call") {
    if (item.arguments !== undefined) {
      item.arguments = maskArguments(item.arguments, ctx, opts, state);
    }
    if (typeof item.input === "string") {
      item.input = maskArguments(item.input, ctx, opts, state);
    } else if (item.input && typeof item.input === "object") {
      item.input = maskArbitraryValue(item.input, ctx, opts, state);
    }
    return item;
  }

  if (type === "reasoning") {
    if (typeof item.content === "string") {
      item.content = maskTextWithYurShieldCtx(item.content, ctx, opts);
    } else if (Array.isArray(item.content)) {
      walkContentParts(item.content, ctx, opts, state);
    }
    if (Array.isArray(item.summary)) {
      walkContentParts(item.summary, ctx, opts, state);
    }
    if (typeof item.text === "string") {
      item.text = maskTextWithYurShieldCtx(item.text, ctx, opts);
    }
    // encrypted_content sengaja tidak disentuh (opaque).
    return item;
  }

  if (type.endsWith("_output") || type === "mcp_call" || type === "file_search_call" || type === "code_interpreter_call") {
    for (const field of ["output", "error", "results", "arguments", "content", "text"]) {
      if (!(field in item)) continue;
      const v = item[field];
      if (typeof v === "string") {
        item[field] = field === "arguments"
          ? maskArguments(v, ctx, opts, state)
          : maskTextWithYurShieldCtx(v, ctx, opts);
      } else if (v && typeof v === "object") {
        item[field] = maskArbitraryValue(v, ctx, opts, state);
      }
    }
    return item;
  }

  if (typeof item.content === "string") {
    item.content = maskTextWithYurShieldCtx(item.content, ctx, opts);
  } else if (Array.isArray(item.content)) {
    walkContentParts(item.content, ctx, opts, state);
  } else if (item.content && typeof item.content === "object") {
    item.content = maskArbitraryValue(item.content, ctx, opts, state);
  }
  if (typeof item.text === "string") {
    item.text = maskTextWithYurShieldCtx(item.text, ctx, opts);
  }
  if (typeof item.refusal === "string") {
    item.refusal = maskTextWithYurShieldCtx(item.refusal, ctx, opts);
  }
  if (typeof item.arguments === "string") {
    item.arguments = maskArguments(item.arguments, ctx, opts, state);
  }
  if (typeof item.output === "string") {
    item.output = maskTextWithYurShieldCtx(item.output, ctx, opts);
  } else if (item.output && typeof item.output === "object") {
    item.output = maskArbitraryValue(item.output, ctx, opts, state);
  }
  return item;
}

function walkGeminiParts(parts, ctx, opts, state) {
  if (!Array.isArray(parts)) return;
  for (const part of parts) {
    if (typeof part === "string") {
      // Caller mengganti array element bila perlu; parts Gemini selalu objek.
      continue;
    }
    if (!part || typeof part !== "object") continue;
    if (
      part.inlineData !== undefined
      || part.fileData !== undefined
      || part.inline_data !== undefined
      || part.file_data !== undefined
      || (typeof part.type === "string" && MEDIA_PART_TYPES.has(part.type))
    ) {
      state.blockedMedia = true;
      continue;
    }
    if (typeof part.text === "string") {
      part.text = maskTextWithYurShieldCtx(part.text, ctx, opts);
    }
    if (part.functionCall && typeof part.functionCall === "object") {
      if (part.functionCall.args !== undefined) {
        part.functionCall.args = maskArguments(part.functionCall.args, ctx, opts, state);
      }
    }
    if (part.functionResponse && typeof part.functionResponse === "object") {
      if (part.functionResponse.response !== undefined) {
        part.functionResponse.response = maskArbitraryValue(
          part.functionResponse.response,
          ctx,
          opts,
          state
        );
      }
    }
    if (part.inlineData && typeof part.inlineData === "object") {
      state.blockedMedia = true;
    }
  }
}

function maskGeminiSystem(systemInstruction, ctx, opts, state) {
  if (typeof systemInstruction === "string") {
    return maskTextWithYurShieldCtx(systemInstruction, ctx, opts);
  }
  if (Array.isArray(systemInstruction)) {
    walkGeminiParts(systemInstruction, ctx, opts, state);
    return systemInstruction;
  }
  if (systemInstruction && typeof systemInstruction === "object") {
    if (systemInstruction.parts !== undefined) {
      walkGeminiParts(systemInstruction.parts, ctx, opts, state);
    }
    if (typeof systemInstruction.text === "string") {
      systemInstruction.text = maskTextWithYurShieldCtx(systemInstruction.text, ctx, opts);
    }
  }
  return systemInstruction;
}

function maskBody(body, ctx, opts, state) {
  if (!body || typeof body !== "object") return body;

  // Urutan stabil: instruksi/sistem dulu, lalu percakapan.
  if (typeof body.system === "string") {
    body.system = maskTextWithYurShieldCtx(body.system, ctx, opts);
  } else if (Array.isArray(body.system)) {
    walkContentParts(body.system, ctx, opts, state);
  }
  if (typeof body.instructions === "string") {
    body.instructions = maskTextWithYurShieldCtx(body.instructions, ctx, opts);
  }
  if (body.systemInstruction !== undefined) {
    body.systemInstruction = maskGeminiSystem(body.systemInstruction, ctx, opts, state);
  }
  if (body.system_instruction !== undefined) {
    body.system_instruction = maskGeminiSystem(body.system_instruction, ctx, opts, state);
  }
  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) walkMessage(msg, ctx, opts, state);
  }
  if (body.input !== undefined) {
    if (typeof body.input === "string") {
      body.input = maskTextWithYurShieldCtx(body.input, ctx, opts);
    } else if (Array.isArray(body.input)) {
      for (let i = 0; i < body.input.length; i += 1) {
        body.input[i] = walkResponsesItem(body.input[i], ctx, opts, state);
      }
    } else if (body.input && typeof body.input === "object") {
      body.input = maskArbitraryValue(body.input, ctx, opts, state);
    }
  }
  if (Array.isArray(body.contents)) {
    for (const c of body.contents) {
      if (!c || typeof c !== "object") continue;
      walkGeminiParts(c.parts, ctx, opts, state);
    }
  }
  if (typeof body.prompt === "string") {
    body.prompt = maskTextWithYurShieldCtx(body.prompt, ctx, opts);
  } else if (Array.isArray(body.prompt)) {
    for (let i = 0; i < body.prompt.length; i += 1) {
      if (typeof body.prompt[i] === "string") {
        body.prompt[i] = maskTextWithYurShieldCtx(body.prompt[i], ctx, opts);
      }
    }
  }
  if (typeof body.suffix === "string") {
    body.suffix = maskTextWithYurShieldCtx(body.suffix, ctx, opts);
  }
  // Jalur non-chat (search/fetch/systemone/generic): field teks top-level
  // yang dikirim ke provider ikut di-mask. `url` ikut di-mask; validasi URL
  // setelah masking menentukan blocked_fetch_url_invalid di policy non-chat.
  for (const field of ["query", "text", "url"]) {
    if (typeof body[field] === "string") {
      body[field] = maskTextWithYurShieldCtx(body[field], ctx, opts);
    }
  }
  for (const field of ["questions", "fields", "state"]) {
    if (body[field] !== undefined) {
      body[field] = maskArbitraryValue(body[field], ctx, opts, state);
    }
  }
  return body;
}

/**
 * Mask body request untuk YurShield tanpa memutasi body asli.
 *
 * @param {object} body
 * @param {{ nonce?: string, customPatterns?: string[],
 *           maxStringBytes?: number, maxBodyBytes?: number }} [opts]
 */
export function maskRequestBodyForYurShield(body, opts = {}) {
  const maxStringBytes = opts.maxStringBytes ?? MAX_STRING_BYTES;
  const maxBodyBytes = opts.maxBodyBytes ?? MAX_BODY_BYTES;

  if (body === null || body === undefined) {
    const ctx = createYurShieldMaskContext(opts);
    return {
      body,
      ctx,
      detectedTypes: [],
      detectedCounts: {},
      maskedCount: 0,
      blockedMedia: false,
      decision: DECISIONS.ALLOW,
      reasonCode: REASON_CODES.ALLOWED_CLEAN,
    };
  }
  if (typeof body !== "object") {
    throw new YurShieldScanError(
      REASON_CODES.BLOCKED_SCAN_ERROR,
      "YurShield: request body must be an object"
    );
  }

  try {
    let serialized;
    try {
      serialized = JSON.stringify(body);
    } catch {
      throw new YurShieldScanError(
        REASON_CODES.BLOCKED_SCAN_ERROR,
        "YurShield: request body is not JSON-serializable"
      );
    }
    if (serialized === undefined) {
      throw new YurShieldScanError(
        REASON_CODES.BLOCKED_SCAN_ERROR,
        "YurShield: request body is not JSON-serializable"
      );
    }
    const bodyBytes = Buffer.byteLength(serialized, "utf8");
    if (bodyBytes > maxBodyBytes) {
      throw new YurShieldScanError(
        REASON_CODES.BLOCKED_SCAN_LIMIT,
        `YurShield: request body exceeds ${maxBodyBytes} bytes scan limit`,
        { bytes: bodyBytes, limit: maxBodyBytes }
      );
    }

    const ctx = createYurShieldMaskContext(opts);
    const state = createState();
    const cloned = deepClone(body);
    const maskedBody = maskBody(cloned, ctx, opts, state);

    const hasCredential = ctx.detectedTypes.some((t) => CREDENTIAL_TYPES.has(t));
    let decision;
    let reasonCode;
    if (hasCredential) {
      decision = DECISIONS.BLOCKED;
      reasonCode = REASON_CODES.BLOCKED_CREDENTIAL;
    } else if (state.blockedMedia) {
      decision = DECISIONS.BLOCKED;
      reasonCode = REASON_CODES.BLOCKED_MEDIA;
    } else if (ctx.maskedCount > 0) {
      decision = DECISIONS.MASKED;
      reasonCode = REASON_CODES.MASKED;
    } else {
      decision = DECISIONS.ALLOW;
      reasonCode = REASON_CODES.ALLOWED_CLEAN;
    }

    return {
      body: maskedBody,
      ctx,
      detectedTypes: ctx.detectedTypes,
      detectedCounts: ctx.detectedCounts,
      maskedCount: ctx.maskedCount,
      blockedMedia: state.blockedMedia,
      decision,
      reasonCode,
    };
  } catch (err) {
    if (err instanceof YurShieldScanError) throw err;
    throw new YurShieldScanError(
      REASON_CODES.BLOCKED_SCAN_ERROR,
      `YurShield: scan error: ${err?.message || String(err)}`,
      { cause: err?.name || "Error" }
    );
  }
}

/** Deteksi tipe kredensial dari daftar tipe. */
export function hasCredentialType(types) {
  return Array.isArray(types) && types.some((t) => CREDENTIAL_TYPES.has(t));
}
