// YurRouter Fase 3 (kandidat 4) — response cache exact-match, diadaptasi
// dari sistem semanticcache + promptcache 9RouterX
// (internal/{semanticcache,promptcache}, MIT — atribusi di NOTICE).
//
// JUJUR soal nama: ini exact-match SHA-256, BUKAN semantic/vector cache
// (implementasi 9RouterX sendiri exact-match; threshold similarity-nya
// tidak pernah dipakai). LRU dibatasi BYTE (bukan cuma jumlah entri),
// TTL, counter hit/miss + tokensSaved.
//
// Hanya untuk request non-streaming yang deterministik (temperature
// rendah, tanpa tools) — selain itu jawaban basi. Gerbang: flag
// "responseCache" (default OFF) + opt-in per combo. Ter-wire Fase 4
// lewat chatPipeline.js (cache key memuat id API key).
// Modul server-only (node:crypto).

import { isEnabled } from "./featureFlags.js";
import { responseCacheKey } from "./native.js";

export const RESPONSE_CACHE_FLAG = "responseCache";

export function isResponseCacheEnabled(opts = {}) {
  return isEnabled(RESPONSE_CACHE_FLAG, opts);
}

function resolveEnabled(opts) {
  if (typeof opts.enabled === "function") return opts.enabled;
  if (opts.enabled !== undefined) return () => Boolean(opts.enabled);
  return () => isResponseCacheEnabled(opts.flagOpts || {});
}

export const RESPONSE_CACHE_DEFAULTS = Object.freeze({
  ttlMs: 24 * 60 * 60 * 1000, // cermin semanticcache 9RouterX
  maxEntries: 1000,
  maxBytes: 16 << 20, // 16 MiB — cermin promptcache (batas aman host kecil)
  maxEntryBytes: 512 << 10, // 512 KiB per respons
  maxTemperature: 0, // hanya deterministik; naikkan sadar bila mau
});

// Field request yang mengubah jawaban. Field di luar daftar ini (metadata,
// user, dsb.) tidak ikut hash supaya request yang setara tetap hit.
const KEY_FIELDS = [
  "messages", "input", "system", "instructions",
  "tools", "tool_choice", "functions", "function_call",
  "temperature", "top_p", "top_k", "seed",
  "max_tokens", "max_completion_tokens", "parallel_tool_calls",
  "reasoning_effort", "response_format", "stop",
  "frequency_penalty", "presence_penalty", "logit_bias", "n",
  "verbosity", "service_tier", "modalities", "audio", "prediction",
  "reasoning", "text", "thinking", "previous_response_id", "truncation",
];

/** JSON deterministik: kunci object diurutkan rekursif. */
export function stableStringify(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

/**
 * Kunci cache SHA-256 hex dari tenant/session (isolasi) + model + field
 * request yang membentuk jawaban. Mengembalikan "" bila tidak ada
 * messages/input (request cacat tidak boleh saling tabrak di satu entri).
 */
export function buildResponseCacheKey({ tenantId = "", sessionId = "", model = "", body = null } = {}) {
  const req = body && typeof body === "object" ? body : {};
  const hasPrompt = (Array.isArray(req.messages) && req.messages.length > 0)
    || (typeof req.input === "string" && req.input.length > 0)
    || (Array.isArray(req.input) && req.input.length > 0);
  if (!hasPrompt) return "";
  const picked = {};
  for (const field of KEY_FIELDS) {
    if (req[field] !== undefined) picked[field] = req[field];
  }
  // Hash-nya unit Rust R2 (native.js); fallback JS identik.
  return responseCacheKey(
    String(tenantId || sessionId || ""),
    String(model || req.model || ""),
    stableStringify(picked),
  );
}

/**
 * Apakah request boleh di-cache? Non-streaming, temperature deterministik
 * (harus eksplisit ≤ maxTemperature — temperature absen = default provider
 * yang umumnya acak), tanpa tools/function-call, n ≤ 1.
 */
export function isCacheableRequest(body, { maxTemperature = RESPONSE_CACHE_DEFAULTS.maxTemperature } = {}) {
  if (!body || typeof body !== "object") return { cacheable: false, reason: "no body" };
  if (body.stream === true) return { cacheable: false, reason: "streaming" };
  if (typeof body.temperature !== "number" || body.temperature > maxTemperature) {
    return { cacheable: false, reason: "temperature not deterministic" };
  }
  if (Array.isArray(body.tools) && body.tools.length > 0) {
    return { cacheable: false, reason: "tool calls" };
  }
  if (body.tool_choice && body.tool_choice !== "none") {
    return { cacheable: false, reason: "tool calls" };
  }
  if (Array.isArray(body.functions) && body.functions.length > 0) {
    return { cacheable: false, reason: "tool calls" };
  }
  if (Number.isFinite(body.n) && body.n > 1) return { cacheable: false, reason: "n > 1" };
  return { cacheable: true, reason: "deterministic non-streaming" };
}

// ─── Direktif cache HTTP (OmniRoute semantic-cache no-store) ─────────
// Token Cache-Control/Pragma/Vary di-parse per token (koma + parameter
// ";..."), case-insensitive, cocok PERSIS — substring seperti
// "x-no-store" tidak memicu. Header diterima sebagai Headers, plain
// object (kunci case-insensitive), atau array pasangan [nama, nilai];
// nilai malformed (bukan string/array string) diabaikan.
function headerValues(headers, name) {
  if (!headers) return [];
  const lower = name.toLowerCase();
  const collect = (value) => {
    if (typeof value === "string") return [value];
    if (Array.isArray(value)) return value.filter((v) => typeof v === "string");
    return [];
  };
  if (typeof headers.get === "function") {
    try { return collect(headers.get(name)); } catch { return []; }
  }
  if (Array.isArray(headers)) {
    const out = [];
    for (const entry of headers) {
      if (Array.isArray(entry) && String(entry[0]).toLowerCase() === lower) {
        out.push(...collect(entry[1]));
      } else if (entry && typeof entry === "object"
        && String(entry.name || "").toLowerCase() === lower) {
        out.push(...collect(entry.value));
      }
    }
    return out;
  }
  if (typeof headers === "object") {
    const out = [];
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === lower) out.push(...collect(value));
    }
    return out;
  }
  return [];
}

function headerTokens(headers, name) {
  const tokens = new Set();
  for (const value of headerValues(headers, name)) {
    for (const part of value.split(",")) {
      const token = part.split(/[;=]/)[0].trim().toLowerCase();
      if (token) tokens.add(token);
    }
  }
  return tokens;
}

function aliasTrue(headers, name) {
  return headerValues(headers, name)
    .some((v) => v.trim().toLowerCase() === "true");
}

/**
 * Direktif cache request client:
 * - no-store (Cache-Control / x-yurrouter-cache-no-store:true):
 *   skip lookup DAN store.
 * - no-cache (Cache-Control/Pragma / x-yurrouter-no-cache:true):
 *   skip lookup saja, store boleh.
 * noStore mengimplikasikan noCache (lookup ikut skip).
 */
export function requestCacheDirectives(headers) {
  const cc = headerTokens(headers, "cache-control");
  const pragma = headerTokens(headers, "pragma");
  const noStore = cc.has("no-store") || aliasTrue(headers, "x-yurrouter-cache-no-store");
  const noCache = noStore || cc.has("no-cache") || pragma.has("no-cache")
    || aliasTrue(headers, "x-yurrouter-no-cache");
  return { noStore, noCache };
}

/**
 * Respons tidak boleh masuk cache bersama: Cache-Control
 * no-store/private, Set-Cookie apa pun, atau Vary: *. Vary lain
 * diabaikan (kunci cache sudah memuat tenant+model+body).
 */
export function responseCacheStoreBlocked(headers) {
  const cc = headerTokens(headers, "cache-control");
  if (cc.has("no-store") || cc.has("private")) return true;
  if (headerValues(headers, "set-cookie").some((v) => v.trim() !== "")) return true;
  if (headerTokens(headers, "vary").has("*")) return true;
  return false;
}

function hasMeaningfulValue(value) {
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  return value != null && value !== false;
}

function contentHasValue(content) {
  if (typeof content === "string") return content.trim() !== "";
  if (!Array.isArray(content)) return hasMeaningfulValue(content);
  return content.some((part) => {
    if (typeof part === "string") return part.trim() !== "";
    if (!part || typeof part !== "object") return false;
    // Part teks dinilai dari teksnya; part non-teks (gambar/audio/dsb)
    // adalah isi walau tanpa field text.
    if (typeof part.text === "string") return part.text.trim() !== "";
    return hasMeaningfulValue(part);
  });
}

function choiceHasValue(choice) {
  if (!choice || typeof choice !== "object") return false;
  if (contentHasValue(choice.text)) return true;
  const message = choice.message || choice.delta || {};
  return contentHasValue(message.content)
    || hasMeaningfulValue(message.reasoning_content)
    || hasMeaningfulValue(message.reasoning)
    || hasMeaningfulValue(message.tool_calls)
    || hasMeaningfulValue(message.function_call)
    || hasMeaningfulValue(message.refusal)
    || hasMeaningfulValue(message.audio);
}

/**
 * Completion chat yang benar-benar kosong: ada `choices` tapi tidak satu
 * pun choice berisi content/reasoning/tool_calls/part. Tanpa `choices`
 * (error, embeddings, bentuk lain) BUKAN empty — jangan buang respons
 * yang tidak kita pahami bentuknya. Respons kosong tidak boleh masuk
 * cache: hit berikutnya menyajikan kekosongan yang sama berulang.
 */
export function isEmptyChatCompletion(body) {
  let parsed = body;
  if (typeof body === "string") {
    try { parsed = JSON.parse(body); } catch { return false; }
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.choices)) return false;
  return !parsed.choices.some(choiceHasValue);
}

function bodyToText(body) {
  if (body == null) return "";
  if (typeof body === "string") return body;
  if (Buffer.isBuffer(body)) return body.toString("utf8");
  if (body instanceof Uint8Array) return Buffer.from(body).toString("utf8");
  return JSON.stringify(body);
}

function tokensOf(entry) {
  if (Number.isFinite(entry.tokensSavedPerHit)) return entry.tokensSavedPerHit;
  if (Number.isFinite(entry.totalTokens)) return entry.totalTokens;
  const usage = entry.usage || {};
  const total = (usage.prompt_tokens || usage.input_tokens || 0)
    + (usage.completion_tokens || usage.output_tokens || 0);
  return Number.isFinite(total) ? total : 0;
}

/**
 * Cache LRU byte-bounded dengan TTL. get/set berbasis kunci, plus
 * getForRequest/setForRequest yang menurunkan kunci + memeriksa
 * cacheability dari body request.
 */
export function createResponseCache(opts = {}) {
  const cfg = { ...RESPONSE_CACHE_DEFAULTS };
  for (const k of ["ttlMs", "maxEntries", "maxBytes", "maxEntryBytes"]) {
    if (Number.isFinite(opts[k]) && opts[k] > 0) cfg[k] = opts[k];
  }
  if (Number.isFinite(opts.maxTemperature)) cfg.maxTemperature = opts.maxTemperature;
  if (cfg.maxEntryBytes > cfg.maxBytes) cfg.maxEntryBytes = cfg.maxBytes;
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const enabled = resolveEnabled(opts);

  const items = new Map(); // key -> entry, urutan = LRU (terlama di depan)
  let bytes = 0;
  let hits = 0;
  let misses = 0;
  let tokensSaved = 0;
  let evictions = 0;
  let expirations = 0;

  function remove(key) {
    const e = items.get(key);
    if (!e) return;
    items.delete(key);
    bytes = Math.max(0, bytes - e.size);
  }

  function sweepExpired(t) {
    for (const [key, e] of items) {
      if (t >= e.expiresAt) {
        remove(key);
        expirations += 1;
      }
    }
  }

  function enforceBudget() {
    while (items.size > cfg.maxEntries || bytes > cfg.maxBytes) {
      const oldest = items.keys().next().value;
      if (oldest === undefined) break;
      remove(oldest);
      evictions += 1;
    }
  }

  function get(key) {
    if (!enabled() || !key) return null;
    const e = items.get(key);
    if (!e) {
      misses += 1;
      return null;
    }
    if (now() >= e.expiresAt) {
      remove(key);
      expirations += 1;
      misses += 1;
      return null;
    }
    // Entri kosong warisan (tersimpan sebelum guard store ada) tidak
    // dilayani: buang + miss, tanpa hit/tokensSaved.
    if (isEmptyChatCompletion(e.body)) {
      remove(key);
      misses += 1;
      return null;
    }
    items.delete(key); // pindah ke paling baru
    items.set(key, e);
    e.hitCount += 1;
    hits += 1;
    tokensSaved += e.tokensSavedPerHit;
    return { ...e };
  }

  function set(key, entry = {}) {
    if (!enabled() || !key) return false;
    const bodyText = bodyToText(entry.body ?? entry.responseBody);
    if (!bodyText) return false;
    if (isEmptyChatCompletion(bodyText)) return false;
    const size = Buffer.byteLength(bodyText, "utf8");
    if (size > cfg.maxEntryBytes) return false;
    const t = now();
    sweepExpired(t);
    if (items.has(key)) remove(key);
    const stored = {
      key,
      model: String(entry.model || ""),
      body: bodyText,
      contentType: String(entry.contentType || "application/json"),
      statusCode: Number.isFinite(entry.statusCode) ? entry.statusCode : 200,
      tokensSavedPerHit: Math.max(0, tokensOf(entry) || 0),
      hitCount: 0,
      size,
      storedAt: t,
      expiresAt: t + cfg.ttlMs,
    };
    items.set(key, stored);
    bytes += size;
    enforceBudget();
    return items.has(key);
  }

  function getForRequest({ tenantId, sessionId, model, body } = {}) {
    if (!enabled()) return null;
    if (!isCacheableRequest(body, cfg).cacheable) return null;
    const key = buildResponseCacheKey({ tenantId, sessionId, model, body });
    return key ? get(key) : null;
  }

  function setForRequest({ tenantId, sessionId, model, body, responseBody, contentType, statusCode, usage, totalTokens } = {}) {
    if (!enabled()) return false;
    if (!isCacheableRequest(body, cfg).cacheable) return false;
    const key = buildResponseCacheKey({ tenantId, sessionId, model, body });
    if (!key) return false;
    return set(key, {
      model: model || body?.model, body: responseBody,
      contentType, statusCode, usage, totalTokens,
    });
  }

  function stats() {
    const total = hits + misses;
    return {
      enabled: enabled(),
      entries: items.size,
      bytes,
      maxBytes: cfg.maxBytes,
      maxEntryBytes: cfg.maxEntryBytes,
      ttlMs: cfg.ttlMs,
      hits,
      misses,
      hitRate: total ? hits / total : 0,
      tokensSaved,
      evictions,
      expirations,
    };
  }

  function clear() {
    items.clear();
    bytes = 0;
  }

  return {
    get, set, getForRequest, setForRequest, stats, clear,
    delete: (key) => { const had = items.has(key); remove(key); return had; },
    get size() { return items.size; },
  };
}

// ─── Singleton default (digerbang flag) ──────────────────────────────────

export const defaultResponseCache = createResponseCache();

export function responseCacheGetForRequest(args) {
  return defaultResponseCache.getForRequest(args);
}

export function responseCacheSetForRequest(args) {
  return defaultResponseCache.setForRequest(args);
}

export function responseCacheStats() {
  return defaultResponseCache.stats();
}
