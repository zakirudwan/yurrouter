// YurRouter — usage/pricing/quota aggregation native (R6,
// 4 Des 2026): port Rust `rust/yur-native/src/usage.rs` dengan
// fallback JS identik di file ini.
//
// Sumber logika murni: open-sse/providers/pricing.js (tabel +
// resolusi harga + biaya token), agregasi usageRepo.js
// (harian/live/chart/recent/active/last10), inti quotaPool.js
// (pool usage, keputusan reservasi, estimasi token), dan inti
// freeRankings.js (buildFreeRankings + quotaSummary
// strategies.js). DB, transaksi, registry kanonikalisasi
// provider, dan zona waktu lokal tetap di caller JS: kunci yang
// menyeberang sudah ternormalisasi, offset zona diteruskan
// eksplisit.
//
// Opt-in: DEFAULT fallback JS untuk semua fungsi di file ini;
// native Rust hanya bila YUR_NATIVE_USAGE=1 persis (nilai lain
// — unset/0/true — = fallback). Semantik sama dengan config/
// translator, dibaca per panggilan supaya bisa di-toggle tanpa
// restart. Beda dengan SSE (default native teks >= 64 KiB,
// YUR_NATIVE_SSE=0 kill). Semua panggilan addon dibungkus
// throw -> fallback JS identik.
//
// Addon TIDAK pernah wajib (pola native.js): kandidat env
// YUR_NATIVE_PATH (hanya path itu), paket optionalDependencies,
// lalu build lokal rust/yur-native. Addon lama tanpa fungsi
// usage* tetap dipakai fungsi lain; di sini per fungsi jatuh ke
// fallback. Gerbang delegasi menjaga tepi JS yang tidak bisa
// menyeberang persis: input tidak setia JSON (undefined,
// NaN/Infinity, -0, BigInt, toJSON, siklus, surrogate tunggal),
// kunci warisan prototipe pada agregasi objek polos, field
// numerik bukan-angka (konkatenasi string di aslinya),
// timestamp non-ISO berzona, dan kunci peringkat di luar
// alfabet aman localeCompare ([a-z0-9/.-]).

import { createRequire } from "module";
import { createHash } from "node:crypto";
import {
  isFreeModel as pricingIsFreeModel,
  matchPattern as pricingMatchPattern,
  getPricingForModel as pricingGetPricingForModel,
  formatCost as pricingFormatCost,
  calculateCostFromTokens as pricingCalculateCostFromTokens,
} from "open-sse/providers/pricing.js";
import {
  tierOfPower as scorerTierOfPower,
  extractPromptText as scorerExtractPromptText,
  collectSignals as scorerCollectSignals,
} from "./scorer.js";
import {
  aggregateDecayedRollupRows as freeScoreAggregateDecayed,
  scoreFreeModel as freeScoreScoreFreeModel,
  mapAuthenticityVerdict as freeScoreMapVerdict,
  INSUFFICIENT_LABEL,
} from "./freeScore.js";

const HELLO = "hello from yur-native";

function platformTriple() {
  const { platform, arch } = process;
  if (platform === "linux") {
    let libc = "gnu";
    try {
      const header = process.report?.getReport?.()?.header;
      if (header && !header.glibcVersionRuntime) libc = "musl";
    } catch {
      // Default gnu; kandidat salah hanya gagal muat -> fallback.
    }
    return `linux-${arch}-${libc}`;
  }
  if (platform === "android") return `android-${arch}`;
  if (platform === "darwin") return `darwin-${arch}`;
  if (platform === "win32") return `win32-${arch}-msvc`;
  return `${platform}-${arch}`;
}

function candidates() {
  const override = process.env.YUR_NATIVE_PATH;
  if (override) return [override];
  const triple = platformTriple();
  return [
    `@yurrouter/yur-native-${triple}`,
    `../../../rust/yur-native/yur-native.${triple}.node`,
    "../../../rust/yur-native/yur-native.node",
  ];
}

let addon = null;
let loadError = null;

try {
  const require = createRequire(import.meta.url);
  const errors = [];
  for (const candidate of candidates()) {
    try {
      const loaded = require(candidate);
      if (typeof loaded?.hello !== "function" || loaded.hello() !== HELLO) {
        throw new Error(`addon ${candidate} tidak menjawab hello() yang diharapkan`);
      }
      addon = loaded;
      break;
    } catch (error) {
      errors.push(`${candidate}: ${error?.message || error}`);
    }
  }
  if (!addon) loadError = errors.join("; ");
} catch (error) {
  loadError = String(error?.message || error);
}

/**
 * Opt-in: hanya YUR_NATIVE_USAGE=1 persis yang menyalakan
 * native; default (unset/nilai lain) fallback JS. Dibaca per
 * panggilan (bukan saat load) supaya bisa di-toggle tanpa
 * restart dan mudah dites (pola translatorNative).
 */
function nativeEnabled() {
  return process.env.YUR_NATIVE_USAGE === "1";
}

/** true bila opt-in aktif, addon termuat, dan punya fungsi usage*. */
export function isUsageNative() {
  return nativeEnabled() && addon !== null && typeof addon.usageGetPricingForModel === "function";
}

/** Alasan native tidak dipakai (null bila native aktif). */
export function usageNativeLoadError() {
  if (!nativeEnabled()) {
    return "native opt-in mati (default fallback); set YUR_NATIVE_USAGE=1 untuk native";
  }
  return loadError;
}

function nativeFn(name) {
  if (!nativeEnabled()) return null;
  return addon && typeof addon[name] === "function" ? addon[name] : null;
}

// ─── Gerbang penyeberangan ───────────────────────────────────────────────

function hasLoneSurrogate(s) {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

// Setia JSON = JSON.parse(JSON.stringify(v)) berperilaku sama
// di agregasi. -0 ditolak (stringify mengubahnya jadi 0).
function isJsonFaithful(value, depth = 0, seen = new Set()) {
  if (depth > 400) return false;
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (typeof value === "string") return !hasLoneSurrogate(value);
  if (typeof value !== "object") return false;
  if (typeof value.toJSON === "function") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  let ok = true;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length && ok; i++) {
      if (!(i in value) || !isJsonFaithful(value[i], depth + 1, seen)) ok = false;
    }
  } else {
    for (const k of Object.keys(value)) {
      if (hasLoneSurrogate(k) || !isJsonFaithful(value[k], depth + 1, seen)) {
        ok = false;
        break;
      }
    }
  }
  seen.delete(value);
  return ok;
}

// Kunci warisan Object.prototype: agregasi objek polos JS
// menemukan nilai warisan untuk kunci ini (counter "constructor"
// menempel ke fungsi Object), Rust memperlakukannya kunci biasa.
const PROTOTYPE_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

function containsPrototypeString(value, depth = 0) {
  if (depth > 400) return true;
  if (typeof value === "string") return PROTOTYPE_KEYS.has(value);
  if (Array.isArray(value)) return value.some((v) => containsPrototypeString(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.entries(value).some(
      ([k, v]) => PROTOTYPE_KEYS.has(k) || containsPrototypeString(v, depth + 1),
    );
  }
  return false;
}

// Field yang di aslinya dijumlahkan dengan += : nilai
// bukan-angka (string) terkonkatenasi di JS, jadi tidak
// menyeberang. null/undefined aman (|| 0 / ?? 0).
const NUMERIC_KEYS = new Set([
  "requests", "promptTokens", "completionTokens", "cachedTokens", "cost",
  "prompt_tokens", "input_tokens", "completion_tokens", "output_tokens",
  "cached_tokens", "cache_read_input_tokens", "cache_creation_input_tokens",
  "reasoning_tokens", "successes", "failures", "latencySumMs", "latencyCount",
  "latLt500", "latLt1000", "latLt2000", "latLt5000", "latLt15000", "latGte15000",
  "bucketHour", "tokens", "reserved",
  "rpmUsed", "rpdUsed", "tpmUsed", "tpdUsed",
  "rpmLimit", "rpdLimit", "tpmLimit", "tpdLimit",
  "rpmWindowStart", "rpdWindowStart", "tpmWindowStart", "tpdWindowStart",
  "exhaustedUntil", "p95LatencyMs", "probesOk", "probesTotal", "quotaHeadroom",
]);

function numericFieldsClean(value, depth = 0) {
  if (depth > 400) return false;
  if (Array.isArray(value)) return value.every((v) => numericFieldsClean(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.entries(value).every(([k, v]) => {
      // "tokens" ambigu: angka di reservasi kuota, objek
      // {prompt_tokens, ...} di baris usage. Objeknya direkursi
      // (field di dalamnya tetap diperiksa), bukan ditolak —
      // menolaknya membuat agregasi bertoken tidak pernah native.
      if (k === "tokens" && v !== null && typeof v === "object") {
        return numericFieldsClean(v, depth + 1);
      }
      if (NUMERIC_KEYS.has(k) && v !== null && v !== undefined && typeof v !== "number") {
        return false;
      }
      return numericFieldsClean(v, depth + 1);
    });
  }
  return true;
}

const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2}|[+-]\d{4}|[+-]\d{2}))?$/;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function timestampsClean(value, depth = 0) {
  if (depth > 400) return false;
  if (Array.isArray(value)) return value.every((v) => timestampsClean(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.entries(value).every(([k, v]) => {
      if (k === "timestamp" && v !== null && v !== undefined) {
        if (typeof v !== "string" || !ISO_TIMESTAMP_RE.test(v)) return false;
      }
      if ((k === "dateKey" || k === "todayKey") && v !== null && v !== undefined) {
        if (typeof v !== "string" || !DATE_KEY_RE.test(v)) return false;
      }
      if (k === "lastUsed" && typeof v === "string") {
        if (!ISO_TIMESTAMP_RE.test(v) && !DATE_KEY_RE.test(v)) return false;
      }
      return timestampsClean(v, depth + 1);
    });
  }
  return true;
}

// Gerbang umum agregasi JSON: setia JSON + tanpa kunci
// prototipe + field numerik bersih + timestamp ISO berzona.
function aggregationClean(value) {
  return (
    isJsonFaithful(value) &&
    !containsPrototypeString(value) &&
    numericFieldsClean(value) &&
    timestampsClean(value)
  );
}

function jsonNative(name, args, fallback) {
  const fn = nativeFn(name);
  if (fn) {
    try {
      return JSON.parse(fn(...args));
    } catch {
      // Parser Rust menolak / surrogate: fallback identik.
    }
  }
  return fallback();
}

const isAscii = (s) => /^[\x00-\x7f]*$/.test(s);
const isStringOrNullish = (v) => v === null || v === undefined || typeof v === "string";

// ─── Pricing ─────────────────────────────────────────────────────────────

/** Namespace gratis $0 (pricing.js isFreeModel). */
export function isFreeModel(model) {
  const fn = nativeFn("usageIsFreeModel");
  if (fn && isStringOrNullish(model) && !hasLoneSurrogate(model || "")) {
    try {
      return fn(model ?? null);
    } catch {
      // fallback di bawah
    }
  }
  return pricingIsFreeModel(model);
}

/** Glob harga case-insensitive (pricing.js matchPattern). */
export function matchPattern(pattern, model) {
  const fn = nativeFn("usageMatchPattern");
  if (
    fn &&
    typeof pattern === "string" &&
    typeof model === "string" &&
    isAscii(pattern) &&
    isAscii(model)
  ) {
    try {
      return fn(pattern, model);
    } catch {
      // fallback di bawah
    }
  }
  return pricingMatchPattern(pattern, model);
}

/**
 * Resolusi harga 4 langkah (pricing.js getPricingForModel).
 * Kunci prototipe / non-ASCII jatuh ke implementasi asli
 * (tabel JS satu sumber; tabel Rust diverifikasi per-entri
 * oleh korpus paritas).
 */
export function getPricingForModel(provider, model) {
  const fn = nativeFn("usageGetPricingForModel");
  const baseModel =
    typeof model === "string" && model.includes("/") ? model.split("/").pop() : model;
  if (
    fn &&
    isStringOrNullish(provider) &&
    isStringOrNullish(model) &&
    isAscii(provider || "") &&
    isAscii(model || "") &&
    !PROTOTYPE_KEYS.has(provider) &&
    !PROTOTYPE_KEYS.has(model) &&
    !PROTOTYPE_KEYS.has(baseModel)
  ) {
    try {
      const json = fn(provider ?? null, model ?? null);
      return json === null || json === undefined ? null : JSON.parse(json);
    } catch {
      // fallback di bawah
    }
  }
  return pricingGetPricingForModel(provider, model);
}

/** Format biaya display (pricing.js formatCost). */
export function formatCost(cost) {
  const fn = nativeFn("usageFormatCost");
  if (fn && typeof cost === "number") {
    try {
      return fn(cost);
    } catch {
      // fallback di bawah
    }
  }
  return pricingFormatCost(cost);
}

/** Biaya dari token + harga (pricing.js calculateCostFromTokens). */
export function calculateCostFromTokens(tokens, pricing) {
  const fn = nativeFn("usageCalculateCostFromTokens");
  if (fn && isJsonFaithful(tokens) && isJsonFaithful(pricing)) {
    try {
      const result = fn(JSON.stringify(tokens), JSON.stringify(pricing));
      // Bentuk garbage (string/objek/null dari addon rusak) tidak
      // boleh jadi cost tersimpan; NaN tetap sah (pricing {} di
      // fallback JS memang menghasilkan NaN).
      if (typeof result === "number") return result;
    } catch {
      // fallback di bawah
    }
  }
  return pricingCalculateCostFromTokens(tokens, pricing);
}

/** Inti calculateCost usageRepo tanpa harga kustom DB. */
export function calculateCost(provider, model, tokens) {
  const fn = nativeFn("usageCalculateCost");
  const baseModel =
    typeof model === "string" && model.includes("/") ? model.split("/").pop() : model;
  if (
    fn &&
    isStringOrNullish(provider) &&
    isStringOrNullish(model) &&
    isAscii(provider || "") &&
    isAscii(model || "") &&
    !PROTOTYPE_KEYS.has(provider) &&
    !PROTOTYPE_KEYS.has(model) &&
    !PROTOTYPE_KEYS.has(baseModel) &&
    isJsonFaithful(tokens)
  ) {
    try {
      const result = fn(provider ?? null, model ?? null, JSON.stringify(tokens));
      // Sama seperti calculateCostFromTokens: hanya number sah.
      if (typeof result === "number") return result;
    } catch {
      // fallback di bawah
    }
  }
  if (!tokens || !provider || !model) return 0;
  const pricing = pricingGetPricingForModel(provider, model);
  if (!pricing) return 0;
  return pricingCalculateCostFromTokens(tokens, pricing);
}

/** Tingkat tangga dari power (scorer.js tierOfPower). */
export function tierOfPower(power) {
  const fn = nativeFn("usageTierOfPower");
  if (fn && typeof power === "number") {
    try {
      return fn(power);
    } catch {
      // fallback di bawah
    }
  }
  return scorerTierOfPower(power);
}

// ─── usageRepo: mask / bucket / tanggal ──────────────────────────────────

function maskApiKeyFallback(key) {
  if (!key || typeof key !== "string") return null;
  const trimmed = key.trim();
  if (trimmed.length <= 12) return trimmed.charAt(0) + "***";
  return trimmed.slice(0, 8) + "***" + trimmed.slice(-4);
}

/** Mask kunci API untuk dashboard (usageRepo maskApiKey). */
export function maskApiKey(key) {
  const fn = nativeFn("usageMaskApiKey");
  const hasAstral =
    typeof key === "string" && [...key].some((c) => c.codePointAt(0) > 0xffff);
  if (fn && isStringOrNullish(key) && !hasAstral && !hasLoneSurrogate(key || "")) {
    try {
      return fn(key ?? null) ?? null;
    } catch {
      // fallback di bawah
    }
  }
  return maskApiKeyFallback(key);
}

function apiKeyBucketKeyFallback(apiKey, model, provider) {
  const digest = createHash("sha256").update(String(apiKey)).digest("hex").slice(0, 16);
  return `${digest}|${model}|${provider || "unknown"}`;
}

/** Kunci bucket byApiKey: hash kunci + model + provider. */
export function apiKeyBucketKey(apiKey, model, provider) {
  const fn = nativeFn("usageApiKeyBucketKey");
  if (
    fn &&
    typeof apiKey === "string" &&
    !hasLoneSurrogate(apiKey) &&
    isJsonFaithful(model) &&
    isJsonFaithful(provider)
  ) {
    try {
      return fn(apiKey, JSON.stringify(model), JSON.stringify(provider));
    } catch {
      // fallback di bawah
    }
  }
  return apiKeyBucketKeyFallback(apiKey, model, provider);
}

function dateKeyAtOffsetFallback(timestampMs, offsetMinutes) {
  if (!Number.isFinite(timestampMs) || Math.abs(timestampMs) > 8.64e15) {
    return "NaN-NaN-NaN";
  }
  const shifted = timestampMs + offsetMinutes * 60000;
  if (!Number.isFinite(shifted) || Math.abs(shifted) > 8.64e15 + 86400000) {
    return "NaN-NaN-NaN";
  }
  const d = new Date(shifted);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Kunci tanggal lokal (getLocalDateKey) untuk timestamp +
 * offset zona menit-di-timur-UTC (caller: -getTimezoneOffset()
 * pada timestamp itu).
 */
export function dateKeyAtOffset(timestampMs, offsetMinutes) {
  const fn = nativeFn("usageDateKeyAtOffset");
  if (fn && typeof timestampMs === "number" && typeof offsetMinutes === "number") {
    try {
      return fn(timestampMs, offsetMinutes);
    } catch {
      // fallback di bawah
    }
  }
  return dateKeyAtOffsetFallback(timestampMs, offsetMinutes);
}

// ─── usageRepo: agregasi harian ──────────────────────────────────────────

function addToCounterFallback(target, key, values) {
  if (!target[key]) {
    target[key] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
  }
  target[key].requests += values.requests || 1;
  target[key].promptTokens += values.promptTokens || 0;
  target[key].completionTokens += values.completionTokens || 0;
  target[key].cachedTokens += values.cachedTokens || 0;
  target[key].cost += values.cost || 0;
  if (values.meta) Object.assign(target[key], values.meta);
}

function aggregateEntryToDayFallback(day, entry) {
  const promptTokens = entry.tokens?.prompt_tokens || entry.tokens?.input_tokens || 0;
  const completionTokens = entry.tokens?.completion_tokens || entry.tokens?.output_tokens || 0;
  const cachedTokens = entry.tokens?.cached_tokens || entry.tokens?.cache_read_input_tokens || 0;
  const cost = entry.cost || 0;
  const vals = { promptTokens, completionTokens, cachedTokens, cost };

  day.requests = (day.requests || 0) + 1;
  day.promptTokens = (day.promptTokens || 0) + promptTokens;
  day.completionTokens = (day.completionTokens || 0) + completionTokens;
  day.cachedTokens = (day.cachedTokens || 0) + cachedTokens;
  day.cost = (day.cost || 0) + cost;

  day.byProvider ||= {};
  day.byModel ||= {};
  day.byAccount ||= {};
  day.byApiKey ||= {};
  day.byEndpoint ||= {};

  if (entry.provider) addToCounterFallback(day.byProvider, entry.provider, vals);

  const modelKey = entry.provider ? `${entry.model}|${entry.provider}` : entry.model;
  addToCounterFallback(day.byModel, modelKey, {
    ...vals,
    meta: { rawModel: entry.model, provider: entry.provider },
  });

  if (entry.connectionId) {
    addToCounterFallback(day.byAccount, entry.connectionId, {
      ...vals,
      meta: { rawModel: entry.model, provider: entry.provider },
    });
  }

  const apiKeyVal = entry.apiKey && typeof entry.apiKey === "string" ? entry.apiKey : "local-no-key";
  const akModelKey = `${apiKeyVal}|${entry.model}|${entry.provider || "unknown"}`;
  addToCounterFallback(day.byApiKey, akModelKey, {
    ...vals,
    meta: { rawModel: entry.model, provider: entry.provider, apiKey: entry.apiKey || null },
  });

  const endpoint = entry.endpoint || "Unknown";
  const epKey = `${endpoint}|${entry.model}|${entry.provider || "unknown"}`;
  addToCounterFallback(day.byEndpoint, epKey, {
    ...vals,
    meta: { endpoint, rawModel: entry.model, provider: entry.provider },
  });
  return day;
}

/**
 * aggregateEntryToDay murni: mengembalikan hari BARU (aslinya
 * memutasi; fallback mengklon dalam dulu supaya kontraknya
 * sama dengan Rust).
 */
export function aggregateEntryToDay(day, entry) {
  const fn = nativeFn("usageAggregateEntryToDay");
  if (
    fn &&
    day &&
    typeof day === "object" &&
    !Array.isArray(day) &&
    entry &&
    typeof entry === "object" &&
    // Meta fallback membawa rawModel/provider = undefined bila
    // model/provider absen; JSON Rust mengembalikannya null.
    // Tepi tak-terwakili itu tetap di fallback (persis).
    typeof entry.model === "string" &&
    typeof entry.provider === "string" &&
    aggregationClean(day) &&
    aggregationClean(entry)
  ) {
    try {
      return JSON.parse(fn(JSON.stringify(day), JSON.stringify(entry)));
    } catch {
      // fallback di bawah
    }
  }
  return aggregateEntryToDayFallback(structuredClone(day), entry);
}

// ─── usageRepo: inti agregasi getUsageStats ──────────────────────────────

function aggregateUsageStatsCoreFallback(input) {
  const period = input?.period ?? "all";
  const connectionMap = input?.connectionMap || {};
  const providerNodeNameMap = input?.providerNodeNameMap || {};
  const apiKeyMap = input?.apiKeyMap || {};
  const stats = {
    totalRequests: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    totalCachedTokens: 0,
    totalCost: 0,
    byProvider: {},
    byModel: {},
    byAccount: {},
    byApiKey: {},
    byEndpoint: {},
  };
  const useDailySummary = period !== "24h" && period !== "today";

  if (useDailySummary) {
    for (const dr of input?.dayRows || []) {
      const dateKey = dr.dateKey;
      const day = dr.data || {};
      stats.totalPromptTokens += day.promptTokens || 0;
      stats.totalCompletionTokens += day.completionTokens || 0;
      stats.totalCachedTokens += day.cachedTokens || 0;
      stats.totalCost += day.cost || 0;

      for (const [prov, p] of Object.entries(day.byProvider || {})) {
        if (!stats.byProvider[prov]) {
          stats.byProvider[prov] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
        }
        stats.byProvider[prov].requests += p.requests || 0;
        stats.byProvider[prov].promptTokens += p.promptTokens || 0;
        stats.byProvider[prov].completionTokens += p.completionTokens || 0;
        stats.byProvider[prov].cachedTokens += p.cachedTokens || 0;
        stats.byProvider[prov].cost += p.cost || 0;
      }

      for (const [mk, m] of Object.entries(day.byModel || {})) {
        const rawModel = m.rawModel || mk.split("|")[0];
        const provider = m.provider || mk.split("|")[1] || "";
        const statsKey = provider ? `${rawModel} (${provider})` : rawModel;
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byModel[statsKey]) {
          stats.byModel[statsKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        stats.byModel[statsKey].requests += m.requests || 0;
        stats.byModel[statsKey].promptTokens += m.promptTokens || 0;
        stats.byModel[statsKey].completionTokens += m.completionTokens || 0;
        stats.byModel[statsKey].cachedTokens += m.cachedTokens || 0;
        stats.byModel[statsKey].cost += m.cost || 0;
        if (dateKey > (stats.byModel[statsKey].lastUsed || "")) stats.byModel[statsKey].lastUsed = dateKey;
      }

      for (const [connId, a] of Object.entries(day.byAccount || {})) {
        const accountName = connectionMap[connId] || `Account ${connId.slice(0, 8)}...`;
        const rawModel = a.rawModel || "";
        const provider = a.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const accountKey = `${rawModel} (${provider} - ${accountName})`;
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, connectionId: connId, accountName, lastUsed: dateKey };
        }
        stats.byAccount[accountKey].requests += a.requests || 0;
        stats.byAccount[accountKey].promptTokens += a.promptTokens || 0;
        stats.byAccount[accountKey].completionTokens += a.completionTokens || 0;
        stats.byAccount[accountKey].cachedTokens += a.cachedTokens || 0;
        stats.byAccount[accountKey].cost += a.cost || 0;
        if (dateKey > (stats.byAccount[accountKey].lastUsed || "")) stats.byAccount[accountKey].lastUsed = dateKey;
      }

      for (const [, ak] of Object.entries(day.byApiKey || {})) {
        const rawModel = ak.rawModel || "";
        const provider = ak.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const apiKeyVal = ak.apiKey ? ak.apiKey.trim() : null;
        const keyInfo = apiKeyVal ? apiKeyMap[apiKeyVal] : null;
        const apiKeyMasked = maskApiKeyFallback(apiKeyVal);
        const keyName = keyInfo?.name || (apiKeyVal ? apiKeyMasked || apiKeyVal.slice(0, 8) + "..." : "Local (No API Key)");
        const apiKeyKey = apiKeyMasked || "local-no-key";
        const bucketKey = apiKeyVal
          ? apiKeyBucketKeyFallback(apiKeyVal, rawModel, provider)
          : "local-no-key";
        if (!stats.byApiKey[bucketKey]) {
          stats.byApiKey[bucketKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, apiKeyMasked, keyName, apiKeyKey, lastUsed: dateKey };
        }
        stats.byApiKey[bucketKey].requests += ak.requests || 0;
        stats.byApiKey[bucketKey].promptTokens += ak.promptTokens || 0;
        stats.byApiKey[bucketKey].completionTokens += ak.completionTokens || 0;
        stats.byApiKey[bucketKey].cachedTokens += ak.cachedTokens || 0;
        stats.byApiKey[bucketKey].cost += ak.cost || 0;
        if (dateKey > (stats.byApiKey[bucketKey].lastUsed || "")) stats.byApiKey[bucketKey].lastUsed = dateKey;
      }

      for (const [epKey, ep] of Object.entries(day.byEndpoint || {})) {
        const endpoint = ep.endpoint || epKey.split("|")[0] || "Unknown";
        const rawModel = ep.rawModel || "";
        const provider = ep.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byEndpoint[epKey]) {
          stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        stats.byEndpoint[epKey].requests += ep.requests || 0;
        stats.byEndpoint[epKey].promptTokens += ep.promptTokens || 0;
        stats.byEndpoint[epKey].completionTokens += ep.completionTokens || 0;
        stats.byEndpoint[epKey].cachedTokens += ep.cachedTokens || 0;
        stats.byEndpoint[epKey].cost += ep.cost || 0;
        if (dateKey > (stats.byEndpoint[epKey].lastUsed || "")) stats.byEndpoint[epKey].lastUsed = dateKey;
      }
    }

    for (const e of input?.overlayRows || []) {
      const ts = e.timestamp;
      const modelKey = e.provider ? `${e.model} (${e.provider})` : e.model;
      if (stats.byModel[modelKey] && new Date(ts) > new Date(stats.byModel[modelKey].lastUsed)) {
        stats.byModel[modelKey].lastUsed = ts;
      }
      if (e.connectionId) {
        const accountName = connectionMap[e.connectionId] || `Account ${e.connectionId.slice(0, 8)}...`;
        const accountKey = `${e.model} (${e.provider} - ${accountName})`;
        if (stats.byAccount[accountKey] && new Date(ts) > new Date(stats.byAccount[accountKey].lastUsed)) {
          stats.byAccount[accountKey].lastUsed = ts;
        }
      }
      const apiKeyKey = e.apiKey && typeof e.apiKey === "string"
        ? apiKeyBucketKeyFallback(e.apiKey, e.model, e.provider)
        : "local-no-key";
      if (stats.byApiKey[apiKeyKey] && new Date(ts) > new Date(stats.byApiKey[apiKeyKey].lastUsed)) {
        stats.byApiKey[apiKeyKey].lastUsed = ts;
      }
      const endpoint = e.endpoint || "Unknown";
      const endpointKey = `${endpoint}|${e.model}|${e.provider || "unknown"}`;
      if (stats.byEndpoint[endpointKey] && new Date(ts) > new Date(stats.byEndpoint[endpointKey].lastUsed)) {
        stats.byEndpoint[endpointKey].lastUsed = ts;
      }
    }
  } else {
    for (const r of input?.liveRows || []) {
      const tokens = r.tokens || {};
      const promptTokens = tokens.prompt_tokens || tokens.input_tokens || r.promptTokens || 0;
      const completionTokens = tokens.completion_tokens || tokens.output_tokens || r.completionTokens || 0;
      const cachedTokens = tokens.cached_tokens || tokens.cache_read_input_tokens || 0;
      const entryCost = r.cost || 0;
      const providerDisplayName = providerNodeNameMap[r.provider] || r.provider;

      stats.totalPromptTokens += promptTokens;
      stats.totalCompletionTokens += completionTokens;
      stats.totalCachedTokens += cachedTokens;
      stats.totalCost += entryCost;

      if (!stats.byProvider[r.provider]) {
        stats.byProvider[r.provider] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
      }
      stats.byProvider[r.provider].requests++;
      stats.byProvider[r.provider].promptTokens += promptTokens;
      stats.byProvider[r.provider].completionTokens += completionTokens;
      stats.byProvider[r.provider].cachedTokens += cachedTokens;
      stats.byProvider[r.provider].cost += entryCost;

      const modelKey = r.provider ? `${r.model} (${r.provider})` : r.model;
      if (!stats.byModel[modelKey]) {
        stats.byModel[modelKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, lastUsed: r.timestamp };
      }
      stats.byModel[modelKey].requests++;
      stats.byModel[modelKey].promptTokens += promptTokens;
      stats.byModel[modelKey].completionTokens += completionTokens;
      stats.byModel[modelKey].cachedTokens += cachedTokens;
      stats.byModel[modelKey].cost += entryCost;
      if (new Date(r.timestamp) > new Date(stats.byModel[modelKey].lastUsed)) stats.byModel[modelKey].lastUsed = r.timestamp;

      if (r.connectionId) {
        const accountName = connectionMap[r.connectionId] || `Account ${r.connectionId.slice(0, 8)}...`;
        const accountKey = `${r.model} (${r.provider} - ${accountName})`;
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, connectionId: r.connectionId, accountName, lastUsed: r.timestamp };
        }
        stats.byAccount[accountKey].requests++;
        stats.byAccount[accountKey].promptTokens += promptTokens;
        stats.byAccount[accountKey].completionTokens += completionTokens;
        stats.byAccount[accountKey].cachedTokens += cachedTokens;
        stats.byAccount[accountKey].cost += entryCost;
        if (new Date(r.timestamp) > new Date(stats.byAccount[accountKey].lastUsed)) stats.byAccount[accountKey].lastUsed = r.timestamp;
      }

      if (r.apiKey && typeof r.apiKey === "string") {
        const apiKeyVal = r.apiKey.trim();
        const keyInfo = apiKeyMap[apiKeyVal];
        const apiKeyMasked = maskApiKeyFallback(apiKeyVal);
        const keyName = keyInfo?.name || apiKeyMasked || r.apiKey.slice(0, 8) + "...";
        const akKey = apiKeyBucketKeyFallback(r.apiKey, r.model, r.provider);
        if (!stats.byApiKey[akKey]) {
          stats.byApiKey[akKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, apiKeyMasked, keyName, apiKeyKey: apiKeyMasked, lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey[akKey];
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens;
        ake.cachedTokens += cachedTokens; ake.cost += entryCost;
        if (new Date(r.timestamp) > new Date(ake.lastUsed)) ake.lastUsed = r.timestamp;
      } else {
        if (!stats.byApiKey["local-no-key"]) {
          stats.byApiKey["local-no-key"] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, apiKeyMasked: null, keyName: "Local (No API Key)", apiKeyKey: "local-no-key", lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey["local-no-key"];
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens;
        ake.cachedTokens += cachedTokens; ake.cost += entryCost;
        if (new Date(r.timestamp) > new Date(ake.lastUsed)) ake.lastUsed = r.timestamp;
      }

      const endpoint = r.endpoint || "Unknown";
      const epKey = `${endpoint}|${r.model}|${r.provider || "unknown"}`;
      if (!stats.byEndpoint[epKey]) {
        stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel: r.model, provider: providerDisplayName, lastUsed: r.timestamp };
      }
      const epe = stats.byEndpoint[epKey];
      epe.requests++; epe.promptTokens += promptTokens; epe.completionTokens += completionTokens;
      epe.cachedTokens += cachedTokens; epe.cost += entryCost;
      if (new Date(r.timestamp) > new Date(epe.lastUsed)) epe.lastUsed = r.timestamp;
    }
  }

  stats.totalRequests = Object.values(stats.byProvider).reduce((sum, p) => sum + (p.requests || 0), 0);
  return stats;
}

// apiKey harian di aslinya .trim() tanpa cek tipe: bukan-string
// truthy melempar di JS, jadi tidak menyeberang.
function statsApiKeysClean(input) {
  const rows = [...(input?.dayRows || []), ...(input?.liveRows || []), ...(input?.overlayRows || [])];
  for (const row of rows) {
    if (row?.apiKey !== null && row?.apiKey !== undefined && typeof row.apiKey !== "string") {
      return false;
    }
    const byApiKey = row?.data?.byApiKey;
    if (byApiKey && typeof byApiKey === "object") {
      for (const ak of Object.values(byApiKey)) {
        if (ak?.apiKey !== null && ak?.apiKey !== undefined && typeof ak.apiKey !== "string") {
          return false;
        }
      }
    }
  }
  return true;
}

/**
 * Inti agregasi getUsageStats tanpa DB. Input: {period,
 * dayRows, liveRows, overlayRows, connectionMap,
 * providerNodeNameMap, apiKeyMap} — caller mengambil baris
 * terfilter rentang/cutoff dan peta nama.
 */
export function aggregateUsageStatsCore(input) {
  if (nativeFn("usageAggregateUsageStatsCore") && aggregationClean(input) && statsApiKeysClean(input)) {
    return jsonNative(
      "usageAggregateUsageStatsCore",
      [JSON.stringify(input)],
      () => aggregateUsageStatsCoreFallback(input),
    );
  }
  return aggregateUsageStatsCoreFallback(input);
}

// ─── usageRepo: last10 / recent / active / chart ─────────────────────────

function last10MinutesFallback(rows, nowMs) {
  const currentMinuteStart = Math.floor(nowMs / 60000) * 60000;
  const tenMinutesAgo = currentMinuteStart - 9 * 60 * 1000;
  const bucketMap = {};
  const buckets = [];
  for (let i = 0; i < 10; i++) {
    const ts = currentMinuteStart - (9 - i) * 60 * 1000;
    bucketMap[ts] = { requests: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
    buckets.push(bucketMap[ts]);
  }
  for (const r of rows || []) {
    const tt = new Date(r.timestamp).getTime();
    if (tt < tenMinutesAgo) {
      // Aslinya query DB membatasi >= tenMinutesAgo; bucketMap
      // lookup di bawah juga membuangnya. Tetap lewat lookup
      // supaya perilaku identik untuk baris masa depan.
    }
    const minuteStart = Math.floor(tt / 60000) * 60000;
    if (bucketMap[minuteStart]) {
      bucketMap[minuteStart].requests++;
      bucketMap[minuteStart].promptTokens += r.promptTokens || 0;
      bucketMap[minuteStart].completionTokens += r.completionTokens || 0;
      bucketMap[minuteStart].cost += r.cost || 0;
    }
  }
  return buckets;
}

/** Bucket 10 menit terakhir (getUsageStats last10Minutes). */
export function last10Minutes(rows, nowMs) {
  if (
    nativeFn("usageLast10Minutes") &&
    typeof nowMs === "number" &&
    aggregationClean(rows)
  ) {
    return jsonNative("usageLast10Minutes", [JSON.stringify(rows), nowMs], () =>
      last10MinutesFallback(rows, nowMs),
    );
  }
  return last10MinutesFallback(rows, nowMs);
}

function recentRequestsFallback(rows, includeCached) {
  const seen = new Set();
  return [...(rows || [])]
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    .map((r) => {
      const t = r.tokens || {};
      const item = {
        timestamp: r.timestamp,
        model: r.model,
        provider: r.provider || "",
        promptTokens: t.prompt_tokens || t.input_tokens || 0,
        completionTokens: t.completion_tokens || t.output_tokens || 0,
      };
      if (includeCached) {
        item.cachedTokens = t.cached_tokens || t.cache_read_input_tokens || 0;
      }
      item.status = r.status || "ok";
      return item;
    })
    .filter((e) => {
      if (e.promptTokens === 0 && e.completionTokens === 0) return false;
      const minute = e.timestamp ? e.timestamp.slice(0, 16) : "";
      const key = `${e.model}|${e.provider}|${e.promptTokens}|${e.completionTokens}|${minute}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20);
}

/** Recent requests terdedup (varian stats/active). */
export function recentRequests(rows, includeCached = true) {
  if (nativeFn("usageRecentRequests") && aggregationClean(rows)) {
    return jsonNative(
      "usageRecentRequests",
      [JSON.stringify(rows), Boolean(includeCached)],
      () => recentRequestsFallback(rows, includeCached),
    );
  }
  return recentRequestsFallback(rows, includeCached);
}

function activeRequestsFallback(byAccount, connectionMap) {
  const activeRequests = [];
  for (const [connectionId, models] of Object.entries(byAccount || {})) {
    for (const [modelKey, count] of Object.entries(models)) {
      if (count > 0) {
        const accountName = connectionMap?.[connectionId] || `Account ${connectionId.slice(0, 8)}...`;
        const match = modelKey.match(/^(.*) \((.*)\)$/);
        activeRequests.push({
          model: match ? match[1] : modelKey,
          provider: match ? match[2] : "unknown",
          account: accountName,
          count,
        });
      }
    }
  }
  return activeRequests;
}

/** Active requests dari pending byAccount + connectionMap. */
export function activeRequests(byAccount, connectionMap) {
  const modelKeysClean =
    byAccount &&
    typeof byAccount === "object" &&
    Object.values(byAccount).every(
      (models) =>
        models &&
        typeof models === "object" &&
        Object.keys(models).every((k) => !/[\n\r\u2028\u2029]/.test(k)),
    );
  if (
    nativeFn("usageActiveRequests") &&
    modelKeysClean &&
    isJsonFaithful(byAccount) &&
    isJsonFaithful(connectionMap)
  ) {
    return jsonNative(
      "usageActiveRequests",
      [JSON.stringify(byAccount), JSON.stringify(connectionMap)],
      () => activeRequestsFallback(byAccount, connectionMap),
    );
  }
  return activeRequestsFallback(byAccount, connectionMap);
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function hourLabelFallback(timestampMs, offsetMinutes) {
  const d = new Date(timestampMs + offsetMinutes * 60000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

function dayLabelFallback(dateKey) {
  const [, month, day] = dateKey.split("-").map(Number);
  return `${MONTH_SHORT[month - 1]} ${day}`;
}

function shiftDateKeyFallback(dateKey, deltaDays) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function chartDataCoreFallback(input) {
  const period = input?.period ?? "7d";
  const nowMs = input?.nowMs || 0;
  const offset = input?.tzOffsetMinutes || 0;
  const rows = input?.rows || [];

  if (period === "today" || period === "24h") {
    const bucketCount = 24;
    const bucketMs = 3600000;
    const startTime = period === "today" ? input?.startOfDayMs || 0 : nowMs - bucketCount * bucketMs;
    const endTime = startTime + bucketCount * bucketMs;
    const buckets = Array.from({ length: bucketCount }, (_, i) => ({
      label: hourLabelFallback(startTime + i * bucketMs, offset),
      tokens: 0,
      cost: 0,
      requests: 0,
    }));
    for (const r of rows) {
      const t = new Date(r.timestamp).getTime();
      if (period === "today") {
        if (t < startTime || t >= endTime) continue;
      } else if (t < startTime || t > nowMs) {
        continue;
      }
      let idx = Math.floor((t - startTime) / bucketMs);
      if (period === "24h") idx = Math.min(idx, bucketCount - 1);
      if (idx >= 0 && idx < bucketCount) {
        buckets[idx].tokens += (r.promptTokens || 0) + (r.completionTokens || 0);
        buckets[idx].cost += r.cost || 0;
        buckets[idx].requests += 1;
      }
    }
    return buckets;
  }

  const dayMap = {};
  for (const r of input?.dayRows || []) dayMap[r.dateKey] = r.data || {};
  const dayBucket = (dateKey) => {
    const dayData = dayMap[dateKey];
    return {
      label: dayLabelFallback(dateKey),
      tokens: dayData ? (dayData.promptTokens || 0) + (dayData.completionTokens || 0) : 0,
      cost: dayData ? dayData.cost || 0 : 0,
      requests: dayData ? dayData.requests || 0 : 0,
    };
  };

  if (period === "all") {
    const dayRows = input?.dayRows || [];
    if (!dayRows.length) return [];
    const earliest = dayRows[0].dateKey;
    const today = input?.todayKey;
    const diffDays = Math.max(
      1,
      Math.round((Date.parse(today) - Date.parse(earliest)) / 86400000) + 1,
    );
    return Array.from({ length: diffDays }, (_, i) => dayBucket(shiftDateKeyFallback(earliest, i)));
  }

  const bucketCount = period === "7d" ? 7 : period === "30d" ? 30 : 60;
  const today = input?.todayKey;
  return Array.from({ length: bucketCount }, (_, i) =>
    dayBucket(shiftDateKeyFallback(today, -(bucketCount - 1 - i))),
  );
}

/**
 * Inti getChartData tanpa DB. Input: {period, nowMs,
 * startOfDayMs, tzOffsetMinutes, todayKey, rows, dayRows}.
 * Label memakai offset tetap dari caller (inti murni; caller
 * yang tahu zona lokal/DST).
 */
export function chartDataCore(input) {
  if (nativeFn("usageChartDataCore") && aggregationClean(input)) {
    return jsonNative("usageChartDataCore", [JSON.stringify(input)], () =>
      chartDataCoreFallback(input),
    );
  }
  return chartDataCoreFallback(input);
}

function percentileFallback(values, p) {
  const arr = (values || []).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const idx = Math.min(arr.length - 1, Math.max(0, Math.ceil((p / 100) * arr.length) - 1));
  return arr[idx];
}

/** Persentil nearest-rank (prometheus.js). */
export function percentile(values, p) {
  const fn = nativeFn("usagePercentile");
  if (fn && Array.isArray(values) && typeof p === "number") {
    try {
      const finite = values.filter((v) => Number.isFinite(v));
      const result = fn(finite, p);
      return result === null || result === undefined ? undefined : result;
    } catch {
      // fallback di bawah
    }
  }
  return percentileFallback(values, p);
}

const P95_BUCKET_COLS = ["latLt500", "latLt1000", "latLt2000", "latLt5000", "latLt15000", "latGte15000"];
const P95_BUCKET_MAX = [500, 1000, 2000, 5000, 15000, Infinity];

function estimateP95Fallback(buckets, latencyCount) {
  if (!latencyCount || latencyCount <= 0) return null;
  const target = Math.ceil(0.95 * latencyCount);
  let cumulative = 0;
  for (let i = 0; i < P95_BUCKET_COLS.length; i++) {
    cumulative += Number(buckets?.[P95_BUCKET_COLS[i]] || 0);
    if (cumulative >= target) {
      return P95_BUCKET_MAX[i] === Infinity ? 15000 : P95_BUCKET_MAX[i];
    }
  }
  return null;
}

/** Estimasi p95 dari bucket latensi. */
export function estimateP95FromBuckets(buckets, latencyCount) {
  const fn = nativeFn("usageEstimateP95FromBuckets");
  if (fn) {
    if (!latencyCount || latencyCount <= 0) return null;
    try {
      const counts = P95_BUCKET_COLS.map((col) => Number(buckets?.[col] || 0));
      return fn(counts, Number(latencyCount)) ?? null;
    } catch {
      // fallback di bawah
    }
  }
  return estimateP95Fallback(buckets, latencyCount);
}

// ─── quotaPool: inti murni ───────────────────────────────────────────────

export const QUOTA_RESERVE_TTL_MS = 10 * 60 * 1000;

/** Pecah "provider/model..." pada `/` pertama. */
export function splitPoolKey(modelStr) {
  const fn = nativeFn("usageSplitPoolKey");
  if (fn && typeof modelStr === "string" && !hasLoneSurrogate(modelStr)) {
    try {
      const [provider, model] = fn(modelStr);
      return { provider, model };
    } catch {
      // fallback di bawah
    }
  }
  const [provider, ...rest] = String(modelStr).split("/");
  return { provider, model: rest.join("/") };
}

/**
 * poolKeyOf dengan provider yang SUDAH dikanonikalisasi caller
 * (canonicalProviderId registry tetap di JS).
 */
export function poolKeyOf(canonicalProvider, modelStr) {
  const fn = nativeFn("usagePoolKeyOf");
  if (
    fn &&
    typeof canonicalProvider === "string" &&
    typeof modelStr === "string" &&
    !hasLoneSurrogate(canonicalProvider) &&
    !hasLoneSurrogate(modelStr)
  ) {
    try {
      return fn(canonicalProvider, modelStr);
    } catch {
      // fallback di bawah
    }
  }
  const [, ...rest] = String(modelStr).split("/");
  return `${canonicalProvider}/${rest.join("/")}`;
}

/** Teks prompt dari body (scorer.js extractPromptText). */
export function extractPromptText(body) {
  const fn = nativeFn("usageExtractPromptText");
  if (fn && isJsonFaithful(body)) {
    try {
      return fn(JSON.stringify(body));
    } catch {
      // fallback di bawah
    }
  }
  return scorerExtractPromptText(body);
}

/** Sinyal mentah body (scorer.js collectSignals). */
export function collectSignals(body) {
  if (nativeFn("usageCollectSignals") && isJsonFaithful(body)) {
    return jsonNative("usageCollectSignals", [JSON.stringify(body)], () =>
      scorerCollectSignals(body),
    );
  }
  return scorerCollectSignals(body);
}

function estimateRequestTokensFallback(body) {
  const signals = scorerCollectSignals(body);
  const promptTokens = Math.max(1, Math.ceil((signals.totalChars || 0) / 4));
  const completionTokens = typeof body?.max_tokens === "number" ? body.max_tokens : 1024;
  return promptTokens + completionTokens;
}

/** Estimasi token request (quotaPool estimateRequestTokens). */
export function estimateRequestTokens(body) {
  const fn = nativeFn("usageEstimateRequestTokens");
  if (fn && isJsonFaithful(body)) {
    try {
      return fn(JSON.stringify(body));
    } catch {
      // fallback di bawah
    }
  }
  return estimateRequestTokensFallback(body);
}

function poolUsageCoreFallback(entry, states, reserved) {
  if (!entry) return null;
  const mine = states || [];
  let used = 0;
  let limit = null;
  const tpmLimit = entry.tpmLimit ?? null;
  const tpdLimit = entry.tpdLimit ?? null;
  if (typeof tpmLimit === "number" && tpmLimit > 0) {
    limit = tpmLimit;
    used = mine.reduce((n, s) => n + (s.tpmUsed ?? 0), 0);
  } else if (typeof tpdLimit === "number" && tpdLimit > 0) {
    limit = tpdLimit;
    used = mine.reduce((n, s) => n + (s.tpdUsed ?? 0), 0);
  } else {
    return null;
  }
  const remaining = Math.max(0, limit - used - reserved);
  return { limit, used, reserved, remaining, remainingFrac: limit > 0 ? remaining / limit : null };
}

/** Inti getPoolUsage: entry katalog + states + reserved. */
export function poolUsageCore(entry, states, reserved) {
  if (
    nativeFn("usagePoolUsageCore") &&
    typeof reserved === "number" &&
    aggregationClean(entry) &&
    aggregationClean(states)
  ) {
    return jsonNative(
      "usagePoolUsageCore",
      [JSON.stringify(entry), JSON.stringify(states), reserved],
      () => poolUsageCoreFallback(entry, states, reserved),
    );
  }
  return poolUsageCoreFallback(entry, states, reserved);
}

function reserveQuotaDecisionFallback(catalog, usedTpm, usedTpd, reserved, tokens) {
  if (!catalog) return null;
  let limit = null;
  let used = 0;
  if (typeof catalog.tpmLimit === "number" && catalog.tpmLimit > 0) {
    limit = catalog.tpmLimit;
    used = usedTpm;
  } else if (typeof catalog.tpdLimit === "number" && catalog.tpdLimit > 0) {
    limit = catalog.tpdLimit;
    used = usedTpd;
  } else {
    return null;
  }
  const remaining = limit - used - reserved;
  return { canReserve: remaining >= tokens, limit, used, reserved, remaining, tokens };
}

/** Keputusan reservasi di dalam transaksi reserveQuota. */
export function reserveQuotaDecision(catalog, usedTpm, usedTpd, reserved, tokens) {
  const numbers = [usedTpm, usedTpd, reserved, tokens];
  if (
    nativeFn("usageReserveQuotaDecision") &&
    numbers.every((n) => typeof n === "number") &&
    aggregationClean(catalog)
  ) {
    return jsonNative(
      "usageReserveQuotaDecision",
      [JSON.stringify(catalog), usedTpm, usedTpd, reserved, tokens],
      () => reserveQuotaDecisionFallback(catalog, usedTpm, usedTpd, reserved, tokens),
    );
  }
  return reserveQuotaDecisionFallback(catalog, usedTpm, usedTpd, reserved, tokens);
}

function sumReservedByPoolFallback(rows, nowIso) {
  const out = {};
  for (const row of rows || []) {
    if (row.status !== "active") continue;
    if (!(row.expiresAt > nowIso)) continue;
    out[row.poolKey] = (out[row.poolKey] ?? 0) + (row.tokens || 0);
  }
  return out;
}

/** Agregasi reservasi aktif per poolKey (getPoolReservedMap). */
export function sumReservedByPool(rows, nowIso) {
  if (
    nativeFn("usageSumReservedByPool") &&
    typeof nowIso === "string" &&
    aggregationClean(rows)
  ) {
    return jsonNative("usageSumReservedByPool", [JSON.stringify(rows), nowIso], () =>
      sumReservedByPoolFallback(rows, nowIso),
    );
  }
  return sumReservedByPoolFallback(rows, nowIso);
}

function quotaSharedMembersFallback(entries, modelFilter) {
  return (entries || [])
    .filter(
      (e) =>
        (e.routable === 1 || e.routable === true) &&
        (!modelFilter || e.modelId === modelFilter),
    )
    .map((e) => `${e.provider}/${e.modelId}`);
}

/** Filter anggota quotaShared dari entri katalog. */
export function quotaSharedMembers(entries, modelFilter = null) {
  if (
    nativeFn("usageQuotaSharedMembers") &&
    isStringOrNullish(modelFilter) &&
    isJsonFaithful(entries)
  ) {
    return jsonNative(
      "usageQuotaSharedMembers",
      [JSON.stringify(entries), modelFilter ?? null],
      () => quotaSharedMembersFallback(entries, modelFilter),
    );
  }
  return quotaSharedMembersFallback(entries, modelFilter);
}

const QUOTA_WINDOW_MS = { rpm: 60000, rpd: 86400000, tpm: 60000, tpd: 86400000 };

function quotaSummaryFallback(states, limits, reservedTokens = 0, nowMs = Date.now()) {
  if (!states?.length) return null;
  const fracs = [];
  let abs = 0;
  let absKnown = false;
  for (const metric of ["rpm", "rpd", "tpm", "tpd"]) {
    const limit = limits?.[`${metric}Limit`];
    const used = states.reduce((n, s) => n + (s[`${metric}Used`] ?? 0), 0);
    if (typeof limit === "number" && limit > 0) {
      fracs.push(
        Math.max(0, (limit - used - (metric === "tpm" || metric === "tpd" ? reservedTokens : 0)) / limit),
      );
      if (metric === "tpm" || metric === "tpd") {
        abs += Math.max(0, limit - used - reservedTokens);
        absKnown = true;
      }
    }
  }
  let resetAtMs = null;
  let resetSoonestMs = null;
  let exhausted = false;
  for (const state of states) {
    if (state.exhaustedUntil && state.exhaustedUntil > nowMs) {
      exhausted = true;
      resetAtMs = resetAtMs === null ? state.exhaustedUntil : Math.max(resetAtMs, state.exhaustedUntil);
      resetSoonestMs =
        resetSoonestMs === null ? state.exhaustedUntil : Math.min(resetSoonestMs, state.exhaustedUntil);
    } else {
      for (const metric of ["rpm", "rpd", "tpm", "tpd"]) {
        const start = state[`${metric}WindowStart`];
        if (start) {
          const end = start + QUOTA_WINDOW_MS[metric];
          if (end > nowMs) {
            resetAtMs = resetAtMs === null ? end : Math.max(resetAtMs, end);
            resetSoonestMs = resetSoonestMs === null ? end : Math.min(resetSoonestMs, end);
          }
        }
      }
    }
  }
  return {
    remainingFrac: fracs.length ? Math.min(...fracs) : null,
    remainingAbs: absKnown ? abs : null,
    reserved: reservedTokens,
    resetAtMs,
    resetSoonestMs,
    exhausted,
  };
}

/** quotaSummary strategies.js dengan nowMs eksplisit. */
export function quotaSummary(states, limits, reservedTokens = 0, nowMs = Date.now()) {
  if (
    nativeFn("usageQuotaSummary") &&
    typeof reservedTokens === "number" &&
    typeof nowMs === "number" &&
    aggregationClean(states) &&
    aggregationClean(limits)
  ) {
    return jsonNative(
      "usageQuotaSummary",
      [JSON.stringify(states), JSON.stringify(limits), reservedTokens, nowMs],
      () => quotaSummaryFallback(states, limits, reservedTokens, nowMs),
    );
  }
  return quotaSummaryFallback(states, limits, reservedTokens, nowMs);
}

// ─── freeRankings ────────────────────────────────────────────────────────

function roundFallback(v, digits = 1) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
}

/** round freeRankings: null/tak finite -> null. */
export function roundRankingValue(v, digits = 1) {
  const fn = nativeFn("usageRoundRankingValue");
  if (fn && (typeof v === "number" || v === null || v === undefined) && typeof digits === "number") {
    try {
      return fn(v ?? null, digits) ?? null;
    } catch {
      // fallback di bawah
    }
  }
  return roundFallback(v, digits);
}

/** Pemetaan verdict keaslian (freeScore mapAuthenticityVerdict). */
export function mapAuthenticityVerdict(verdict) {
  if (nativeFn("usageMapAuthenticityVerdict") && isJsonFaithful(verdict)) {
    return jsonNative("usageMapAuthenticityVerdict", [JSON.stringify(verdict)], () =>
      freeScoreMapVerdict(verdict),
    );
  }
  return freeScoreMapVerdict(verdict);
}

/** Agregasi rollup terpeluruh (freeScore aggregateDecayedRollupRows). */
export function aggregateDecayedRollupRows(rows, nowMs = Date.now()) {
  if (
    nativeFn("usageAggregateDecayedRollupRows") &&
    typeof nowMs === "number" &&
    aggregationClean(rows)
  ) {
    return jsonNative(
      "usageAggregateDecayedRollupRows",
      [JSON.stringify(rows), nowMs],
      () => freeScoreAggregateDecayed(rows, nowMs),
    );
  }
  return freeScoreAggregateDecayed(rows, nowMs);
}

/** Skor satu model gratis (freeScore scoreFreeModel). */
export function scoreFreeModel(stats) {
  if (nativeFn("usageScoreFreeModel") && aggregationClean(stats)) {
    return jsonNative("usageScoreFreeModel", [JSON.stringify(stats)], () =>
      freeScoreScoreFreeModel(stats),
    );
  }
  return freeScoreScoreFreeModel(stats);
}

/**
 * Kunci peringkat ternormalisasi; provider SUDAH
 * dikanonikalisasi + di-trim caller, model di-trim di sini.
 */
export function normalizeFreeRankingKey(canonicalProvider, model) {
  const fn = nativeFn("usageNormalizeFreeRankingKey");
  if (
    fn &&
    typeof canonicalProvider === "string" &&
    typeof model === "string" &&
    !hasLoneSurrogate(canonicalProvider) &&
    !hasLoneSurrogate(model)
  ) {
    try {
      return fn(canonicalProvider, model);
    } catch {
      // fallback di bawah
    }
  }
  return `${canonicalProvider}/${String(model ?? "").trim()}`;
}

/** Normalisasi kunci pool yang providernya sudah kanonik. */
export function normalizePoolKey(canonicalProvider, poolKey) {
  const fn = nativeFn("usageNormalizePoolKey");
  if (
    fn &&
    typeof canonicalProvider === "string" &&
    typeof poolKey === "string" &&
    !hasLoneSurrogate(canonicalProvider) &&
    !hasLoneSurrogate(poolKey)
  ) {
    try {
      return fn(canonicalProvider, poolKey);
    } catch {
      // fallback di bawah
    }
  }
  const s = String(poolKey ?? "");
  const slash = s.indexOf("/");
  if (slash === -1) return s.trim();
  return normalizeFreeRankingKey(canonicalProvider, s.slice(slash + 1));
}

function buildFreeRankingsCoreFallback(input) {
  const nowMs = input?.nowMs || 0;
  const range = input?.range ?? "24h";
  const reservedByKey = input?.reservedByKey || {};

  const catalogByKey = new Map();
  for (const e of input?.catalog || []) {
    if (e?.status === "active") catalogByKey.set(e.key, e);
  }
  const maskingByKey = new Map();
  // Sama seperti freeRankings.js: duplikat kunci -> verdict terberat
  // menang (palsu > curiga > lolos-ringan > asli > belum-terverifikasi).
  const VERDICT_SEVERITY = { palsu: 4, curiga: 3, "lolos-ringan": 2, asli: 1, "belum-terverifikasi": 0 };
  for (const m of input?.maskingRows || []) {
    const prev = maskingByKey.get(m.key);
    if (!prev || (VERDICT_SEVERITY[m.verdict] ?? -1) > (VERDICT_SEVERITY[prev.verdict] ?? -1)) {
      maskingByKey.set(m.key, m);
    }
  }
  const quotaStatesByKey = new Map();
  for (const s of input?.quotaStates || []) {
    if (!quotaStatesByKey.has(s.key)) quotaStatesByKey.set(s.key, []);
    quotaStatesByKey.get(s.key).push(s);
  }
  const rowsByKey = new Map();
  for (const row of input?.rows || []) {
    if (row?.source === "chaos") continue;
    if (!rowsByKey.has(row.key)) rowsByKey.set(row.key, []);
    rowsByKey.get(row.key).push(row);
  }

  const freeProviders = new Set(input?.freeProviders || []);
  const keys = new Set(catalogByKey.keys());
  for (const [key] of rowsByKey) {
    const provider = String(key).split("/")[0];
    if (freeProviders.has(provider)) keys.add(key);
  }
  const noAuthByKey = new Map();
  for (const m of input?.noAuthModels || []) {
    if (!m?.provider || !m?.model) continue;
    keys.add(m.key);
    if (!noAuthByKey.has(m.key)) noAuthByKey.set(m.key, m);
  }

  const rankings = [];
  const excluded = [];

  for (const key of keys) {
    const [provider, ...rest] = String(key).split("/");
    const model = rest.join("/");
    const modelRows = rowsByKey.get(key) || [];
    const probeRows = modelRows.filter((row) => row.source === "probe");
    const agg = freeScoreAggregateDecayed(modelRows, nowMs);
    const probeAgg = freeScoreAggregateDecayed(probeRows, nowMs);
    const trafficRows = modelRows.filter((row) => row.source === "traffic");
    const trafficAgg = freeScoreAggregateDecayed(trafficRows, nowMs);

    const entry = catalogByKey.get(key) || null;
    const states = quotaStatesByKey.get(key) || [];
    const quota = states.length
      ? quotaSummaryFallback(states, entry || null, reservedByKey[key] ?? 0, nowMs)
      : null;
    const quotaHeadroom = quota?.remainingFrac ?? null;
    const verdict = maskingByKey.get(key)?.verdict ?? null;
    const scored = freeScoreScoreFreeModel({
      successes: trafficAgg.successes,
      failures: trafficAgg.failures,
      p95LatencyMs: agg.p95LatencyMs,
      probesOk: probeAgg.successes,
      probesTotal: probeAgg.requests,
      authenticityVerdict: verdict,
      quotaHeadroom,
    });

    const item = {
      provider,
      model,
      displayName: entry?.displayName || noAuthByKey.get(key)?.displayName || null,
      inCatalog: !!entry,
      catalogStatus: entry?.status || null,
      score: roundFallback(scored.score, 1),
      confidence: roundFallback(scored.confidence, 3),
      ranked: scored.ranked,
      rank: null,
      label: scored.ranked ? null : INSUFFICIENT_LABEL,
      n: roundFallback(scored.n, 1),
      requests: roundFallback(agg.requests, 1),
      successes: roundFallback(agg.successes, 1),
      failures: roundFallback(agg.failures, 1),
      successRate: roundFallback(agg.successRate, 3),
      p95LatencyMs: agg.p95LatencyMs,
      probesOk: roundFallback(probeAgg.successes, 1),
      probesTotal: roundFallback(probeAgg.requests, 1),
      authenticityVerdict: verdict,
      quotaHeadroom: roundFallback(quotaHeadroom, 3),
      quotaExhausted: quota?.exhausted ?? null,
      breakdown: {
        s: roundFallback(scored.breakdown.s, 3),
        l: roundFallback(scored.breakdown.l, 3),
        a: roundFallback(scored.breakdown.a, 3),
        q: roundFallback(scored.breakdown.q, 3),
        c: roundFallback(scored.breakdown.c, 3),
      },
      weights: {
        s: roundFallback(scored.weights.s, 3),
        l: roundFallback(scored.weights.l, 3),
        a: roundFallback(scored.weights.a, 3),
        q: roundFallback(scored.weights.q, 3),
        c: roundFallback(scored.weights.c, 3),
      },
    };

    if (scored.gated) {
      excluded.push({ ...item, gateReason: scored.gateReason });
    } else {
      rankings.push(item);
    }
  }

  rankings.sort((x, y) => {
    if (x.ranked !== y.ranked) return x.ranked ? -1 : 1;
    if (x.ranked) {
      return (y.score ?? -1) - (x.score ?? -1) || `${x.provider}/${x.model}`.localeCompare(`${y.provider}/${y.model}`);
    }
    return (
      (y.n ?? 0) - (x.n ?? 0) ||
      (y.score ?? -1) - (x.score ?? -1) ||
      `${x.provider}/${x.model}`.localeCompare(`${y.provider}/${y.model}`)
    );
  });
  let rank = 0;
  for (const item of rankings) {
    if (item.ranked) item.rank = ++rank;
  }
  excluded.sort((x, y) => `${x.provider}/${x.model}`.localeCompare(`${y.provider}/${y.model}`));

  return {
    checkedAt: new Date(nowMs).toISOString(),
    range,
    summary: {
      total: rankings.length + excluded.length,
      rankedCount: rank,
      insufficientCount: rankings.length - rank,
      excludedCount: excluded.length,
    },
    rankings,
    excluded,
  };
}

// Kunci peringkat aman localeCompare: di alfabet ini urutan
// locale sama dengan urutan byte/UTF-16 (diverifikasi korpus).
const RANKING_KEY_RE = /^[a-z0-9][a-z0-9/.-]*$/;

function rankingKeysClean(input) {
  const groups = [
    input?.rows,
    input?.catalog,
    input?.maskingRows,
    input?.quotaStates,
    input?.noAuthModels,
  ];
  for (const group of groups) {
    for (const row of group || []) {
      if (typeof row?.key !== "string" || !RANKING_KEY_RE.test(row.key)) return false;
    }
  }
  for (const key of Object.keys(input?.reservedByKey || {})) {
    if (!RANKING_KEY_RE.test(key)) return false;
  }
  return true;
}

/**
 * Inti murni buildFreeRankings dengan kunci join `key` yang
 * SUDAH ternormalisasi caller (normalizeFreeRankingKey dengan
 * kanonikalisasi registry). Input: {rows, catalog, maskingRows,
 * quotaStates, reservedByKey, freeProviders, noAuthModels,
 * nowMs, range}.
 */
export function buildFreeRankingsCore(input) {
  if (
    nativeFn("usageBuildFreeRankingsCore") &&
    aggregationClean(input) &&
    rankingKeysClean(input)
  ) {
    return jsonNative("usageBuildFreeRankingsCore", [JSON.stringify(input)], () =>
      buildFreeRankingsCoreFallback(input),
    );
  }
  return buildFreeRankingsCoreFallback(input);
}
