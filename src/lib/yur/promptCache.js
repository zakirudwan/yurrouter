// YurRouter Fase 3 (kandidat 3) — prompt-cache passthrough + afinitas
// cache-optimized, diadaptasi dari sistem 9RouterX
// (internal/routing/cache_affinity.go + passthrough cache_control /
// cached_tokens di translator-nya, MIT — atribusi di NOTICE).
//
// Isi: helper meneruskan cache_control apa adanya (ekstrak / preservasi
// saat body ditransformasi / strip untuk provider yang menolaknya),
// normalisasi metrik cached token lintas format usage, derivasi kunci
// cache stabil, dan rendezvous (highest-random-weight) hashing supaya
// request berprefix sama menempel ke akun upstream yang sama selama
// jendela prompt-cache vendor.
//
// Gerbang: flag "promptCache" (default OFF). Helper murni di bawah
// adalah building block; titik masuk
// perilaku (planCacheAffinity) digerbang flag itu. Belum terpasang ke
// jalur proxy/translator. Modul server-only (node:crypto).

import { createHash } from "node:crypto";
import { isEnabled } from "./featureFlags.js";
import { stableStringify } from "./responseCache.js";

export const PROMPT_CACHE_FLAG = "promptCache";

export function isPromptCacheEnabled(opts = {}) {
  return isEnabled(PROMPT_CACHE_FLAG, opts);
}

export const MAX_EXPLICIT_CACHE_KEY_LEN = 4096;

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

// ─── cache_control passthrough ───────────────────────────────────────────

function collectCacheControl(node, path, out) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach((v, i) => collectCacheControl(v, `${path}[${i}]`, out));
    return;
  }
  if (node.cache_control && typeof node.cache_control === "object") {
    out.push({ path: path || "$", cache_control: clone(node.cache_control) });
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === "cache_control") continue;
    collectCacheControl(v, path ? `${path}.${k}` : k, out);
  }
}

/** Semua penanda cache_control di body: [{ path, cache_control }]. */
export function extractCacheControl(body) {
  const out = [];
  collectCacheControl(body, "", out);
  return out;
}

export function hasCacheControl(body) {
  return extractCacheControl(body).length > 0;
}

function preserveInto(source, target) {
  if (!source || !target || typeof source !== "object" || typeof target !== "object") return 0;
  if (Array.isArray(source) && Array.isArray(target)) {
    let n = 0;
    const len = Math.min(source.length, target.length);
    for (let i = 0; i < len; i += 1) n += preserveInto(source[i], target[i]);
    return n;
  }
  if (Array.isArray(source) || Array.isArray(target)) return 0;
  let n = 0;
  if (source.cache_control && typeof source.cache_control === "object" && !target.cache_control) {
    target.cache_control = clone(source.cache_control);
    n += 1;
  }
  for (const k of Object.keys(source)) {
    if (k === "cache_control") continue;
    if (target[k] && typeof target[k] === "object") n += preserveInto(source[k], target[k]);
  }
  return n;
}

/**
 * Salin cache_control dari body sumber ke body target (hasil transformasi
 * translator) pada posisi struktural yang sama, hanya bila target belum
 * punya. Input tidak dimutasi. Mengembalikan { body, preserved }.
 */
export function preserveCacheControl(sourceBody, targetBody) {
  const body = clone(targetBody);
  const preserved = preserveInto(sourceBody, body);
  return { body, preserved };
}

function stripFrom(node) {
  if (!node || typeof node !== "object") return 0;
  let n = 0;
  if (Array.isArray(node)) {
    for (const v of node) n += stripFrom(v);
    return n;
  }
  if ("cache_control" in node) {
    delete node.cache_control;
    n += 1;
  }
  for (const v of Object.values(node)) n += stripFrom(v);
  return n;
}

/** Body tanpa cache_control (provider yang menolak field itu). Input utuh. */
export function stripCacheControl(body) {
  const out = clone(body);
  const removed = stripFrom(out);
  return { body: out, removed };
}

// ─── Metrik cached token ─────────────────────────────────────────────────

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Normalisasi metrik prompt-cache dari usage lintas format:
 * OpenAI (prompt_tokens_details.cached_tokens / input_tokens_details),
 * Anthropic (cache_read_input_tokens / cache_creation_input_tokens),
 * Gemini (usageMetadata.cachedContentTokenCount). Terima object usage
 * langsung atau respons utuh yang memuat usage/usageMetadata.
 */
export function extractCachedTokens(usageOrResponse) {
  const root = usageOrResponse && typeof usageOrResponse === "object" ? usageOrResponse : {};
  const usage = root.usage && typeof root.usage === "object" ? root.usage : root;
  const meta = root.usageMetadata && typeof root.usageMetadata === "object"
    ? root.usageMetadata
    : (usage.usageMetadata || {});
  const cacheReadTokens = num(usage.cache_read_input_tokens)
    || num(usage.cached_tokens)
    || num(usage.prompt_tokens_details?.cached_tokens)
    || num(usage.input_tokens_details?.cached_tokens)
    || num(meta.cachedContentTokenCount);
  const cacheCreationTokens = num(usage.cache_creation_input_tokens)
    || num(usage.cache_creation_tokens)
    || num(usage.prompt_tokens_details?.cache_creation_tokens);
  return {
    cachedTokens: cacheReadTokens,
    cacheReadTokens,
    cacheCreationTokens,
  };
}

/**
 * Gabungkan metrik cached token ternormalisasi ke object usage (salinan
 * baru): cached_tokens + cache_creation_input_tokens, hanya mengisi yang
 * belum ada / nol. Input tidak dimutasi.
 */
export function withCachedTokenUsage(usage, extracted) {
  const out = { ...(usage && typeof usage === "object" ? usage : {}) };
  const ext = extracted || extractCachedTokens(out);
  if (ext.cachedTokens > 0 && !num(out.cached_tokens)) out.cached_tokens = ext.cachedTokens;
  if (ext.cacheCreationTokens > 0 && !num(out.cache_creation_input_tokens)) {
    out.cache_creation_input_tokens = ext.cacheCreationTokens;
  }
  return out;
}

// ─── Kunci cache + rendezvous hashing ────────────────────────────────────

/**
 * Kunci cache stabil untuk body request: prompt_cache_key eksplisit
 * (top-level, lalu metadata; maks 4096 karakter) menang apa adanya.
 * Tanpa itu: SHA-256 dari prefix stabil — system + semua pesan sebelum
 * turn user terakhir (bagian yang berubah tiap turn dikeluarkan).
 * Mengembalikan "" bila tidak ada prefix yang bisa dipakai ulang.
 */
export function promptCacheKey(body) {
  let req = body;
  if (typeof body === "string") {
    try { req = JSON.parse(body); } catch { return ""; }
  }
  if (!req || typeof req !== "object") return "";
  for (const candidate of [req.prompt_cache_key, req.metadata?.prompt_cache_key]) {
    if (typeof candidate === "string" && candidate.length > 0
      && candidate.length <= MAX_EXPLICIT_CACHE_KEY_LEN) {
      return candidate;
    }
  }
  const messages = Array.isArray(req.messages) ? req.messages : null;
  if (!messages || messages.length < 2) return "";
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") { lastUser = i; break; }
  }
  if (lastUser <= 0) return "";
  const prefix = { system: req.system ?? null, messages: messages.slice(0, lastUser) };
  return createHash("sha256").update(stableStringify(prefix)).digest("hex");
}

function candidateId(candidate) {
  if (typeof candidate === "string") return candidate;
  if (candidate && typeof candidate === "object") {
    return String(candidate.id ?? candidate.connectionId ?? candidate.name ?? "");
  }
  return String(candidate ?? "");
}

function rendezvousScore(key, id) {
  return createHash("sha256").update(String(key)).update("\x00").update(id).digest("hex");
}

/**
 * Urutkan kandidat menurut bobot rendezvous untuk kunci ini (tertinggi
 * dulu). Order-independent: pemenang hanya bergantung pada (kunci,
 * himpunan kandidat); kandidat yang hilang hanya memindahkan kunci yang
 * tadinya menempel padanya — prompt cache tetap hangat saat pool berubah.
 * Kandidat boleh string atau object ber-id/connectionId; tipe dipertahankan.
 */
export function orderByRendezvous(key, candidates) {
  const list = Array.isArray(candidates) ? [...candidates] : [];
  if (list.length <= 1) return list;
  return list
    .map((candidate, i) => ({ candidate, i, score: rendezvousScore(key, candidateId(candidate)) }))
    .sort((a, b) => (a.score < b.score ? 1 : a.score > b.score ? -1 : a.i - b.i))
    .map((x) => x.candidate);
}

/** Kandidat pemenang rendezvous untuk kunci ini, atau null bila kosong. */
export function pickByRendezvous(key, candidates) {
  const ordered = orderByRendezvous(key, candidates);
  return ordered.length ? ordered[0] : null;
}

/**
 * Rencana afinitas cache-optimized (titik masuk yang digerbang flag):
 * flag mati / tidak ada kunci prefix → urutan kandidat apa adanya.
 * Flag menyala → kandidat diurutkan rendezvous atas kunci cache body.
 */
export function planCacheAffinity(body, candidates, opts = {}) {
  const list = Array.isArray(candidates) ? [...candidates] : [];
  const enabled = opts.enabled !== undefined
    ? Boolean(opts.enabled)
    : isPromptCacheEnabled(opts.flagOpts || {});
  if (!enabled) return { key: "", ordered: list, applied: false, reason: "disabled" };
  const key = promptCacheKey(body);
  if (!key) return { key: "", ordered: list, applied: false, reason: "no cache prefix" };
  return { key, ordered: orderByRendezvous(key, list), applied: true, reason: "cache-optimized" };
}
