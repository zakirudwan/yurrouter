// All intercepted domains + URL patterns per tool

const fs = require("fs");

const IS_DEV = process.env.NODE_ENV === "development";

// Resolve lsof absolute path — packaged apps / sudo secure_path may strip /usr/sbin from PATH
const LSOF_BIN = (() => {
  if (process.platform === "win32") return null;
  for (const p of ["/usr/sbin/lsof", "/usr/bin/lsof", "/sbin/lsof"]) {
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* try next */ }
  }
  return "lsof"; // last-resort fallback (depends on PATH)
})();

const TARGET_HOSTS = [
  "daily-cloudcode-pa.googleapis.com",
  "cloudcode-pa.googleapis.com",
  "api.individual.githubcopilot.com",
  "q.us-east-1.amazonaws.com",
  "codewhisperer.us-east-1.amazonaws.com",
  "runtime.us-east-1.kiro.dev",
  "api2.cursor.sh",
];

// Fase 3 (kandidat 10): host ekstra ala 9RouterX internal/mitm — Codex +
// alias Copilot/Cursor. HANYA dirutekan bila flag `mitm` menyala lewat env
// server (YUR_FEATURE_MITM / NEXT_PUBLIC_YUR_FEATURE_MITM = 1/true/on/yes);
// default OFF = perilaku lama persis. Host ini sengaja tidak masuk
// TARGET_HOSTS/TOOL_HOSTS, jadi DNS/hosts-file tidak ikut berubah.
const EXTRA_TOOL_HOSTS = {
  codex: ["chatgpt.com", "api.chatgpt.com"],
  copilot: ["api.githubcopilot.com"],
  cursor: ["api.cursor.com", "api2.cursor.com"],
  kiro: [],
};

function mitmExtraEnabled(env = process.env) {
  const raw = env.NEXT_PUBLIC_YUR_FEATURE_MITM ?? env.YUR_FEATURE_MITM;
  return ["1", "true", "on", "yes"].includes(String(raw || "").trim().toLowerCase());
}

const URL_PATTERNS = {
  antigravity: [":generateContent", ":streamGenerateContent"],
  copilot: ["/chat/completions", "/v1/messages", "/responses"],
  codex: ["/responses", "/chat/completions"],
  // Legacy path form. Kiro IDE 1.0.228+ posts to `/` with x-amz-target instead —
  // see isChatRequest() for the header-based match.
  kiro: ["/generateAssistantResponse"],
  cursor: ["/BidiAppend", "/RunSSE", "/RunPoll", "/Run"],
};

/**
 * Whether this request is a chat turn we should intercept (vs passthrough).
 * Kiro Runtime moved GenerateAssistantResponse from path `/generateAssistantResponse`
 * to `POST /` + `x-amz-target: KiroRuntimeService.GenerateAssistantResponse`
 * (verified via live mitmproxy capture of Kiro IDE 1.0.228).
 */
function isChatRequest(tool, req) {
  const patterns = URL_PATTERNS[tool] || [];
  if (patterns.some((p) => (req.url || "").includes(p))) return true;
  if (tool === "kiro") {
    const target = String(req.headers?.["x-amz-target"] || "");
    return target.includes("GenerateAssistantResponse");
  }
  return false;
}

// Synonym map: rawModel from request → canonical alias key in mitmAlias DB
const MODEL_SYNONYMS = {
  antigravity: {
    "gemini-default": "gemini-3.8-flash-medium",
    // Hydrogen tiers keep their own slot; a bare id takes the model's default "high" tier.
    "gemini-4-hydrogen": "gemini-4-hydrogen-high",
    "gemini-3.5-flash-high": "gemini-3.8-flash-high",
    "gemini-3.5-flash-medium": "gemini-3.8-flash-medium",
    "gemini-3.5-flash-low": "gemini-3.8-flash-low",
    "gemini-3.5-flash-extra-low": "gemini-3.8-flash-low",
    "gemini-3.8-flash": "gemini-3.8-flash-medium",
    "gemini-3.8-flash-high": "gemini-3.8-flash-high",
    "gemini-3.8-flash-medium": "gemini-3.8-flash-medium",
    "gemini-3.8-flash-low": "gemini-3.8-flash-low",
    "gemini-3.7-flash-high": "gemini-3.7-flash-high",
    "gemini-3.7-flash-medium": "gemini-3.7-flash-medium",
    "gemini-3.7-flash-low": "gemini-3.7-flash-low",
    "gemini-3.6-flash-high": "gemini-3.6-flash-high",
    "gemini-3.6-flash-medium": "gemini-3.6-flash-medium",
    "gemini-3.6-flash-low": "gemini-3.6-flash-low",
    "gemini-3.1-pro-high": "gemini-pro-agent",
    "gemini-3-pro-high": "gemini-pro-agent",
    "gemini-3-pro-low": "gemini-3.1-pro-low",
    "claude-sonnet-5-5-max": "claude-sonnet-5-5-max",
    "claude-sonnet-5-5-high": "claude-sonnet-5-5-high",
    "claude-sonnet-5-5-medium": "claude-sonnet-5-5-medium",
    "claude-sonnet-5-5-low": "claude-sonnet-5-5-low",
    "claude-sonnet-5-5": "claude-sonnet-5-5",
    "claude-sonnet-5.5": "claude-sonnet-5-5",
    "claude-sonnet-5.5-max": "claude-sonnet-5-5-max",
    "claude-sonnet-5.5-high": "claude-sonnet-5-5-high",
    "claude-sonnet-5.5-medium": "claude-sonnet-5-5-medium",
    "claude-sonnet-5.5-low": "claude-sonnet-5-5-low",
    "claude-sonnet-5-5-thinking": "claude-sonnet-5-5",
    "claude-sonnet-5.5-thinking": "claude-sonnet-5-5",
    "claude-opus-5-5-max": "claude-opus-5-5-max",
    "claude-opus-5-5-high": "claude-opus-5-5-high",
    "claude-opus-5-5-medium": "claude-opus-5-5-medium",
    "claude-opus-5-5-low": "claude-opus-5-5-low",
    "claude-opus-5-5": "claude-opus-5-5",
    "claude-opus-5.5": "claude-opus-5-5",
    "claude-opus-5.5-max": "claude-opus-5-5-max",
    "claude-opus-5.5-high": "claude-opus-5-5-high",
    "claude-opus-5.5-medium": "claude-opus-5-5-medium",
    "claude-opus-5.5-low": "claude-opus-5-5-low",
    "claude-opus-5-5-thinking": "claude-opus-5-5",
    "claude-opus-5.5-thinking": "claude-opus-5-5",
    "claude-sonnet-4.6": "claude-sonnet-4-6",
    "claude-opus-4.6": "claude-opus-4-6-thinking",
    "claude-opus-4.6-thinking": "claude-opus-4-6-thinking",
  },
};

// Pattern fallback: rawModel regex → canonical alias key (when exact + prefix match fail)
// Order matters: more specific patterns first. Catches AG renamed variants (e.g. gemini-pro-agent)
const MODEL_PATTERNS = {
  antigravity: [
    { match: /flash.*extra.*low|extra.*low.*flash|flash.*low|low.*flash/i, alias: "gemini-3.8-flash-low" },
    { match: /flash.*medium|medium.*flash/i,                       alias: "gemini-3.8-flash-medium" },
    { match: /flash.*agent|agent.*flash|flash/i,                   alias: "gemini-3.8-flash-high" },
    { match: /pro.*low|low.*pro/i,                                 alias: "gemini-3.1-pro-low" },
    { match: /gemini.*pro|pro.*gemini/i,                           alias: "gemini-pro-agent" },
    { match: /opus.*5[.-]5.*max|5[.-]5.*opus.*max/i, alias: "claude-opus-5-5-max" },
    { match: /opus.*5[.-]5.*high|5[.-]5.*opus.*high/i,             alias: "claude-opus-5-5-high" },
    { match: /opus.*5[.-]5.*medium|5[.-]5.*opus.*medium/i,         alias: "claude-opus-5-5-medium" },
    { match: /opus.*5[.-]5.*low|5[.-]5.*opus.*low/i,               alias: "claude-opus-5-5-low" },
    { match: /sonnet.*5[.-]5.*max|5[.-]5.*sonnet.*max/i, alias: "claude-sonnet-5-5-max" },
    { match: /sonnet.*5[.-]5.*high|5[.-]5.*sonnet.*high/i,         alias: "claude-sonnet-5-5-high" },
    { match: /sonnet.*5[.-]5.*medium|5[.-]5.*sonnet.*medium/i,     alias: "claude-sonnet-5-5-medium" },
    { match: /sonnet.*5[.-]5.*low|5[.-]5.*sonnet.*low/i,           alias: "claude-sonnet-5-5-low" },
    { match: /opus.*5[.-]5|5[.-]5.*opus/i,                         alias: "claude-opus-5-5" },
    { match: /sonnet.*5[.-]5|5[.-]5.*sonnet/i,                     alias: "claude-sonnet-5-5" },
    { match: /opus/i,                                              alias: "claude-opus-4-6-thinking" },
    { match: /sonnet|claude/i,                                     alias: "claude-sonnet-4-6" },
    { match: /gpt.*oss|oss/i,                                      alias: "gpt-oss-120b-medium" },
  ],
};

// Models that must NEVER be re-routed — always passthrough to the real upstream, even when
// the tool's other models are mapped. Antigravity's tab-autocomplete (`tab_jump_flash_lite_preview`,
// `tab_flash_lite_preview`, requestType tab/tab_jump) is latency-critical inline completion; routing
// it through YurRouter to an external chat model makes typing laggy and burns provider quota per
// keystroke. Without this guard the broad `flash` pattern in MODEL_PATTERNS hijacks them onto the
// flash-agent slot. Verified via MITM dump capture of streamGenerateContent (see AI_JOURNAL).
const MODEL_NO_MAP = {
  antigravity: [/^tab[_-]/i],
};

// URL substrings whose request/response should NOT be dumped to file (telemetry, polling, empty)
const LOG_BLACKLIST_URL_PARTS = [
  "recordCodeAssistMetrics",
  "recordTrajectoryAnalytics",
  "fetchAdminControls",
  "listExperiments",
  "fetchUserInfo",
];

// P0 guard: allowlist persis 7 host asal + 5 host ekstra hanya bila flag
// mitm menyala. SNI dan Host wajib lolos ini sebelum cert dibuat / request
// diteruskan — host arbitrer tidak lagi passthrough ke upstream mana pun.
function normalizeMitmHost(host) {
  const raw = String(host || "").trim().toLowerCase();
  if (!raw) return "";
  const parts = raw.split(":");
  if (parts.length > 2) return "";
  if (parts.length === 2) {
    // Port Host wajib digit saja 1-65535; port ngawur = host tidak valid.
    if (!/^\d+$/.test(parts[1])) return "";
    const port = Number(parts[1]);
    if (port < 1 || port > 65535) return "";
  }
  // Trailing dot FQDN dibuang dari bagian hostname (host.:443 == host),
  // dot ganda tetap tidak cocok allowlist.
  return parts[0].replace(/\.$/, "");
}
// Binding SNI=Host: cert untuk satu host tidak boleh dipakai request host
// lain (walau sama-sama allowlist). SNI absen/berport = mismatch.
function sniMatchesHost(sni, host) {
  if (!sni || String(sni).includes(":")) return false;
  const a = normalizeMitmHost(sni);
  const b = normalizeMitmHost(host);
  return !!a && a === b;
}
// Tee response untuk inspeksi dibatasi tepat 8MB: chunk yang menyeberangi
// cap di-slice, bukan ditelan utuh sampai overshoot.
const MAX_TEE_BYTES = 8 * 1024 * 1024;
function sliceTeeChunk(chunk, teeBytes, cap = MAX_TEE_BYTES) {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || "");
  const remaining = cap - teeBytes;
  if (remaining <= 0) return buf.subarray(0, 0);
  return buf.length <= remaining ? buf : buf.subarray(0, remaining);
}
function isAllowedMitmHost(host, env = process.env) {
  const h = normalizeMitmHost(host);
  if (!h) return false;
  if (TARGET_HOSTS.includes(h)) return true;
  if (!mitmExtraEnabled(env)) return false;
  return Object.values(EXTRA_TOOL_HOSTS).some((hosts) => hosts.includes(h));
}
// Header internal anti-loop tidak boleh diteruskan ke upstream (spoofing).
function stripInternalHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === "x-request-source") continue;
    out[k] = v;
  }
  return out;
}
// Cache berbatas (cert/ALPN): evict tertua, refresh urutan saat ditulis ulang.
function boundedCacheSet(map, key, value, max = 32) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
  return map;
}
// Membunuh pemilik port 443 hanya opt-in eksplisit operator.
function shouldKillPort(env = process.env) {
  return ["1", "true", "on", "yes"].includes(String(env.YUR_MITM_KILL_PORT || "").trim().toLowerCase());
}

function getToolForHost(host, env = process.env) {
  const h = normalizeMitmHost(host);
  if (h === "api.individual.githubcopilot.com") return "copilot";
  if (h === "daily-cloudcode-pa.googleapis.com" || h === "cloudcode-pa.googleapis.com") return "antigravity";
  if (h === "q.us-east-1.amazonaws.com" || h === "codewhisperer.us-east-1.amazonaws.com" || h === "runtime.us-east-1.kiro.dev") return "kiro";
  if (h === "api2.cursor.sh") return "cursor";
  // Host ekstra Fase 3 — mati total kecuali flag mitm dinyalakan via env.
  if (mitmExtraEnabled(env)) {
    for (const [tool, hosts] of Object.entries(EXTRA_TOOL_HOSTS)) {
      if (hosts.includes(h)) return tool;
    }
  }
  return null;
}

function isBinaryData(buffer) {
  if (!buffer || buffer.length === 0) return false;
  const sample = buffer.slice(0, Math.min(100, buffer.length));
  let nonPrintable = 0;
  for (let i = 0; i < sample.length; i++) {
    const byte = sample[i];
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0A && byte !== 0x0D) {
      nonPrintable++;
    }
    if (byte > 0x7E) nonPrintable++;
  }
  return (nonPrintable / sample.length) > 0.3;
}

// Extract model from URL path (Gemini), body (OpenAI/Anthropic), or Kiro conversationState.
function extractModel(url, body) {
  const urlMatch = url.match(/\/models\/([^/:]+)/);
  const urlModel = urlMatch?.[1] || null;

  if (isBinaryData(body)) return urlModel;

  try {
    const parsed = JSON.parse(body.toString());
    if (parsed.conversationState) {
      return parsed.conversationState.currentMessage?.userInputMessage?.modelId || null;
    }
    const model = urlModel || parsed.model || null;
    const cleanModelName = String(model).replace(/^models\//, "");
    if (cleanModelName === "gemini-3.6-flash-tiered" || cleanModelName === "gemini-3.7-flash-tiered" || cleanModelName === "gemini-3.8-flash-tiered") {
      const ver = cleanModelName.includes("3.8") ? "3.8" : cleanModelName.includes("3.7") ? "3.7" : "3.6";
      const rawLevel = parsed.request?.generationConfig?.thinkingConfig?.thinkingLevel
        || parsed.generationConfig?.thinkingConfig?.thinkingLevel;
      const level = ["high", "medium", "low"].includes(String(rawLevel).toLowerCase())
        ? String(rawLevel).toLowerCase()
        : "medium";
      return `gemini-${ver}-flash-${level}`;
    }
    return model;
  } catch {
    return urlModel;
  }
}

module.exports = { IS_DEV, LSOF_BIN, TARGET_HOSTS, EXTRA_TOOL_HOSTS, mitmExtraEnabled, normalizeMitmHost, isAllowedMitmHost, sniMatchesHost, MAX_TEE_BYTES, sliceTeeChunk, stripInternalHeaders, boundedCacheSet, shouldKillPort, URL_PATTERNS, MODEL_SYNONYMS, MODEL_PATTERNS, MODEL_NO_MAP, LOG_BLACKLIST_URL_PARTS, getToolForHost, isChatRequest, extractModel };
