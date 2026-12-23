// YurRouter — config validation + fallback/cooldown + tools besar:
// binding Rust `rust/yur-native/src/config_fallback.rs` dengan
// fallback JS identik perilaku.
//
// Sumber port: routingConfig.js (DEFAULT_CONFIG + merge dangkal) +
// validasi route config, combo.js + accountFallback.js +
// errorConfig.js (keputusan fallback/cooldown/rotasi/smart/fusion),
// guardrails.js (validator subset JSON Schema), rateLimit.js
// (jendela sliding-window murni), keyRules.js sisa (resolusi
// aturan efektif). State/DB/Response/stream/timer tetap di modul
// aslinya; file ini hanya keputusan murninya.
//
// Loader sama pola dengan native.js (YUR_NATIVE_PATH override
// tunggal, lalu paket optional, lalu build lokal) dan TIDAK
// mengedit native.js. Ter-wire ke routingConfig.js
// (getRoutingConfig/saveRoutingConfig — merge + apply patch yang
// identik perilaku); fungsi lain di sini belum punya caller.
// Opt-in unit ini: DEFAULT fallback JS; native Rust hanya bila
// YUR_NATIVE_CONFIG=1 persis (nilai lain — unset/0/true — =
// fallback). Semantik sama dengan usage/translator, dibaca per
// panggilan supaya bisa di-toggle tanpa restart. Beda dengan
// SSE (default native teks >= 64 KiB, YUR_NATIVE_SSE=0 kill).
// Addon lama tanpa fungsi cf* tetap
// dipakai untuk hello(); tiap fungsi jatuh ke fallback-nya
// sendiri, termasuk bila fungsi cf* melempar error atau
// mengembalikan JSON rusak. Input yang tidak aman-JSON
// (undefined/function/NaN/Infinity/surrogate tunggal/sirkular)
// selalu fallback, karena batas napi adalah JSON string.

import { createRequire } from "node:module";

const HELLO = "hello from yur-native";

function platformTriple() {
  const { platform, arch } = process;
  if (platform === "linux") {
    let libc = "gnu";
    try {
      const header = process.report?.getReport?.()?.header;
      if (header && !header.glibcVersionRuntime) libc = "musl";
    } catch {
      // Abaikan: kandidat salah hanya gagal muat lalu fallback.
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

// Opt-in per panggilan: hanya "1" persis yang menyalakan native.
function nativeEnabled() {
  return process.env.YUR_NATIVE_CONFIG === "1";
}

/** true bila opt-in YUR_NATIVE_CONFIG=1 dan addon termuat. */
export function isNative() {
  return nativeEnabled() && addon !== null;
}

/** Alasan native tidak dipakai (null bila native aktif). */
export function nativeLoadError() {
  if (!nativeEnabled()) {
    return "native opt-in mati (default fallback); set YUR_NATIVE_CONFIG=1 untuk native";
  }
  return loadError;
}

/** true bila opt-in aktif dan addon punya fungsi cf* operasi ini. */
export function nativeHas(op) {
  return nativeEnabled()
    && Boolean(addon && typeof addon[nativeName(op)] === "function");
}

function nativeName(op) {
  return `cf${op[0].toUpperCase()}${op.slice(1)}`;
}

function hasLoneSurrogate(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

// Aman menyeberang sebagai JSON tanpa mengubah semantik:
// hanya null/boolean/angka finite/string tanpa surrogate
// tunggal/array/objek polos, tanpa sirkular.
function isJsonSafe(value, seen = new Set()) {
  if (value === null) return true;
  const type = typeof value;
  if (type === "boolean") return true;
  if (type === "number") return Number.isFinite(value);
  if (type === "string") return !hasLoneSurrogate(value);
  if (type !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.every((item) => isJsonSafe(item, seen));
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.values(value).every((item) => isJsonSafe(item, seen));
  } finally {
    seen.delete(value);
  }
}

// Bentuk hasil sah per op (kind JSON tingkat atas). Hasil native
// di luar bentuk ini = garbage (addon rusak/versi salah) ->
// fallback yang menjawab, tidak bocor ke caller. Op yang hasil
// tepinya bisa bentuk lain sengaja hanya mencantumkan bentuk
// normalnya: hasil sah yang tertolak hanya jatuh ke fallback
// identik, tidak pernah salah hasil.
const NATIVE_RESULT_KINDS = {
  defaultRoutingConfig: ["object"],
  mergeRoutingConfig: ["object"],
  applyRoutingConfigPatch: ["object"],
  validateRoutingConfigPatch: ["object"],
  validateRoutingConfig: ["object"],
  tierForScore: ["string"],
  keywordHits: ["array"],
  scoreRequestCore: ["object"],
  getQuotaCooldown: ["number"],
  checkFallbackError: ["object"],
  isAccountUnavailable: ["boolean"],
  earliestRateLimitedUntil: ["number", "null"],
  formatRetryAfterMs: ["string"],
  modelLockKey: ["string"],
  isModelLockActive: ["boolean"],
  earliestModelLockUntil: ["number", "null"],
  clearModelLocksUpdate: ["object"],
  filterAvailableAccountIds: ["array"],
  resetAccountState: ["object", "null"],
  applyErrorStateDecision: ["object"],
  reorderByCapabilities: ["array", "null"],
  detectRequiredCapabilities: ["array"],
  normalizeStickyLimit: ["number"],
  rotationStep: ["object"],
  comboModelsFromData: ["array", "null"],
  isZeroContentResponse: ["boolean"],
  isNoRetryFinish: ["boolean"],
  smartComboDecision: ["object"],
  comboFailureDecision: ["object"],
  comboAllFailedDecision: ["object"],
  extractPanelText: ["string"],
  flattenToolHistory: ["array"],
  buildJudgePrompt: ["string"],
  fusionTuningResolve: ["object"],
  appendUserTurnKind: ["string"],
  parseJsonSchema: ["object"],
  validateJsonSchema: ["object"],
  checkGuardrails: ["object"],
  rateLimitDefaultsMerge: ["object"],
  rateLimitDefaultsSet: ["object"],
  resolveKeyLimits: ["object"],
  estimateChatTokens: ["number"],
  checkRateLimitWindow: ["object"],
  rateLimitMessage: ["string"],
  mergeKeyRulesJson: ["object", "null"],
  effectiveKeyRulesCore: ["object"],
};

function resultKind(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

// Panggil Rust bila opt-in + tersedia + input aman; penanda
// unsupported / error parse JSON / bentuk hasil garbage dari
// Rust berarti fallback yang menjawab (mis. pola regex di luar
// subset, pesan JSON.parse V8).
function callNative(op, input, fallback) {
  const fn = nativeEnabled() && addon
    && typeof addon[nativeName(op)] === "function"
    ? addon[nativeName(op)]
    : null;
  if (fn && isJsonSafe(input)) {
    try {
      const result = JSON.parse(fn(JSON.stringify(input)));
      if (result && typeof result === "object"
        && (result.__cfUnsupported || result.__cfJsonParseError)) {
        return fallback();
      }
      const kinds = NATIVE_RESULT_KINDS[op];
      if (kinds && !kinds.includes(resultKind(result))) return fallback();
      return result;
    } catch {
      return fallback();
    }
  }
  return fallback();
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// ═══════════════════════════════════════════════════════════════════
// Routing config (routingConfig.js + validasi route config)
// ═══════════════════════════════════════════════════════════════════

export const ROUTING_CONFIG_KEY = "routing:config";

const DEFAULT_CONFIG = {
  lightMax: 40,
  heavyMin: 70,
  heavyKeywords: [
    "full stack", "full-stack", "aplikasi", "arsitektur", "refactor",
    "dari nol", "ui/ux", "database", "deploy", "sistem", "microservice",
    "arsitektur sistem", "desain sistem",
  ],
  lightKeywords: [
    "betulin", "perbaiki", "typo", "rapihin", "jelasin", "tambahin dikit",
    "format", "rangkum", "terjemah", "eja", "apa itu", "siapa",
  ],
  shadowMode: true,
  maxEscalations: 2,
  maxAttempts: 6,
  maxSidewaysPerTier: 2,
  perRequestBudgetMicroUsd: 500_000,
  monthlyBudgetMicroUsd: 10_000_000,
  monthlyWarnRatio: 0.8,
  keyMaxPower: {},
  keyDefaultTier: {},
  capabilityMinLevel: 5,
  recipes: {
    "remotion-tts": {
      label: "Remotion + TTS",
      description: "Narasi TTS dulu (durasi audio menentukan timing kode), lalu kode Remotion.",
      steps: [
        {
          id: "tts",
          capability: "tts",
          role: "narasi",
          promptTemplate: "Bacakan narasi berikut dengan suara natural, kecepatan sedang:\n\n{{prompt}}",
          outputType: "audio",
          validate: "duration",
          maxRetries: 2,
        },
        {
          id: "code",
          capability: "coding",
          role: "kode remotion",
          dependsOn: ["tts"],
          promptTemplate: "Buatkan kode Remotion (React + TypeScript, Composition 720x1280, 30fps) untuk video berdurasi {{audioDurationSec}} detik dengan narasi berikut. Narasi sudah direkam sebagai audio {{audioDurationSec}} detik — timing scene HARUS mengikuti durasi itu. Kembalikan HANYA kode, tanpa penjelasan.\n\nNarasi:\n{{prompt}}",
          outputType: "code",
          validate: "remotion",
          maxRetries: 2,
        },
      ],
    },
  },
  ladderExtra: [],
  powerOverrides: {},
  autoPromoteEnabled: false,
  autoPromoteMinWins: 3,
  autoPromoteMinRequests: 5,
  autoPromoteMinSuccessRate: 0.9,
  autoPromoteCooldownMs: 3600_000,
  autoPromoteTtlMs: 24 * 3600_000,
  powerOverridesAuto: {},
  strategiesEnabled: {
    p2c: true,
    "least-used": true,
    "cost-optimized": true,
    "reset-aware": true,
    "expiry-first": true,
    headroom: true,
    "quota-weighted": true,
    "quota-share": true,
  },
  smartStrategy: "smart-ladder",
  allowExcludedFromAuto: false,
  routingPreset: "smart",
  routingVariantsEnabled: false,
  intentClassifierEnabled: false,
  subscriptionFirstEnabled: false,
  offlineOnly: false,
  keyRoutingRulesEnabled: false,
  judgeEnabled: true,
  judgeGrayHalfWidth: 7,
  judgeCacheTtlMs: 30 * 60 * 1000,
  judgeModel: null,
  samplingEnabled: true,
  samplingRate: 0.01,
  // Scan2/4: request langsung ke model PALSU/karantina ditolak 403
  // model_masking_quarantine; pemilik bisa membuka eksplisit di sini.
  // Probe/scan internal selalu bypass (itu cara memverifikasi ulang).
  allowMaskedDirect: false,
  evalEnabled: false,
  evalBudgetTokens: 2000,
  evalMaxQuestions: 6,
  autoTuneMode: "suggest",
  autoTuneMinSamples: 50,
  autoTuneMaxStep: 5,
  midSessionLightChars: 12000,
  midSessionMediumChars: 30000,
  scanLightIntervalDays: 7,
  scanFullIntervalDays: 30,
  chaosEnabled: false,
  contextCompressionEnabled: false,
  contextCompressionMode: "lite",
};

export function defaultRoutingConfig() {
  return callNative("defaultRoutingConfig", {}, () => structuredClone(DEFAULT_CONFIG));
}

/** Merge dangkal getRoutingConfig: stored bukan objek → default. */
export function mergeRoutingConfig(stored) {
  const input = { stored: stored ?? null };
  return callNative("mergeRoutingConfig", input, () => {
    if (!stored || typeof stored !== "object") return structuredClone(DEFAULT_CONFIG);
    return { ...structuredClone(DEFAULT_CONFIG), ...stored };
  });
}

/** Merge dangkal saveRoutingConfig di atas config berjalan. */
export function applyRoutingConfigPatch(current, patch) {
  // Gerbang bentuk: spread JS atas non-objek-polos (array ->
  // kunci indeks, string -> kunci per karakter, null/angka ->
  // diabaikan) tidak terwakili persis di Rust, jadi current/
  // patch yang bukan objek polos selalu fallback JS asli.
  if (!isPlainObject(current) || !isPlainObject(patch)) {
    return { ...current, ...(patch || {}) };
  }
  return callNative(
    "applyRoutingConfigPatch",
    { current: current ?? null, patch: patch ?? null },
    () => ({ ...current, ...(patch || {}) }),
  );
}

const isIntAtLeast = (v, min) => Number.isFinite(v) && Number.isInteger(v) && v >= min;
const isNumAtLeast = (v, min) => typeof v === "number" && Number.isFinite(v) && v >= min;
const isRatio = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
const isPower = (v) => typeof v === "number" && Number.isFinite(v) && v >= 1 && v <= 10;
const isStringList = (v) => Array.isArray(v) && v.every((i) => typeof i === "string");
const isBoolMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
  && Object.values(v).every((x) => typeof x === "boolean");

function validateRecipesFallback(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return "recipes harus objek nama -> resep";
  }
  for (const [name, recipe] of Object.entries(value)) {
    if (!recipe || typeof recipe !== "object" || Array.isArray(recipe)) {
      return `recipes.${name} harus objek`;
    }
    for (const field of ["label", "description"]) {
      if (recipe[field] !== undefined && typeof recipe[field] !== "string") {
        return `recipes.${name}.${field} harus string`;
      }
    }
    if (!Array.isArray(recipe.steps)) return `recipes.${name}.steps harus array langkah`;
    if (recipe.steps.length === 0) return `recipes.${name}.steps tidak boleh kosong`;
    for (let i = 0; i < recipe.steps.length; i++) {
      const step = recipe.steps[i];
      if (!step || typeof step !== "object" || Array.isArray(step)) {
        return `recipes.${name}.steps[${i}] harus objek`;
      }
      for (const field of ["id", "capability", "role", "promptTemplate", "outputType", "validate"]) {
        if (step[field] !== undefined && typeof step[field] !== "string") {
          return `recipes.${name}.steps[${i}].${field} harus string`;
        }
      }
      if (!String(step.id || "").trim()) {
        return `recipes.${name}.steps[${i}].id harus string tidak kosong`;
      }
      if (!String(step.capability || "").trim()) {
        return `recipes.${name}.steps[${i}].capability harus string tidak kosong`;
      }
      if (step.dependsOn !== undefined && !isStringList(step.dependsOn)) {
        return `recipes.${name}.steps[${i}].dependsOn harus array string`;
      }
      if (step.maxRetries !== undefined && !isIntAtLeast(step.maxRetries, 0)) {
        return `recipes.${name}.steps[${i}].maxRetries harus bilangan bulat >= 0`;
      }
    }
  }
  return null;
}

function validateLadderExtraFallback(value) {
  if (!Array.isArray(value)) return "ladderExtra harus array entri model";
  for (let i = 0; i < value.length; i++) {
    const entry = value[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return `ladderExtra[${i}] harus objek`;
    }
    for (const field of ["provider", "model"]) {
      if (!String(entry[field] || "").trim()) {
        return `ladderExtra[${i}].${field} harus string tidak kosong`;
      }
    }
    if (entry.power !== undefined && !isPower(entry.power)) {
      return `ladderExtra[${i}].power harus 1-10`;
    }
    if (entry.capabilities !== undefined && !isStringList(entry.capabilities)) {
      return `ladderExtra[${i}].capabilities harus array string`;
    }
    if (entry.contextWindow !== undefined
      && !(typeof entry.contextWindow === "number"
        && Number.isFinite(entry.contextWindow) && entry.contextWindow > 0)) {
      return `ladderExtra[${i}].contextWindow harus angka > 0`;
    }
    for (const field of ["costIn", "costOut"]) {
      if (entry[field] !== undefined && !isNumAtLeast(entry[field], 0)) {
        return `ladderExtra[${i}].${field} harus angka >= 0`;
      }
    }
  }
  return null;
}

function validateConfigFieldFallback(field, value) {
  const boolFields = [
    "shadowMode", "autoPromoteEnabled", "allowExcludedFromAuto",
    "routingVariantsEnabled", "intentClassifierEnabled",
    "subscriptionFirstEnabled", "offlineOnly", "keyRoutingRulesEnabled",
    "judgeEnabled", "samplingEnabled", "evalEnabled", "allowMaskedDirect",
    "chaosEnabled", "contextCompressionEnabled",
  ];
  if (boolFields.includes(field)) {
    return typeof value === "boolean" ? null : `${field} harus boolean`;
  }
  switch (field) {
    case "heavyKeywords":
    case "lightKeywords":
      return isStringList(value) ? null : `${field} harus array string`;
    case "maxEscalations":
    case "maxSidewaysPerTier":
    case "autoPromoteMinWins":
    case "autoPromoteMinRequests":
    case "evalBudgetTokens":
    case "evalMaxQuestions":
    case "autoTuneMinSamples":
      return isIntAtLeast(value, 0) ? null : `${field} harus bilangan bulat >= 0`;
    case "maxAttempts":
      return isIntAtLeast(value, 1) ? null : "maxAttempts harus bilangan bulat >= 1";
    case "monthlyWarnRatio":
    case "autoPromoteMinSuccessRate":
    case "samplingRate":
      return isRatio(value) ? null : `${field} harus angka 0-1`;
    case "keyMaxPower":
      return value !== null && typeof value === "object" && !Array.isArray(value)
        && Object.values(value).every(isPower)
        ? null
        : "keyMaxPower harus objek hash -> power 1-10";
    case "keyDefaultTier":
      return value !== null && typeof value === "object" && !Array.isArray(value)
        && Object.values(value).every((v) => ["light", "medium", "heavy"].includes(v))
        ? null
        : "keyDefaultTier harus objek hash -> light/medium/heavy";
    case "capabilityMinLevel":
      return isPower(value) ? null : "capabilityMinLevel harus 1-10";
    case "recipes":
      return validateRecipesFallback(value);
    case "ladderExtra":
      return validateLadderExtraFallback(value);
    case "powerOverrides":
      return value !== null && typeof value === "object" && !Array.isArray(value)
        && Object.values(value).every(isPower)
        ? null
        : "powerOverrides harus objek provider/model -> power 1-10";
    case "powerOverridesAuto":
      return value !== null && typeof value === "object" && !Array.isArray(value)
        && Object.values(value).every(
          (v) => v !== null && typeof v === "object" && !Array.isArray(v) && isPower(v.power),
        )
        ? null
        : "powerOverridesAuto harus objek provider/model -> {power 1-10, ...}";
    case "autoPromoteCooldownMs":
    case "autoPromoteTtlMs":
    case "judgeGrayHalfWidth":
    case "judgeCacheTtlMs":
    case "autoTuneMaxStep":
    case "midSessionLightChars":
    case "midSessionMediumChars":
      return isNumAtLeast(value, 0) ? null : `${field} harus angka >= 0`;
    case "scanLightIntervalDays":
    case "scanFullIntervalDays":
      return typeof value === "number" && Number.isFinite(value) && value > 0
        ? null
        : `${field} harus angka > 0`;
    case "strategiesEnabled":
      return isBoolMap(value) ? null : "strategiesEnabled harus objek strategi -> boolean";
    case "smartStrategy":
    case "routingPreset":
      return typeof value === "string" && value.trim()
        ? null
        : `${field} harus string tidak kosong`;
    case "judgeModel":
      return value === null || (typeof value === "string" && value.trim())
        ? null
        : "judgeModel harus string provider/model atau null";
    case "autoTuneMode":
      return ["suggest", "apply"].includes(value)
        ? null
        : "autoTuneMode harus suggest/apply";
    case "contextCompressionMode":
      return ["lite", "dedup", "trim"].includes(value)
        ? null
        : "contextCompressionMode harus lite/dedup/trim";
    default:
      return null;
  }
}

function validateRoutingConfigPatchFallback(patch, current) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return { ok: false, error: "body harus objek konfigurasi" };
  }
  // Aturan route yang sudah ada, urutan + pesan persis.
  if (patch.lightMax !== undefined || patch.heavyMin !== undefined) {
    const lightMax = Number(patch.lightMax ?? current?.lightMax);
    const heavyMin = Number(patch.heavyMin ?? current?.heavyMin);
    if (!(lightMax >= 0 && lightMax < heavyMin && heavyMin <= 100)) {
      return { ok: false, error: "ambang tidak valid: butuh 0 <= lightMax < heavyMin <= 100" };
    }
  }
  if (patch.perRequestBudgetMicroUsd !== undefined
    && !(Number(patch.perRequestBudgetMicroUsd) > 0)) {
    return { ok: false, error: "perRequestBudgetMicroUsd harus > 0" };
  }
  if (patch.monthlyBudgetMicroUsd !== undefined
    && !(Number(patch.monthlyBudgetMicroUsd) > 0)) {
    return { ok: false, error: "monthlyBudgetMicroUsd harus > 0" };
  }
  if (patch.chaosEnabled !== undefined && typeof patch.chaosEnabled !== "boolean") {
    return { ok: false, error: "chaosEnabled harus boolean" };
  }
  if (patch.contextCompressionEnabled !== undefined
    && typeof patch.contextCompressionEnabled !== "boolean") {
    return { ok: false, error: "contextCompressionEnabled harus boolean" };
  }
  if (patch.contextCompressionMode !== undefined
    && !["lite", "dedup", "trim"].includes(patch.contextCompressionMode)) {
    return { ok: false, error: "contextCompressionMode harus lite/dedup/trim" };
  }
  const routeFields = new Set([
    "lightMax", "heavyMin", "perRequestBudgetMicroUsd",
    "monthlyBudgetMicroUsd", "chaosEnabled",
    "contextCompressionEnabled", "contextCompressionMode",
  ]);
  for (const [field, value] of Object.entries(patch)) {
    if (routeFields.has(field)) continue;
    const message = validateConfigFieldFallback(field, value);
    if (message) return { ok: false, error: message };
  }
  if (patch.midSessionLightChars !== undefined
    || patch.midSessionMediumChars !== undefined) {
    const light = Number(patch.midSessionLightChars ?? current?.midSessionLightChars);
    const medium = Number(patch.midSessionMediumChars ?? current?.midSessionMediumChars);
    if (!(light < medium)) {
      return { ok: false, error: "midSessionLightChars harus < midSessionMediumChars" };
    }
  }
  return { ok: true };
}

/**
 * Validasi patch config. Enam aturan pertama = route PUT config
 * yang berjalan; sisanya turunan komentar DEFAULT_CONFIG (belum
 * di-wire ke route). {ok:true} | {ok:false,error}.
 */
export function validateRoutingConfigPatch(patch, current) {
  return callNative(
    "validateRoutingConfigPatch",
    { patch: patch ?? null, current: current ?? null },
    () => validateRoutingConfigPatchFallback(patch, current),
  );
}

/** Validasi config penuh (merge default dulu, lalu semua field). */
export function validateRoutingConfig(config) {
  return callNative(
    "validateRoutingConfig",
    { config: config ?? null },
    () => {
      if (!config || typeof config !== "object") {
        return { ok: false, error: "body harus objek konfigurasi" };
      }
      const merged = { ...structuredClone(DEFAULT_CONFIG), ...config };
      return validateRoutingConfigPatchFallback(merged, DEFAULT_CONFIG);
    },
  );
}

export function tierForScore(score, lightMax = 40, heavyMin = 70) {
  return callNative(
    "tierForScore",
    { score, lightMax, heavyMin },
    () => (score < lightMax ? "light" : score < heavyMin ? "medium" : "heavy"),
  );
}

function keywordHitsFallback(text, keywords) {
  const lower = String(text).toLowerCase();
  const hit = [];
  for (const kw of keywords || []) {
    const k = String(kw || "").trim().toLowerCase();
    if (k && lower.includes(k)) hit.push(String(kw).trim());
  }
  return hit;
}

export function keywordHits(text, keywords) {
  return callNative(
    "keywordHits",
    { text: String(text), keywords: keywords ?? null },
    () => keywordHitsFallback(text, keywords),
  );
}

const TIER_LABEL = { light: "ringan", medium: "menengah", heavy: "berat" };

function scoreRequestCoreFallback(signals, config) {
  const cfg = config || {};
  const lightMax = Number(cfg.lightMax ?? 40);
  const heavyMin = Number(cfg.heavyMin ?? 70);
  const reasons = [];
  let score = 0;
  const len = signals.promptChars;
  if (len < 500) {
    score += 15;
    reasons.push(`prompt ${len} karakter (<500)`);
  } else if (len < 1500) {
    score += 40;
    reasons.push(`prompt ${len} karakter (500-1500)`);
  } else if (len < 3000) {
    score += 60;
    reasons.push(`prompt ${len} karakter (1500-3000)`);
  } else {
    score += 80;
    reasons.push(`prompt ${len} karakter (>3000)`);
  }
  if (signals.totalChars > 8000) {
    score += 8;
    reasons.push(`konteks sesi ${signals.totalChars} karakter`);
  }
  if (signals.messageCount > 6) {
    score += 8;
    reasons.push(`riwayat ${signals.messageCount} pesan`);
  }
  const heavyHits = keywordHitsFallback(signals.text, cfg.heavyKeywords);
  const lightHits = keywordHitsFallback(signals.text, cfg.lightKeywords);
  if (heavyHits.length) {
    const add = Math.min(45, heavyHits.length * 15);
    score += add;
    reasons.push(`keyword berat: ${heavyHits.map((k) => `'${k}'`).join(", ")} (+${add})`);
  }
  if (lightHits.length) {
    const sub = Math.min(24, lightHits.length * 12);
    score -= sub;
    reasons.push(`keyword ringan: ${lightHits.map((k) => `'${k}'`).join(", ")} (−${sub})`);
  }
  if (signals.fileCount > 0) {
    const add = Math.min(20, signals.fileCount * 10);
    score += add;
    reasons.push(`${signals.fileCount} file dilampirkan (+${add})`);
  }
  if (signals.hasTools) {
    score += 5;
    reasons.push("request memakai tools (+5)");
  }
  if (signals.toolCallCount > 0) {
    const add = Math.min(15, signals.toolCallCount * 5);
    score += add;
    reasons.push(`${signals.toolCallCount} tool call di riwayat (+${add})`);
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  const tier = score < lightMax ? "light" : score < heavyMin ? "medium" : "heavy";
  reasons.unshift(`skor ${score} → tingkat ${TIER_LABEL[tier]} (ambang ringan <${lightMax}, berat ≥${heavyMin})`);
  return { score, tier, reasons, heavyHits, lightHits };
}

/** Inti skor scorer.js dari sinyal terkumpul. */
export function scoreRequestCore(signals, config) {
  return callNative(
    "scoreRequestCore",
    { signals, config: config ?? null },
    () => scoreRequestCoreFallback(signals, config),
  );
}

// ═══════════════════════════════════════════════════════════════════
// Fallback + cooldown (accountFallback.js + errorConfig.js)
// ═══════════════════════════════════════════════════════════════════

export const BACKOFF_CONFIG = { base: 2000, max: 5 * 60 * 1000, maxLevel: 15 };
export const TRANSIENT_COOLDOWN_MS = 30 * 1000;
const MAX_RATE_LIMIT_COOLDOWN_MS = 30 * 60 * 1000;
const COOLDOWN = { long: 2 * 60 * 1000, short: 5 * 1000 };

// Penolakan permanen model: status + kode terstruktur saja
// (errorConfig.js PERMANENT_MODEL_ERROR_CODES), anti-spoof teks bebas.
const PERMANENT_MODEL_ERROR_CODES = {
  403: ["model_not_allowed", "model_not_in_plan", "model_access_denied"],
};

function classifyPermanentModelError(status, errorCode) {
  if (typeof errorCode !== "string") return null;
  const code = errorCode.trim().toLowerCase();
  const codes = PERMANENT_MODEL_ERROR_CODES[status];
  return codes && codes.includes(code) ? code : null;
}

const ERROR_RULES = [
  { provider: "codex", text: "model is not supported when using codex with a chatgpt account", cooldownMs: MAX_RATE_LIMIT_COOLDOWN_MS },
  { provider: "codebuddy-intl", text: "request illegal", backoff: true },
  { provider: "codebuddy-intl", text: "conversation id missing", backoff: true },
  { provider: "nvidia", text: "degraded", cooldownMs: 15 * 60 * 1000, modelScoped: true },
  { text: "no credentials", cooldownMs: COOLDOWN.long },
  { text: "request not allowed", cooldownMs: COOLDOWN.short },
  { text: "improperly formed request", cooldownMs: COOLDOWN.long },
  { text: "rate limit", backoff: true },
  { text: "too many requests", backoff: true },
  { text: "quota exceeded", backoff: true },
  { text: "insufficient credit", backoff: true },
  { text: "credit balance is too low", backoff: true },
  { text: "capacity", backoff: true },
  { text: "overloaded", backoff: true },
  { status: 401, cooldownMs: COOLDOWN.long },
  { status: 402, cooldownMs: COOLDOWN.long },
  { status: 403, cooldownMs: COOLDOWN.long },
  { status: 404, cooldownMs: COOLDOWN.long },
  { status: 429, backoff: true },
];

function getQuotaCooldownFallback(backoffLevel = 0, baseMs = BACKOFF_CONFIG.base) {
  const level = Math.max(0, backoffLevel - 1);
  const base = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : BACKOFF_CONFIG.base;
  const cooldown = base * Math.pow(2, level);
  return Math.min(cooldown, BACKOFF_CONFIG.max);
}

export function getQuotaCooldown(backoffLevel = 0, baseMs = BACKOFF_CONFIG.base) {
  return callNative(
    "getQuotaCooldown",
    { backoffLevel, baseMs },
    () => getQuotaCooldownFallback(backoffLevel, baseMs),
  );
}

function checkFallbackErrorFallback(
  status,
  errorText,
  backoffLevel = 0,
  provider = null,
  baseMs = BACKOFF_CONFIG.base,
  errorCode = null,
) {
  const permanentCode = classifyPermanentModelError(status, errorCode);
  if (permanentCode) {
    return {
      shouldFallback: true, cooldownMs: 0, permanent: true,
      errorCode: permanentCode, modelScoped: true,
    };
  }
  const lowerError = errorText
    ? (typeof errorText === "string" ? errorText : JSON.stringify(errorText)).toLowerCase()
    : "";
  for (const rule of ERROR_RULES) {
    if (rule.provider && rule.provider !== provider) continue;
    if (rule.text && lowerError && lowerError.includes(rule.text)) {
      if (rule.backoff) {
        const newLevel = Math.min(backoffLevel + 1, BACKOFF_CONFIG.maxLevel);
        return {
          shouldFallback: true,
          cooldownMs: getQuotaCooldownFallback(newLevel, baseMs),
          newBackoffLevel: newLevel,
        };
      }
      return {
        shouldFallback: true,
        cooldownMs: rule.cooldownMs,
        modelScoped: Boolean(rule.modelScoped),
      };
    }
    if (rule.status && rule.status === status) {
      if (rule.backoff) {
        const newLevel = Math.min(backoffLevel + 1, BACKOFF_CONFIG.maxLevel);
        return {
          shouldFallback: true,
          cooldownMs: getQuotaCooldownFallback(newLevel, baseMs),
          newBackoffLevel: newLevel,
        };
      }
      return { shouldFallback: true, cooldownMs: rule.cooldownMs };
    }
  }
  if (status >= 400 && status < 500 && status !== 401 && status !== 402
    && status !== 403 && status !== 429) {
    return { shouldFallback: false, cooldownMs: 0, requestScoped: true };
  }
  return { shouldFallback: true, cooldownMs: TRANSIENT_COOLDOWN_MS };
}

export function checkFallbackError(
  status,
  errorText,
  backoffLevel = 0,
  provider = null,
  baseMs = BACKOFF_CONFIG.base,
  errorCode = null,
) {
  return callNative(
    "checkFallbackError",
    { status, errorText: errorText ?? null, backoffLevel, provider, baseMs, errorCode: errorCode ?? null },
    () => checkFallbackErrorFallback(status, errorText, backoffLevel, provider, baseMs, errorCode),
  );
}

export function isAccountUnavailable(untilMs, nowMs) {
  return callNative(
    "isAccountUnavailable",
    { untilMs: untilMs ?? null, nowMs },
    () => (untilMs ? untilMs > nowMs : false),
  );
}

export function earliestRateLimitedUntil(untilList, nowMs) {
  return callNative(
    "earliestRateLimitedUntil",
    { untilList, nowMs },
    () => {
      let earliest = null;
      for (const until of untilList || []) {
        if (!until || until <= nowMs) continue;
        if (!earliest || until < earliest) earliest = until;
      }
      return earliest;
    },
  );
}

function formatRetryAfterMsFallback(diffMs) {
  if (diffMs <= 0) return "reset after 0s";
  const totalSec = Math.ceil(diffMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const parts = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (s > 0 || parts.length === 0) parts.push(`${s}s`);
  return `reset after ${parts.join(" ")}`;
}

export function formatRetryAfterMs(diffMs) {
  return callNative(
    "formatRetryAfterMs",
    { diffMs },
    () => formatRetryAfterMsFallback(diffMs),
  );
}

export const MODEL_LOCK_PREFIX = "modelLock_";
export const MODEL_LOCK_ALL = `${MODEL_LOCK_PREFIX}__all`;

export function modelLockKey(model) {
  return callNative(
    "modelLockKey",
    { model: model ?? null },
    () => (model ? `${MODEL_LOCK_PREFIX}${model}` : MODEL_LOCK_ALL),
  );
}

export function isModelLockActive(connection, model, nowMs) {
  return callNative(
    "isModelLockActive",
    { connection, model: model ?? null, nowMs },
    () => {
      const key = model ? `${MODEL_LOCK_PREFIX}${model}` : MODEL_LOCK_ALL;
      const expiry = connection[key] || connection[MODEL_LOCK_ALL];
      if (!expiry) return false;
      return expiry > nowMs;
    },
  );
}

export function earliestModelLockUntil(connection, nowMs) {
  return callNative(
    "earliestModelLockUntil",
    { connection: connection ?? null, nowMs },
    () => {
      if (!connection) return null;
      let earliest = null;
      for (const [key, val] of Object.entries(connection)) {
        if (!key.startsWith(MODEL_LOCK_PREFIX) || !val) continue;
        if (val <= nowMs) continue;
        if (!earliest || val < earliest) earliest = val;
      }
      return earliest;
    },
  );
}

export function clearModelLocksUpdate(connection) {
  return callNative(
    "clearModelLocksUpdate",
    { connection },
    () => {
      const cleared = {};
      for (const key of Object.keys(connection)) {
        if (key.startsWith(MODEL_LOCK_PREFIX)) cleared[key] = null;
      }
      return cleared;
    },
  );
}

export function filterAvailableAccountIds(accounts, excludeId, nowMs) {
  return callNative(
    "filterAvailableAccountIds",
    { accounts, excludeId: excludeId ?? null, nowMs },
    () => accounts
      .filter((acc) => {
        if (excludeId && acc.id === excludeId) return false;
        if (acc.rateLimitedUntilMs && acc.rateLimitedUntilMs > nowMs) return false;
        return true;
      })
      .map((acc) => acc.id),
  );
}

export function resetAccountState(account) {
  return callNative(
    "resetAccountState",
    { account: account ?? null },
    () => {
      if (!account) return account;
      return {
        ...account,
        rateLimitedUntil: null,
        backoffLevel: 0,
        lastError: null,
        status: "active",
      };
    },
  );
}

function applyErrorStateDecisionFallback(account, status, errorText, nowMs, errorCode = null) {
  if (!account) return { account };
  const backoffLevel = account.backoffLevel || 0;
  const { cooldownMs, newBackoffLevel } = checkFallbackErrorFallback(
    status, errorText, backoffLevel, null, BACKOFF_CONFIG.base, errorCode,
  );
  const level = newBackoffLevel ?? backoffLevel;
  return {
    account: {
      ...account,
      rateLimitedUntilMs: cooldownMs > 0 ? nowMs + cooldownMs : null,
      backoffLevel: level,
      lastError: { status, message: errorText, timestampMs: nowMs },
      status: "error",
    },
    cooldownMs,
    newBackoffLevel: level,
  };
}

export function applyErrorStateDecision(account, status, errorText, nowMs, errorCode = null) {
  return callNative(
    "applyErrorStateDecision",
    { account: account ?? null, status, errorText: errorText ?? null, nowMs, errorCode: errorCode ?? null },
    () => applyErrorStateDecisionFallback(account, status, errorText, nowMs, errorCode),
  );
}

// ═══════════════════════════════════════════════════════════════════
// Keputusan combo (combo.js)
// ═══════════════════════════════════════════════════════════════════

const HARD_CAPS = new Set(["vision", "pdf", "audioInput", "videoInput"]);

/**
 * reorderByCapabilities dengan kapabilitas yang sudah dibaca
 * caller (getCapabilitiesForModel tetap di combo.js).
 */
export function reorderByCapabilities(models, required, capsByModel) {
  return callNative(
    "reorderByCapabilities",
    { models, required, capsByModel },
    () => {
      if (!required || required.length === 0 || !Array.isArray(models)
        || models.length <= 1) return models;
      const hard = required.filter((c) => HARD_CAPS.has(c));
      const soft = required.filter((c) => !HARD_CAPS.has(c));
      const tierOf = (m) => {
        const caps = capsByModel?.[m] || {};
        if (!hard.every((c) => caps[c] === true)) return 2;
        return soft.every((c) => caps[c] === true) ? 0 : 1;
      };
      return models
        .map((m, i) => ({ m, i, t: tierOf(m) }))
        .sort((a, b) => a.t - b.t || a.i - b.i)
        .map((x) => x.m);
    },
  );
}

function trailingUserItems(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return [];
  const isAssistant = (r) => r === "assistant" || r === "model";
  let i = arr.length - 1;
  while (i >= 0 && !isAssistant(arr[i]?.role)) i--;
  return arr.slice(i + 1);
}

function detectRequiredCapabilitiesFallback(body) {
  const required = new Set();
  if (!body || typeof body !== "object") return [];
  const addByMime = (mime) => {
    if (typeof mime !== "string") return;
    if (mime.startsWith("image/")) required.add("vision");
    else if (mime === "application/pdf") required.add("pdf");
    else if (mime.startsWith("audio/")) required.add("audioInput");
    else if (mime.startsWith("video/")) required.add("videoInput");
  };
  const scanBlock = (b) => {
    if (!b || typeof b !== "object") return;
    const t = b.type;
    if (t === "image_url" || t === "image" || t === "input_image") required.add("vision");
    if (t === "input_audio" || t === "audio_url" || t === "audio") required.add("audioInput");
    if (t === "input_video" || t === "video_url" || t === "video") required.add("videoInput");
    if (t === "file" || t === "document" || t === "input_file") {
      let fmime = null;
      if (b.input_audio?.format) fmime = `audio/${b.input_audio.format}`;
      else if (b.file?.file_data) fmime = String(b.file.file_data).match(/^data:([^;,]+)/)?.[1];
      else if (b.source?.media_type) fmime = b.source.media_type;
      else if (b.source?.data) fmime = String(b.source.data).match(/^data:([^;,]+)/)?.[1];
      if (fmime) addByMime(fmime);
      else required.add("pdf");
    }
    addByMime(b.inlineData?.mimeType || b.fileData?.mimeType);
  };
  const scanContent = (content) => {
    if (Array.isArray(content)) for (const b of content) scanBlock(b);
  };
  const scanMessage = (m) => {
    if (!m || typeof m !== "object") return;
    if (Array.isArray(m.images) && m.images.length > 0) required.add("vision");
    const attachments = m.experimental_attachments || m.attachments;
    if (Array.isArray(attachments)) {
      for (const att of attachments) {
        if (!att) continue;
        const mime = att.contentType || att.mediaType
          || (typeof att.url === "string" && att.url.match(/^data:([^;,]+)/)?.[1]);
        if (mime) addByMime(mime);
        else if (att.url || att.data) required.add("vision");
      }
    }
    if (m.image_url || m.image) required.add("vision");
    if (m.audio_url || m.audio) required.add("audioInput");
    scanContent(m.content);
    if (typeof m.content === "string") {
      if (m.content.includes("data:image/")) required.add("vision");
      else if (m.content.includes("data:audio/")) required.add("audioInput");
      else if (m.content.includes("data:application/pdf")) required.add("pdf");
    }
  };
  for (const m of trailingUserItems(body.messages)) scanMessage(m);
  for (const it of trailingUserItems(body.input)) scanContent(it.content);
  const contents = body.contents || body.request?.contents;
  for (const c of trailingUserItems(contents)) scanContent(c.parts);
  return [...required];
}

/** detectRequiredCapabilities → array (urutan penemuan). */
export function detectRequiredCapabilities(body) {
  return callNative(
    "detectRequiredCapabilities",
    { body: body ?? null },
    () => detectRequiredCapabilitiesFallback(body),
  );
}

export function normalizeStickyLimit(stickyLimit) {
  return callNative(
    "normalizeStickyLimit",
    { stickyLimit: stickyLimit ?? null },
    () => {
      const parsed = Number.parseInt(stickyLimit, 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
    },
  );
}

function rotationStepFallback(models, strategy, stickyLimit, index, consecutiveUseCount) {
  if (!models || models.length <= 1 || strategy !== "round-robin") {
    return { rotated: models, nextIndex: index, nextConsecutiveUseCount: consecutiveUseCount };
  }
  const limit = (() => {
    const parsed = Number.parseInt(stickyLimit, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
  })();
  const currentIndex = index % models.length;
  const rotatedModels = [...models];
  for (let i = 0; i < currentIndex; i++) {
    rotatedModels.push(rotatedModels.shift());
  }
  const nextUseCount = consecutiveUseCount + 1;
  if (nextUseCount >= limit) {
    return {
      rotated: rotatedModels,
      nextIndex: (currentIndex + 1) % models.length,
      nextConsecutiveUseCount: 0,
    };
  }
  return {
    rotated: rotatedModels,
    nextIndex: currentIndex,
    nextConsecutiveUseCount: nextUseCount,
  };
}

/** Inti murni getRotatedModels (state rotasi eksplisit). */
export function rotationStep(models, strategy, stickyLimit, index, consecutiveUseCount) {
  return callNative(
    "rotationStep",
    { models, strategy: strategy ?? null, stickyLimit: stickyLimit ?? null, index, consecutiveUseCount },
    () => rotationStepFallback(models, strategy, stickyLimit, index, consecutiveUseCount),
  );
}

export function comboModelsFromData(modelStr, combosData) {
  return callNative(
    "comboModelsFromData",
    { modelStr, combosData: combosData ?? null },
    () => {
      if (modelStr.includes("/")) return null;
      const combos = Array.isArray(combosData) ? combosData : (combosData?.combos || []);
      const combo = combos.find((c) => c.name === modelStr);
      if (combo && combo.models && combo.models.length > 0) return combo.models;
      return null;
    },
  );
}

function isZeroContentResponseFallback(data) {
  if (!data || typeof data !== "object") return false;
  if (Array.isArray(data.choices)) {
    if (data.choices.length === 0) return true;
    const choice = data.choices[0];
    if (!choice) return true;
    const msg = choice.message || choice.delta;
    const content = msg?.content;
    const hasContent = typeof content === "string"
      ? content.trim().length > 0
      : (Array.isArray(content) && content.length > 0);
    const hasToolCalls = (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0)
      || Boolean(msg?.function_call);
    const hasReasoning = typeof msg?.reasoning_content === "string"
      ? msg.reasoning_content.trim().length > 0
      : false;
    const finish = choice.finish_reason;
    const isNormalFinish = finish === "stop" || finish === "length"
      || finish === "tool_calls" || finish === "function_call";
    if (!hasContent && !hasToolCalls && !hasReasoning
      && (!isNormalFinish || finish === "in_progress" || finish === "incomplete")) {
      return true;
    }
  }
  if (Array.isArray(data.content)) {
    const hasContent = data.content.some(
      (c) => (c.type === "text" && c.text?.trim().length > 0) || c.type === "tool_use",
    );
    const stopReason = data.stop_reason;
    if (!hasContent && (!stopReason || stopReason === "in_progress"
      || stopReason === "incomplete")) {
      return true;
    }
  }
  return false;
}

export function isZeroContentResponse(data) {
  return callNative(
    "isZeroContentResponse",
    { data: data ?? null },
    () => isZeroContentResponseFallback(data),
  );
}

export function isNoRetryFinish(finishReason) {
  return callNative(
    "isNoRetryFinish",
    { finishReason: finishReason ?? null },
    () => {
      if (!finishReason) return false;
      return String(finishReason).toLowerCase() === "content_filter";
    },
  );
}

function smartComboDecisionFallback(input) {
  const models = input.models || [];
  const policy = (typeof input.smartPolicy === "string"
    ? input.smartPolicy
    : "smart").toLowerCase();
  const isPerTurn = policy === "per-turn" || input.sessionSticky === false;
  const isStrict = policy === "strict";
  let switchThreshold = 0.8;
  if (policy === "custom") {
    const custom = Number(input.confidenceThreshold);
    if (Number.isFinite(custom) && custom > 0) switchThreshold = custom;
  } else if (policy === "smart-switch-70") switchThreshold = 0.7;
  else if (policy === "smart-switch-90") switchThreshold = 0.9;
  else if (policy.startsWith("smart-switch") || policy === "smart") {
    const custom = Number(input.confidenceThreshold);
    if (Number.isFinite(custom) && custom > 0) switchThreshold = custom;
  }
  const stickyFirst = (name) => [name, ...models.filter((m) => m !== name)];
  const choiceFirst = (name) => {
    const others = models.filter((m) => m !== name);
    if (input.probabilities && typeof input.probabilities === "object") {
      others.sort((a, b) => (input.probabilities[b] ?? 0) - (input.probabilities[a] ?? 0));
    }
    return [name, ...others];
  };
  const decide = (action, rotated, setStickyModel) => ({
    action, rotated, switchThreshold, setStickyModel, isPerTurn,
  });
  const sticky = input.stickyModel || null;
  if (!isPerTurn && input.sessionId && sticky) {
    if (isStrict) return decide("strict-lock", stickyFirst(sticky), null);
    if (input.hasResolver) {
      const conf = typeof input.confidence === "number" ? input.confidence : null;
      if (input.choice && input.choice !== sticky && models.includes(input.choice)
        && conf !== null && conf >= switchThreshold) {
        return decide("switch", choiceFirst(input.choice), input.choice);
      }
      return decide("retain", stickyFirst(sticky), null);
    }
    return decide("retain", stickyFirst(sticky), null);
  }
  if (input.hasResolver) {
    const conf = typeof input.confidence === "number" ? input.confidence : null;
    if (input.choice && models.includes(input.choice)) {
      if (switchThreshold > 0 && conf !== null && conf < switchThreshold) {
        return decide("below-threshold", [...models], null);
      }
      return decide(
        "select",
        choiceFirst(input.choice),
        !isPerTurn && input.sessionId ? input.choice : null,
      );
    }
    return decide("fallback-order", [...models], null);
  }
  return decide("fallback-order", [...models], null);
}

/** Keputusan smart combo tanpa memanggil resolver. */
export function smartComboDecision(input) {
  return callNative("smartComboDecision", input, () => smartComboDecisionFallback(input));
}

function comboFailureDecisionFallback(status, errorText, provider, errorCode = null) {
  const decision = checkFallbackErrorFallback(status, errorText, 0, provider, BACKOFF_CONFIG.base, errorCode);
  if (!decision.shouldFallback && !decision.requestScoped) {
    return { ...decision, action: "return", waitMs: 0 };
  }
  if (decision.requestScoped) {
    return { ...decision, action: "next-request-scoped", waitMs: 0 };
  }
  const waitMs = decision.cooldownMs > 0 && decision.cooldownMs <= 5000
    && (status === 503 || status === 502 || status === 504)
    ? decision.cooldownMs
    : 0;
  return { ...decision, action: "next", waitMs };
}

export function comboFailureDecision(status, errorText, provider = null, errorCode = null) {
  return callNative(
    "comboFailureDecision",
    { status, errorText: errorText ?? null, provider, errorCode: errorCode ?? null },
    () => comboFailureDecisionFallback(status, errorText, provider, errorCode),
  );
}

function comboAllFailedDecisionFallback(
  lastError, lastStatus, hasRequestScoped, earliestRetryAfterMs, nowMs,
  hasPermanent = false,
) {
  if (hasPermanent) return { action: "return-permanent" };
  if (hasRequestScoped) return { action: "return-request-scoped" };
  const allDisabled = lastError && lastError.toLowerCase().includes("no credentials");
  const status = allDisabled ? 503 : (lastStatus || 503);
  const message = lastError || "All combo models unavailable";
  const out = { action: "unavailable", status, message };
  if (earliestRetryAfterMs) {
    out.retryHuman = formatRetryAfterMsFallback(earliestRetryAfterMs - nowMs);
    out.earliestRetryAfterMs = earliestRetryAfterMs;
  }
  return out;
}

export function comboAllFailedDecision(
  lastError, lastStatus, hasRequestScoped, earliestRetryAfterMs, nowMs,
  hasPermanent = false,
) {
  return callNative(
    "comboAllFailedDecision",
    {
      lastError: lastError ?? null,
      lastStatus: lastStatus ?? null,
      hasRequestScoped: Boolean(hasRequestScoped),
      earliestRetryAfterMs: earliestRetryAfterMs ?? null,
      nowMs,
      hasPermanent: Boolean(hasPermanent),
    },
    () => comboAllFailedDecisionFallback(
      lastError, lastStatus, hasRequestScoped, earliestRetryAfterMs, nowMs,
      hasPermanent,
    ),
  );
}

function extractTextContent(content, separator = "") {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.filter((c) => c.type === "text").map((c) => c.text).join(separator);
  }
  return "";
}

function extractPanelTextFallback(json) {
  if (!json || typeof json !== "object") return "";
  const choice = json.choices?.[0];
  if (choice) {
    const msg = choice.message ?? choice.delta ?? {};
    const t = extractTextContent(msg.content);
    if (t.trim()) return t;
    if (typeof choice.text === "string" && choice.text.trim()) return choice.text;
  }
  const claudeText = extractTextContent(json.content);
  if (claudeText.trim()) return claudeText;
  const parts = json.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    const t = parts.map((p) => p?.text || "").join("");
    if (t.trim()) return t;
  }
  if (Array.isArray(json.output)) {
    const t = json.output
      .flatMap((o) => (Array.isArray(o.content) ? o.content.map((c) => c?.text || "") : []))
      .join("");
    if (t.trim()) return t;
  }
  return "";
}

export function extractPanelText(json) {
  return callNative(
    "extractPanelText",
    { json: json ?? null },
    () => extractPanelTextFallback(json),
  );
}

const TOOL_CALL_PREFIX = "[Called tools: ";
const TOOL_RESULT_PREFIX = "[Tool result: ";

function flattenToolHistoryFallback(messages) {
  return messages
    .filter((msg) => msg)
    .map((msg) => {
      if (msg.role === "tool" || msg.role === "function") {
        return {
          role: "assistant",
          content: `${TOOL_RESULT_PREFIX}${extractTextContent(msg.content) || String(msg.content ?? "")}]`,
        };
      }
      if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
        const { tool_calls, ...rest } = msg;
        const names = tool_calls.map((c) => c?.function?.name || c?.name || "tool").join(", ");
        const base = extractTextContent(rest.content)
          || (typeof rest.content === "string" ? rest.content : "");
        return { ...rest, content: `${base}${base ? "\n" : ""}${TOOL_CALL_PREFIX}${names}]` };
      }
      if (Array.isArray(msg.content)) {
        const hasToolUse = msg.content.some((c) => c.type === "tool_use");
        const hasToolResult = msg.content.some((c) => c.type === "tool_result");
        if (hasToolUse || hasToolResult) {
          const textParts = [];
          const toolNames = [];
          const toolResults = [];
          for (const block of msg.content) {
            if (block.type === "text" && block.text) textParts.push(block.text);
            if (block.type === "tool_use") toolNames.push(block.name || "tool");
            if (block.type === "tool_result") {
              toolResults.push(extractTextContent(block.content) || String(block.content ?? ""));
            }
          }
          let newContent = textParts.join("\n");
          if (toolNames.length > 0) {
            newContent = `${newContent}${newContent ? "\n" : ""}${TOOL_CALL_PREFIX}${toolNames.join(", ")}]`;
          }
          if (toolResults.length > 0) {
            newContent = `${newContent}${newContent ? "\n" : ""}${TOOL_RESULT_PREFIX}${toolResults.join("\n")}]`;
          }
          return { ...msg, content: newContent };
        }
      }
      return msg;
    });
}

export function flattenToolHistory(messages) {
  return callNative(
    "flattenToolHistory",
    { messages },
    () => flattenToolHistoryFallback(messages),
  );
}

function buildJudgePromptFallback(answers) {
  const panel = answers
    .map((a, i) => `[Source ${i + 1}]\n${a.text}`)
    .join("\n\n");
  return [
    `You are the JUDGE in a model-fusion panel. ${answers.length} expert models independently answered the user's most recent request. Their responses are below, anonymized by source.`,
    "",
    "Do NOT mention that multiple models were used, and do NOT refer to the sources. Produce ONE authoritative final answer addressed directly to the user.",
    "",
    "First, internally analyze the panel along these dimensions: consensus (points most sources agree on — treat as higher-confidence), contradictions (where they disagree — resolve with your own judgment), partial coverage, unique insights only one source surfaced, and blind spots every source missed. Then write the best possible final answer grounded in that analysis — more complete and correct than any single response, with no filler.",
    "",
    "=== PANEL RESPONSES ===",
    panel,
    "=== END PANEL RESPONSES ===",
    "",
    "Now write the final answer to the user's original request.",
  ].join("\n");
}

export function buildJudgePrompt(answers) {
  return callNative(
    "buildJudgePrompt",
    { answers },
    () => buildJudgePromptFallback(answers),
  );
}

const FUSION_DEFAULTS = { minPanel: 2, stragglerGraceMs: 8000, panelHardTimeoutMs: 90000 };

function fusionTuningResolveFallback(panel, judgeModel, tuning) {
  const panelList = Array.isArray(panel) ? panel.filter(Boolean) : [];
  const cfg = { ...FUSION_DEFAULTS, ...(tuning || {}) };
  const minPanel = Math.min(Math.max(2, cfg.minPanel), panelList.length);
  const judge = judgeModel && judgeModel.trim() ? judgeModel.trim() : panelList[0];
  return {
    panel: panelList,
    minPanel,
    stragglerGraceMs: cfg.stragglerGraceMs,
    panelHardTimeoutMs: cfg.panelHardTimeoutMs,
    judge,
  };
}

export function fusionTuningResolve(panel, judgeModel, tuning) {
  return callNative(
    "fusionTuningResolve",
    { panel, judgeModel: judgeModel ?? null, tuning: tuning ?? null },
    () => fusionTuningResolveFallback(panel, judgeModel, tuning),
  );
}

export function appendUserTurnKind(body) {
  return callNative(
    "appendUserTurnKind",
    { body: body ?? null },
    () => {
      if (Array.isArray(body?.messages)) return "messages";
      if (Array.isArray(body?.input)) return "input";
      if (Array.isArray(body?.contents)) return "contents";
      return "messages-new";
    },
  );
}

// ═══════════════════════════════════════════════════════════════════
// Guardrails (guardrails.js) — validator subset JSON Schema
// ═══════════════════════════════════════════════════════════════════

const KNOWN_TYPES = new Set([
  "object", "array", "string", "number", "integer", "boolean", "null",
]);
const MAX_DEPTH = 32;
const MAX_ERRORS = 50;

function guardrailsTypeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function matchesType(expected, value) {
  if (expected === "number") return typeof value === "number" && Number.isFinite(value);
  if (expected === "integer") return typeof value === "number" && Number.isInteger(value);
  return guardrailsTypeOf(value) === expected;
}

function parseJsonSchemaFallback(schemaOrString) {
  let schema = schemaOrString;
  if (typeof schemaOrString === "string") {
    try {
      schema = JSON.parse(schemaOrString);
    } catch (err) {
      return { ok: false, schema: null, errors: [`schema bukan JSON valid: ${err.message}`] };
    }
  }
  const errors = [];
  checkSchemaNode(schema, "$", errors, 0);
  return errors.length
    ? { ok: false, schema: null, errors }
    : { ok: true, schema, errors: [] };
}

function checkSchemaNode(node, path, errors, depth) {
  if (errors.length >= MAX_ERRORS) return;
  if (depth > MAX_DEPTH) {
    errors.push(`${path}: schema terlalu dalam (>${MAX_DEPTH})`);
    return;
  }
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    errors.push(`${path}: schema harus object`);
    return;
  }
  if ("$ref" in node) errors.push(`${path}: $ref tidak didukung`);
  if ("format" in node) errors.push(`${path}: format tidak didukung`);
  if (node.type !== undefined) {
    const types = Array.isArray(node.type) ? node.type : [node.type];
    for (const t of types) {
      if (!KNOWN_TYPES.has(t)) errors.push(`${path}: type tidak dikenal "${t}"`);
    }
  }
  if (node.required !== undefined
    && (!Array.isArray(node.required) || node.required.some((r) => typeof r !== "string"))) {
    errors.push(`${path}: required harus array string`);
  }
  if (node.properties !== undefined) {
    if (!node.properties || typeof node.properties !== "object"
      || Array.isArray(node.properties)) {
      errors.push(`${path}: properties harus object`);
    } else {
      for (const [name, child] of Object.entries(node.properties)) {
        checkSchemaNode(child, `${path}.properties.${name}`, errors, depth + 1);
      }
    }
  }
  if (node.items !== undefined) checkSchemaNode(node.items, `${path}.items`, errors, depth + 1);
  if (node.additionalProperties !== undefined
    && typeof node.additionalProperties !== "boolean") {
    checkSchemaNode(
      node.additionalProperties, `${path}.additionalProperties`, errors, depth + 1,
    );
  }
  for (const key of ["allOf", "anyOf", "oneOf"]) {
    if (node[key] !== undefined) {
      if (!Array.isArray(node[key]) || node[key].length === 0) {
        errors.push(`${path}: ${key} harus array schema tidak kosong`);
      } else {
        node[key].forEach((child, i) => checkSchemaNode(
          child, `${path}.${key}[${i}]`, errors, depth + 1,
        ));
      }
    }
  }
  if (node.not !== undefined) checkSchemaNode(node.not, `${path}.not`, errors, depth + 1);
  if (node.pattern !== undefined) {
    try {
      // eslint-disable-next-line no-new
      new RegExp(node.pattern);
    } catch {
      errors.push(`${path}: pattern bukan regex valid`);
    }
  }
  if (node.enum !== undefined && (!Array.isArray(node.enum) || node.enum.length === 0)) {
    errors.push(`${path}: enum harus array tidak kosong`);
  }
}

export function parseJsonSchema(schemaOrString) {
  return callNative(
    "parseJsonSchema",
    { schema: schemaOrString ?? null },
    () => parseJsonSchemaFallback(schemaOrString),
  );
}

function validateJsonSchemaFallback(schema, value) {
  const parsed = parseJsonSchemaFallback(schema);
  if (!parsed.ok) {
    return {
      valid: false,
      errors: parsed.errors.map((message) => ({ path: "$", message })),
    };
  }
  const errors = [];
  validateNode(parsed.schema, value, "$", errors, 0);
  return { valid: errors.length === 0, errors };
}

function pushError(errors, path, message) {
  if (errors.length < MAX_ERRORS) errors.push({ path, message });
}

function validateNode(node, value, path, errors, depth) {
  if (errors.length >= MAX_ERRORS) return;
  if (depth > MAX_DEPTH) {
    pushError(errors, path, "nilai terlalu dalam untuk divalidasi");
    return;
  }
  if (node.const !== undefined && JSON.stringify(value) !== JSON.stringify(node.const)) {
    pushError(errors, path, `harus sama dengan ${JSON.stringify(node.const)}`);
    return;
  }
  if (Array.isArray(node.enum)
    && !node.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
    pushError(errors, path, `harus salah satu dari ${JSON.stringify(node.enum)}`);
    return;
  }
  if (node.type !== undefined) {
    const types = Array.isArray(node.type) ? node.type : [node.type];
    if (!types.some((t) => matchesType(t, value))) {
      pushError(errors, path, `expected ${types.join("|")}, dapat ${guardrailsTypeOf(value)}`);
      return;
    }
  }
  if (typeof value === "string") {
    if (Number.isFinite(node.minLength) && value.length < node.minLength) {
      pushError(errors, path, `panjang < minLength ${node.minLength}`);
    }
    if (Number.isFinite(node.maxLength) && value.length > node.maxLength) {
      pushError(errors, path, `panjang > maxLength ${node.maxLength}`);
    }
    if (node.pattern !== undefined && !new RegExp(node.pattern).test(value)) {
      pushError(errors, path, `tidak cocok pattern ${node.pattern}`);
    }
  }
  if (typeof value === "number") {
    if (Number.isFinite(node.minimum) && value < node.minimum) {
      pushError(errors, path, `< minimum ${node.minimum}`);
    }
    if (Number.isFinite(node.maximum) && value > node.maximum) {
      pushError(errors, path, `> maximum ${node.maximum}`);
    }
    if (Number.isFinite(node.exclusiveMinimum) && value <= node.exclusiveMinimum) {
      pushError(errors, path, `<= exclusiveMinimum ${node.exclusiveMinimum}`);
    }
    if (Number.isFinite(node.exclusiveMaximum) && value >= node.exclusiveMaximum) {
      pushError(errors, path, `>= exclusiveMaximum ${node.exclusiveMaximum}`);
    }
    if (Number.isFinite(node.multipleOf) && node.multipleOf !== 0) {
      const q = value / node.multipleOf;
      if (Math.abs(q - Math.round(q)) > 1e-9) {
        pushError(errors, path, `bukan kelipatan ${node.multipleOf}`);
      }
    }
  }
  if (Array.isArray(value)) {
    if (Number.isFinite(node.minItems) && value.length < node.minItems) {
      pushError(errors, path, `item < minItems ${node.minItems}`);
    }
    if (Number.isFinite(node.maxItems) && value.length > node.maxItems) {
      pushError(errors, path, `item > maxItems ${node.maxItems}`);
    }
    if (node.items) {
      value.forEach((item, i) => validateNode(node.items, item, `${path}[${i}]`, errors, depth + 1));
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const req of node.required || []) {
      if (!(req in value)) pushError(errors, path, `missing required property "${req}"`);
    }
    const props = node.properties || {};
    for (const [name, child] of Object.entries(props)) {
      if (name in value) validateNode(child, value[name], `${path}.${name}`, errors, depth + 1);
    }
    if (node.additionalProperties !== undefined) {
      for (const name of Object.keys(value)) {
        if (name in props) continue;
        if (node.additionalProperties === false) {
          pushError(errors, `${path}.${name}`, "additional property tidak diizinkan");
        } else if (typeof node.additionalProperties === "object") {
          validateNode(
            node.additionalProperties, value[name], `${path}.${name}`, errors, depth + 1,
          );
        }
      }
    }
  }
  if (Array.isArray(node.allOf)) {
    for (const child of node.allOf) validateNode(child, value, path, errors, depth + 1);
  }
  if (Array.isArray(node.anyOf)) {
    const ok = node.anyOf.some((child) => {
      const sub = [];
      validateNode(child, value, path, sub, depth + 1);
      return sub.length === 0;
    });
    if (!ok) pushError(errors, path, "tidak cocok anyOf mana pun");
  }
  if (Array.isArray(node.oneOf)) {
    const matches = node.oneOf.filter((child) => {
      const sub = [];
      validateNode(child, value, path, sub, depth + 1);
      return sub.length === 0;
    }).length;
    if (matches !== 1) pushError(errors, path, `oneOf cocok ${matches}, harus tepat 1`);
  }
  if (node.not) {
    const sub = [];
    validateNode(node.not, value, path, sub, depth + 1);
    if (sub.length === 0) pushError(errors, path, "cocok schema not");
  }
}

export function validateJsonSchema(schema, value) {
  return callNative(
    "validateJsonSchema",
    { schema: schema ?? null, value: value ?? null },
    () => validateJsonSchemaFallback(schema, value),
  );
}

// Sama persis dengan extractOutboundContent di guardrails.js: Chat Completions
// `choices[0].message.content`, lalu Responses API `output[]` dan
// `output_text` top-level.
function extractOutboundContentFallback(body) {
  const chat = body?.choices?.[0]?.message?.content;
  if (typeof chat === "string") return { text: chat, path: "$.choices[0].message.content" };
  if (body && typeof body === "object" && Array.isArray(body.output)) {
    for (let i = 0; i < body.output.length; i += 1) {
      const item = body.output[i];
      if (!item || typeof item !== "object") continue;
      if (typeof item.content === "string") return { text: item.content, path: `$.output[${i}].content` };
      if (Array.isArray(item.content)) {
        for (let j = 0; j < item.content.length; j += 1) {
          const part = item.content[j];
          if (!part || typeof part !== "object") continue;
          if ((part.type === "output_text" || part.type === "text") && typeof part.text === "string") {
            return { text: part.text, path: `$.output[${i}].content[${j}].text` };
          }
        }
      }
    }
  }
  if (typeof body?.output_text === "string") return { text: body.output_text, path: "$.output_text" };
  return null;
}

function checkGuardrailsFallback(direction, enabled, schema, body, target) {
  if (!enabled || !schema) return { valid: true, skipped: true, errors: [] };
  let value = body;
  if (direction === "outbound" && target === "content") {
    const extracted = extractOutboundContentFallback(body);
    if (!extracted) {
      const path = Array.isArray(body?.output)
        ? "$.output[0].content[0].text"
        : "$.choices[0].message.content";
      return {
        valid: false,
        skipped: false,
        direction: "outbound",
        errors: [{
          path,
          message: "content tidak ada / bukan string",
        }],
      };
    }
    try {
      value = JSON.parse(extracted.text);
    } catch {
      return {
        valid: false,
        skipped: false,
        direction: "outbound",
        errors: [{
          path: extracted.path,
          message: "content bukan JSON valid",
        }],
      };
    }
  }
  const result = validateJsonSchemaFallback(schema, value);
  return { ...result, skipped: false, direction };
}

/** Inti createGuardrails checkInbound/checkOutbound (flag dari JS). */
export function checkGuardrails(direction, enabled, schema, body, target = "body") {
  return callNative(
    "checkGuardrails",
    { direction, enabled: Boolean(enabled), schema: schema ?? null, body: body ?? null, target },
    () => checkGuardrailsFallback(direction, enabled, schema, body, target),
  );
}

// ═══════════════════════════════════════════════════════════════════
// Rate limit (rateLimit.js) — jendela murni state→state
// ═══════════════════════════════════════════════════════════════════

export const RATE_LIMIT_DEFAULTS = { rpm: 120, tpm: 200000, enabled: true };
export const RATE_LIMIT_WINDOW_MS = 60_000;

export function rateLimitDefaultsMerge(stored) {
  return callNative(
    "rateLimitDefaultsMerge",
    { stored: stored ?? null },
    () => ({
      rpm: Number.isFinite(stored?.rpm) && stored.rpm > 0
        ? Math.floor(stored.rpm)
        : RATE_LIMIT_DEFAULTS.rpm,
      tpm: Number.isFinite(stored?.tpm) && stored.tpm > 0
        ? Math.floor(stored.tpm)
        : RATE_LIMIT_DEFAULTS.tpm,
      enabled: stored?.enabled !== false,
    }),
  );
}

export function rateLimitDefaultsSet(current, patch = {}) {
  return callNative(
    "rateLimitDefaultsSet",
    { current, patch },
    () => ({
      rpm: patch.rpm === undefined || patch.rpm === null
        ? current.rpm
        : Math.max(1, Math.floor(patch.rpm)),
      tpm: patch.tpm === undefined || patch.tpm === null
        ? current.tpm
        : Math.max(1, Math.floor(patch.tpm)),
      enabled: patch.enabled === undefined ? current.enabled : patch.enabled === true,
    }),
  );
}

export function resolveKeyLimits(record, defaults) {
  return callNative(
    "resolveKeyLimits",
    { record: record ?? null, defaults },
    () => ({
      rpm: Number.isFinite(record?.rpmLimit) && record.rpmLimit > 0
        ? Math.floor(record.rpmLimit)
        : defaults.rpm,
      tpm: Number.isFinite(record?.tpmLimit) && record.tpmLimit > 0
        ? Math.floor(record.tpmLimit)
        : defaults.tpm,
    }),
  );
}

function estimateChatTokensFallback(body) {
  if (!body || typeof body !== "object") return 0;
  let chars = 0;
  const src = body.messages ?? body.input ?? body.prompt ?? "";
  try {
    chars = typeof src === "string" ? src.length : JSON.stringify(src).length;
  } catch {
    chars = 0;
  }
  const maxTokens = body.max_tokens ?? body.maxTokens ?? 0;
  return Math.ceil(chars / 4)
    + (Number.isFinite(maxTokens) ? Math.max(0, Math.floor(maxTokens)) : 0);
}

export function estimateChatTokens(body) {
  return callNative(
    "estimateChatTokens",
    { body: body ?? null },
    () => estimateChatTokensFallback(body),
  );
}

function checkRateLimitWindowFallback(state, limits, estimatedTokens, now) {
  const rpmLimit = limits?.rpm ?? RATE_LIMIT_DEFAULTS.rpm;
  const tpmLimit = limits?.tpm ?? RATE_LIMIT_DEFAULTS.tpm;
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  const rpm = (state.rpm || []).filter((t) => t > windowStart);
  let tpm = { windowStart: state.tpmWindowStart || 0, used: state.tpmUsed || 0 };
  if (tpm.windowStart <= windowStart) {
    tpm = { windowStart: now, used: 0 };
  }
  const stateOut = () => ({ rpm, tpmWindowStart: tpm.windowStart, tpmUsed: tpm.used });
  if (rpm.length >= rpmLimit) {
    const retryAfterSec = Math.max(
      1, Math.ceil((rpm[0] + RATE_LIMIT_WINDOW_MS - now) / 1000),
    );
    return {
      allowed: false, kind: "rpm", limit: rpmLimit, retryAfterSec,
      rpmUsed: rpm.length, tpmUsed: tpm.used, state: stateOut(),
    };
  }
  const est = Math.max(0, Math.floor(estimatedTokens || 0));
  if (est > 0 && tpm.used + est > tpmLimit) {
    const retryAfterSec = Math.max(
      1, Math.ceil((tpm.windowStart + RATE_LIMIT_WINDOW_MS - now) / 1000),
    );
    return {
      allowed: false, kind: "tpm", limit: tpmLimit, retryAfterSec,
      rpmUsed: rpm.length, tpmUsed: tpm.used, state: stateOut(),
    };
  }
  rpm.push(now);
  tpm.used += est;
  return { allowed: true, rpmUsed: rpm.length, tpmUsed: tpm.used, state: stateOut() };
}

/**
 * checkRateLimit murni: state {rpm:[],tpmWindowStart,tpmUsed}
 * masuk, hasil + state baru keluar.
 */
export function checkRateLimitWindow(state, limits, estimatedTokens, now) {
  return callNative(
    "checkRateLimitWindow",
    { state, limits: limits ?? null, estimatedTokens, nowMs: now },
    () => checkRateLimitWindowFallback(state, limits, estimatedTokens, now),
  );
}

export function rateLimitMessage(kind, limit, retryAfterSec) {
  return callNative(
    "rateLimitMessage",
    { kind, limit, retryAfterSec },
    () => (kind === "tpm"
      ? `Rate limit terlampaui (token/menit, batas ${limit} token estimasi). Coba lagi setelah ${retryAfterSec} detik.`
      : `Rate limit terlampaui (request/menit, batas ${limit}). Coba lagi setelah ${retryAfterSec} detik.`),
  );
}

// ═══════════════════════════════════════════════════════════════════
// Key rules sisa (keyRules.js getEffectiveKeyRules)
// ═══════════════════════════════════════════════════════════════════

function intersectListsFallback(a, b) {
  if (!a) return b ? [...b] : undefined;
  if (!b) return [...a];
  const setB = new Set(b.map((e) => String(e).toLowerCase()));
  return a.filter((e) => setB.has(String(e).toLowerCase()));
}

function mergeKeyRulesJsonFallback(templateRules, keyRules) {
  const t = templateRules || null;
  const k = keyRules || null;
  if (!t && !k) return null;
  const out = {};
  const combos = intersectListsFallback(t?.allowCombos, k?.allowCombos);
  if (combos) out.allowCombos = combos;
  const models = intersectListsFallback(t?.allowModels, k?.allowModels);
  if (models) out.allowModels = models;
  const tiers = intersectListsFallback(t?.allowTiers, k?.allowTiers);
  if (tiers) out.allowTiers = tiers;
  const powers = [t?.maxPower, k?.maxPower].filter((p) => typeof p === "number");
  if (powers.length) out.maxPower = Math.min(...powers);
  out.defaultTier = k?.defaultTier ?? t?.defaultTier ?? undefined;
  if (out.defaultTier === undefined) delete out.defaultTier;
  out.contextCompression = k?.contextCompression ?? t?.contextCompression ?? undefined;
  if (out.contextCompression === undefined) delete out.contextCompression;
  out.chaosMode = k?.chaosMode ?? t?.chaosMode ?? undefined;
  if (out.chaosMode === undefined) delete out.chaosMode;
  return Object.keys(out).length ? out : null;
}

export function mergeKeyRulesJson(templateRules, keyRules) {
  return callNative(
    "mergeKeyRulesJson",
    { templateRules: templateRules ?? null, keyRules: keyRules ?? null },
    () => mergeKeyRulesJsonFallback(templateRules, keyRules),
  );
}

function effectiveKeyRulesCoreFallback(input) {
  const includeNewRules = input.includeNewRules !== false;
  let templateName = input.templateName || null;
  let templateRules = null;
  if (includeNewRules && templateName) {
    templateRules = input.templateRules || null;
    if (!input.templateFound) templateName = null;
  }
  const keyRules = includeNewRules ? (input.keyRules || null) : null;
  let rules = mergeKeyRulesJsonFallback(templateRules, keyRules);
  let source = templateRules && keyRules
    ? "template+key"
    : templateRules ? "template" : keyRules ? "key" : "none";
  if (input.hasKey) {
    const legacyMax = input.legacyMaxPower ?? null;
    const legacyTier = input.legacyDefaultTier ?? null;
    if (legacyMax !== null || legacyTier !== null) {
      rules = { ...(rules || {}) };
      if (rules.maxPower === undefined && legacyMax !== null) rules.maxPower = legacyMax;
      if (rules.defaultTier === undefined && legacyTier !== null) {
        rules.defaultTier = legacyTier;
      }
      if (source === "none") source = "legacy";
    }
  }
  const hasTargetRestriction = Boolean(
    rules?.allowCombos?.length || rules?.allowModels?.length,
  );
  return { rules, source, templateName, hasTargetRestriction };
}

/**
 * Inti getEffectiveKeyRules. Input {templateRules, keyRules,
 * templateName, templateFound, includeNewRules, legacyMaxPower,
 * legacyDefaultTier, hasKey}.
 */
export function effectiveKeyRulesCore(input) {
  return callNative(
    "effectiveKeyRulesCore",
    input,
    () => effectiveKeyRulesCoreFallback(input),
  );
}
