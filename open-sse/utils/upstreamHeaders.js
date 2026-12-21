// Header respons upstream yang diteruskan ke client / jalur internal.
//
// cache-control + vary WAJIB ikut: chatPipeline.finish() memutuskan
// store response-cache dari header respons final, jadi direktif
// no-store/private/Vary:* upstream yang di-strip di sini membuat
// respons yang dilarang disimpan tetap masuk cache bersama (P2
// reviewer upstream selektif 21 Des 2026 — helper store-block hijau
// di unit tidak membuktikan sinyalnya sampai jalur produksi).
//
// Set-Cookie upstream TIDAK pernah diteruskan sebagai header (bocor
// ke client). Kehadirannya saja yang diteruskan sebagai penanda
// internal di objek Response (Symbol, tidak terkirim ke client,
// hilang saat clone — finish() memeriksanya sebelum clone body).
const FORWARDED = new Set([
  "retry-after",
  "x-should-retry",
  "cache-control",
  "vary",
]);
const FORWARDED_PREFIX = "anthropic-ratelimit-";

const UPSTREAM_SET_COOKIE = Symbol.for("yurrouter.upstreamSetCookie");
const CACHE_STORE_BLOCKED = Symbol.for("yurrouter.cacheStoreBlocked");

function ccTokens(value) {
  return String(value || "").split(",").map((t) => t.split(/[;=]/)[0].trim().toLowerCase()).filter(Boolean);
}
// Respons chat per-user tidak pernah boleh diiklankan ke shared cache:
// direktif public/s-maxage upstream disanitasi client-facing menjadi
// private,no-store (sinyal internal finish() ikut memblokir store).
export function sanitizeUpstreamCacheControl(value) {
  const tokens = ccTokens(value);
  if (tokens.includes("public") || tokens.includes("s-maxage")) return "private, no-store";
  return value;
}

export function upstreamResponseHeaders(headers) {
  const out = {};
  if (typeof headers?.forEach !== "function") return out;
  headers.forEach((value, name) => {
    const key = name.toLowerCase();
    if (key === "cache-control") out[key] = sanitizeUpstreamCacheControl(value);
    else if (FORWARDED.has(key) || key.startsWith(FORWARDED_PREFIX)) out[key] = value;
  });
  return out;
}

function upstreamHasSetCookie(headers) {
  if (!headers) return false;
  try {
    if (typeof headers.getSetCookie === "function") {
      return headers.getSetCookie().some((v) => typeof v === "string" && v.trim() !== "");
    }
    const value = typeof headers.get === "function" ? headers.get("set-cookie") : null;
    return typeof value === "string" && value.trim() !== "";
  } catch {
    return false;
  }
}

/**
 * Tandai respons client-facing bahwa upstream mengirim Set-Cookie,
 * tanpa meneruskan nilai cookie-nya. Mengembalikan respons yang sama.
 */
export function markUpstreamSetCookie(response, upstreamHeaders) {
  if (response && upstreamHasSetCookie(upstreamHeaders)) {
    try {
      Object.defineProperty(response, UPSTREAM_SET_COOKIE, { value: true });
    } catch { /* respons beku: cache-control/vary tetap diteruskan */ }
  }
  return response;
}

export function hasUpstreamSetCookie(response) {
  return response?.[UPSTREAM_SET_COOKIE] === true;
}

/** Penanda internal: respons final tidak boleh masuk response cache
 * (mis. agregasi fusion dari panel/judge yang store-block). Tidak
 * pernah terkirim ke client; hilang saat clone. */
export function markCacheStoreBlocked(response) {
  if (response && (typeof response === "object")) {
    try { Object.defineProperty(response, CACHE_STORE_BLOCKED, { value: true }); } catch { /* beku */ }
  }
  return response;
}
export function hasCacheStoreBlocked(response) {
  return response?.[CACHE_STORE_BLOCKED] === true;
}
/** Sinyal store-block dari satu respons: header cc no-store/private,
 * Vary: *, penanda Set-Cookie upstream, atau penanda agregasi. */
export function responseStoreBlockedSignal(response) {
  if (!response) return false;
  if (hasCacheStoreBlocked(response) || hasUpstreamSetCookie(response)) return true;
  const cc = ccTokens(response.headers?.get?.("cache-control"));
  if (cc.includes("no-store") || cc.includes("private")) return true;
  const vary = String(response.headers?.get?.("vary") || "").split(",").map((t) => t.trim());
  return vary.includes("*");
}
