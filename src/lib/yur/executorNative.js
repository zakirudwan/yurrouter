// YurRouter — perencanaan request executor: addon Rust bila opt-in,
// fallback JS hidup bila tidak (batch executor #1, 18 Des 2026).
//
// Port Rust-nya `executor_plan` di rust/yur-executor (DefaultExecutor
// format OpenAI/Claude/Gemini + AntigravityExecutor: buildUrl ->
// transformRequest -> buildHeaders, urutan BaseExecutor.execute),
// diekspos napi sebagai envelope JSON-string {"result"|"error"}.
// Golden differential lawan JS hidup: rust/yur-executor/fixtures
// (224 kasus, tests/golden.rs).
//
// Opt-in: DEFAULT fallback JS; native hanya bila
// YUR_NATIVE_EXECUTOR=1 persis (dibaca per panggilan, pola
// translatorNative). Belum di-wire ke BaseExecutor.execute —
// switch hot path batch tersendiri (retry/refresh/proxyFetch/
// mutasi body/_lastSessionId). Pemanggil wajib memakai nilai
// kembalian {url, headers, body}: jalur native tidak memutasi
// body/kredensial, jalur fallback memutasi seperti JS asli.
//
// Fallback (bukan tebakan) bila: flag mati, addon/fungsi hilang,
// provider executor spesialis selain antigravity/agy (cursor/kiro/
// codex/… belum ter-port), bentuk input di luar kontrak plan
// (provider/model bukan string, stream bukan boolean, urlIndex
// bukan integer >= 0, body/kredensial bukan objek polos, nilai
// tidak aman-JSON), Antigravity dengan functionCall tanpa
// thoughtSignature (cache signature JS bisa mengisi, Rust tidak
// membaca store itu), addon melempar/envelope rusak, atau Rust
// menjawab sinyal `yur-fallback:`/`nondeterministic` (mis. sesi
// Antigravity tanpa sumber deterministik — JS yang mengacak dan
// menjaga kontinuitas per koneksi). Error lain dari Rust adalah
// throw JS yang dicerminkan persis (mis. accountId hilang) dan
// diteruskan sebagai throw, bukan ditelan fallback.

import { createRequire } from "module";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { getExecutor, hasSpecializedExecutor } from "open-sse/executors/index.js";
import { PROVIDERS } from "open-sse/config/providers.js";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import pkg from "../../../package.json" with { type: "json" };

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

function nativeEnabled() {
  return process.env.YUR_NATIVE_EXECUTOR === "1";
}

/** true bila opt-in aktif, addon termuat, dan membawa executorPlan. */
export function isExecutorNative() {
  return nativeEnabled() && typeof addon?.executorPlan === "function";
}

/** Alasan native tidak dipakai (null bila native aktif). */
export function executorNativeLoadError() {
  if (!nativeEnabled()) {
    return "native opt-in mati (default fallback); set YUR_NATIVE_EXECUTOR=1 untuk native";
  }
  if (typeof addon?.executorPlan !== "function") {
    return loadError || "addon termuat tanpa executorPlan (binary lama)";
  }
  return null;
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Nilai yang selamat melewati JSON tanpa berubah makna. */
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
    if (!isPlainObject(value)) return false;
    return Object.values(value).every((item) => jsonSafe(item, seen, depth + 1));
  } finally {
    seen.delete(value);
  }
}

function fallbackPlan({ provider, model, stream, urlIndex, credentials, body }) {
  const executor = getExecutor(provider);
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
 * Rencanakan request upstream {url, headers, body} tanpa I/O.
 * Lihat header file untuk kontrak flag/fallback/error.
 */
export function planExecutorRequest({
  provider,
  model,
  stream,
  urlIndex = 0,
  credentials,
  body,
} = {}) {
  const args = { provider, model, stream, urlIndex, credentials, body };
  const specialized =
    typeof provider === "string" &&
    hasSpecializedExecutor(provider) &&
    provider !== "antigravity" &&
    provider !== "agy";
  if (
    !isExecutorNative() ||
    specialized ||
    typeof provider !== "string" ||
    typeof model !== "string" ||
    typeof stream !== "boolean" ||
    !Number.isInteger(urlIndex) ||
    urlIndex < 0 ||
    !isPlainObject(credentials) ||
    !isPlainObject(body) ||
    !jsonSafe(credentials) ||
    !jsonSafe(body) ||
    hasUnsignedFunctionCall(body)
  ) {
    return fallbackPlan(args);
  }

  const executor = getExecutor(provider);
  const config = extractConfig(provider, executor);
  if (!jsonSafe(config)) return fallbackPlan(args);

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
    credentials,
    body,
    capabilities: capabilities(provider, model),
    bodyModelCapabilities: capabilities(provider, body.model || model),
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
      // menjawab nondeterministic dan wrapper jatuh ke JS.
    },
  };

  let envelope;
  try {
    const out = addon.executorPlan(JSON.stringify(input));
    if (out == null) return fallbackPlan(args);
    envelope = JSON.parse(out);
  } catch {
    return fallbackPlan(args);
  }
  if (!envelope || typeof envelope !== "object") return fallbackPlan(args);
  if (typeof envelope.error === "string") {
    if (
      envelope.error.startsWith("yur-fallback:") ||
      envelope.error.startsWith("nondeterministic")
    ) {
      return fallbackPlan(args);
    }
    throw new Error(envelope.error);
  }
  const result = envelope.result;
  if (
    !result ||
    typeof result !== "object" ||
    typeof result.url !== "string" ||
    !result.headers ||
    typeof result.headers !== "object" ||
    !("body" in result)
  ) {
    return fallbackPlan(args);
  }
  return result;
}
