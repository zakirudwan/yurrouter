// CLI Tools v2 — logika apply/reset per-tool, diport dari kartu legacy
// src/app/(dashboard)/dashboard/cli-tools/components/*ToolCard.js +
// BaseUrlSelect.js + ApiKeySelect.js + cliEndpointPresets.js +
// cliEndpointMatch.js + codexConfig.js (sistem sumber yang sama:
// endpoint /api/cli-tools/<tool>-settings, preset localStorage dengan
// kunci yang sama supaya preset dashboard lama terbaca di v2 dan
// sebaliknya). Atribusi: perilaku/payload mengikuti sumber legacy di
// atas; UI-nya ditulis ulang untuk Svelte.
//
// Catatan secret: nilai API key hanya hidup di state form (sama seperti
// legacy) dan tidak dirender sebagai teks — label pilihan key memakai
// nama/mask, input custom bertipe password. Satu pengecualian persis
// legacy: modal Konfigurasi Manual yang dibuka eksplisit oleh user
// menampilkan isi berkas config termasuk key terpilih, karena memang
// itu yang harus disalin user ke mesin lain.

import { buildPiModelEntry, readPiModels } from "../../../src/shared/utils/piModels.js";

// UPDATER_CONFIG.appPort (src/shared/constants/config.js).
export const APP_PORT = 20129;

export const GENERIC_TOOLS = ["pi", "omp", "crush", "forge", "smelt", "codewhale"];

export const TOOL_ENDPOINTS = {
  claude: "/api/cli-tools/claude-settings",
  openclaw: "/api/cli-tools/openclaw-settings",
  codex: "/api/cli-tools/codex-settings",
  opencode: "/api/cli-tools/opencode-settings",
  cowork: "/api/cli-tools/cowork-settings",
  hermes: "/api/cli-tools/hermes-settings",
  droid: "/api/cli-tools/droid-settings",
  cline: "/api/cli-tools/cline-settings",
  kilo: "/api/cli-tools/kilo-settings",
  "deepseek-tui": "/api/cli-tools/deepseek-tui-settings",
  jcode: "/api/cli-tools/jcode-settings",
  "grok-build": "/api/cli-tools/grok-build-settings",
  pi: "/api/cli-tools/pi-settings",
  omp: "/api/cli-tools/omp-settings",
  crush: "/api/cli-tools/crush-settings",
  forge: "/api/cli-tools/forge-settings",
  smelt: "/api/cli-tools/smelt-settings",
  codewhale: "/api/cli-tools/codewhale-settings",
};

export const isConfigurableTool = (toolId) => Object.hasOwn(TOOL_ENDPOINTS, toolId);

export const stripSlash = (url) => (url || "").replace(/\/+$/, "");
export const stripV1 = (url) => (url || "").replace(/\/v1\/?$/, "");
export const ensureV1 = (url) => {
  const trimmed = stripSlash(url || "");
  if (!trimmed) return "";
  return /\/v1$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
};
export const normalizeLocalhost = (url) => (url || "").replace("://localhost", "://127.0.0.1");

// ─── Preset endpoint/API key (port cliEndpointPresets.js) ─────────────
function createStore({ storageKey, changeEvent, itemField, normalize = (v) => v, defaultName = (v) => v }) {
  const read = () => {
    if (typeof window === "undefined") return [];
    try {
      const raw = JSON.parse(window.localStorage.getItem(storageKey) || "[]");
      if (!Array.isArray(raw)) return [];
      return raw.filter((p) => p?.name && p?.[itemField]);
    } catch {
      return [];
    }
  };
  const write = (items) => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(storageKey, JSON.stringify(items));
    window.dispatchEvent(new CustomEvent(changeEvent));
  };
  return {
    read,
    subscribe: (handler) => {
      if (typeof window === "undefined") return () => {};
      window.addEventListener(changeEvent, handler);
      return () => window.removeEventListener(changeEvent, handler);
    },
    upsert: (value, name) => {
      const v = normalize(value);
      if (!v) return null;
      const items = read();
      const existing = items.find((p) => normalize(p[itemField]) === v);
      if (existing && !name) return existing.name;
      const finalName = (name || defaultName(v)).trim();
      if (!finalName) return null;
      const next = [
        ...items.filter((p) => p.name !== finalName && normalize(p[itemField]) !== v),
        { name: finalName, [itemField]: v },
      ].sort((a, b) => a.name.localeCompare(b.name));
      write(next);
      return finalName;
    },
    remove: (name) => write(read().filter((p) => p.name !== name)),
  };
}

const endpointStore = createStore({
  storageKey: "yurrouter.cliToolEndpointPresets",
  changeEvent: "yurrouter:endpoint-presets-changed",
  itemField: "baseUrl",
  normalize: stripSlash,
  defaultName: (url) => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  },
});
const keyStore = createStore({
  storageKey: "yurrouter.cliToolApiKeyPresets",
  changeEvent: "yurrouter:api-key-presets-changed",
  itemField: "key",
});

export const readPresets = endpointStore.read;
export const subscribePresets = endpointStore.subscribe;
export const upsertPreset = endpointStore.upsert;
export const deletePreset = endpointStore.remove;
export const readKeyPresets = keyStore.read;
export const subscribeKeyPresets = keyStore.subscribe;
export const upsertKeyPreset = keyStore.upsert;
export const deleteKeyPreset = keyStore.remove;

// Simpan endpoint ter-apply kecuali cocok persis opsi bawaan dropdown.
export function rememberEndpoint(baseUrl, { tunnelPublicUrl, tailscaleUrl, cloudUrl } = {}) {
  const url = stripSlash(baseUrl);
  if (!url) return null;
  const builtIns = [`http://127.0.0.1:${APP_PORT}`, tunnelPublicUrl, tailscaleUrl, cloudUrl]
    .filter(Boolean)
    .flatMap((u) => [stripSlash(u), `${stripSlash(u)}/v1`]);
  if (builtIns.includes(url)) return null;
  return upsertPreset(url);
}

// ─── Match endpoint dikenal (port cliEndpointMatch.js) ────────────────
export function matchKnownEndpoint(currentUrl, opts = {}) {
  if (!currentUrl) return false;
  const url = stripSlash(currentUrl);
  const { tunnelPublicUrl, tailscaleUrl, cloudUrl } = opts;
  if (/localhost|127\.0\.0\.1|0\.0\.0\.0/.test(url)) return true;
  if (tunnelPublicUrl && url.startsWith(stripSlash(tunnelPublicUrl))) return true;
  if (tailscaleUrl && url.startsWith(stripSlash(tailscaleUrl))) return true;
  if (cloudUrl && url.startsWith(stripSlash(cloudUrl))) return true;
  return false;
}

// Opsi BaseUrlSelect legacy: lokal / tunnel / tailscale / cloud (hanya
// Cowork yang meneruskan cloud) / preset tersimpan / custom.
export function buildEndpointOptions({
  requiresExternalUrl = false,
  tunnelEnabled = false,
  tunnelPublicUrl = "",
  tailscaleEnabled = false,
  tailscaleUrl = "",
  cloudEnabled = false,
  cloudUrl = "",
  savedPresets = [],
} = {}) {
  const opts = [];
  if (!requiresExternalUrl) {
    const localUrl = ensureV1(`http://127.0.0.1:${APP_PORT}`);
    opts.push({ value: "local", label: localUrl, url: localUrl });
  }
  if (tunnelEnabled && tunnelPublicUrl) {
    const u = ensureV1(tunnelPublicUrl);
    opts.push({ value: "tunnel", label: u, url: u });
  }
  if (tailscaleEnabled && tailscaleUrl) {
    const u = ensureV1(tailscaleUrl);
    opts.push({ value: "tailscale", label: u, url: u });
  }
  if (cloudEnabled && cloudUrl) {
    const u = ensureV1(cloudUrl);
    opts.push({ value: "cloud", label: u, url: u });
  }
  savedPresets.forEach((p) => {
    opts.push({ value: `saved:${p.name}`, label: p.baseUrl, url: p.baseUrl, saved: true });
  });
  opts.push({ value: "__custom__", label: "URL kustom…", url: "" });
  return opts;
}

// ─── Codex config parse (port codexConfig.js, bagian yang dipakai UI) ─
const parseTomlString = (line, key) => {
  const match = line.match(new RegExp(`^\\s*${key}\\s*=\\s*(["'])([^\\n]*?)\\1\\s*(?:#.*)?$`));
  return match ? match[2] : "";
};

export function getCurrentCodexProviderSettings(config) {
  if (typeof config !== "string") return { baseUrl: "", apiKey: "" };
  const lines = config.split(/\r?\n/);
  let modelProvider = "";
  let inRootTable = true;
  for (const line of lines) {
    if (/^\s*\[/.test(line)) {
      inRootTable = false;
      continue;
    }
    if (inRootTable) modelProvider = parseTomlString(line, "model_provider") || modelProvider;
  }
  if (!modelProvider) return { baseUrl: "", apiKey: "" };
  const activeTable = `model_providers.${modelProvider}`;
  let inActiveProviderTable = false;
  let inActiveHeadersTable = false;
  let baseUrl = "";
  let apiKey = "";
  for (const line of lines) {
    const tableMatch = line.match(/^\s*\[\s*([^\]]+?)\s*\]\s*(?:#.*)?$/);
    if (tableMatch) {
      inActiveProviderTable = tableMatch[1] === activeTable;
      inActiveHeadersTable = tableMatch[1] === `${activeTable}.http_headers`;
      continue;
    }
    if (inActiveProviderTable) baseUrl = parseTomlString(line, "base_url") || baseUrl;
    if (inActiveHeadersTable) {
      const authorization = parseTomlString(line, "Authorization");
      const bearerMatch = authorization.match(/^Bearer\s+(.+)$/i);
      if (bearerMatch) apiKey = bearerMatch[1].trim();
    }
  }
  return { baseUrl, apiKey };
}

export function deriveProfileNameFromModel(modelId, existingNames = []) {
  if (!modelId || typeof modelId !== "string") return "model";
  const trimmed = modelId.trim();
  let base = (trimmed.includes("/") ? trimmed.split("/")[0] : trimmed)
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
  base = base.replace(/^[-_]+|[-_]+$/g, "") || "model";
  if (base === "config") base = "model-config";
  let candidate = base;
  let counter = 2;
  while (existingNames.includes(candidate)) {
    candidate = `${base}-${counter}`;
    counter++;
  }
  return candidate;
}

// Marker konteks Claude [1m] (open-sse/utils/modelMarkers.js).
export function withContextMarker(value, enabled) {
  const model = String(value || "").trim().replace(/\[1m\]$/i, "");
  return enabled ? `${model}[1m]` : model;
}

export const CLAUDE_CONTEXT_OPTIONS = [
  { label: "Default", value: "" },
  { label: "200K", value: "198000" },
  { label: "300K", value: "298000" },
  { label: "500K", value: "498000" },
  { label: "700K", value: "698000" },
];

export const GROK_SUBAGENT_TYPES = [
  { id: "general-purpose", label: "General-purpose", help: "Implementasi, pengujian, dan tugas delegasi berkemampuan penuh" },
  { id: "explore", label: "Explore", help: "Riset codebase read-only dan investigasi" },
  { id: "plan", label: "Paket", help: "Perencanaan arsitektur dan implementasi" },
];

// ─── URL saat ini per tool (dari payload status legacy) ───────────────
export function currentBaseUrlOf(toolId, status) {
  if (!status) return "";
  switch (toolId) {
    case "claude":
      return status.settings?.env?.ANTHROPIC_BASE_URL || "";
    case "codex":
      return getCurrentCodexProviderSettings(status.config).baseUrl;
    case "opencode":
      return status.config?.provider?.["yurrouter"]?.options?.baseURL || "";
    case "cowork":
      return status.cowork?.baseUrl || "";
    case "hermes":
      return status.settings?.model?.base_url || "";
    case "droid":
      return status.settings?.customModels?.find((m) => m.id?.startsWith("custom:YurRouter"))?.baseUrl || "";
    case "openclaw":
      return status.settings?.models?.providers?.["yurrouter"]?.baseUrl || "";
    case "cline":
      return status.settings?.openAiBaseUrl || "";
    case "kilo":
      return status.settings?.baseUrl || status.settings?.openAiBaseUrl || "";
    case "deepseek-tui":
      return status.settings?.["providers.openai"]?.base_url || "";
    case "jcode":
      return status.config?.providers?.["yurrouter"]?.base_url || "";
    case "grok-build":
      return status.settings?.model?.base_url || "";
    default: {
      const cfg = status.config;
      if (!cfg) return "";
      if (typeof cfg.baseUrl === "string") return cfg.baseUrl;
      if (typeof cfg.openai?.base_url === "string") return cfg.openai.base_url;
      if (typeof cfg.providers?.["yurrouter"]?.base_url === "string") return cfg.providers["yurrouter"].base_url;
      if (typeof cfg.providers?.["yurrouter"]?.baseUrl === "string") return cfg.providers["yurrouter"].baseUrl;
      return "";
    }
  }
}

export function emptyCliForm() {
  return {
    apiKey: "",
    model: "",
    subagentModel: "",
    models: [],
    activeModel: "",
    claudeMappings: {},
    ccFilterNaming: false,
    exaMcpEnabled: false,
    autoCompactWindow: "",
    oneMContext: false,
    roleModels: {},
    agentModels: {},
    grokSubagents: {},
    audioEnabled: false,
    sttModel: "",
    plugins: [],
    localPlugins: [],
    customPlugins: [],
    modelCaps: {},
  };
}

// Hidrasi form dari status — mengikuti useEffect inisialisasi tiap kartu
// legacy (nilai config yang ada menang; API key dari config hanya
// dipakai bila cocok dengan key tersimpan untuk jcode/openclaw, persis
// legacy; claude/codex memakai token dari file apa adanya).
export function hydrateCliForm(toolId, tool, status, apiKeys = []) {
  const form = emptyCliForm();
  if (!status) return form;
  const firstKey = apiKeys[0]?.key || "";
  form.apiKey = firstKey;
  switch (toolId) {
    case "claude": {
      const env = status.settings?.env || {};
      for (const model of tool?.defaultModels || []) {
        if (model.envKey) form.claudeMappings[model.alias] = env[model.envKey] || model.defaultValue || "";
      }
      if (env.ANTHROPIC_AUTH_TOKEN) form.apiKey = env.ANTHROPIC_AUTH_TOKEN;
      form.exaMcpEnabled = !!status.exaMcpEnabled;
      form.autoCompactWindow = env.CLAUDE_CODE_AUTO_COMPACT_WINDOW || "";
      form.oneMContext = (tool?.defaultModels || []).some((m) => env[m.envKey]?.endsWith("[1m]"));
      break;
    }
    case "codex": {
      if (status.config) {
        const { apiKey } = getCurrentCodexProviderSettings(status.config);
        form.apiKey = apiKey;
        form.model = status.config.match(/^model\s*=\s*"([^"]+)"/m)?.[1] || "";
        form.subagentModel = status.config.match(/^default_subagent_model\s*=\s*"([^"]+)"/m)?.[1] || "";
      }
      break;
    }
    case "opencode": {
      form.models = Array.isArray(status.opencode?.models) ? [...status.opencode.models] : [];
      form.activeModel = status.opencode?.activeModel || "";
      const sub = status.config?.agent?.explorer?.model;
      if (sub?.startsWith("yurrouter/")) form.subagentModel = sub.replace("yurrouter/", "");
      break;
    }
    case "cowork": {
      form.models = Array.isArray(status.cowork?.models) ? [...status.cowork.models] : [];
      form.plugins =
        Array.isArray(status.cowork?.plugins) && status.cowork.plugins.length > 0
          ? [...status.cowork.plugins]
          : Array.isArray(status.defaultPlugins)
            ? [...status.defaultPlugins]
            : [];
      form.localPlugins = Array.isArray(status.cowork?.localPlugins) ? [...status.cowork.localPlugins] : [];
      form.customPlugins =
        Array.isArray(status.cowork?.customPlugins) && status.cowork.customPlugins.length > 0
          ? [...status.cowork.customPlugins]
          : [];
      break;
    }
    case "hermes": {
      const cfg = status.settings?.model;
      form.model = cfg?.default || "";
      const roles = {};
      if (status.settings?.delegation?.model) roles.delegation = status.settings.delegation.model;
      for (const [role, rcfg] of Object.entries(status.settings?.auxiliary || {})) {
        if (rcfg?.model) roles[role] = rcfg.model;
      }
      form.roleModels = roles;
      form.audioEnabled = !!status.hasYurRouterStt;
      form.sttModel = status.hasYurRouterStt ? status.settings?.stt?.model || "" : "";
      break;
    }
    case "droid": {
      form.models = (status.settings?.customModels || [])
        .filter((m) => m.id?.startsWith("custom:YurRouter"))
        .sort((a, b) => (a.index || 0) - (b.index || 0))
        .map((m) => m.model)
        .filter(Boolean);
      break;
    }
    case "openclaw": {
      const provider = status.settings?.models?.providers?.["yurrouter"];
      if (provider) {
        const primary = status.settings?.agents?.defaults?.model?.primary;
        if (primary) form.model = primary.replace("yurrouter/", "");
        if (provider.apiKey && apiKeys.some((k) => k.key === provider.apiKey)) form.apiKey = provider.apiKey;
      }
      const agents = {};
      for (const agent of status.agents || []) {
        if (agent.currentModel) agents[agent.id] = agent.currentModel;
      }
      form.agentModels = agents;
      break;
    }
    case "cline":
      form.model = status.settings?.openAiModelId || "";
      break;
    case "kilo":
      form.model = status.settings?.model || status.settings?.openAiModelId || "";
      break;
    case "deepseek-tui":
      form.model = status.settings?.["providers.openai"]?.model || "";
      break;
    case "jcode": {
      const provider = status.config?.providers?.["yurrouter"];
      if (provider?.default_model) form.model = provider.default_model;
      if (status.envApiKey && apiKeys.some((k) => k.key === status.envApiKey)) form.apiKey = status.envApiKey;
      break;
    }
    case "grok-build": {
      form.model = status.settings?.model?.model || "";
      const subs = {};
      for (const type of GROK_SUBAGENT_TYPES) {
        const m = status.settings?.subagentModels?.[type.id]?.model;
        if (m) subs[type.id] = m;
      }
      form.grokSubagents = subs;
      break;
    }
    case "pi": {
      const pi = readPiModels(status.config);
      if (pi) {
        form.models = [...pi.ids];
        form.modelCaps = { ...pi.caps };
      }
      break;
    }
    default: {
      const cfg = status.config;
      form.model = cfg?.model || cfg?.openai?.model || cfg?.providers?.["yurrouter"]?.models?.[0]?.id || "";
      break;
    }
  }
  return form;
}

// Dua varian fallback key legacy (lihat kepala file): varian A jatuh ke
// key pertama lalu sk_yurrouter/null; varian B hanya sk_yurrouter atau
// nilai kosong apa adanya.
const KEY_VARIANT_A = new Set([
  "claude", "cowork", "deepseek-tui", "droid", "grok-build", "hermes", "jcode", "openclaw",
]);
export function keyToUseFor(toolId, selectedApiKey, apiKeys = [], cloudEnabled = false) {
  if (KEY_VARIANT_A.has(toolId)) {
    return (
      selectedApiKey?.trim() ||
      (apiKeys.length > 0 ? apiKeys[0].key : null) ||
      (!cloudEnabled ? "sk_yurrouter" : null)
    );
  }
  return selectedApiKey && selectedApiKey.trim()
    ? selectedApiKey
    : !cloudEnabled
      ? "sk_yurrouter"
      : selectedApiKey;
}

// Payload POST apply — persis body tiap kartu legacy.
export function buildApplyPayload(toolId, tool, form, { baseUrl, apiKey, contextWindowFor = () => null, activeProfile = "default" }) {
  switch (toolId) {
    case "claude": {
      const env = { ANTHROPIC_BASE_URL: baseUrl };
      if (apiKey) env.ANTHROPIC_AUTH_TOKEN = apiKey;
      for (const model of tool?.defaultModels || []) {
        const target = form.claudeMappings[model.alias];
        if (target && model.envKey) env[model.envKey] = target;
      }
      if (form.autoCompactWindow) env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = form.autoCompactWindow;
      return { env, exaMcpEnabled: form.exaMcpEnabled, autoCompactWindow: form.autoCompactWindow };
    }
    case "codex":
      return { baseUrl, apiKey, model: form.model, subagentModel: form.subagentModel || form.model };
    case "opencode":
      return {
        baseUrl,
        apiKey,
        models: form.models,
        activeModel: form.activeModel === "" ? "" : form.activeModel || form.models[0],
        subagentModel: form.subagentModel,
      };
    case "cowork":
      return {
        baseUrl,
        apiKey,
        models: form.models,
        plugins: form.plugins,
        localPlugins: form.localPlugins,
        customPlugins: form.customPlugins,
      };
    case "hermes":
      return {
        profile: activeProfile,
        baseUrl,
        apiKey,
        selections: [
          { role: "default", model: form.model },
          ...Object.entries(form.roleModels)
            .filter(([, model]) => model?.trim())
            .map(([role, model]) => ({ role, model: model.trim() })),
        ],
        audio: { enabled: form.audioEnabled, model: form.sttModel.trim() },
      };
    case "droid":
      return { baseUrl, apiKey, models: form.models, activeModel: form.models[0] || "" };
    case "openclaw":
      return { baseUrl, apiKey, model: form.model, agentModels: form.agentModels };
    case "jcode":
      return { baseUrl, apiKey, models: form.model ? [form.model] : [] };
    case "grok-build": {
      const mappedSubagents = {};
      for (const type of GROK_SUBAGENT_TYPES) {
        const model = form.grokSubagents[type.id]?.trim();
        if (model) mappedSubagents[type.id] = { model, contextWindow: contextWindowFor(model) };
      }
      return {
        baseUrl,
        apiKey,
        model: form.model,
        contextWindow: contextWindowFor(form.model),
        subagentModels: mappedSubagents,
      };
    }
    case "pi":
      return {
        baseUrl,
        apiKey,
        models: (form.models.length > 0 ? form.models : ["provider/model-id"]).map((id) =>
          buildPiModelEntry(id, form.modelCaps[id])
        ),
      };
    case "omp":
      // Oh My Pi: discovery otomatis, tanpa field model (legacy sama).
      return { baseUrl, apiKey, model: form.model };
    default:
      // cline, kilo, deepseek-tui, crush, forge, smelt, codewhale
      return { baseUrl, apiKey, model: form.model };
  }
}

// Syarat tombol Apply legacy per tool.
export function applyDisabled(toolId, form, { hasActiveProviders = false, cloudEnabled = false, apiKeys = [] } = {}) {
  switch (toolId) {
    case "claude":
      return !hasActiveProviders;
    case "cline":
    case "codex":
    case "kilo":
      return (!form.apiKey && cloudEnabled && apiKeys.length > 0) || !form.model;
    case "cowork":
    case "droid":
    case "opencode":
      return form.models.length === 0;
    case "hermes":
      return !form.model || (form.audioEnabled && !form.sttModel.trim());
    case "pi":
    case "omp":
    case "crush":
    case "forge":
    case "smelt":
    case "codewhale":
      return false; // GenericCliToolCard: hanya busy/checking
    default:
      return !form.model;
  }
}

// Syarat tombol Reset legacy per tool (selain busy).
export function resetDisabled(toolId, status) {
  switch (toolId) {
    case "cline":
    case "codex":
    case "kilo":
    case "pi":
    case "omp":
    case "crush":
    case "forge":
    case "smelt":
    case "codewhale":
      return false;
    case "hermes":
      return !status?.hasYurRouter && !status?.hasYurRouterStt;
    default:
      return !status?.hasYurRouter;
  }
}

// Pesan sukses legacy per tool.
export function applySuccessMessage(toolId, data) {
  if (GENERIC_TOOLS.includes(toolId)) return data?.message || "Pengaturan diterapkan.";
  if (toolId === "cowork") return "Pengaturan diterapkan. Keluar & buka lagi Claude Desktop untuk memuatnya.";
  if (toolId === "grok-build") return "Model utama dan subagent berhasil diterapkan.";
  return "Pengaturan berhasil diterapkan.";
}
export function resetSuccessMessage(toolId, data, activeProfile = "default") {
  if (GENERIC_TOOLS.includes(toolId)) return data?.message || "Pengaturan berhasil dihapus.";
  if (toolId === "cowork") return "Pengaturan berhasil direset.";
  if (toolId === "hermes")
    return `Pengaturan direset untuk ${activeProfile === "default" ? "profil default" : `profil "${activeProfile}"`}.`;
  return "Pengaturan berhasil direset.";
}

export function maskKeyLabel(key) {
  const value = String(key || "");
  if (value.length <= 8) return "API key ••••";
  return `API key ••••${value.slice(-4)}`;
}

// ─── Konfigurasi manual per-tool (port getManualConfigs legacy) ───────
// Sumber: getManualConfigs/getManualConfigContent di tiap *ToolCard.js
// legacy + ManualConfigModal.js (daftar {filename, content} + salin per
// berkas). Isi berkas disalin apa adanya dari legacy, termasuk fallback
// key-nya: kartu non-generic memakai key terpilih, lalu "sk_yurrouter"
// bila cloud mati, lalu placeholder "<API_KEY_FROM_DASHBOARD>" bila
// cloud nyala; kartu generic (pi/omp/crush/forge/smelt/codewhale)
// memakai key terpilih atau "sk_yurrouter" tanpa memandang cloud.
// baseUrl = getEffectiveBaseUrl kartu legacy (di Svelte: effectiveBaseUrl
// yang sama dengan yang dipakai Apply).

const MANUAL_TITLES = {
  claude: "Claude CLI",
  cline: "Cline",
  codex: "Codex CLI",
  cowork: "Claude Cowork",
  "deepseek-tui": "DeepSeek TUI",
  droid: "Factory Droid",
  "grok-build": "Grok Build",
  hermes: "Hermes Agent",
  jcode: "jcode",
  kilo: "Kilo Code",
  openclaw: "Open Claw",
  opencode: "OpenCode",
};

export function manualConfigTitle(toolId, tool) {
  const name = MANUAL_TITLES[toolId] || tool?.name || toolId;
  return `${name} — Konfigurasi Manual`;
}

export function buildManualConfigs(
  toolId,
  tool,
  form,
  {
    baseUrl = "",
    selectedApiKey = "",
    cloudEnabled = false,
    activeProfile = "default",
    hermesCommand = "hermes",
    contextWindowFor = () => null,
    isWindows = false,
  } = {}
) {
  const keyToUse = GENERIC_TOOLS.includes(toolId)
    ? selectedApiKey || "sk_yurrouter"
    : selectedApiKey && selectedApiKey.trim()
      ? selectedApiKey
      : !cloudEnabled
        ? "sk_yurrouter"
        : "<API_KEY_FROM_DASHBOARD>";
  const model = form?.model || "";
  const models = form?.models || [];

  switch (toolId) {
    case "claude": {
      const env = { ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: keyToUse };
      for (const m of tool?.defaultModels || []) {
        const target = form.claudeMappings?.[m.alias];
        if (target && m.envKey) env[m.envKey] = target;
      }
      if (form.autoCompactWindow) env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = form.autoCompactWindow;
      return [
        {
          filename: "~/.claude/settings.json",
          content: JSON.stringify({ hasCompletedOnboarding: true, env }, null, 2),
        },
      ];
    }
    case "cline": {
      const baseWithoutV1 = baseUrl.endsWith("/v1") ? baseUrl.slice(0, -3) : baseUrl;
      return [
        {
          filename: "~/.cline/data/globalState.json",
          content: JSON.stringify(
            {
              actModeApiProvider: "openai",
              planModeApiProvider: "openai",
              openAiBaseUrl: baseWithoutV1,
              openAiModelId: model || "provider/model-id",
              planModeOpenAiModelId: model || "provider/model-id",
            },
            null,
            2
          ),
        },
        {
          filename: "~/.cline/data/secrets.json",
          content: JSON.stringify({ openAiApiKey: keyToUse }, null, 2),
        },
      ];
    }
    case "codex": {
      const effectiveSubagentModel = form.subagentModel || model;
      const content = `# YurRouter Configuration for Codex CLI
model = "${model}"
model_provider = "yurrouter"

[model_providers.yurrouter]
name = "YurRouter"
base_url = "${baseUrl}"
wire_api = "responses"

[model_providers.yurrouter.http_headers]
Authorization = "Bearer ${keyToUse}"

[agents]
default_subagent_model = "${effectiveSubagentModel}"
`;
      return [{ filename: "~/.codex/config.toml", content }];
    }
    case "cowork": {
      const modelsToShow = models.length > 0 ? models : ["provider/model-id"];
      const cfg = {
        inferenceProvider: "gateway",
        inferenceGatewayBaseUrl: baseUrl || "https://your-public-host/v1",
        inferenceGatewayApiKey: keyToUse,
        inferenceModels: modelsToShow.map((name) => ({ name })),
      };
      return [
        {
          filename: "~/Library/Application Support/Claude-3p/configLibrary/<appliedId>.json",
          content: JSON.stringify(cfg, null, 2),
        },
      ];
    }
    case "deepseek-tui": {
      const content = `[providers.openai]
base_url = "${baseUrl}"
api_key = "${keyToUse}"
model = "${model || "provider/model-id"}"
`;
      return [{ filename: "~/.deepseek/config.toml", content }];
    }
    case "droid": {
      const settingsContent = {
        customModels: models.map((m, i) => ({
          model: m,
          id: `custom:YurRouter-${i}`,
          index: i,
          baseUrl,
          apiKey: keyToUse,
          displayName: m,
          maxOutputTokens: 131072,
          noImageSupport: false,
          provider: "openai",
        })),
      };
      return [
        {
          filename: isWindows ? "%USERPROFILE%\\.factory\\settings.json" : "~/.factory/settings.json",
          content: JSON.stringify(settingsContent, null, 2),
        },
      ];
    }
    case "grok-build": {
      const MODEL_SLOT = "yurrouter";
      const mainModel = model || "provider/model-id";
      const blocks = [
        `[models]\ndefault = "${MODEL_SLOT}"`,
        `[model.${MODEL_SLOT}]\nmodel = "${mainModel}"\nbase_url = "${baseUrl}"\nname = "YurRouter"\ndescription = "Routed via YurRouter gateway"\napi_backend = "chat_completions"\napi_key = "${keyToUse}"\ncontext_window = ${contextWindowFor(mainModel) || 200000}`,
      ];
      const mappings = [];
      for (const type of GROK_SUBAGENT_TYPES) {
        const subModel = form.grokSubagents?.[type.id]?.trim();
        if (!subModel) continue;
        const slot = `${MODEL_SLOT}-${type.id}`;
        mappings.push(`${type.id} = "${slot}"`);
        blocks.push(
          `[model.${slot}]\nmodel = "${subModel}"\nbase_url = "${baseUrl}"\nname = "YurRouter ${type.id}"\ndescription = "Routed via YurRouter gateway"\napi_backend = "chat_completions"\napi_key = "${keyToUse}"\ncontext_window = ${contextWindowFor(subModel) || 200000}`
        );
      }
      if (mappings.length) blocks.splice(1, 0, `[subagents.models]\n${mappings.join("\n")}`);
      return [{ filename: "~/.grok/config.toml", content: `${blocks.join("\n\n")}\n` }];
    }
    case "hermes": {
      const homeDir =
        activeProfile === "default" ? "~/.hermes" : `~/.hermes/profiles/${activeProfile}`;
      let yamlContent = `# Run this profile: ${hermesCommand}\nmodel:\n  default: "${model || "provider/model-id"}"\n  provider: "custom"\n  base_url: "${baseUrl}"\n  api_key: \${OPENAI_API_KEY}\n`;
      if (form.roleModels?.delegation?.trim()) {
        yamlContent += `delegation:\n  model: "${form.roleModels.delegation.trim()}"\n  provider: "custom"\n  base_url: "${baseUrl}"\n  api_key: \${OPENAI_API_KEY}\n`;
      }
      const auxRoles = Object.entries(form.roleModels || {}).filter(
        ([role, m]) => role !== "delegation" && m?.trim()
      );
      if (auxRoles.length > 0) {
        yamlContent += `auxiliary:\n${auxRoles
          .map(
            ([role, m]) =>
              `  ${role}:\n    provider: "custom"\n    model: "${m.trim()}"\n    base_url: "${baseUrl}"\n    api_key: \${OPENAI_API_KEY}\n`
          )
          .join("")}`;
      }
      if (form.audioEnabled && form.sttModel?.trim()) {
        yamlContent += `stt:\n  enabled: true\n  provider: "openai"\n  openai:\n    model: "${form.sttModel.trim()}"\n    base_url: "${baseUrl}"\n    api_key: \${OPENAI_API_KEY}\n`;
      }
      return [
        { filename: `${homeDir}/config.yaml`, content: yamlContent },
        { filename: `${homeDir}/.env`, content: `OPENAI_API_KEY=${keyToUse}\n` },
      ];
    }
    case "jcode": {
      const content = `[providers.yurrouter]
type = "openai-compatible"
base_url = "${baseUrl}"
auth = "bearer"
api_key_env = "JCODE_YURROUTER_API_KEY"
env_file = "provider-yurrouter.env"
default_model = "${model || "cc/claude-opus-4-7"}"
requires_api_key = true

[[providers.yurrouter.models]]
id = "${model || "cc/claude-opus-4-7"}"`;
      return [
        { filename: "~/.jcode/config.toml", content },
        {
          filename: "~/.config/jcode/provider-yurrouter.env",
          content: `JCODE_YURROUTER_API_KEY="${keyToUse}"`,
        },
      ];
    }
    case "kilo":
      return [
        {
          filename: "~/.local/share/kilo/auth.json",
          content: JSON.stringify(
            {
              "openai-compatible": {
                type: "api-key",
                apiKey: keyToUse,
                baseUrl,
                model: model || "provider/model-id",
              },
            },
            null,
            2
          ),
        },
      ];
    case "openclaw": {
      const settingsContent = {
        agents: {
          defaults: { model: { primary: `yurrouter/${model || "provider/model-id"}` } },
        },
        models: {
          providers: {
            yurrouter: {
              baseUrl,
              apiKey: keyToUse,
              api: "openai-completions",
              models: [
                {
                  id: model || "provider/model-id",
                  name: (model || "provider/model-id").split("/").pop(),
                },
              ],
            },
          },
        },
      };
      return [
        {
          filename: "~/.openclaw/openclaw.json",
          content: JSON.stringify(settingsContent, null, 2),
        },
      ];
    }
    case "opencode": {
      const modelsToShow = models.length > 0 ? models : ["provider/model-id"];
      const activeModelToShow = form.activeModel || models[0] || modelsToShow[0];
      const effectiveSubagentModel = form.subagentModel || activeModelToShow;
      const modelsObj = {};
      for (const m of modelsToShow) {
        modelsObj[m] = { name: m, modalities: { input: ["text", "image"], output: ["text"] } };
      }
      return [
        {
          filename: "~/.config/opencode/opencode.json",
          content: JSON.stringify(
            {
              provider: {
                yurrouter: {
                  npm: "@ai-sdk/openai-compatible",
                  options: { baseURL: baseUrl, apiKey: keyToUse },
                  models: modelsObj,
                },
              },
              model: `yurrouter/${activeModelToShow}`,
              agent: {
                explorer: {
                  description: "Subagent penjelajah cepat untuk eksplorasi codebase",
                  mode: "subagent",
                  model: `yurrouter/${effectiveSubagentModel}`,
                },
              },
            },
            null,
            2
          ),
        },
      ];
    }
    case "pi": {
      const modelsList = models.length > 0 ? models : [model || "provider/model-id"];
      return [
        {
          filename: "~/.pi/agent/models.json",
          content: JSON.stringify(
            {
              providers: {
                yurrouter: {
                  baseUrl,
                  apiKey: keyToUse,
                  api: "openai-completions",
                  models: modelsList.map((id) => buildPiModelEntry(id, form.modelCaps?.[id])),
                },
              },
            },
            null,
            2
          ),
        },
      ];
    }
    case "omp":
      return [
        {
          filename: "~/.omp/agent/models.yml",
          content: `providers:\n  yurrouter:\n    baseUrl: ${baseUrl}\n    apiKey: ${keyToUse}\n    api: openai-completions\n    authHeader: true\n    disableStrictTools: true\n    discovery:\n      type: proxy`,
        },
      ];
    case "crush":
      return [
        {
          filename: "~/.config/crush/crush.json",
          content: JSON.stringify(
            {
              providers: {
                yurrouter: {
                  type: "openai-compat",
                  base_url: baseUrl,
                  api_key: keyToUse,
                  models: [
                    { id: model || "provider/model-id", name: model || "provider/model-id", context_window: 128000 },
                  ],
                },
              },
            },
            null,
            2
          ),
        },
      ];
    case "forge":
      return [
        {
          filename: "~/.forge/config.toml",
          content: `# Forge config — managed by YurRouter\n\n[openai]\napi_key = "${keyToUse}"\nbase_url = "${baseUrl}"\nmodel = "${model || "provider/model-id"}"`,
        },
      ];
    case "smelt":
      return [
        {
          filename: "~/.smelt/config.json",
          content: JSON.stringify(
            { baseUrl, apiKey: keyToUse, model: model || "provider/model-id", _managedBy: "yurrouter" },
            null,
            2
          ),
        },
      ];
    case "codewhale":
      return [
        {
          filename: "~/.codewhale/config.toml",
          content: `# CodeWhale config — managed by YurRouter\n\n[openai]\nbase_url = "${baseUrl}"\napi_key = "${keyToUse}"\nmodel = "${model || "provider/model-id"}"`,
        },
      ];
    default:
      return [];
  }
}

// ─── Panduan instalasi per-tool (blok "not detected" legacy) ──────────
// Sumber: blok !installed tiap *ToolCard.js legacy. Sebagian kartu
// menyembunyikan panduan di balik tombol "How to Install" (toggle),
// sebagian menampilkan perintah instalasi langsung di kotak peringatan
// (inline), Cowork/OpenClaw tidak punya panduan instalasi. Perintah dan
// URL disalin apa adanya dari legacy; teks UI diterjemahkan.
// Blok: {kind:"code", label?, code} | {kind:"text", text, href?,
// linkText?} | {kind:"verify", command}.
export function installGuideFor(toolId, tool = {}) {
  const manualNote = true;
  switch (toolId) {
    case "claude":
      return {
        heading: "Claude CLI tidak terdeteksi lokal",
        manualNote,
        inline: [],
        toggle: [
          { kind: "code", label: "macOS / Linux / Windows:", code: "npm install -g @anthropic-ai/claude-code" },
          { kind: "verify", command: "claude" },
        ],
      };
    case "cline":
      return {
        heading: "Cline tidak terdeteksi lokal",
        manualNote,
        inline: [],
        toggle: [
          {
            kind: "text",
            text: "Pasang ekstensi VS Code Cline atau CLI-nya dari",
            href: "https://docs.cline.bot/",
            linkText: "docs.cline.bot",
          },
        ],
      };
    case "codex":
      return {
        heading: "Codex CLI tidak terdeteksi lokal",
        manualNote,
        inline: [],
        toggle: [
          { kind: "code", label: "macOS / Linux / Windows:", code: "npm install -g @openai/codex" },
          { kind: "verify", command: "codex" },
          {
            kind: "text",
            text: "Codex membaca provider kustom dari ~/.codex/config.toml. Klik \"Apply\" untuk konfigurasi otomatis.",
          },
        ],
      };
    case "cowork":
      return {
        heading: "Claude Desktop (mode Cowork) tidak terdeteksi",
        manualNote: false,
        inline: [
          {
            kind: "text",
            text: "Buka Claude Desktop → Help → Troubleshooting → Enable Developer mode → Configure third-party inference, lalu kembali ke sini.",
          },
        ],
        toggle: null,
      };
    case "deepseek-tui":
      return {
        heading: "DeepSeek TUI tidak terdeteksi lokal",
        manualNote,
        inline: [{ kind: "code", label: "Pasang via npm:", code: "npm install -g deepseek-tui" }],
        toggle: null,
      };
    case "droid":
      return {
        heading: "Factory Droid CLI tidak terdeteksi lokal",
        manualNote,
        inline: [],
        toggle: [
          { kind: "code", label: "macOS / Linux / Windows:", code: "curl -fsSL https://app.factory.ai/cli | sh" },
          { kind: "verify", command: "droid" },
        ],
      };
    case "grok-build":
      return {
        heading: "Grok Build tidak terdeteksi lokal",
        manualNote: false,
        inline: [{ kind: "code", code: "curl -fsSL https://x.ai/cli/install.sh | bash" }],
        toggle: null,
      };
    case "hermes":
      return {
        heading: "Hermes Agent tidak terdeteksi lokal",
        manualNote: false,
        inline: [
          {
            kind: "text",
            text: "Pasang: curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh | bash",
          },
        ],
        toggle: null,
      };
    case "jcode":
      return {
        heading: "jcode CLI tidak terdeteksi lokal",
        manualNote,
        inline: [
          {
            kind: "code",
            label: "Pasang jcode untuk mengaktifkan konfigurasi otomatis:",
            code: "curl -fsSL https://raw.githubusercontent.com/1jehuang/jcode/master/scripts/install.sh | bash",
          },
        ],
        toggle: null,
      };
    case "kilo":
      return {
        heading: "Kilo Code tidak terdeteksi lokal",
        manualNote,
        inline: [],
        toggle: [
          {
            kind: "text",
            text: "Pasang Kilo Code dari",
            href: "https://kilocode.ai",
            linkText: "kilocode.ai",
            suffix: "atau marketplace ekstensi VS Code.",
          },
        ],
      };
    case "openclaw":
      return {
        heading: "Open Claw CLI tidak terdeteksi lokal",
        manualNote,
        inline: [],
        toggle: null,
      };
    case "opencode":
      return {
        heading: "OpenCode CLI tidak terdeteksi lokal",
        manualNote,
        inline: [],
        toggle: [
          { kind: "code", label: "macOS / Linux:", code: "npm install -g opencode-ai" },
          { kind: "verify", command: "opencode" },
        ],
      };
    default: {
      if (!GENERIC_TOOLS.includes(toolId)) return null;
      // getInstallCommand GenericCliToolCard legacy.
      const commands = {
        pi: "curl -fsSL https://pi.dev/install.sh | sh  # or: npm install -g --ignore-scripts @earendil-works/pi-coding-agent",
        omp: "npm install -g oh-my-pi",
        crush: "brew install charmbracelet/tap/crush  # or go install github.com/charmbracelet/crush@latest",
        forge: "cargo install forgecode",
        smelt: "cargo install smelt",
        codewhale: "cargo install codewhale",
      };
      const toggle = [
        { kind: "code", label: "Perintah instalasi:", code: commands[toolId] || `npm install -g ${toolId}` },
      ];
      if (tool.docsUrl) {
        toggle.push({ kind: "text", text: "Dokumentasi:", href: tool.docsUrl, linkText: tool.docsUrl });
      }
      return {
        heading: `${tool.name || toolId} tidak terdeteksi lokal`,
        manualNote,
        inline: [],
        toggle,
      };
    }
  }
}

// ─── Combo dari kartu Cowork (port ComboFormModal + handleCreateCombo) ─
// Sumber: src/shared/components/ComboFormModal.js (forcePrefix "claude-"
// dari CoworkToolCard.js) — nama wajib, hanya huruf/angka/-/_/. pada
// nama penuh, prefix yang diketik user dibuang, model bisa diedit
// inline + digeser urutannya. POST /api/combos {name, models} ada di
// komponen; di sini hanya aturan murninya.
export const COWORK_COMBO_PREFIX = "claude-";
const COMBO_NAME_REGEX = /^[a-zA-Z0-9_.\-]+$/;

export function stripCoworkComboPrefix(value) {
  const text = String(value ?? "");
  return text.startsWith(COWORK_COMBO_PREFIX) ? text.slice(COWORK_COMBO_PREFIX.length) : text;
}

export function validateCoworkComboName(suffix) {
  if (!String(suffix ?? "").trim()) return "Nama wajib diisi.";
  if (!COMBO_NAME_REGEX.test(COWORK_COMBO_PREFIX + suffix))
    return "Nama hanya boleh huruf, angka, -, _ dan .";
  return "";
}

export function moveComboModel(models, index, delta) {
  const target = index + delta;
  if (index < 0 || index >= models.length || target < 0 || target >= models.length)
    return [...models];
  const next = [...models];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
