// YurRouter — translator format: addon Rust bila ada, fallback JS
// identik bila tidak (4 Des 2026).
//
// Port Rust-nya di rust/yur-native/src/translator.rs: logika murni
// open-sse/translator/formats/{claude,openai,gemini,responsesApi,
// maxTokens}.js + concerns/finishReason.js sebagai fungsi atas
// nilai JSON, diekspos ke napi sebagai envelope JSON-string
// ({"result": ...}, null = tidak terwakili persis → fallback).
//
// Fallback di sini BUKAN salinan: ia memanggil fungsi asli open-sse
// langsung. Modul-modul native.js lain menyalin fallback karena
// aslinya mengimpor native.js (sirkular); format translator tidak
// mengimpor file ini, jadi re-export adalah fallback yang tidak
// bisa drift. Harga: mengimpor file ini menarik modul format
// open-sse (sudah ada di bundle server lewat translator).
//
// Delegasi ke addon hanya bila input aman-JSON (null/boolean/
// angka finite/string/array/objek polos, tanpa undefined/fungsi/
// BigInt/sirkular) — di luar itu perilaku JS asli (termasuk throw
// dan mutasi referensi yang sama) dipertahankan fallback. Jalur
// addon mengembalikan objek baru hasil parse JSON; semua fungsi
// asli mengembalikan body-nya, jadi pemanggil wajib memakai nilai
// kembalian (jangan mengandalkan mutasi in-place).
//
// Opt-in: DEFAULT fallback JS untuk semua fungsi; native Rust
// hanya bila YUR_NATIVE_TRANSLATOR=1 persis (nilai lain —
// unset/0/true — = fallback). Semantik sama dengan config/
// usage, dibaca per panggilan. Beda dengan SSE (default native
// teks >= 64 KiB, YUR_NATIVE_SSE=0 kill). Addon yang melempar atau
// mengembalikan envelope rusak juga jatuh ke fallback. Caller asli
// yang sudah di-wire: adjustMaxTokens di translator/request/
// {claude,gemini,antigravity}-to-openai.js + openai-to-claude.js
// (proyeksi minimal, lihat adjustMaxTokens di bawah), dan pivot
// request OpenAI -> Claude/Gemini/Antigravity di
// translator/request/openai-to-{claude,gemini}.js lewat
// tryNativePivot* di bawah (batch pivot #1, spec
// docs/rust-translator-pivot-batch1-spec.md; golden 83 kasus di
// rust/yur-native/fixtures/translator-pivot-golden.json), dan
// pivot response Claude/Gemini/Antigravity -> OpenAI di
// translator/response/{claude,gemini}-to-openai.js lewat
// tryNativeResponse* di bawah (batch pivot #2, spec
// docs/rust-translator-response-pivot-batch2-spec.md; golden di
// rust/yur-native/fixtures/translator-response-pivot-golden.json).
// hasValidContent SENGAJA belum di-wire: satu-satunya caller-nya
// internal formats/claude.js, yang diimpor file ini (sirkular),
// dan delegasi per-pesan akan men-stringify content tiap pesan.
//
// Loader meniru pola native.js (env YUR_NATIVE_PATH eksklusif,
// lalu paket optionalDependencies, lalu build lokal) tapi mandiri:
// native.js tidak mengekspor addon-nya, dan file ini tidak boleh
// mengeditnya. Wiring #[napi] di lib.rs adalah pekerjaan
// koordinator; nama fungsi addon yang diharapkan:
//   translatorAdjustMaxTokens, translatorFilterToOpenAiFormat,
//   translatorNormalizeResponsesInput, translatorClampResponsesCallId,
//   translatorCoerceResponsesArguments, translatorCoerceResponsesOutput,
//   translatorConvertResponsesApiFormat, translatorLastCacheableToolIndex,
//   translatorHasValidContent, translatorFixToolUseOrdering,
//   translatorEnsureTrailingUserTurn, translatorHoistToolResultImages,
//   translatorNormalizeClaudePassthrough, translatorAnchorClaudeCache,
//   translatorCountCacheControlBlocks,
//   translatorConvertOpenAiContentToParts, translatorExtractTextContent,
//   translatorCleanJsonSchemaForAntigravity,
//   translatorSanitizeFunctionResponsePayload,
//   translatorNormalizeGeminiContents, translatorToOpenAiFinish,
//   translatorFromOpenAiFinish, translatorIsAdaptiveThinkingUnsupported,
//   translatorIsValidClaudeSignature
// Masing-masing (inputJson: string) => string | null.

import { createRequire } from "module";
import { adjustMaxTokens as adjustMaxTokensFallback } from "open-sse/translator/formats/maxTokens.js";
import { filterToOpenAIFormat as filterToOpenAIFormatFallback } from "open-sse/translator/formats/openai.js";
import {
  normalizeResponsesInput as normalizeResponsesInputFallback,
  coerceResponsesArguments as coerceResponsesArgumentsFallback,
  coerceResponsesOutput as coerceResponsesOutputFallback,
  convertResponsesApiFormat as convertResponsesApiFormatFallback,
  MAX_RESPONSES_CALL_ID_LEN,
} from "open-sse/translator/formats/responsesApi.js";
import {
  lastCacheableToolIndex as lastCacheableToolIndexFallback,
  hasValidContent as hasValidContentFallback,
  fixToolUseOrdering as fixToolUseOrderingFallback,
  ensureTrailingUserTurn as ensureTrailingUserTurnFallback,
  normalizeClaudePassthrough as normalizeClaudePassthroughFallback,
  anchorClaudeCache as anchorClaudeCacheFallback,
  hoistToolResultImages as hoistToolResultImagesFallback,
} from "open-sse/translator/formats/claude.js";
import {
  convertOpenAIContentToParts as convertOpenAIContentToPartsFallback,
  extractTextContent as extractTextContentFallback,
  cleanJSONSchemaForAntigravity as cleanJSONSchemaForAntigravityFallback,
  sanitizeFunctionResponsePayload as sanitizeFunctionResponsePayloadFallback,
  normalizeGeminiContents as normalizeGeminiContentsFallback,
  UNSUPPORTED_SCHEMA_CONSTRAINTS,
  DEFAULT_SAFETY_SETTINGS,
} from "open-sse/translator/formats/gemini.js";
import {
  toOpenAIFinish as toOpenAIFinishFallback,
  fromOpenAIFinish as fromOpenAIFinishFallback,
} from "open-sse/translator/concerns/finishReason.js";
import { isValidClaudeSignature as isValidClaudeSignatureFallback } from "open-sse/utils/claudeSignature.js";
import { DEFAULT_THINKING_CLAUDE_SIGNATURE } from "open-sse/config/defaultThinkingSignature.js";

export { MAX_RESPONSES_CALL_ID_LEN, UNSUPPORTED_SCHEMA_CONSTRAINTS, DEFAULT_SAFETY_SETTINGS };

const HELLO = "hello from yur-native";

function platformTriple() {
  const { platform, arch } = process;
  if (platform === "linux") {
    let libc = "gnu";
    try {
      const header = process.report?.getReport?.()?.header;
      if (header && !header.glibcVersionRuntime) libc = "musl";
    } catch {
      // Abaikan: kandidat yang salah hanya gagal muat → fallback.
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
 * Opt-in: hanya YUR_NATIVE_TRANSLATOR=1 persis yang menyalakan
 * native; default (unset/nilai lain) fallback JS. Dibaca per
 * panggilan (bukan saat load) supaya bisa di-toggle tanpa
 * restart dan mudah dites.
 */
function nativeEnabled() {
  return process.env.YUR_NATIVE_TRANSLATOR === "1";
}

/** true bila opt-in aktif, addon termuat, dan membawa fungsi translator. */
export function isTranslatorNative() {
  return nativeEnabled() && typeof addon?.translatorAdjustMaxTokens === "function";
}

/** Alasan native tidak dipakai (null bila native aktif). */
export function translatorNativeLoadError() {
  if (!nativeEnabled()) {
    return "native opt-in mati (default fallback); set YUR_NATIVE_TRANSLATOR=1 untuk native";
  }
  return loadError;
}

const NO_NATIVE = Symbol("no-native");

/**
 * Panggil fungsi envelope addon; NO_NATIVE bila addon/fungsi tidak
 * ada, input tidak terwakili (null), atau panggilan melempar
 * (mis. surrogate tunggal yang ditolak parser Rust).
 */
function delegate(name, envelope) {
  if (!nativeEnabled()) return NO_NATIVE;
  const fn = addon?.[name];
  if (typeof fn !== "function") return NO_NATIVE;
  try {
    const out = fn(JSON.stringify(envelope));
    if (out == null) return NO_NATIVE;
    const parsed = JSON.parse(out);
    // Envelope rusak (bukan objek / tanpa result) tidak boleh bocor
    // ke pemanggil sebagai undefined — fallback JS yang memutuskan.
    if (!parsed || typeof parsed !== "object" || !("result" in parsed || "hasResult" in parsed)) {
      return NO_NATIVE;
    }
    return parsed;
  } catch {
    // Addon melempar / JSON tidak valid → fallback JS.
    return NO_NATIVE;
  }
}

/**
 * Nilai yang selamat melewati JSON tanpa berubah makna: tanpa
 * undefined, fungsi, BigInt, NaN/Infinity, objek non-polos, atau
 * sirkular. Di luar itu fallback JS yang memutuskan.
 */
function jsonSafe(value, seen = new Set(), depth = 0) {
  if (value === null) return true;
  const type = typeof value;
  if (type === "boolean" || type === "string") return true;
  if (type === "number") return Number.isFinite(value);
  if (type !== "object" || depth > 512) return false;
  if (seen.has(value)) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.every((item) => jsonSafe(item, seen, depth + 1));
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.values(value).every((item) => jsonSafe(item, seen, depth + 1));
  } finally {
    seen.delete(value);
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isAscii(value) {
  return typeof value === "string" && /^[\x00-\x7F]*$/.test(value);
}

// ─── maxTokens.js ────────────────────────────────────────────────────────

/**
 * adjustMaxTokens(body, ceiling?) — lihat formats/maxTokens.js.
 *
 * Delegasi memakai PROYEKSI minimal, bukan body utuh: logika asli
 * (JS maupun Rust) hanya membaca max_tokens, keberadaan tools
 * non-kosong, dan thinking.budget_tokens. Mengirim body utuh akan
 * men-stringify seluruh messages (bisa ratusan KB) hanya untuk
 * aritmetika tiga field — jauh lebih lambat dari fallback JS.
 * Proyeksi ekuivalen persis: tools diganti [{}] iff array
 * non-kosong (satu-satunya yang dicek), field lain yang dibaca
 * diteruskan apa adanya, dan nilai non-JSON-aman pada field yang
 * dibaca tetap jatuh ke fallback.
 */
export function adjustMaxTokens(body, ceiling) {
  if (
    nativeEnabled() &&
    isPlainObject(body) &&
    (ceiling === undefined || Number.isFinite(ceiling))
  ) {
    const maxTokens = body.max_tokens;
    const budget = body.thinking?.budget_tokens;
    if (
      (maxTokens === undefined || jsonSafe(maxTokens)) &&
      (budget === undefined || jsonSafe(budget))
    ) {
      const projected = {};
      if (maxTokens !== undefined) projected.max_tokens = maxTokens;
      if (Array.isArray(body.tools) && body.tools.length > 0) projected.tools = [{}];
      if (budget !== undefined) projected.thinking = { budget_tokens: budget };
      const out = delegate("translatorAdjustMaxTokens", {
        body: projected,
        hasCeiling: ceiling !== undefined,
        ceiling: ceiling ?? null,
      });
      if (out !== NO_NATIVE) return out.result;
    }
  }
  return adjustMaxTokensFallback(body, ceiling);
}

// ─── openai.js ───────────────────────────────────────────────────────────

/** filterToOpenAIFormat(body, opts?) — lihat formats/openai.js. */
export function filterToOpenAIFormat(body, opts = {}) {
  if (isPlainObject(body) && jsonSafe(body)) {
    const out = delegate("translatorFilterToOpenAiFormat", {
      body,
      preserveCacheControl: !!opts?.preserveCacheControl,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return filterToOpenAIFormatFallback(body, opts);
}

// ─── responsesApi.js ─────────────────────────────────────────────────────

/** normalizeResponsesInput(input) — lihat formats/responsesApi.js. */
export function normalizeResponsesInput(input) {
  if (input === undefined || jsonSafe(input)) {
    const out = delegate("translatorNormalizeResponsesInput", {
      input: input ?? null,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return normalizeResponsesInputFallback(input);
}

let responsesCallIdSeq = 0;

/**
 * clampResponsesCallId(id, now?, seq?) — formats/responsesApi.js,
 * dengan jam/sequence bisa disuntik untuk tes paritas. Tanpa
 * suntikan perilakunya sama dengan asli (Date.now + counter
 * proses yang hanya naik saat id harus dibuatkan).
 */
export function clampResponsesCallId(id, now, seq) {
  const valid = typeof id === "string" && id.length > 0;
  const effectiveNow = now ?? (valid ? 0 : Date.now());
  const effectiveSeq = seq ?? (valid ? 0 : (responsesCallIdSeq += 1));
  // Pemotongan Rust berhenti sebelum membelah surrogate; hanya
  // delegasikan id ASCII supaya hasilnya identik persis.
  if (id === undefined || jsonSafe(id)) {
    if (!valid || isAscii(id)) {
      const out = delegate("translatorClampResponsesCallId", {
        hasId: id !== undefined,
        id: id ?? null,
        now: effectiveNow,
        seq: effectiveSeq,
      });
      if (out !== NO_NATIVE) return out.result;
    }
  }
  if (!valid) return `call_${effectiveNow}_${effectiveSeq}`;
  return id.length > MAX_RESPONSES_CALL_ID_LEN
    ? id.substring(0, MAX_RESPONSES_CALL_ID_LEN)
    : id;
}

/** coerceResponsesArguments(value) — lihat formats/responsesApi.js. */
export function coerceResponsesArguments(value) {
  if (value === undefined || jsonSafe(value)) {
    const out = delegate("translatorCoerceResponsesArguments", {
      hasValue: value !== undefined,
      value: value ?? null,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return coerceResponsesArgumentsFallback(value);
}

/** coerceResponsesOutput(value) — lihat formats/responsesApi.js. */
export function coerceResponsesOutput(value) {
  if (value === undefined || jsonSafe(value)) {
    const out = delegate("translatorCoerceResponsesOutput", {
      hasValue: value !== undefined,
      value: value ?? null,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return coerceResponsesOutputFallback(value);
}

/** convertResponsesApiFormat(body) — lihat formats/responsesApi.js. */
export function convertResponsesApiFormat(body) {
  if (isPlainObject(body) && jsonSafe(body)) {
    const out = delegate("translatorConvertResponsesApiFormat", { body });
    if (out !== NO_NATIVE) return out.result;
  }
  return convertResponsesApiFormatFallback(body);
}

// ─── claude.js ───────────────────────────────────────────────────────────

/** lastCacheableToolIndex(tools) — lihat formats/claude.js. */
export function lastCacheableToolIndex(tools) {
  if (tools === undefined || jsonSafe(tools)) {
    const out = delegate("translatorLastCacheableToolIndex", {
      tools: tools ?? null,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return lastCacheableToolIndexFallback(tools);
}

/** hasValidContent(msg) — lihat formats/claude.js. */
export function hasValidContent(msg) {
  if (isPlainObject(msg) && jsonSafe(msg)) {
    const out = delegate("translatorHasValidContent", { msg });
    if (out !== NO_NATIVE) return out.result;
  }
  return hasValidContentFallback(msg);
}

/** fixToolUseOrdering(messages) — lihat formats/claude.js. */
export function fixToolUseOrdering(messages) {
  if (Array.isArray(messages) && jsonSafe(messages)) {
    const out = delegate("translatorFixToolUseOrdering", { messages });
    if (out !== NO_NATIVE) return out.result;
  }
  return fixToolUseOrderingFallback(messages);
}

/** ensureTrailingUserTurn(messages, originalLastRole). */
export function ensureTrailingUserTurn(messages, originalLastRole) {
  if (
    Array.isArray(messages) &&
    jsonSafe(messages) &&
    (originalLastRole === undefined || jsonSafe(originalLastRole))
  ) {
    const out = delegate("translatorEnsureTrailingUserTurn", {
      messages,
      hasOriginalLastRole: originalLastRole !== undefined,
      originalLastRole: originalLastRole ?? null,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return ensureTrailingUserTurnFallback(messages, originalLastRole);
}

/**
 * isAdaptiveThinkingUnsupported(model) — internal claude.js yang
 * tidak diekspor aslinya; fallback regex yang sama persis.
 */
export function isAdaptiveThinkingUnsupported(model = "") {
  if (isAscii(model)) {
    const out = delegate("translatorIsAdaptiveThinkingUnsupported", { model });
    if (out !== NO_NATIVE) return out.result;
  }
  if (!/haiku/i.test(model)) return false;
  const m = String(model).match(/haiku[-._]?(\d+)|(?<![\d.])(\d+)(?:[-._]\d+)?[-._]?haiku/i);
  return m ? Number(m[1] || m[2]) < 5 : true;
}

/** isValidClaudeSignature(signature) — lihat utils/claudeSignature.js. */
export function isValidClaudeSignature(signature) {
  if (signature === undefined || typeof signature === "string") {
    const out = delegate("translatorIsValidClaudeSignature", {
      hasSignature: signature !== undefined,
      signature: signature ?? null,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return isValidClaudeSignatureFallback(signature);
}

/** normalizeClaudePassthrough(body, model?) — lihat formats/claude.js. */
export function normalizeClaudePassthrough(body, model = "") {
  if (isPlainObject(body) && jsonSafe(body) && isAscii(model)) {
    const out = delegate("translatorNormalizeClaudePassthrough", {
      body,
      model,
      defaultSignature: DEFAULT_THINKING_CLAUDE_SIGNATURE,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return normalizeClaudePassthroughFallback(body, model);
}

/** anchorClaudeCache(body) — lihat formats/claude.js. */
export function anchorClaudeCache(body) {
  if (isPlainObject(body) && jsonSafe(body)) {
    const out = delegate("translatorAnchorClaudeCache", { body });
    if (out !== NO_NATIVE) return out.result;
  }
  return anchorClaudeCacheFallback(body);
}

/**
 * countCacheControlBlocks(body) — internal claude.js; fallback
 * hitungan yang sama (aslinya tidak diekspor).
 */
export function countCacheControlBlocks(body) {
  if (isPlainObject(body) && jsonSafe(body)) {
    const out = delegate("translatorCountCacheControlBlocks", { body });
    if (out !== NO_NATIVE) return out.result;
  }
  let n = 0;
  if (Array.isArray(body?.system)) for (const b of body.system) if (b?.cache_control) n++;
  if (Array.isArray(body?.tools)) for (const t of body.tools) if (t?.cache_control) n++;
  if (Array.isArray(body?.messages)) {
    for (const m of body.messages) {
      if (Array.isArray(m?.content)) {
        for (const b of m.content) if (b?.cache_control) n++;
      } else if (m?.content && typeof m.content === "object" && m.content.cache_control) n++;
    }
  }
  return n;
}

/** hoistToolResultImages(body) — lihat formats/claude.js. */
export function hoistToolResultImages(body) {
  if (isPlainObject(body) && jsonSafe(body)) {
    const out = delegate("translatorHoistToolResultImages", { body });
    if (out !== NO_NATIVE) return out.result;
  }
  return hoistToolResultImagesFallback(body);
}

// ─── gemini.js ───────────────────────────────────────────────────────────

/** convertOpenAIContentToParts(content) — lihat formats/gemini.js. */
export function convertOpenAIContentToParts(content) {
  if (content === undefined || jsonSafe(content)) {
    const out = delegate("translatorConvertOpenAiContentToParts", {
      content: content ?? null,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return convertOpenAIContentToPartsFallback(content);
}

/** extractTextContent(content, separator?) — lihat formats/gemini.js. */
export function extractTextContent(content, separator = "") {
  if ((content === undefined || jsonSafe(content)) && typeof separator === "string") {
    const out = delegate("translatorExtractTextContent", {
      content: content ?? null,
      separator,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return extractTextContentFallback(content, separator);
}

/** cleanJSONSchemaForAntigravity(schema) — lihat formats/gemini.js. */
export function cleanJSONSchemaForAntigravity(schema) {
  // undefined dikembalikan apa adanya oleh asli; jangan delegasikan.
  if (schema !== undefined && jsonSafe(schema)) {
    const out = delegate("translatorCleanJsonSchemaForAntigravity", {
      schema: schema ?? null,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return cleanJSONSchemaForAntigravityFallback(schema);
}

/** sanitizeFunctionResponsePayload(value) — lihat formats/gemini.js. */
export function sanitizeFunctionResponsePayload(value) {
  // undefined dikembalikan apa adanya oleh asli; jangan delegasikan.
  if (value !== undefined && jsonSafe(value)) {
    const out = delegate("translatorSanitizeFunctionResponsePayload", {
      value: value ?? null,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return sanitizeFunctionResponsePayloadFallback(value);
}

/** normalizeGeminiContents(contents, model?) — lihat formats/gemini.js. */
export function normalizeGeminiContents(contents, model = null) {
  if (
    (contents === undefined || jsonSafe(contents)) &&
    (model === undefined || model === null || isAscii(model))
  ) {
    const out = delegate("translatorNormalizeGeminiContents", {
      contents: contents ?? null,
      hasModel: model !== undefined,
      model: model ?? null,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return normalizeGeminiContentsFallback(contents, model);
}

// ─── concerns/finishReason.js ────────────────────────────────────────────

/** toOpenAIFinish(reason, format) — lihat concerns/finishReason.js. */
export function toOpenAIFinish(reason, format) {
  if (
    (reason === undefined || jsonSafe(reason)) &&
    (format === undefined || typeof format === "string")
  ) {
    const out = delegate("translatorToOpenAiFinish", {
      hasReason: reason !== undefined,
      reason: reason ?? null,
      format: format ?? null,
    });
    if (out !== NO_NATIVE) return out.result;
  }
  return toOpenAIFinishFallback(reason, format);
}

/** fromOpenAIFinish(reason, format) — lihat concerns/finishReason.js. */
export function fromOpenAIFinish(reason, format) {
  if (
    (reason === undefined || jsonSafe(reason)) &&
    (format === undefined || typeof format === "string")
  ) {
    const out = delegate("translatorFromOpenAiFinish", {
      hasReason: reason !== undefined,
      reason: reason ?? null,
      format: format ?? null,
    });
    if (out !== NO_NATIVE) return out.hasResult ? out.result : undefined;
  }
  return fromOpenAIFinishFallback(reason, format);
}

// ─── Pivot request OpenAI -> Claude/Gemini/Antigravity (batch #1) ──────
//
// Berbeda dengan fungsi di atas, wrapper pivot tidak punya fallback
// sendiri (fallback-nya fungsi pivot JS asli di
// open-sse/translator/request/, yang mengimpor file ini — sirkular
// bila file ini mengimpor mereka). Kontraknya: kembalikan hasil
// Rust, atau null = pemanggil menjalankan JS asli utuh. Flag sama:
// hanya YUR_NATIVE_TRANSLATOR=1 persis. Kontrak input ketat pola
// nativePlan executor (lone-surrogate/-0/getter/non-enumerable/
// symbol/frozen/sparse/aliasing -> null), dicek SEBELUM callback
// resolve() dipanggil supaya input tak layak tidak menimbulkan
// side-effect (store sesi/signature, entropi envelope). resolve()
// memasok yang tetap milik JS: ceiling, system prompt, signature,
// cached thought signature, entropi envelope.

function pivotStringSafe(value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function pivotJsonSafe(value, seen, depth = 0) {
  if (value === null) return true;
  const type = typeof value;
  if (type === "boolean") return true;
  if (type === "string") return pivotStringSafe(value);
  if (type === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (type !== "object" || depth > 512) return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (!Object.isExtensible(value)) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  const keys = Object.keys(value);
  if (Array.isArray(value)) {
    if (keys.length !== value.length) return false;
    for (let i = 0; i < value.length; i++) {
      const desc = Object.getOwnPropertyDescriptor(value, String(i));
      if (!desc || !("value" in desc) || !desc.enumerable) return false;
      if (!pivotJsonSafe(desc.value, seen, depth + 1)) return false;
    }
    return true;
  }
  if (!isPlainObject(value)) return false;
  if (Object.getOwnPropertyNames(value).length !== keys.length) return false;
  for (const key of keys) {
    if (!pivotStringSafe(key)) return false;
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !("value" in desc) || !desc.enumerable) return false;
    if (!pivotJsonSafe(desc.value, seen, depth + 1)) return false;
  }
  return true;
}

function pivotEligible(model, body, stream) {
  return (
    nativeEnabled() &&
    typeof model === "string" &&
    pivotStringSafe(model) &&
    isPlainObject(body) &&
    (stream === undefined || typeof stream === "boolean") &&
    pivotJsonSafe(body, new Set())
  );
}

function pivotDelegate(name, envelope) {
  const fn = addon?.[name];
  if (typeof fn !== "function") return null;
  try {
    const out = fn(JSON.stringify(envelope));
    if (out == null) return null;
    const parsed = JSON.parse(out);
    if (!parsed || typeof parsed !== "object" || !("result" in parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function pivotCachedOk(cached) {
  return (
    isPlainObject(cached) &&
    Object.values(cached).every(
      (v) => typeof v === "string" && pivotStringSafe(v),
    )
  );
}

/**
 * tryNativePivotClaude(model, body, stream, resolve) — hasil
 * openaiToClaudeRequest dari Rust (termasuk _toolNameMap Map),
 * atau null untuk fallback JS. resolve() -> { ceiling, systemPrompt }.
 */
export function tryNativePivotClaude(model, body, stream, resolve) {
  if (!pivotEligible(model, body, stream)) return null;
  if (typeof addon?.translatorOpenaiToClaudeRequest !== "function") return null;
  let resolved;
  try {
    resolved = resolve();
  } catch {
    return null;
  }
  const { ceiling, systemPrompt } = resolved;
  if (
    !(ceiling === undefined || Number.isFinite(ceiling)) ||
    typeof systemPrompt !== "string" ||
    !pivotStringSafe(systemPrompt)
  ) {
    return null;
  }
  const out = pivotDelegate("translatorOpenaiToClaudeRequest", {
    model,
    body,
    hasStream: stream !== undefined,
    stream: stream ?? null,
    hasCeiling: ceiling !== undefined,
    ceiling: ceiling ?? null,
    systemPrompt,
  });
  if (!out) return null;
  const result = out.result;
  if (Array.isArray(out.toolNameMap) && out.toolNameMap.length > 0) {
    result._toolNameMap = new Map(out.toolNameMap);
  }
  return result;
}

/**
 * tryNativePivotGemini(model, body, cli, resolve) — hasil
 * openaiToGeminiRequest (cli=false) / openaiToGeminiCLIRequest
 * (cli=true) dari Rust, atau null. resolve() -> { signature,
 * cachedSignatures, allowSampling }.
 */
export function tryNativePivotGemini(model, body, cli, resolve) {
  if (!pivotEligible(model, body, undefined)) return null;
  if (typeof addon?.translatorOpenaiToGeminiRequest !== "function") return null;
  let resolved;
  try {
    resolved = resolve();
  } catch {
    return null;
  }
  const { signature, cachedSignatures, allowSampling } = resolved;
  if (
    typeof signature !== "string" ||
    !pivotStringSafe(signature) ||
    !pivotCachedOk(cachedSignatures)
  ) {
    return null;
  }
  const out = pivotDelegate("translatorOpenaiToGeminiRequest", {
    model,
    body,
    signature,
    cachedSignatures,
    allowSampling: !!allowSampling,
    cli: !!cli,
  });
  return out ? out.result : null;
}

/**
 * tryNativePivotAntigravity(model, body, stream, antigravity,
 * resolve) — hasil openaiToAntigravityRequest (antigravity=true) /
 * envelope Gemini CLI terdaftar (antigravity=false) dari Rust, atau
 * null. resolve() -> { ceiling, systemPrompt, signatureAg,
 * signatureCli, cachedSignatures, allowSampling, entropy } dengan
 * entropy { project, requestId, sessionId } yang sudah di-resolve
 * JS persis seperti wrapInCloudCodeEnvelope*.
 */
export function tryNativePivotAntigravity(model, body, stream, antigravity, resolve) {
  if (!pivotEligible(model, body, stream)) return null;
  if (typeof addon?.translatorOpenaiToAntigravityRequest !== "function") return null;
  let resolved;
  try {
    resolved = resolve();
  } catch {
    return null;
  }
  const { ceiling, systemPrompt, signatureAg, signatureCli, cachedSignatures, allowSampling, entropy } =
    resolved;
  if (
    !(ceiling === undefined || Number.isFinite(ceiling)) ||
    typeof systemPrompt !== "string" ||
    !pivotStringSafe(systemPrompt) ||
    typeof signatureAg !== "string" ||
    !pivotStringSafe(signatureAg) ||
    typeof signatureCli !== "string" ||
    !pivotStringSafe(signatureCli) ||
    !pivotCachedOk(cachedSignatures) ||
    !isPlainObject(entropy) ||
    typeof entropy.project !== "string" ||
    !pivotStringSafe(entropy.project) ||
    typeof entropy.requestId !== "string" ||
    !pivotStringSafe(entropy.requestId) ||
    typeof entropy.sessionId !== "string" ||
    !pivotStringSafe(entropy.sessionId)
  ) {
    return null;
  }
  const out = pivotDelegate("translatorOpenaiToAntigravityRequest", {
    model,
    body,
    hasStream: stream !== undefined,
    stream: stream ?? null,
    hasCeiling: ceiling !== undefined,
    ceiling: ceiling ?? null,
    systemPrompt,
    signatureAg,
    signatureCli,
    cachedSignatures,
    allowSampling: !!allowSampling,
    antigravity: !!antigravity,
    entropy,
  });
  return out ? out.result : null;
}

// ─── Pivot response Claude/Gemini/Antigravity -> OpenAI (batch #2) ────
//
// Fungsi response stateful per chunk stream: wrapper memproyeksikan
// field state yang dibaca + lookup toolNameMap untuk nama yang
// muncul di chunk ini + (Claude) size/entri toolCalls untuk
// chunk.index saja, memasok satu nowMs, lalu menerapkan patch
// assignment berurutan + operasi Map + efek signature yang Rust
// kembalikan — sesudah envelope tervalidasi utuh. null = fallback:
// tidak ada yang diterapkan, fungsi JS asli jalan atas state yang
// belum tersentuh (termasuk throw/efek parsialnya sendiri).
// Spec: docs/rust-translator-response-pivot-batch2-spec.md.

const CLAUDE_RESPONSE_READ = [
  "messageId", "model", "toolCallIndex", "serverToolBlockIndex",
  "finishReason", "finishReasonSent", "usage",
];
const CLAUDE_RESPONSE_WRITE = [
  ...CLAUDE_RESPONSE_READ, "textBlockStarted", "thinkingBlockStarted",
];
const GEMINI_RESPONSE_READ = [
  "messageId", "model", "functionIndex", "geminiToolCallCount",
  "pendingThoughtSignature", "usage",
];
const GEMINI_RESPONSE_WRITE = [...GEMINI_RESPONSE_READ, "finishReason"];

/**
 * Deskriptor pertama di rantai prototipe untuk key: null bila tidak
 * ada, "accessor" bila getter/setter, atau { value, writable }.
 */
function firstDescriptor(obj, key) {
  let cur = obj;
  while (cur !== null && cur !== undefined) {
    const desc = Object.getOwnPropertyDescriptor(cur, key);
    if (desc) {
      if (!("value" in desc)) return "accessor";
      return { value: desc.value, writable: !!desc.writable };
    }
    cur = Object.getPrototypeOf(cur);
  }
  return null;
}

/**
 * State layak native: objek non-array extensible; field yang
 * ditulis data-property writable atau belum ada (accessor/
 * non-writable -> fallback, JS mereproduksi throw-nya); field
 * ekstra yang dibaca (toolCalls/toolNameMap/sessionId) bukan
 * accessor supaya wrapper tidak memicu getter yang fallback JS
 * akan picu lagi.
 */
function responseStateEligible(state, writeFields, extraReadFields) {
  if (!isPlainObject(state) || !Object.isExtensible(state)) return false;
  for (const field of writeFields) {
    const desc = firstDescriptor(state, field);
    if (desc === "accessor") return false;
    if (desc && !desc.writable) return false;
  }
  for (const field of extraReadFields) {
    if (firstDescriptor(state, field) === "accessor") return false;
  }
  return true;
}

/** Proyeksi field terbaca; undefined dihilangkan (= tidak ada). */
function projectResponseState(state, readFields) {
  const projected = {};
  for (const field of readFields) {
    const value = state[field];
    if (value === undefined) continue;
    if (!pivotJsonSafe(value, new Set())) return null;
    projected[field] = value;
  }
  return projected;
}

/**
 * Resolve lookup toolNameMap hanya untuk nama yang muncul di chunk
 * ini. null = toolNameMap bentuk asing (bukan Map persis/null) ->
 * fallback. Nilai map yang falsy/tidak ada jadi null (JS: `|| name`).
 */
function resolveResponseToolNames(state, names) {
  const map = state.toolNameMap;
  // Null-prototype: nama tool "__proto__" harus jadi kunci sendiri,
  // bukan mengubah prototipe objek proyeksi.
  const resolved = Object.create(null);
  if (map === undefined || map === null) {
    for (const name of names) resolved[name] = null;
    return resolved;
  }
  if (!(map instanceof Map) || Object.getPrototypeOf(map) !== Map.prototype) {
    return null;
  }
  for (const name of names) {
    const value = map.get(name);
    if (value === undefined || !value) {
      resolved[name] = null;
    } else if (pivotJsonSafe(value, new Set())) {
      resolved[name] = value;
    } else {
      return null;
    }
  }
  return resolved;
}

function isExactMap(value) {
  return value instanceof Map && Object.getPrototypeOf(value) === Map.prototype;
}

/**
 * Entri minimal toolCalls untuk chunk.index. { size, entry } atau
 * null = toolCalls bukan Map persis -> fallback. entry null =
 * tidak ada entri (atau index objek/array yang Rust tolak bila
 * benar dibutuhkan); { bad: true } = entri asing yang Rust tolak
 * hanya bila chunk ini benar menyentuhnya.
 */
function projectToolCallEntry(state, chunk) {
  const map = state.toolCalls;
  if (!isExactMap(map)) return null;
  const size = map.size;
  const index = chunk.index;
  if (index !== null && typeof index === "object") {
    return { size, entry: null };
  }
  const entry = map.get(index);
  if (entry === undefined) return { size, entry: null };
  const bad = { size, entry: { bad: true } };
  if (!isPlainObject(entry)) return bad;
  const readField = (obj, key) => {
    const desc = firstDescriptor(obj, key);
    if (desc === "accessor") return null;
    if (!desc || desc.value === undefined) return { has: false, value: null };
    return { has: true, value: desc.value };
  };
  const entryIndex = readField(entry, "index");
  const entryId = readField(entry, "id");
  const entryFunction = readField(entry, "function");
  if (!entryIndex || !entryId || !entryFunction) return bad;
  if (!entryFunction.has || !isPlainObject(entryFunction.value)) return bad;
  const entryArguments = readField(entryFunction.value, "arguments");
  if (!entryArguments) return bad;
  for (const field of [entryIndex, entryId]) {
    if (field.has && !pivotJsonSafe(field.value, new Set())) return bad;
  }
  // Nilai arguments TIDAK diproyeksikan: ia tumbuh tiap delta dan
  // mengirimnya utuh per chunk itu kuadratik. Rust hanya perlu
  // tahu bentuk entri layak; op appendArgs membawa partial dan
  // wrapper menjalankan `arguments += partial` persis JS.
  return {
    size,
    entry: {
      hasIndex: entryIndex.has,
      index: entryIndex.value,
      hasId: entryId.has,
      id: entryId.value,
      hasArguments: entryArguments.has,
      arguments: null,
    },
  };
}

function isScalarKey(key) {
  return (
    key === null ||
    typeof key === "string" ||
    typeof key === "boolean" ||
    (typeof key === "number" && Number.isFinite(key))
  );
}

function decodeToolCallKey(key) {
  if (isScalarKey(key)) return { ok: true, key };
  if (
    isPlainObject(key) &&
    Object.keys(key).length === 1 &&
    key.$undefined === true
  ) {
    return { ok: true, key: undefined };
  }
  return { ok: false, key: null };
}

/**
 * Validasi envelope utuh DULU (patch hanya field whitelist, ops
 * dan effects berbentuk persis), baru terapkan patch berurutan +
 * operasi Map + efek signature. Envelope rusak = null tanpa
 * menyentuh state. Sukses = { result } (result bisa null).
 */
function applyResponsePivot(state, parsed, writeFields, storeSignature) {
  if (!parsed || typeof parsed !== "object") return null;
  const { result, patch, toolCallOps, effects } = parsed;
  if (!(result === null || Array.isArray(result))) return null;
  if (!Array.isArray(patch) || !Array.isArray(toolCallOps) || !Array.isArray(effects)) {
    return null;
  }
  const whitelist = new Set(writeFields);
  for (const entry of patch) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 3 ||
      typeof entry[0] !== "string" ||
      !whitelist.has(entry[0]) ||
      typeof entry[1] !== "boolean"
    ) {
      return null;
    }
  }
  const decodedOps = [];
  for (const op of toolCallOps) {
    if (!Array.isArray(op) || op.length !== 3) return null;
    const decoded = decodeToolCallKey(op[1]);
    if (!decoded.ok) return null;
    if (op[0] === "set") {
      if (!isPlainObject(op[2])) return null;
    } else if (op[0] !== "appendArgs") {
      return null;
    }
    decodedOps.push([op[0], decoded.key, op[2]]);
  }
  for (const effect of effects) {
    if (
      !Array.isArray(effect) ||
      effect.length !== 2 ||
      typeof effect[0] !== "string" ||
      typeof effect[1] !== "string"
    ) {
      return null;
    }
  }
  for (const [key, hasValue, value] of patch) {
    state[key] = hasValue ? value : undefined;
  }
  for (const [op, key, value] of decodedOps) {
    if (op === "set") {
      state.toolCalls.set(key, value);
    } else {
      const entry = state.toolCalls.get(key);
      if (entry && typeof entry === "object" && entry.function && typeof entry.function === "object") {
        entry.function.arguments += value;
      }
    }
  }
  for (const [callId, signature] of effects) {
    storeSignature(callId, signature, state.sessionId, state.model);
  }
  return { result };
}

function responseChunkEligible(chunk) {
  return isPlainObject(chunk) && pivotJsonSafe(chunk, new Set());
}

/**
 * tryNativeResponseClaude(chunk, state) — { result } dari Rust
 * (patch/ops sudah diterapkan ke state), atau null untuk fallback
 * JS asli utuh.
 */
export function tryNativeResponseClaude(chunk, state) {
  if (!nativeEnabled()) return null;
  if (typeof addon?.translatorClaudeToOpenaiResponse !== "function") return null;
  if (!responseChunkEligible(chunk)) return null;
  if (!responseStateEligible(state, CLAUDE_RESPONSE_WRITE, ["toolCalls", "toolNameMap"])) {
    return null;
  }
  const projected = projectResponseState(state, CLAUDE_RESPONSE_READ);
  if (!projected) return null;
  const blockName = chunk.content_block?.name;
  const toolNames = resolveResponseToolNames(
    state,
    typeof blockName === "string" ? [blockName] : [],
  );
  if (!toolNames) return null;
  const toolCalls = projectToolCallEntry(state, chunk);
  if (!toolCalls) return null;
  const parsed = pivotDelegate("translatorClaudeToOpenaiResponse", {
    chunk,
    state: projected,
    toolNames,
    toolCallsSize: toolCalls.size,
    toolCallEntry: toolCalls.entry,
    nowMs: Date.now(),
  });
  if (!parsed) return null;
  return applyResponsePivot(state, parsed, CLAUDE_RESPONSE_WRITE, () => {});
}

/**
 * tryNativeResponseGemini(chunk, state, storeSignature) — sama,
 * plus efek storeGeminiThoughtSignature lewat callback pemanggil
 * (menghindari impor sirkular ke thoughtSignatureStore).
 */
export function tryNativeResponseGemini(chunk, state, storeSignature) {
  if (!nativeEnabled()) return null;
  if (typeof addon?.translatorGeminiToOpenaiResponse !== "function") return null;
  if (typeof storeSignature !== "function") return null;
  if (!responseChunkEligible(chunk)) return null;
  if (!responseStateEligible(state, GEMINI_RESPONSE_WRITE, ["toolNameMap", "sessionId"])) {
    return null;
  }
  const projected = projectResponseState(state, GEMINI_RESPONSE_READ);
  if (!projected) return null;
  // Ekstraksi nama tool hanya optimasi proyeksi: nama yang terlewat
  // membuat Rust menolak dan JS melayani, bukan hasil yang salah.
  const names = [];
  const response = chunk.response || chunk;
  const parts = response?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    for (const part of parts) {
      const name = part?.functionCall?.name;
      if (typeof name === "string") names.push(name);
    }
  }
  const toolNames = resolveResponseToolNames(state, names);
  if (!toolNames) return null;
  const parsed = pivotDelegate("translatorGeminiToOpenaiResponse", {
    chunk,
    state: projected,
    toolNames,
    nowMs: Date.now(),
  });
  if (!parsed) return null;
  return applyResponsePivot(state, parsed, GEMINI_RESPONSE_WRITE, storeSignature);
}
