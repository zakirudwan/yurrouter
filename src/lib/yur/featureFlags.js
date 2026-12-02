// YurRouter — feature flag fitur besar fase berikutnya (Fase 0, 2 Des 2026).
//
// Semua flag DEFAULT OFF. Fitur yang belum dibangun / belum diuji tidak
// boleh menyala hanya karena kodenya sudah mendarat; fase yang membangun
// fiturnya yang memutuskan kapan default-nya berubah.
//
// Urutan override (yang pertama ketemu menang):
//   1. localStorage client  — kunci "yurrouter.featureFlags" (JSON object
//      { "<namaFlag>": true|false }). HANYA berpengaruh di browser:
//      override lokal tidak bisa menyalakan perilaku server (MITM, TLS
//      stealth, Persona, dst. tetap digerbang env server). Ini disengaja
//      — flag sensitif tidak boleh bisa dihidupkan dari sisi client saja.
//   2. Env NEXT_PUBLIC_YUR_FEATURE_<NAMA> (terbaca client + server) atau
//      YUR_FEATURE_<NAMA> (server saja). Nilai: 1/true/on/yes = nyala,
//      0/false/off/no = mati; nilai lain diabaikan (jatuh ke default).
//   3. Default OFF.
//
// Contoh: YUR_FEATURE_CIRCUIT_BREAKER=1, NEXT_PUBLIC_YUR_FEATURE_TRAY=true
//
// Catatan Next.js: NEXT_PUBLIC_* hanya di-inline ke bundle client bila
// diakses sebagai literal process.env.NEXT_PUBLIC_... — karena itu peta
// env di bawah ditulis eksplisit per flag, bukan lookup dinamis.

export const FEATURE_FLAGS = Object.freeze([
  "telegramAlerts", // alert Telegram + webhook multi-target
  "responseCache", // response cache exact-match
  "circuitBreaker", // circuit breaker 4-state + autoprune + burn-in
  "prometheus", // metrik Prometheus + persentil latensi + uptime
  "mcp14", // MCP server 14 tools
  "a2a", // A2A read-only
  "mitm", // MITM handler Codex/Copilot/Cursor/Kiro
  "tlsStealth", // TLS stealth JA3/JA4
  "webCookie", // provider web-cookie
  "persona", // Persona/Jailbreak (off-by-default, ToS-adjacent)
  "webExecutors", // Web Executors (ToS-adjacent)
  "gcf", // kompresi GCF + headroom
  "tray", // tray app desktop
  "promptCache", // prompt-cache passthrough + cache-optimized routing
  "fairshare", // fairshare per client-key
  "guardrails", // JSON-schema guardrails
  "rtk", // RTK token-saver per-tool + style directives
  "securityLog", // halaman Security Log + Audit Log
  "sidebarPresets", // preset visibilitas sidebar + onboarding wizard
  "rustSidecar", // Rust sidecar (jalur proxy/cache/tokenizer)
  "svelteDashboard", // dashboard Svelte
]);

const FLAG_SET = new Set(FEATURE_FLAGS);

export const FEATURE_FLAGS_STORAGE_KEY = "yurrouter.featureFlags";

// Literal per flag supaya Next.js meng-inline NEXT_PUBLIC_* ke client.
// Di server, process.env dibaca apa adanya saat runtime.
function publicEnvValue(name) {
  switch (name) {
    case "telegramAlerts": return process.env.NEXT_PUBLIC_YUR_FEATURE_TELEGRAM_ALERTS;
    case "responseCache": return process.env.NEXT_PUBLIC_YUR_FEATURE_RESPONSE_CACHE;
    case "circuitBreaker": return process.env.NEXT_PUBLIC_YUR_FEATURE_CIRCUIT_BREAKER;
    case "prometheus": return process.env.NEXT_PUBLIC_YUR_FEATURE_PROMETHEUS;
    case "mcp14": return process.env.NEXT_PUBLIC_YUR_FEATURE_MCP14;
    case "a2a": return process.env.NEXT_PUBLIC_YUR_FEATURE_A2A;
    case "mitm": return process.env.NEXT_PUBLIC_YUR_FEATURE_MITM;
    case "tlsStealth": return process.env.NEXT_PUBLIC_YUR_FEATURE_TLS_STEALTH;
    case "webCookie": return process.env.NEXT_PUBLIC_YUR_FEATURE_WEB_COOKIE;
    case "persona": return process.env.NEXT_PUBLIC_YUR_FEATURE_PERSONA;
    case "webExecutors": return process.env.NEXT_PUBLIC_YUR_FEATURE_WEB_EXECUTORS;
    case "gcf": return process.env.NEXT_PUBLIC_YUR_FEATURE_GCF;
    case "tray": return process.env.NEXT_PUBLIC_YUR_FEATURE_TRAY;
    case "promptCache": return process.env.NEXT_PUBLIC_YUR_FEATURE_PROMPT_CACHE;
    case "fairshare": return process.env.NEXT_PUBLIC_YUR_FEATURE_FAIRSHARE;
    case "guardrails": return process.env.NEXT_PUBLIC_YUR_FEATURE_GUARDRAILS;
    case "rtk": return process.env.NEXT_PUBLIC_YUR_FEATURE_RTK;
    case "securityLog": return process.env.NEXT_PUBLIC_YUR_FEATURE_SECURITY_LOG;
    case "sidebarPresets": return process.env.NEXT_PUBLIC_YUR_FEATURE_SIDEBAR_PRESETS;
    case "rustSidecar": return process.env.NEXT_PUBLIC_YUR_FEATURE_RUST_SIDECAR;
    case "svelteDashboard": return process.env.NEXT_PUBLIC_YUR_FEATURE_SVELTE_DASHBOARD;
    default: return undefined;
  }
}

/** "telegramAlerts" -> "TELEGRAM_ALERTS", "mcp14" -> "MCP14". */
export function flagEnvSuffix(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toUpperCase();
}

/** Nilai env mentah -> boolean, atau undefined bila tidak dikenal/kosong. */
export function parseFlagValue(raw) {
  if (typeof raw === "boolean") return raw;
  if (raw == null) return undefined;
  const v = String(raw).trim().toLowerCase();
  if (["1", "true", "on", "yes"].includes(v)) return true;
  if (["0", "false", "off", "no"].includes(v)) return false;
  return undefined;
}

function defaultStorage() {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch {
    // localStorage bisa melempar (mode privat / diblokir) — abaikan.
  }
  return null;
}

function localOverride(name, storage) {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return undefined;
  try {
    const raw = store.getItem(FEATURE_FLAGS_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return undefined;
    return parseFlagValue(parsed[name]);
  } catch {
    return undefined;
  }
}

/**
 * Apakah flag menyala? Flag tak dikenal selalu false.
 * opts.env / opts.storage hanya untuk test (inject pengganti
 * process.env / localStorage); pemanggil biasa cukup isEnabled("mitm").
 */
export function isEnabled(name, opts = {}) {
  if (!FLAG_SET.has(name)) return false;

  const local = localOverride(name, opts.storage);
  if (local !== undefined) return local;

  if (opts.env) {
    const suffix = flagEnvSuffix(name);
    const fromEnv =
      parseFlagValue(opts.env[`NEXT_PUBLIC_YUR_FEATURE_${suffix}`]) ??
      parseFlagValue(opts.env[`YUR_FEATURE_${suffix}`]);
    if (fromEnv !== undefined) return fromEnv;
    return false;
  }

  const fromPublic = parseFlagValue(publicEnvValue(name));
  if (fromPublic !== undefined) return fromPublic;
  // Env server saja; di client process.env tidak memuatnya -> undefined.
  const fromServer = parseFlagValue(process.env[`YUR_FEATURE_${flagEnvSuffix(name)}`]);
  if (fromServer !== undefined) return fromServer;

  return false;
}

/** Snapshot semua flag: { telegramAlerts: false, ... }. */
export function allFlags(opts = {}) {
  const out = {};
  for (const name of FEATURE_FLAGS) out[name] = isEnabled(name, opts);
  return out;
}

/**
 * Set/hapus override localStorage client. value null = hapus override
 * (kembali ke env/default). Mengembalikan true bila tersimpan.
 * Hanya UI client yang terpengaruh — lihat catatan keamanan di atas.
 */
export function setLocalOverride(name, value, storage) {
  if (!FLAG_SET.has(name)) return false;
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return false;
  try {
    const raw = store.getItem(FEATURE_FLAGS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const obj = parsed && typeof parsed === "object" ? parsed : {};
    if (value == null) delete obj[name];
    else obj[name] = Boolean(value);
    store.setItem(FEATURE_FLAGS_STORAGE_KEY, JSON.stringify(obj));
    return true;
  } catch {
    return false;
  }
}
