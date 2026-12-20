/**
 * Command Code request identity — mirrors buildCommandAuthHeaders() of the
 * official CLI (command-code@1.88.5). Static headers live in the provider
 * registry; this module adds the per-process / per-session ones:
 *
 *  - x-project-slug: the CLI sends slugify(process.cwd()) (@sindresorhus/slugify).
 *    yurrouter has no client workspace, so it reports its own working dir — the
 *    same value the request body carries as config.workingDir.
 *  - x-session-id: conversation-stable id, shared with the body's threadId.
 */

import { createHash, randomUUID } from "crypto";
import { PROVIDERS } from "../config/providers.js";
import { resolveSessionId } from "../utils/sessionManager.js";

// Subset of @sindresorhus/slugify's built-in replacements + the transliterate
// table entries that Unicode NFD decomposition does not cover.
const CHAR_REPLACEMENTS = new Map([
  ["&", " and "], ["🦄", " unicorn "], ["♥", " love "],
  ["ß", "ss"], ["ẞ", "Ss"], ["ä", "ae"], ["Ä", "Ae"], ["ö", "oe"], ["Ö", "Oe"], ["ü", "ue"], ["Ü", "Ue"],
  ["Æ", "AE"], ["æ", "ae"], ["Ø", "O"], ["ø", "o"], ["Œ", "OE"], ["œ", "oe"],
  ["Ð", "D"], ["ð", "d"], ["Đ", "D"], ["đ", "d"], ["Þ", "TH"], ["þ", "th"], ["Ł", "L"], ["ł", "l"], ["ı", "i"],
]);

function transliterate(value) {
  let out = "";
  for (const ch of value) out += CHAR_REPLACEMENTS.get(ch) ?? ch;
  return out.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

// Same splitting rules as @sindresorhus/slugify's decamelize (default on).
function decamelize(value) {
  return value
    .replace(/([A-Z]{2,})(\d+)/g, "$1 $2")
    .replace(/([a-z\d]+)([A-Z]{2,})/g, "$1 $2")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-rt-z\d]+)/g, "$1 $2");
}

/** slugify(path) with @sindresorhus/slugify defaults: "/home/u/My Project" → "home-u-my-project". */
export function slugifyPath(value) {
  return decamelize(transliterate(String(value ?? "")))
    .toLowerCase()
    .replace(/[^a-z\d]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Deterministic UUID-shaped id, so a stable session keeps the format upstream already accepts. */
export function toCommandCodeSessionUuid(sessionId) {
  if (!sessionId) return randomUUID();
  const h = createHash("sha256").update(String(sessionId)).digest("hex");
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export const COMMAND_CODE_WORKING_DIR = process.cwd();
export const COMMAND_CODE_PROJECT_SLUG = slugifyPath(COMMAND_CODE_WORKING_DIR);

/**
 * Provider API (GOAT/Pro/Max, /provider/v1/*) — beda dari alpha di atas.
 * Mulai 23 Des 2026 00:00 UTC upstream mewajibkan CommandCode-Session-Id
 * stabil per percakapan di jalur ini. Header hanya boleh terpasang bila
 * URL benar-benar Provider API CommandCode: hostname persis
 * api.commandcode.ai (titik ekor FQDN ditoleransi) dan pathname
 * /provider/v1 atau di bawahnya. Subdomain, host mirip, userinfo-spoof
 * (api.commandcode.ai@host-lain), dan jalur alpha tidak cocok.
 */
export const COMMANDCODE_SESSION_HEADER = "CommandCode-Session-Id";

export function isCommandCodeProviderApiUrl(url) {
  if (typeof url !== "string" || !url) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const hostname = parsed.hostname.replace(/\.$/, "");
  if (hostname !== "api.commandcode.ai") return false;
  return parsed.pathname === "/provider/v1" || parsed.pathname.startsWith("/provider/v1/");
}

/**
 * Sesi native yang aman diteruskan apa adanya: sesudah trim tepi,
 * 1–256 karakter printable ASCII tanpa spasi (0x21–0x7e). Spasi
 * internal, CRLF, dan non-ASCII ditolak supaya header klien tidak
 * bisa menyuntik header lain atau pecah di upstream.
 */
export function normalizeCommandCodeSessionId(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > 256) return null;
  if (!/^[\x21-\x7e]+$/.test(normalized)) return null;
  return normalized;
}

// Header native klien: key case-insensitive, varian valid pertama menang.
function nativeCommandCodeSession(rawHeaders) {
  if (!rawHeaders || typeof rawHeaders !== "object") return null;
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (key.toLowerCase() !== COMMANDCODE_SESSION_HEADER.toLowerCase()) continue;
    const normalized = normalizeCommandCodeSessionId(value);
    if (normalized) return normalized;
  }
  return null;
}

/**
 * Sesi Provider API untuk satu percakapan: header native klien
 * diteruskan apa adanya; tanpa itu, UUID deterministik dari seed
 * percakapan (providerSessionId dari chatCore, atau resolveSessionId
 * scope commandcode-provider) yang di-scope per clientTool, jadi id
 * mentah klien/koneksi tidak pernah terkirim ke upstream. Sengaja
 * TIDAK didaftarkan ke SESSION_HEADER_KEYS global sessionManager:
 * header ini hanya milik Provider API CommandCode.
 */
export function resolveCommandCodeProviderSession({
  rawHeaders,
  providerSessionId,
  body,
  connectionId,
  clientTool,
} = {}) {
  const native = nativeCommandCodeSession(rawHeaders);
  if (native) return native;
  const seed = (typeof providerSessionId === "string" && providerSessionId.trim())
    ? providerSessionId
    : resolveSessionId({
      headers: rawHeaders,
      body,
      connectionId,
      scope: "commandcode-provider",
    });
  return toCommandCodeSessionUuid(
    `commandcode-provider\0${clientTool || "generic"}\0${seed}`,
  );
}

/**
 * Pasang sesi ke headers HANYA bila URL cocok predikat Provider API:
 * semua varian case header lama (override basi, duplikat) dihapus
 * dulu, lalu satu key kanonik dipasang. URL tidak cocok = headers
 * tidak disentuh sama sekali.
 */
export function applyCommandCodeProviderSessionHeader(headers, url, sessionId) {
  if (!headers || typeof headers !== "object") return headers;
  if (!isCommandCodeProviderApiUrl(url)) return headers;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === COMMANDCODE_SESSION_HEADER.toLowerCase()) {
      delete headers[key];
    }
  }
  const normalized = normalizeCommandCodeSessionId(sessionId);
  if (normalized) headers[COMMANDCODE_SESSION_HEADER] = normalized;
  return headers;
}

export function buildCommandCodeHeaders({ apiKey, sessionId, accept } = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(PROVIDERS.commandcode?.headers || {}),
    "x-project-slug": COMMAND_CODE_PROJECT_SLUG,
    "x-session-id": sessionId || randomUUID(),
  };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
  if (accept) headers["Accept"] = accept;
  return headers;
}
