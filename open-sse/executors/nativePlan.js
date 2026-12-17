// YurRouter — perencanaan request executor: addon Rust bila opt-in,
// fallback JS hidup bila tidak (batch executor #1 plan, #2 switch
// hot path BaseExecutor.execute; spec docs/rust-executor-batch2-spec.md).
//
// Port Rust-nya `executor_plan` di rust/yur-executor (DefaultExecutor
// format OpenAI/Claude/Gemini + AntigravityExecutor: buildUrl ->
// transformRequest -> buildHeaders, urutan BaseExecutor.execute),
// diekspos napi sebagai envelope JSON-string {"result"|"error"}.
// Golden differential lawan JS hidup: rust/yur-executor/fixtures
// (224 kasus, tests/golden.rs).
//
// Modul ini sengaja TIDAK mengimpor executors/index.js: base.js
// mengimpor planner ini, dan index mengimpor semua executor yang
// mewarisi base — planner yang mengimpor index akan jadi sirkular
// TDZ. Adapter src/lib/yur/executorNative.js yang menyelesaikan
// provider -> executor untuk pemanggil di luar open-sse.
//
// Opt-in: DEFAULT fallback JS; native hanya bila
// YUR_NATIVE_EXECUTOR=1 persis (dibaca per panggilan, pola
// translatorNative) DAN instance executor kelas persis
// DefaultExecutor/AntigravityExecutor (penanda yurNativePlanKind
// yang hanya dipasang constructor kelas itu sendiri via new.target;
// subkelas spesialis selalu fallback ke metode JS mereka sendiri).
// Addon dimuat malas hanya saat flag nyala. Pemanggil wajib memakai
// nilai kembalian {url, headers, body}: jalur native tidak memutasi
// body/kredensial, jalur fallback memutasi seperti JS asli.
//
// Fallback (fail-open total, bukan tebakan) bila: flag mati,
// addon/fungsi hilang, kelas tidak layak, bentuk input di luar
// kontrak plan (provider/model bukan string, stream bukan boolean,
// urlIndex bukan integer >= 0, body/kredensial bukan objek polos,
// nilai tidak aman-JSON ketat: undefined/fungsi/BigInt/sirkular/
// NaN/Infinity/-0/lone-surrogate/getter/non-enumerable/symbol/
// frozen/array sparse-atau-berproperti-ekstra/referensi berulang),
// Antigravity dengan functionCall tanpa thoughtSignature (cache
// signature JS bisa mengisi, Rust tidak membaca store itu), addon
// melempar/envelope rusak, atau envelope error apa pun (termasuk
// error cerminan JS seperti accountId hilang dan sinyal
// yur-fallback:/nondeterministic). Plan JS hidup lalu dijalankan
// sekali dengan urutan yang sama dan error JS-nya yang diteruskan,
// jadi kegagalan Rust tidak pernah menggagalkan request yang JS
// bisa layani. Kredensial diproyeksikan dulu ke field yang dibaca
// plan (lihat projectCredentials): bentuk produksi
// getProviderCredentials membawa field undefined + _connection
// yang tidak boleh menggagalkan jalur native.

import { createRequire } from "module";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { PROVIDERS } from "../config/providers.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import pkg from "../../package.json" with { type: "json" };

const HELLO = "hello from yur-native";
const CONFIG_KEYS = [
  "format",
  "baseUrl",
  "baseUrls",
  "urlSuffix",
  "headers",
  "auth",
  "quirks",
  "reasoningInject",
];

function platformTriple() {
  const { platform, arch } = process;
  if (platform === "linux") {
    let libc = "gnu";
    try {
      const header = process.report?.getReport?.()?.header;
      if (header && !header.glibcVersionRuntime) libc = "musl";
    } catch {
      // Kandidat yang salah hanya gagal muat → fallback.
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
    `../../rust/yur-native/yur-native.${triple}.node`,
    "../../rust/yur-native/yur-native.node",
  ];
}

let addon = null;
let loadError = null;
let loadAttempted = false;

// Muat malas: import executor tidak boleh memuat binary native
// selama opt-in mati. Hasil muat (sukses/gagal) di-cache per proses;
// ganti YUR_NATIVE_PATH sesudah percobaan pertama butuh restart
// (atau reset modul di tes).
function ensureAddon() {
  if (loadAttempted) return addon;
  loadAttempted = true;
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
  return addon;
}

function nativeEnabled() {
  return process.env.YUR_NATIVE_EXECUTOR === "1";
}

/** true bila opt-in aktif, addon termuat, dan membawa executorPlan. */
export function isExecutorNative() {
  return nativeEnabled() && typeof ensureAddon()?.executorPlan === "function";
}

/** Alasan native tidak dipakai (null bila native aktif). */
export function executorNativeLoadError() {
  if (!nativeEnabled()) {
    return "native opt-in mati (default fallback); set YUR_NATIVE_EXECUTOR=1 untuk native";
  }
  if (typeof ensureAddon()?.executorPlan !== "function") {
    return loadError || "addon termuat tanpa executorPlan (binary lama)";
  }
  return null;
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** String yang selamat melewati JSON ke parser Rust (tanpa lone surrogate). */
function stringSafe(value) {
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

/**
 * Nilai yang selamat melewati JSON tanpa berubah makna, mutasi, atau
 * identitas: hanya null/boolean/string aman/angka finite bukan -0,
 * array rapat tanpa properti ekstra, dan objek polos extensible
 * dengan properti data enumerable saja. `seen` dibagi ke seluruh
 * input plan: referensi objek berulang (aliasing antar body/
 * kredensial/config) ditolak karena mutasi JS lewat satu alias
 * terlihat di alias lain, sedangkan salinan JSON tidak.
 */
function jsonSafe(value, seen, depth = 0) {
  if (value === null) return true;
  const type = typeof value;
  if (type === "boolean") return true;
  if (type === "string") return stringSafe(value);
  if (type === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (type !== "object" || depth > 512) return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (!Object.isExtensible(value)) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  const keys = Object.keys(value);
  if (Array.isArray(value)) {
    // Rapat + tanpa properti ekstra: kunci persis "0".."length-1".
    if (keys.length !== value.length) return false;
    for (let i = 0; i < value.length; i++) {
      const desc = Object.getOwnPropertyDescriptor(value, String(i));
      if (!desc || !("value" in desc) || !desc.enumerable) return false;
      if (!jsonSafe(desc.value, seen, depth + 1)) return false;
    }
    return true;
  }
  if (!isPlainObject(value)) return false;
  if (Object.getOwnPropertyNames(value).length !== keys.length) return false;
  for (const key of keys) {
    if (!stringSafe(key)) return false;
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !("value" in desc) || !desc.enumerable) return false;
    if (!jsonSafe(desc.value, seen, depth + 1)) return false;
  }
  return true;
}

// Field kredensial yang benar-benar dibaca plan JS/Rust
// (buildUrl/transformRequest/buildHeaders Default+Antigravity,
// sessionManager, hook kimi/cline/kilocode). Kredensial produksi
// dari getProviderCredentials selalu membawa field undefined
// (apiKey/accessToken/idToken/copilotToken/…) dan _connection utuh
// dengan referensi bersarang bersama — mengirimnya mentah ke
// jsonSafe membuat jalur native tidak pernah jalan di hot path
// sungguhan. Proyeksi ini membuang yang tidak dibaca plan dan
// field undefined (JSON.stringify pun membuangnya; akses JS
// membacanya sebagai tidak ada), tanpa mengubah nilai yang dibaca.
const CREDENTIAL_KEYS = [
  "apiKey",
  "accessToken",
  "projectId",
  "email",
  "connectionId",
  "_clientSessionId",
  "rawHeaders",
  "runtimeTransport",
  "providerSpecificData",
];
const PROVIDER_SPECIFIC_KEYS = ["baseUrl", "accountId", "apiType", "deviceId", "orgId"];
const RUNTIME_TRANSPORT_KEYS = ["baseUrl", "urlSuffix", "headers", "auth"];

// Salin field whitelist dari objek polos; null bila ada getter
// (efek samping bacaan tidak boleh berbeda dari JS) — pemanggil
// lalu fallback. Nilai non-objek diteruskan apa adanya supaya
// paritas tipe aneh golden tetap berlaku.
function projectFields(value, keys) {
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc) continue;
    if (!("value" in desc)) return null;
    if (desc.value !== undefined) out[key] = desc.value;
  }
  return out;
}

function projectCredentials(credentials) {
  const projected = projectFields(credentials, CREDENTIAL_KEYS);
  if (!projected) return null;
  if ("providerSpecificData" in projected) {
    const psd = projectFields(projected.providerSpecificData, PROVIDER_SPECIFIC_KEYS);
    if (psd === null) return null;
    projected.providerSpecificData = psd;
  }
  if ("runtimeTransport" in projected) {
    const rt = projectFields(projected.runtimeTransport, RUNTIME_TRANSPORT_KEYS);
    if (rt === null) return null;
    projected.runtimeTransport = rt;
  }
  if ("rawHeaders" in projected && isPlainObject(projected.rawHeaders)) {
    const raw = {};
    for (const key of Object.keys(projected.rawHeaders)) {
      const desc = Object.getOwnPropertyDescriptor(projected.rawHeaders, key);
      if (!desc || !("value" in desc)) return null;
      if (desc.value !== undefined) raw[key] = desc.value;
    }
    projected.rawHeaders = raw;
  }
  return projected;
}

function fallbackPlan(executor, { model, stream, urlIndex, credentials, body }) {
  const url = executor.buildUrl(model, stream, urlIndex, credentials);
  const transformedBody = executor.transformRequest(model, body, stream, credentials);
  const headers = executor.buildHeaders(credentials, stream, url, model, transformedBody);
  return { url, headers, body: transformedBody };
}

function extractConfig(provider, executor) {
  const config = {};
  for (const key of CONFIG_KEYS) {
    if (executor.config?.[key] !== undefined) config[key] = executor.config[key];
  }
  // AUTH_DESCRIPTORS + reasoningInject JS membaca registry provider,
  // bukan config executor (yang untuk provider tak dikenal jatuh ke
  // config openai): cerminkan sumbernya persis fixture golden.
  if (PROVIDERS[provider]?.auth) config.auth = PROVIDERS[provider].auth;
  else delete config.auth;
  if (PROVIDERS[provider]?.reasoningInject) {
    config.reasoningInject = PROVIDERS[provider].reasoningInject;
  } else {
    delete config.reasoningInject;
  }
  return config;
}

function capabilities(provider, model) {
  try {
    const caps = getCapabilitiesForModel(provider, model);
    return { maxOutput: caps?.maxOutput ?? null, longDecode: caps?.longDecode === true };
  } catch {
    return { maxOutput: null, longDecode: false };
  }
}

// getCapabilitiesForModel mahal (~0,4ms: scan katalog) dan plan
// Rust hanya membaca maxOutput untuk clamp volcengine-ark serta
// longDecode untuk cap output Antigravity (cerminan JS:
// stripUnsupportedParams hanya memanggilnya di rule clamp,
// supportsGeminiLongDecode hanya di jalur Antigravity). Di luar
// itu nilai kosong tidak mengubah output Rust.
const NO_CAPABILITIES = { maxOutput: null, longDecode: false };
function planCapabilities(provider, model, body, kind) {
  return {
    capabilities:
      provider === "volcengine-ark" ? capabilities(provider, model) : NO_CAPABILITIES,
    bodyModelCapabilities:
      kind === "antigravity" ? capabilities(provider, body.model || model) : NO_CAPABILITIES,
  };
}

function generateProjectId() {
  const adj = ["useful", "bright", "swift", "calm", "bold"][Math.floor(Math.random() * 5)];
  const noun = ["fuze", "wave", "spark", "flow", "core"][Math.floor(Math.random() * 5)];
  return `${adj}-${noun}-${randomUUID().slice(0, 5)}`;
}

/**
 * Antigravity: functionCall tanpa thoughtSignature bisa diisi cache
 * signature JS (thoughtSignatureStore) yang tidak dibaca Rust.
 */
function hasUnsignedFunctionCall(body) {
  const contents = body?.request?.contents;
  if (!Array.isArray(contents)) return false;
  return contents.some(
    (content) =>
      Array.isArray(content?.parts) &&
      content.parts.some((part) => part?.functionCall && !part?.thoughtSignature),
  );
}

/**
 * Rencanakan request upstream {url, headers, body} tanpa I/O untuk
 * satu attempt execute. Lihat header file untuk kontrak
 * flag/kelayakan/fallback/error. Selalu mengembalikan plan: jalur
 * native bila semua syarat terpenuhi, selain itu plan JS hidup
 * executor itu sendiri (yang boleh melempar error JS aslinya).
 */
export function planRequestForExecutor(executor, {
  model,
  stream,
  urlIndex = 0,
  credentials,
  body,
} = {}) {
  const args = { model, stream, urlIndex, credentials, body };
  const kind = executor?.yurNativePlanKind;
  const provider = executor?.provider;
  if (
    !isExecutorNative() ||
    (kind !== "default" && kind !== "antigravity") ||
    typeof provider !== "string" ||
    !stringSafe(provider) ||
    typeof model !== "string" ||
    !stringSafe(model) ||
    typeof stream !== "boolean" ||
    !Number.isInteger(urlIndex) ||
    urlIndex < 0 ||
    !isPlainObject(credentials) ||
    !isPlainObject(body) ||
    (kind === "antigravity" && hasUnsignedFunctionCall(body))
  ) {
    return fallbackPlan(executor, args);
  }

  const config = extractConfig(provider, executor);
  const projectedCredentials = projectCredentials(credentials);
  const seen = new Set();
  if (
    !projectedCredentials ||
    !jsonSafe(projectedCredentials, seen) ||
    !jsonSafe(body, seen) ||
    !jsonSafe(config, seen)
  ) {
    return fallbackPlan(executor, args);
  }

  let host = "unknown";
  try {
    host = hostname() || "unknown";
  } catch {
    host = "unknown";
  }
  const input = {
    provider,
    model,
    stream,
    urlIndex,
    config,
    credentials: projectedCredentials,
    body,
    ...planCapabilities(provider, model, body, kind),
    entropy: {
      uuids: [randomUUID(), randomUUID(), randomUUID(), randomUUID()],
      nowMs: Date.now(),
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
      host: {
        platform: process.platform,
        arch: process.arch,
        hostname: host,
        appVersion: pkg.version || "0.0.0",
        nodeVersion: process.version,
      },
      projectId: generateProjectId(),
      // fallbackSessionId sengaja tidak disuplai: sesi acak JS
      // stabil per koneksi (runtimeSessionStore), Rust tidak
      // meniru store itu — tanpa sumber deterministik Rust
      // menjawab nondeterministic dan planner jatuh ke JS.
    },
  };

  let envelope;
  try {
    const out = addon.executorPlan(JSON.stringify(input));
    if (out == null) return fallbackPlan(executor, args);
    envelope = JSON.parse(out);
  } catch {
    return fallbackPlan(executor, args);
  }
  if (!envelope || typeof envelope !== "object" || typeof envelope.error === "string") {
    return fallbackPlan(executor, args);
  }
  const result = envelope.result;
  if (
    !result ||
    typeof result !== "object" ||
    typeof result.url !== "string" ||
    !result.headers ||
    typeof result.headers !== "object" ||
    Array.isArray(result.headers) ||
    !("body" in result)
  ) {
    return fallbackPlan(executor, args);
  }
  if (kind === "antigravity") {
    // Cerminkan state instance transform JS (dibaca buildHeaders
    // versi lama; tidak ada pembaca produksi hari ini).
    executor._lastSessionId = result.body?.request?.sessionId;
  }
  return result;
}
