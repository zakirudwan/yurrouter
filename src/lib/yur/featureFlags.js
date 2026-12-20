// YurRouter — feature flag fitur besar fase berikutnya (Fase 0, 2 Des 2026).
//
// Semua flag DEFAULT OFF. Fitur yang belum dibangun / belum diuji tidak
// boleh menyala hanya karena kodenya sudah mendarat; fase yang membangun
// fiturnya yang memutuskan kapan default-nya berubah.
//
// Urutan override (yang pertama ketemu menang):
//   1. Env eksplisit (lihat lapis 2) — menang atas localStorage juga:
//      kill-switch operator tidak boleh dikalahkan override browser.
//      localStorage client  — kunci "yurrouter.featureFlags" (JSON object
//      { "<namaFlag>": true|false }). HANYA berpengaruh di browser:
//      override lokal tidak bisa menyalakan perilaku server (MITM, TLS
//      stealth, Persona, dst. tetap digerbang env server). Ini disengaja
//      — flag sensitif tidak boleh bisa dihidupkan dari sisi client saja.
//   2. Env NEXT_PUBLIC_YUR_FEATURE_<NAMA> (terbaca client + server) atau
//      YUR_FEATURE_<NAMA> (server saja). Nilai: 1/true/on/yes = nyala,
//      0/false/off/no = mati; nilai lain diabaikan (jatuh ke lapis bawah).
//      Env yang terpasang eksplisit MENANG atas settings (kill-switch
//      operator deployment; UI menampilkan flag itu terkunci env).
//   3. Settings dashboard — settings.featureFlags { "<namaFlag>": bool },
//      di-toggle operator terautentikasi di Settings (Profile) dan
//      disimpan lewat PATCH /api/settings. Server membaca lewat cache
//      modul ini (setSettingsFlags, disegarkan settingsRepo tiap
//      getSettings/updateSettings); client mengisinya dari respons
//      /api/settings. Ini jalur aktivasi normal Fase B — tanpa env.
//   4. Default OFF.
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
  "compressionShadow", // pengukuran bayangan kompresi U1 (catat saja)
]);

const FLAG_SET = new Set(FEATURE_FLAGS);

/** Label + deskripsi UI per flag (kartu aktivasi di Settings). */
export const FEATURE_FLAG_META = Object.freeze({
  telegramAlerts: { label: "Alert multi-target", desc: "Kirim alert ke Telegram/Discord/Slack/webhook + scanner latar (target diatur di kartu Alert di bawah)." },
  responseCache: { label: "Cache respons", desc: "Respons non-stream yang sama persis dilayani dari cache per API key. Butuh opt-in per combo di Routing." },
  circuitBreaker: { label: "Circuit breaker", desc: "Target yang berulang gagal 5xx/timeout dilewati sementara supaya combo lanjut ke anggota lain." },
  prometheus: { label: "Metrik Prometheus", desc: "Endpoint /api/metrics format Prometheus + persentil latensi." },
  mcp14: { label: "MCP server (14 tools)", desc: "Endpoint MCP untuk client eksternal membaca status router." },
  a2a: { label: "A2A read-only", desc: "Agent card + endpoint A2A baca-saja." },
  mitm: { label: "MITM handler", desc: "Handler MITM Codex/Copilot/Cursor/Kiro. Sensitif — hanya nyalakan bila paham risikonya." },
  tlsStealth: { label: "TLS stealth", desc: "Samarkan fingerprint TLS (JA3/JA4) request upstream." },
  webCookie: { label: "Provider web-cookie", desc: "Provider berbasis cookie sesi web. ToS-adjacent." },
  persona: { label: "Persona", desc: "Sisipkan prompt preset buatanmu per model, provider, atau combo (prioritas combo > provider > model). Preset + binding diatur di kartu Persona di bawah." },
  webExecutors: { label: "Web Executors", desc: "Pool sesi web per combo (slot konkurensi). ToS-adjacent. Butuh opt-in per combo di Routing." },
  gcf: { label: "Kompresi GCF", desc: "Padatkan tool-output JSON tabular per combo. Butuh opt-in per combo di Routing." },
  tray: { label: "Tray app desktop", desc: "Ikon tray untuk app desktop (tidak berpengaruh di server/Termux)." },
  promptCache: { label: "Prompt cache", desc: "Pertahankan penanda cache_control + afinitas urutan combo supaya prefix yang sama menempel ke model yang sama. Butuh opt-in per combo di Routing." },
  fairshare: { label: "Fairshare per API key", desc: "Batasi jatah token per API key per jendela (default shadow: catat saja)." },
  guardrails: { label: "Guardrails schema", desc: "Validasi JSON-schema request/respons per combo. Butuh opt-in + schema per combo di Routing." },
  rtk: { label: "RTK per combo", desc: "Kompres hasil tool panjang + directive gaya khusus combo tertentu. Butuh opt-in per combo di Routing. Saklar RTK global ada di Token Saver — flag ini bukan duplikatnya." },
  securityLog: { label: "Security Log", desc: "Halaman Security Log + Audit Log di dashboard." },
  sidebarPresets: { label: "Preset sidebar + onboarding", desc: "Preset visibilitas sidebar dan wizard onboarding." },
  rustSidecar: { label: "Rust sidecar", desc: "Jalur proxy/cache/tokenizer via sidecar Rust (bila binary-nya terpasang)." },
  svelteDashboard: { label: "Dashboard Svelte", desc: "Dashboard alternatif Svelte di /v2." },
  compressionShadow: { label: "Shadow kompresi (U1)", desc: "Catat estimasi per stage token-saver (RTK/headroom/injeksi/pxpipe) ke JSONL untuk gate join usage. Catat saja, tidak mengubah request." },
});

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
    case "compressionShadow": return process.env.NEXT_PUBLIC_YUR_FEATURE_COMPRESSION_SHADOW;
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
 * Whitelist settings.featureFlags: hanya flag dikenal, hanya boolean.
 * Nilai non-boolean dibuang (bukan ditebak) supaya PATCH asal-asalan
 * tidak menyalakan apa pun.
 */
export function normalizeFeatureFlags(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const name of FEATURE_FLAGS) {
    if (typeof raw[name] === "boolean") out[name] = raw[name];
  }
  return out;
}

// Cache lapis settings (lihat urutan override di atas). Di server
// disegarkan settingsRepo; di client diisi komponen UI dari
// /api/settings. Default kosong = semua OFF seperti sebelumnya.
let settingsFlagsCache = {};

export function setSettingsFlags(raw) {
  settingsFlagsCache = normalizeFeatureFlags(raw);
  return { ...settingsFlagsCache };
}

export function getSettingsFlags() {
  return { ...settingsFlagsCache };
}

/**
 * Nilai env eksplisit untuk flag ini: true/false, atau undefined bila
 * env tidak terpasang. UI memakai ini untuk menandai flag terkunci env
 * (toggle settings tidak berpengaruh selama env terpasang).
 */
export function flagEnvOverride(name, env) {
  if (!FLAG_SET.has(name)) return undefined;
  if (env) {
    const suffix = flagEnvSuffix(name);
    return parseFlagValue(env[`NEXT_PUBLIC_YUR_FEATURE_${suffix}`])
      ?? parseFlagValue(env[`YUR_FEATURE_${suffix}`]);
  }
  const fromPublic = parseFlagValue(publicEnvValue(name));
  if (fromPublic !== undefined) return fromPublic;
  // Env server saja; di client process.env tidak memuatnya -> undefined.
  return parseFlagValue(process.env[`YUR_FEATURE_${flagEnvSuffix(name)}`]);
}

/** Peta { namaFlag: bool } hanya untuk flag yang env-nya terpasang. */
export function flagEnvOverrides(env) {
  const out = {};
  for (const name of FEATURE_FLAGS) {
    const v = flagEnvOverride(name, env);
    if (v !== undefined) out[name] = v;
  }
  return out;
}

/**
 * Apakah flag menyala? Flag tak dikenal selalu false.
 * opts.env / opts.storage / opts.settingsFlags hanya untuk test
 * (inject pengganti process.env / localStorage / cache settings);
 * pemanggil biasa cukup isEnabled("mitm"). Bila opts.env diberikan,
 * lapis settings hanya dibaca dari opts.settingsFlags (test terisolasi
 * dari cache modul); tanpa opts.env, cache settings modul yang dipakai.
 */
export function isEnabled(name, opts = {}) {
  if (!FLAG_SET.has(name)) return false;

  const fromEnv = flagEnvOverride(name, opts.env);
  if (fromEnv !== undefined) return fromEnv;

  const local = localOverride(name, opts.storage);
  if (local !== undefined) return local;

  const settingsLayer = opts.settingsFlags !== undefined
    ? normalizeFeatureFlags(opts.settingsFlags)
    : (opts.env ? {} : settingsFlagsCache);
  if (typeof settingsLayer[name] === "boolean") return settingsLayer[name];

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
