// YurShield Batch 3 — prompt canary.
//
// Tujuan: menyisipkan penanda acak yang tidak bisa ditebak (`YRSC-…`) ke
// system prompt request yang dikirim ke provider, lalu memeriksa apakah
// penanda itu muncul kembali di respons (echo). Echo berarti provider/model
// membocorkan instruksi internal; audit mencatat `canaryEcho: true`.
//
// Aturan yang disetujui:
// - OFF secara default (`yurshieldCanaryInject: false`).
// - ID diturunkan HMAC-SHA256 dari secret + periode rotasi 30 hari +
//   provider + connection + hash API key. API key MENTAH tidak pernah
//   masuk pesan HMAC dan tidak pernah muncul di ID.
// - Precedence secret: YURSHIELD_CANARY_SECRET → API_KEY_SECRET →
//   JWT_SECRET → random per-proses (tidak pernah kosong, fail-closed).
// - Audit hanya mencatat boolean `canaryEcho`, bukan ID/secret.

import crypto from "node:crypto";
import { YURSHIELD_CANARY_ROTATION_DAYS } from "./settings.js";

export const YURSHIELD_CANARY_PREFIX = "YRSC-";
export const YURSHIELD_CANARY_ID_HEX_LENGTH = 24;
export const YURSHIELD_CANARY_SECRET_ENV_ORDER = Object.freeze([
  "YURSHIELD_CANARY_SECRET",
  "API_KEY_SECRET",
  "JWT_SECRET",
]);

const DAY_MS = 24 * 60 * 60 * 1000;
let processRandomSecret = null;

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Secret canary dengan precedence tetap. Mengembalikan string, tidak pernah
 * null/kosong.
 * @param {object} [env]
 * @returns {string}
 */
export function resolveCanarySecret(env = process.env) {
  const source = env && typeof env === "object" ? env : {};
  for (const key of YURSHIELD_CANARY_SECRET_ENV_ORDER) {
    if (isNonEmptyString(source[key])) return source[key].trim();
  }
  if (!processRandomSecret) {
    processRandomSecret = crypto.randomBytes(32).toString("hex");
  }
  return processRandomSecret;
}

/** Hash API key satu arah untuk bahan derivasi canary (tanpa key mentah). */
export function hashCanaryKeyMaterial(apiKey) {
  const raw = typeof apiKey === "string" ? apiKey : "";
  return crypto
    .createHash("sha256")
    .update(`yurshield-canary-key:${raw}`)
    .digest("hex");
}

/** Nomor periode rotasi (default 30 hari). */
export function canaryRotationBucket(now = Date.now(), rotationDays = YURSHIELD_CANARY_ROTATION_DAYS) {
  const days =
    typeof rotationDays === "number" && Number.isFinite(rotationDays) && rotationDays > 0
      ? rotationDays
      : YURSHIELD_CANARY_ROTATION_DAYS;
  const ts = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
  return Math.floor(ts / (days * DAY_MS));
}

/**
 * Turunkan ID canary `YRSC-<hex>`.
 * Deterministik untuk kombinasi secret+periode+provider+connection+hash key.
 *
 * @param {{ providerId?: string, connectionId?: string, apiKey?: string,
 *           secret?: string, env?: object, now?: number,
 *           rotationDays?: number }} [opts]
 * @returns {string}
 */
export function deriveYurShieldCanaryId(opts = {}) {
  const secret = isNonEmptyString(opts.secret)
    ? opts.secret.trim()
    : resolveCanarySecret(opts.env || process.env);
  const providerId = typeof opts.providerId === "string" ? opts.providerId : "";
  const connectionId = typeof opts.connectionId === "string" ? opts.connectionId : "";
  const keyHash = hashCanaryKeyMaterial(opts.apiKey);
  const bucket = canaryRotationBucket(opts.now, opts.rotationDays);
  const message = [
    "yurshield-canary-v1",
    String(bucket),
    providerId,
    connectionId,
    keyHash,
  ].join(":");
  const mac = crypto
    .createHmac("sha256", secret)
    .update(message)
    .digest("hex")
    .slice(0, YURSHIELD_CANARY_ID_HEX_LENGTH);
  return `${YURSHIELD_CANARY_PREFIX}${mac}`;
}

/** Marker yang disisipkan ke system prompt. */
export function canaryMarker(canaryId) {
  if (!isNonEmptyString(canaryId)) return "";
  return `[yurshield-canary:${canaryId}]`;
}

function appendToText(text, marker) {
  if (!isNonEmptyString(text)) return marker;
  return `${text}\n${marker}`;
}

/**
 * Sisipkan marker canary ke system prompt tanpa memutasi body asli.
 * Mendukung format OpenAI chat (`messages`), Claude (`system`),
 * Responses (`instructions`), dan Gemini (`systemInstruction` /
 * `system_instruction`). Body tanpa bentuk yang dikenal dikembalikan apa
 * adanya.
 *
 * @param {object} body
 * @param {string} canaryId
 * @returns {object}
 */
export function injectCanaryIntoBody(body, canaryId) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const marker = canaryMarker(canaryId);
  if (!marker) return body;

  // Claude top-level system (body Claude juga punya array `messages`, jadi
  // `system` harus dicek SEBELUM fallback messages OpenAI).
  if (Object.prototype.hasOwnProperty.call(body, "system")) {
    if (typeof body.system === "string") {
      return { ...body, system: appendToText(body.system, marker) };
    }
    if (Array.isArray(body.system)) {
      return {
        ...body,
        system: [...body.system, { type: "text", text: marker }],
      };
    }
    if (body.system && typeof body.system === "object") {
      return {
        ...body,
        system: {
          ...body.system,
          content: appendToText(
            typeof body.system.content === "string" ? body.system.content : "",
            marker
          ),
        },
      };
    }
    return { ...body, system: marker };
  }

  // OpenAI-style messages.
  if (Array.isArray(body.messages)) {
    const messages = body.messages.slice();
    const firstIdx = messages.findIndex(
      (m) => m && typeof m === "object" && (m.role === "system" || m.role === "developer")
    );
    if (firstIdx >= 0) {
      const msg = messages[firstIdx];
      const next = { ...msg };
      if (typeof msg.content === "string") {
        next.content = appendToText(msg.content, marker);
      } else if (Array.isArray(msg.content)) {
        next.content = [
          ...msg.content,
          { type: "text", text: marker },
        ];
      } else {
        next.content = marker;
      }
      messages[firstIdx] = next;
    } else {
      messages.unshift({ role: "system", content: marker });
    }
    return { ...body, messages };
  }

  // OpenAI Responses API.
  if (typeof body.instructions === "string" || body.instructions === undefined) {
    if (typeof body.instructions === "string") {
      return { ...body, instructions: appendToText(body.instructions, marker) };
    }
  }

  // Gemini native.
  for (const key of ["systemInstruction", "system_instruction"]) {
    if (body[key] && typeof body[key] === "object") {
      const sys = body[key];
      const parts = Array.isArray(sys.parts) ? sys.parts.slice() : [];
      parts.push({ text: marker });
      return { ...body, [key]: { ...sys, parts } };
    }
  }

  // Fallback: field instructions bila ada walau bukan string.
  if (body.instructions !== undefined && body.instructions !== null) {
    return { ...body, instructions: appendToText(String(body.instructions), marker) };
  }
  return body;
}

/** Deteksi marker/ID canary ter-echo di teks respons. */
export function detectCanaryEcho(text, canaryId) {
  if (typeof text !== "string" || !text) return false;
  if (!isNonEmptyString(canaryId)) return false;
  return text.includes(canaryId);
}

/** Reset secret acak per-proses (untuk test). */
export function resetCanaryProcessSecretForTest() {
  processRandomSecret = null;
}
