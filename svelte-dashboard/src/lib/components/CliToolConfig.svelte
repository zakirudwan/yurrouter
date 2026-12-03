<script>
  // Panel konfigurasi CLI tool v2 — apply/reset per-tool setara kartu
  // legacy (src/app/(dashboard)/dashboard/cli-tools/components/
  // *ToolCard.js + BaseUrlSelect/ApiKeySelect + McpMarketplaceModal),
  // termasuk Konfigurasi Manual (ManualConfigModal legacy), panduan
  // instalasi di blok tidak-terdeteksi, dan buat combo dari kartu
  // Cowork (ComboFormModal legacy, prefix claude-). Payload/status/
  // hidrasi/isi manual/panduan ada di lib/cliTools.js (port sistem
  // legacy, atribusi di sana). Pemilih model modal legacy diganti input
  // teks + datalist saran (pola yang sama dengan halaman MITM v2),
  // kecuali pemilih model combo yang memakai ModelPicker bersama.
  import { onMount } from "svelte";
  import Icon from "./Icon.svelte";
  import ModelPicker from "./ModelPicker.svelte";
  import { invalidateModelPickerData } from "../modelPicker.js";
  import {
    CLAUDE_CONTEXT_OPTIONS,
    COWORK_COMBO_PREFIX,
    GENERIC_TOOLS,
    GROK_SUBAGENT_TYPES,
    TOOL_ENDPOINTS,
    applyDisabled,
    applySuccessMessage,
    buildApplyPayload,
    buildEndpointOptions,
    buildManualConfigs,
    currentBaseUrlOf,
    deleteKeyPreset,
    deletePreset,
    deriveProfileNameFromModel,
    emptyCliForm,
    ensureV1,
    hydrateCliForm,
    installGuideFor,
    keyToUseFor,
    manualConfigTitle,
    maskKeyLabel,
    moveComboModel,
    matchKnownEndpoint,
    normalizeLocalhost,
    readKeyPresets,
    readPresets,
    rememberEndpoint,
    resetDisabled,
    resetSuccessMessage,
    stripCoworkComboPrefix,
    stripSlash,
    stripV1,
    subscribeKeyPresets,
    subscribePresets,
    upsertKeyPreset,
    upsertPreset,
    validateCoworkComboName,
    withContextMarker,
  } from "../cliTools.js";
  import {
    PI_CONTEXT_WINDOWS,
    PI_DEFAULT_CAPS,
    PI_DEFAULT_THINKING_LEVELS,
    PI_MAX_TOKENS,
    PI_THINKING_LEVELS,
    capOptions,
    capsFromModelInfo,
    formatTokens,
    piInputHasImage,
    piModelCaps,
    sanitizeCap,
    PI_CAP_LIMITS,
  } from "../../../../src/shared/utils/piModels.js";

  let {
    toolId,
    tool,
    apiKeys = [],
    cloudEnabled = false,
    cloudUrl = "",
    tunnelEnabled = false,
    tunnelPublicUrl = "",
    tailscaleEnabled = false,
    tailscaleUrl = "",
    baseUrl = "",
    hasActiveProviders = false,
    activeProviderIds = [],
    modelSuggestions = [],
    modelCatalog = [],
    modelInfo = {},
    ccFilterNamingInitial = false,
    onStatus,
  } = $props();

  const endpoint = TOOL_ENDPOINTS[toolId];
  const isGeneric = GENERIC_TOOLS.includes(toolId);

  let status = $state(null);
  let checking = $state(true);
  let busy = $state("");
  let message = $state(null); // { ok, text }
  let form = $state(emptyCliForm());
  let modelInput = $state("");
  let copied = $state("");

  // Endpoint select (BaseUrlSelect legacy)
  let savedPresets = $state([]);
  let endpointMode = $state("");
  let customEndpointInput = $state("");
  let customBaseUrl = $state("");
  let lastCurrentUrl = null;

  // API key select (ApiKeySelect legacy, label dimask)
  let savedKeys = $state([]);
  let keyCustomMode = $state(false);
  let keyCustomInput = $state("");

  // Codex profiles
  let codexProfiles = $state([]);
  let aliasInput = $state("");
  let profileModelInput = $state("");
  let deletingProfile = $state(null);

  // Hermes profiles
  let hermesProfiles = $state([]);
  let activeProfile = $state("default");

  // Cowork MCP marketplace + custom MCP
  let marketplaceOpen = $state(false);
  let mcpServers = $state([]);
  let mcpLoading = $state(false);
  let mcpSearch = $state("");
  let mcpFilter = $state("all");
  let mcpError = $state("");
  let mcpExpandedUrl = $state(null);
  let mcpToolsCache = $state({});
  let mcpToolsLoading = $state({});
  let mcpToolSelection = $state({});
  let addMcpOpen = $state(false);
  let addMcpForm = $state({ name: "", url: "" });

  // Konfigurasi manual + panduan instalasi (legacy: ManualConfigModal
  // + blok not-detected tiap kartu).
  let manualOpen = $state(false);
  let copiedManualIndex = $state(null);
  let showInstallGuide = $state(false);
  let manualCloseBtn = $state(null);

  // Combo Cowork (legacy: ComboFormModal forcePrefix "claude-").
  let comboOpen = $state(false);
  let comboName = $state("");
  let comboModels = $state([]);
  let comboNameError = $state("");
  let comboError = $state("");
  let comboSaving = $state(false);
  let comboPickerOpen = $state(false);
  let comboEditIndex = $state(null);
  let comboEditDraft = $state("");
  let comboNameInput = $state(null);

  const currentBaseUrl = $derived(currentBaseUrlOf(toolId, status));
  const exaDef = $derived((status?.defaultPlugins || []).find((d) => d.name === "exa"));
  const browserDef = $derived((status?.localStdioPlugins || []).find((p) => p.name === "browsermcp"));
  const endpointOptions = $derived(
    buildEndpointOptions({
      requiresExternalUrl: tool?.requiresExternalUrl,
      tunnelEnabled,
      tunnelPublicUrl,
      tailscaleEnabled,
      tailscaleUrl,
      // Hanya Cowork yang meneruskan cloud ke BaseUrlSelect legacy.
      cloudEnabled: toolId === "cowork" ? cloudEnabled : false,
      cloudUrl: toolId === "cowork" ? cloudUrl : "",
      savedPresets,
    })
  );
  const keyOptions = $derived([
    ...apiKeys.map((k) => ({ value: k.key, label: k.name || maskKeyLabel(k.key) })),
    ...savedKeys.map((p) => ({ value: `saved:${p.name}`, label: maskKeyLabel(p.key), url: p.key, saved: true })),
    { value: "__custom__", label: "Kustom…", url: "" },
  ]);
  const keyMatched = $derived(
    form.apiKey ? keyOptions.find((o) => o.value === form.apiKey || o.url === form.apiKey) : null
  );
  const keyMode = $derived(
    keyMatched ? keyMatched.value : keyCustomMode || form.apiKey ? "__custom__" : keyOptions[0]?.value || "__custom__"
  );
  const keyIsSaved = $derived(typeof keyMode === "string" && keyMode.startsWith("saved:"));
  const keyIsCustom = $derived(keyMode === "__custom__");
  const keyCanSave = $derived(
    keyIsCustom && (form.apiKey || "").trim().length > 0 && !apiKeys.some((k) => k.key === form.apiKey)
  );
  const noKeys = $derived(apiKeys.length === 0 && savedKeys.length === 0 && !keyCustomMode && !form.apiKey);
  const endpointIsSaved = $derived(endpointMode.startsWith("saved:"));
  const endpointIsCustom = $derived(endpointMode === "__custom__");
  const endpointCanSave = $derived(endpointIsCustom && customEndpointInput.trim().length > 0);
  const canApply = $derived(
    !applyDisabled(toolId, form, { hasActiveProviders, cloudEnabled, apiKeys })
  );
  const canReset = $derived(!resetDisabled(toolId, status));
  const installGuide = $derived(installGuideFor(toolId, tool));
  // Isi manual hanya dirender saat modal dibuka eksplisit (legacy sama);
  // diturunkan dari form saat ini supaya selalu mengikuti pilihan user.
  const manualConfigs = $derived(
    manualOpen
      ? buildManualConfigs(toolId, tool, form, {
          baseUrl: manualBaseUrl(),
          selectedApiKey: form.apiKey,
          cloudEnabled,
          activeProfile,
          hermesCommand:
            hermesProfiles.find((p) => p.name === activeProfile)?.command || "hermes",
          contextWindowFor,
          isWindows:
            typeof navigator !== "undefined" &&
            (navigator.platform || "").toLowerCase().includes("win"),
        })
      : []
  );
  const mcpFiltered = $derived.by(() => {
    const q = mcpSearch.trim().toLowerCase();
    return mcpServers.filter((s) => {
      if (mcpFilter === "authless" && s.oauth) return false;
      if (mcpFilter === "oauth" && !s.oauth) return false;
      if (!q) return true;
      return (
        (s.title || "").toLowerCase().includes(q) ||
        (s.description || "").toLowerCase().includes(q) ||
        (s.name || "").toLowerCase().includes(q)
      );
    });
  });

  async function req(path, options = {}) {
    let res;
    try {
      res = await fetch(path, { cache: "no-store", ...options });
    } catch {
      throw new Error("Tidak bisa menjangkau server. Periksa koneksi lalu coba lagi.");
    }
    const data = await res.json().catch(() => null);
    if (res.status === 401) throw new Error("Sesi berakhir. Masuk lagi untuk melanjutkan.");
    if (!res.ok) {
      const err = new Error(data?.error?.message || data?.error || `Permintaan gagal (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }
  const json = (method, body) => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  function localOrigin() {
    return typeof location !== "undefined"
      ? normalizeLocalhost(location.origin)
      : "http://127.0.0.1:20129";
  }
  // getEffectiveBaseUrl tiap kartu legacy: custom menang; fallback
  // berbeda (origin dashboard vs origin lokal ternormalisasi).
  function effectiveBaseUrl() {
    if (toolId === "cowork") return ensureV1(customBaseUrl);
    const localFallback = ["deepseek-tui", "jcode", "openclaw", "hermes", "grok-build"].includes(toolId);
    const url = customBaseUrl || (localFallback ? localOrigin() : baseUrl || localOrigin());
    return ensureV1(url);
  }

  // Sinkronisasi BaseUrlSelect legacy: URL config saat ini dicocokkan ke
  // opsi; tidak cocok = custom; kosong = opsi non-custom pertama.
  function syncEndpoint(current) {
    const normalized = ensureV1(current || "");
    if (lastCurrentUrl === normalized) return;
    lastCurrentUrl = normalized;
    const matched = normalized
      ? endpointOptions.find((o) => o.value !== "__custom__" && ensureV1(o.url) === normalized)
      : null;
    if (matched) {
      customEndpointInput = "";
      endpointMode = matched.value;
      customBaseUrl = toolId === "cowork" ? stripV1(matched.url) : matched.url;
    } else if (normalized) {
      customEndpointInput = normalized;
      endpointMode = "__custom__";
      customBaseUrl = toolId === "cowork" ? stripV1(normalized) : normalized;
    } else {
      const target = endpointOptions.find((o) => o.value !== "__custom__");
      if (!target) return;
      endpointMode = target.value;
      customEndpointInput = "";
      customBaseUrl = toolId === "cowork" ? stripV1(target.url) : target.url;
    }
  }

  function onEndpointSelect(event) {
    const next = event.currentTarget.value;
    if (next === "__save__") {
      const trimmed = (customBaseUrl || "").trim();
      if (!trimmed) return;
      let defaultName = trimmed;
      try {
        defaultName = new URL(trimmed).host;
      } catch {
        /* abaikan */
      }
      const name = window.prompt("Simpan endpoint sebagai:", defaultName);
      const saved = name?.trim() ? upsertPreset(trimmed, name.trim()) : null;
      if (saved) endpointMode = `saved:${saved}`;
      return;
    }
    endpointMode = next;
    if (next === "__custom__") {
      customEndpointInput = "";
      customBaseUrl = "";
      return;
    }
    const opt = endpointOptions.find((o) => o.value === next);
    if (opt) customBaseUrl = toolId === "cowork" ? stripV1(opt.url) : opt.url;
  }
  function onCustomEndpointInput(event) {
    customEndpointInput = event.currentTarget.value;
    customBaseUrl = toolId === "cowork" ? stripV1(customEndpointInput) : customEndpointInput;
  }
  function deleteSavedEndpoint() {
    if (!endpointIsSaved) return;
    deletePreset(endpointMode.slice(6));
    customEndpointInput = "";
    const fallback = endpointOptions.find((o) => o.value !== "__custom__" && o.value !== endpointMode);
    if (fallback) {
      endpointMode = fallback.value;
      customBaseUrl = toolId === "cowork" ? stripV1(fallback.url) : fallback.url;
    } else {
      endpointMode = "__custom__";
      customBaseUrl = "";
    }
  }

  function onKeySelect(event) {
    const next = event.currentTarget.value;
    if (next === "__save_key__") {
      const value = (form.apiKey || "").trim();
      if (!value) return;
      const name = window.prompt("Simpan API key sebagai:", maskKeyLabel(value));
      if (name?.trim()) upsertKeyPreset(value, name.trim());
      return;
    }
    if (next === "__custom__") {
      keyCustomMode = true;
      keyCustomInput = "";
      form = { ...form, apiKey: "" };
      return;
    }
    keyCustomMode = false;
    keyCustomInput = "";
    const opt = keyOptions.find((o) => o.value === next);
    if (opt) form = { ...form, apiKey: opt.url ?? opt.value };
  }
  function onCustomKeyInput(event) {
    keyCustomMode = true;
    keyCustomInput = event.currentTarget.value;
    form = { ...form, apiKey: keyCustomInput };
  }
  function deleteSavedKey() {
    if (!keyIsSaved) return;
    deleteKeyPreset(keyMode.slice(6));
    keyCustomMode = false;
    keyCustomInput = "";
    const fallback = keyOptions.find((o) => o.value !== "__custom__" && o.value !== keyMode);
    form = { ...form, apiKey: fallback ? fallback.url ?? fallback.value : "" };
  }

  async function loadStatus({ hydrate = false, profile = activeProfile } = {}) {
    checking = true;
    try {
      const path =
        toolId === "hermes" ? `${endpoint}?profile=${encodeURIComponent(profile)}` : endpoint;
      const data = await req(path);
      status = data;
      onStatus?.(data);
      if (hydrate) {
        const cc = form.ccFilterNaming;
        form = { ...hydrateCliForm(toolId, tool, data, apiKeys), ccFilterNaming: cc };
        keyCustomMode = false;
        keyCustomInput = "";
      }
      syncEndpoint(currentBaseUrlOf(toolId, data));
      return data;
    } catch (e) {
      if (toolId === "hermes" && e.status === 404) {
        message = { ok: false, text: e.message || "Gagal memuat pengaturan Hermes." };
        fetchHermesProfiles();
        activeProfile = "default";
      } else {
        status = { installed: false, error: e.message };
        onStatus?.(status);
      }
      return null;
    } finally {
      checking = false;
    }
  }

  async function fetchCodexProfiles() {
    try {
      const data = await req("/api/cli-tools/codex-profiles");
      codexProfiles = data.profiles || [];
    } catch {
      /* legacy: diam */
    }
  }
  async function fetchHermesProfiles() {
    try {
      const data = await req("/api/cli-tools/hermes-profiles");
      hermesProfiles = data.profiles || [];
    } catch {
      /* legacy: diam */
    }
  }

  function contextWindowFor(model) {
    if (!model) return null;
    const bare = model.includes("/") ? model.slice(model.indexOf("/") + 1) : model;
    return modelInfo[model]?.contextWindow || modelInfo[bare]?.contextWindow || null;
  }

  async function apply() {
    if (toolId === "cowork" && form.models.length === 0) {
      message = { ok: false, text: "Pilih minimal satu model." };
      return;
    }
    busy = "apply";
    message = null;
    try {
      const url = effectiveBaseUrl();
      const payload = buildApplyPayload(toolId, tool, form, {
        baseUrl: url,
        apiKey: keyToUseFor(toolId, form.apiKey, apiKeys, cloudEnabled),
        contextWindowFor,
        activeProfile,
      });
      const data = await req(endpoint, json("POST", payload));
      // Generic legacy mengingat endpoint tanpa pengecualian tunnel/dll.
      if (isGeneric) rememberEndpoint(url);
      else rememberEndpoint(url, { tunnelPublicUrl, tailscaleUrl });
      message = {
        ok: true,
        text:
          toolId === "hermes"
            ? `Pengaturan diterapkan ke ${activeProfile === "default" ? "profil default" : `profil "${activeProfile}"`}.`
            : applySuccessMessage(toolId, data),
      };
      await loadStatus();
      if (toolId === "hermes") fetchHermesProfiles();
    } catch (e) {
      message = { ok: false, text: e.message || "Gagal menerapkan pengaturan." };
    } finally {
      busy = "";
    }
  }

  async function reset() {
    busy = "reset";
    message = null;
    try {
      const options =
        toolId === "hermes" ? json("DELETE", { profile: activeProfile }) : { method: "DELETE" };
      const data = await req(endpoint, options);
      message = { ok: true, text: resetSuccessMessage(toolId, data, activeProfile) };
      // Pembersihan field persis kartu legacy masing-masing.
      if (toolId === "claude") {
        const mappings = {};
        for (const m of tool?.defaultModels || []) mappings[m.alias] = m.defaultValue || "";
        form = { ...form, claudeMappings: mappings, apiKey: "", exaMcpEnabled: false, autoCompactWindow: "", oneMContext: false };
      } else if (toolId === "codex") {
        form = { ...form, model: "", subagentModel: "" };
      } else if (toolId === "opencode") {
        form = { ...form, model: "", subagentModel: "", models: [], activeModel: "" };
      } else if (toolId === "cowork") {
        form = { ...form, models: [], plugins: status?.defaultPlugins || [], localPlugins: [], customPlugins: [] };
      } else if (toolId === "hermes") {
        form = { ...form, model: "", roleModels: {}, audioEnabled: false, sttModel: "" };
      } else if (toolId === "droid") {
        form = { ...form, models: [] };
      } else if (toolId === "jcode" || toolId === "openclaw") {
        form = { ...form, model: "", apiKey: "" };
      } else if (toolId === "grok-build") {
        form = { ...form, model: "", grokSubagents: {} };
      } else if (!isGeneric) {
        form = { ...form, model: "" };
      }
      keyCustomMode = false;
      keyCustomInput = "";
      await loadStatus();
      if (toolId === "hermes") fetchHermesProfiles();
    } catch (e) {
      message = { ok: false, text: e.message || "Gagal mereset pengaturan." };
    } finally {
      busy = "";
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      copied = text;
      setTimeout(() => (copied = ""), 2000);
    } catch {
      /* salin gagal = abaikan */
    }
  }

  // ─── Claude ─────────────────────────────────────────────────────────
  async function toggleCcFilterNaming(event) {
    const value = event.currentTarget.checked;
    form = { ...form, ccFilterNaming: value };
    // Legacy: optimistis, error diabaikan.
    fetch("/api/settings", json("PATCH", { ccFilterNaming: value })).catch(() => {});
  }
  function toggleOneM(event) {
    const enabled = event.currentTarget.checked;
    const mappings = { ...form.claudeMappings };
    for (const m of tool?.defaultModels || []) {
      if (mappings[m.alias]) mappings[m.alias] = withContextMarker(mappings[m.alias], enabled);
    }
    form = { ...form, oneMContext: enabled, claudeMappings: mappings };
  }

  // ─── Daftar model (droid/opencode/cowork/pi) ────────────────────────
  function addModel() {
    const value = modelInput.trim();
    if (!value || form.models.includes(value)) return;
    const models = [...form.models, value];
    if (toolId === "pi") {
      form = {
        ...form,
        models,
        modelCaps: { ...form.modelCaps, [value]: form.modelCaps[value] || capsFromModelInfo(modelInfo[value]) },
      };
    } else if (toolId === "opencode") {
      form = { ...form, models, activeModel: form.activeModel || value };
      saveOpenCodeModels(models);
    } else {
      form = { ...form, models };
    }
    modelInput = "";
  }
  function removeModel(value) {
    if (toolId === "opencode") {
      removeOpenCodeModel(value);
      return;
    }
    const modelCaps = { ...form.modelCaps };
    delete modelCaps[value];
    form = { ...form, models: form.models.filter((m) => m !== value), modelCaps };
  }

  // OpenCode: tambah/hapus/clear-active langsung ke server seperti
  // legacy (saveModels saat modal ditutup, DELETE ?model=, PATCH
  // clearActiveModel).
  async function saveOpenCodeModels(models) {
    try {
      const validActive = models.includes(form.activeModel) ? form.activeModel : models[0] || "";
      await req(
        endpoint,
        json("POST", {
          baseUrl: effectiveBaseUrl(),
          apiKey: keyToUseFor(toolId, form.apiKey, apiKeys, cloudEnabled),
          models,
          activeModel: validActive,
          subagentModel: form.subagentModel,
        })
      );
      await loadStatus();
    } catch {
      /* legacy: diam */
    }
  }
  async function removeOpenCodeModel(model) {
    try {
      await req(`${endpoint}?model=${encodeURIComponent(model)}`, { method: "DELETE" });
      form = {
        ...form,
        models: form.models.filter((m) => m !== model),
        activeModel: form.activeModel === model ? "" : form.activeModel,
      };
      await loadStatus();
    } catch {
      /* legacy: diam */
    }
  }
  async function toggleOpenCodeActive(model) {
    if (model === form.activeModel) {
      try {
        await req(endpoint, json("PATCH", { clearActiveModel: true }));
        form = { ...form, activeModel: "" };
        await loadStatus();
      } catch {
        /* legacy: diam */
      }
    } else {
      form = { ...form, activeModel: model };
    }
  }

  // ─── Pi caps ────────────────────────────────────────────────────────
  function setPiCap(modelId, key, value) {
    form = {
      ...form,
      modelCaps: {
        ...form.modelCaps,
        [modelId]: {
          ...PI_DEFAULT_CAPS,
          ...form.modelCaps[modelId],
          [key]: sanitizeCap(value, PI_DEFAULT_CAPS[key], PI_CAP_LIMITS[key]),
        },
      },
    };
  }
  function setPiInput(modelId, mode) {
    form = {
      ...form,
      modelCaps: {
        ...form.modelCaps,
        [modelId]: { ...piModelCaps(form.modelCaps[modelId]), input: mode === "text+image" ? ["text", "image"] : ["text"] },
      },
    };
  }
  function setPiReasoning(modelId, enabled) {
    form = {
      ...form,
      modelCaps: { ...form.modelCaps, [modelId]: { ...piModelCaps(form.modelCaps[modelId]), reasoning: enabled } },
    };
  }
  function togglePiThinkingLevel(modelId, level) {
    const caps = piModelCaps(form.modelCaps[modelId]);
    const supported = caps.thinkingLevels ?? PI_DEFAULT_THINKING_LEVELS;
    const next = supported.includes(level) ? supported.filter((l) => l !== level) : [...supported, level];
    if (next.length === 0) return; // minimal satu level (legacy)
    form = {
      ...form,
      modelCaps: {
        ...form.modelCaps,
        [modelId]: { ...caps, thinkingLevels: PI_THINKING_LEVELS.filter((l) => next.includes(l)) },
      },
    };
  }
  async function addAllPiModels() {
    busy = "add-all";
    message = null;
    try {
      // Pendekatan katalog /api/models terfilter provider aktif; legacy
      // memakai selectableModels (live catalog/no-auth/enabledModels) —
      // lihat catatan celah di laporan.
      const active = new Set(activeProviderIds);
      const values = modelCatalog
        .filter((m) => active.has(m.provider))
        .map((m) => m.value)
        .filter(Boolean);
      const unique = [...new Set(values)];
      if (unique.length === 0) {
        message = { ok: false, text: "Tidak ada model aktif yang ditemukan untuk ditambahkan." };
        return;
      }
      const modelCaps = { ...form.modelCaps };
      for (const id of unique) modelCaps[id] ||= capsFromModelInfo(modelInfo[id]);
      form = { ...form, models: [...new Set([...form.models, ...unique])], modelCaps };
    } finally {
      busy = "";
    }
  }

  // ─── Codex profiles ─────────────────────────────────────────────────
  async function addCodexProfile() {
    const name = aliasInput.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
    const model = profileModelInput.trim();
    if (!name || !model) return;
    busy = "codex-profile";
    try {
      await req("/api/cli-tools/codex-profiles", json("POST", { name, model }));
      aliasInput = "";
      profileModelInput = "";
      await fetchCodexProfiles();
    } catch (e) {
      message = { ok: false, text: e.message || "Gagal menambah model." };
    } finally {
      busy = "";
    }
  }
  async function deleteCodexProfile(name) {
    deletingProfile = name;
    try {
      await req("/api/cli-tools/codex-profiles", json("DELETE", { name }));
      await fetchCodexProfiles();
    } catch {
      /* legacy: diam */
    } finally {
      deletingProfile = null;
    }
  }
  function onProfileModelInput(event) {
    profileModelInput = event.currentTarget.value;
    const value = profileModelInput.trim();
    if (value) {
      const provider = value.includes("/") ? value.split("/")[0] : value;
      aliasInput = deriveProfileNameFromModel(provider, codexProfiles.map((p) => p.name));
    }
  }

  // ─── Hermes ─────────────────────────────────────────────────────────
  async function selectHermesProfile(name) {
    if (name === activeProfile) return;
    activeProfile = name;
    message = null;
    customBaseUrl = "";
    lastCurrentUrl = null;
    form = { ...form, audioEnabled: false, sttModel: "" };
    await loadStatus({ hydrate: true, profile: name });
  }
  async function applyHermesAll() {
    const url = effectiveBaseUrl();
    const isKnown =
      matchKnownEndpoint(url, { tunnelPublicUrl, tailscaleUrl }) ||
      readPresets().some((p) => stripSlash(p.baseUrl || "") === stripSlash(url));
    if (!isKnown) {
      message = {
        ok: false,
        text: `"${url}" bukan endpoint YurRouter. Pilih endpoint lokal, tunnel, Tailscale, atau endpoint YurRouter tersimpan sebelum menerapkan ke semua profil.`,
      };
      return;
    }
    busy = "apply-all";
    message = null;
    try {
      const data = await req(
        endpoint,
        json("POST", {
          applyToAll: true,
          baseUrl: url,
          apiKey: keyToUseFor(toolId, form.apiKey, apiKeys, cloudEnabled),
          model: form.model,
        })
      );
      if (data?.bulk) {
        rememberEndpoint(url, { tunnelPublicUrl, tailscaleUrl });
        const skipped = (data.results || []).filter((r) => r.status !== "updated");
        if (skipped.length === 0) {
          message = { ok: true, text: `Endpoint dan API key diterapkan ke ${data.updated} profil.` };
        } else {
          const detail = skipped.map((r) => `${r.profile} — ${r.reason || r.status}`).join("; ");
          message = {
            ok: data.updated > 0,
            text: `Diperbarui ${data.updated} profil, dilewati ${skipped.length}: ${detail}`,
          };
        }
        fetchHermesProfiles();
        await loadStatus();
      } else {
        message = { ok: false, text: data?.error || "Gagal menerapkan pengaturan." };
      }
    } catch (e) {
      message = { ok: false, text: e.message || "Gagal menerapkan pengaturan." };
    } finally {
      busy = "";
    }
  }
  function hermesProfileStatus(p) {
    if (p.hasYurRouter || (p.baseUrl && matchKnownEndpoint(p.baseUrl, { tunnelPublicUrl, tailscaleUrl })))
      return { label: "Terhubung", tone: "ok" };
    if (p.baseUrl) return { label: "Endpoint lain", tone: "info" };
    return { label: "Belum dikonfigurasi", tone: "warn" };
  }

  // ─── Cowork MCP ─────────────────────────────────────────────────────
  async function openMarketplace() {
    marketplaceOpen = true;
    if (mcpServers.length > 0) return;
    mcpLoading = true;
    mcpError = "";
    try {
      const data = await req("/api/cli-tools/cowork-mcp-registry");
      mcpServers = data.servers || [];
    } catch (e) {
      mcpError = e.message;
    } finally {
      mcpLoading = false;
    }
  }
  async function fetchMcpTools(server) {
    if (mcpToolsCache[server.url]) return;
    mcpToolsLoading = { ...mcpToolsLoading, [server.url]: true };
    try {
      const data = await req("/api/cli-tools/cowork-mcp-tools", json("POST", { url: server.url }));
      const tools = data.tools || [];
      const fallback = Array.isArray(server.toolNames) ? server.toolNames : [];
      const toolNames = tools.length > 0 ? tools.map((t) => t.name) : fallback;
      mcpToolsCache = {
        ...mcpToolsCache,
        [server.url]: { tools, requiresAuth: !!data.requiresAuth, error: data.error },
      };
      mcpToolSelection = {
        ...mcpToolSelection,
        [server.url]: Object.fromEntries(toolNames.map((t) => [t, true])),
      };
    } catch (e) {
      mcpToolsCache = { ...mcpToolsCache, [server.url]: { tools: [], error: e.message } };
    } finally {
      mcpToolsLoading = { ...mcpToolsLoading, [server.url]: false };
    }
  }
  function expandMcpServer(server) {
    if (mcpExpandedUrl === server.url) {
      mcpExpandedUrl = null;
      return;
    }
    mcpExpandedUrl = server.url;
    fetchMcpTools(server);
  }
  function confirmAddMcp(server) {
    const sel = mcpToolSelection[server.url] || {};
    const plugin = {
      name: server.slug || server.name,
      title: server.title,
      description: server.description,
      url: server.url,
      transport: server.transport,
      oauth: server.oauth,
      toolNames: Object.keys(sel).filter((t) => sel[t]),
    };
    if (!form.plugins.some((x) => x.name === plugin.name)) {
      form = { ...form, plugins: [...form.plugins, plugin] };
    }
    mcpExpandedUrl = null;
  }
  function addCustomMcp() {
    const name = addMcpForm.name.trim();
    if (!name || !addMcpForm.url.trim()) return;
    form = {
      ...form,
      customPlugins: [
        ...form.customPlugins.filter((x) => x.name !== name),
        { name, url: addMcpForm.url.trim(), transport: "sse", custom: true },
      ],
    };
    addMcpOpen = false;
  }

  // ─── Konfigurasi manual ─────────────────────────────────────────────
  // Saat tool tidak terdeteksi, BaseUrlSelect legacy tidak dirender
  // sehingga customBaseUrl tetap kosong (kecuali Cowork/Codex yang
  // mengisinya dari config yang ada) dan manual memakai fallback
  // getEffectiveBaseUrl tiap kartu. Saat terpasang, sama dengan Apply.
  function manualBaseUrl() {
    if (!status || status.installed) return effectiveBaseUrl();
    if (toolId === "cowork") return ensureV1(stripV1(currentBaseUrl));
    if (toolId === "codex" && currentBaseUrl) return ensureV1(currentBaseUrl);
    const localFallback = ["deepseek-tui", "jcode", "openclaw", "hermes", "grok-build"].includes(toolId);
    return ensureV1(localFallback ? localOrigin() : baseUrl || localOrigin());
  }
  function openManual() {
    copiedManualIndex = null;
    manualOpen = true;
    queueMicrotask(() => manualCloseBtn?.focus());
  }
  async function copyManual(content, index) {
    try {
      await navigator.clipboard.writeText(content);
      copiedManualIndex = index;
      setTimeout(() => (copiedManualIndex = null), 2000);
    } catch {
      /* salin gagal = abaikan */
    }
  }

  // ─── Combo Cowork ───────────────────────────────────────────────────
  function openCombo() {
    comboName = "";
    comboModels = [];
    comboNameError = "";
    comboError = "";
    comboEditIndex = null;
    comboOpen = true;
    queueMicrotask(() => comboNameInput?.focus());
  }
  function onComboNameInput(event) {
    // Prefix yang diketik manual dibuang; selalu ditempel saat simpan
    // (ComboFormModal legacy).
    comboName = stripCoworkComboPrefix(event.currentTarget.value);
    comboNameError = comboName ? validateCoworkComboName(comboName) : "";
  }
  function addComboModel(value) {
    if (value && !comboModels.includes(value)) comboModels = [...comboModels, value];
  }
  function commitComboEdit() {
    const trimmed = comboEditDraft.trim();
    if (trimmed && comboEditIndex !== null && trimmed !== comboModels[comboEditIndex]) {
      const next = [...comboModels];
      next[comboEditIndex] = trimmed;
      comboModels = next;
    }
    comboEditIndex = null;
  }
  async function createCombo() {
    comboNameError = validateCoworkComboName(comboName);
    if (comboNameError) return;
    const name = COWORK_COMBO_PREFIX + comboName.trim();
    comboSaving = true;
    comboError = "";
    try {
      // handleCreateCombo CoworkToolCard legacy: POST /api/combos,
      // sukses = combo ditambahkan ke daftar model terpilih + pesan.
      await req("/api/combos", json("POST", { name, models: comboModels }));
      if (!form.models.includes(name)) form = { ...form, models: [...form.models, name] };
      comboOpen = false;
      invalidateModelPickerData();
      message = { ok: true, text: `Combo "${name}" dibuat dan ditambahkan.` };
    } catch (e) {
      // Legacy: modal tetap terbuka, error tampil (di sini di dalam
      // modal supaya terlihat, bukan di belakangnya).
      comboError = e.message || "Gagal membuat combo.";
    } finally {
      comboSaving = false;
    }
  }

  onMount(() => {
    form = { ...form, ccFilterNaming: ccFilterNamingInitial };
    const syncPresets = () => {
      savedPresets = readPresets();
      // Preset yang baru tersimpan mengambil alih slot custom (legacy).
      if (endpointMode === "__custom__") {
        const typed = stripSlash(customEndpointInput);
        if (typed) {
          const match = savedPresets.find((p) => {
            const saved = stripSlash(p.baseUrl);
            return saved === typed || saved === ensureV1(typed);
          });
          if (match) endpointMode = `saved:${match.name}`;
        }
      }
    };
    const syncKeys = () => (savedKeys = readKeyPresets());
    syncPresets();
    syncKeys();
    const offPresets = subscribePresets(syncPresets);
    const offKeys = subscribeKeyPresets(syncKeys);
    loadStatus({ hydrate: true });
    if (toolId === "codex") fetchCodexProfiles();
    if (toolId === "hermes") fetchHermesProfiles();
    return () => {
      offPresets();
      offKeys();
    };
  });
</script>

<datalist id="cli-model-suggestions">
  {#each modelSuggestions as m (m)}<option value={m}></option>{/each}
</datalist>

{#snippet guideBlocks(blocks)}
  {#each blocks as block, i (i)}
    {#if block.kind === "code"}
      {#if block.label}<p class="yr-small guide-label">{block.label}</p>{/if}
      <div class="guide-code-row">
        <code class="guide-code">{block.code}</code>
        <button
          type="button" class="yr-btn ghost small yr-transition"
          aria-label="Salin perintah instalasi" onclick={() => copyText(block.code)}
        >
          <Icon name={copied === block.code ? "check" : "content_copy"} size={13} />
        </button>
      </div>
    {:else if block.kind === "verify"}
      <p class="yr-small">
        Setelah instalasi, jalankan <code>{block.command}</code> untuk verifikasi.
      </p>
    {:else}
      <p class="yr-small">
        {block.text}
        {#if block.href}
          <a href={block.href} target="_blank" rel="noreferrer">{block.linkText || block.href}</a>{block.suffix ? ` ${block.suffix}` : "."}
        {/if}
      </p>
    {/if}
  {/each}
{/snippet}

{#if checking && !status}
  <div class="yr-skeleton" aria-label="Memeriksa {tool.name}">
    <div class="yr-skeleton-line wide"></div>
    <div class="yr-skeleton-line"></div>
  </div>
{:else if status && !status.installed}
  <div class="yr-notice warn" role="alert">
    <Icon name="warning" size={16} />
    <div class="notice-main">
      <p class="notice-heading">
        {installGuide?.heading || `${tool.name} tidak terdeteksi lokal`}{status.error ? ` (${status.error})` : ""}
      </p>
      {#if installGuide?.inline?.length}
        {@render guideBlocks(installGuide.inline)}
      {/if}
      {#if installGuide?.manualNote}
        <p>
          Konfigurasi manual tetap tersedia bila YurRouter dipasang di server jarak jauh.
          Apply/reset menulis berkas config di server, jadi hanya tersedia bila tool terpasang
          di mesin yang sama dengan YurRouter.
        </p>
      {:else}
        <p>
          Apply/reset menulis berkas config di server, jadi hanya tersedia bila tool terpasang
          di mesin yang sama dengan YurRouter.
        </p>
      {/if}
      <div class="notice-actions">
        <button type="button" class="yr-btn ghost yr-transition" onclick={openManual}>
          <Icon name="content_copy" size={14} /> Konfigurasi Manual
        </button>
        {#if installGuide?.toggle?.length}
          <button
            type="button" class="yr-btn ghost yr-transition"
            aria-expanded={showInstallGuide}
            onclick={() => (showInstallGuide = !showInstallGuide)}
          >
            {showInstallGuide ? "Sembunyikan" : "Cara Install"}
          </button>
        {/if}
      </div>
    </div>
  </div>
  {#if showInstallGuide && installGuide?.toggle?.length}
    <div class="sub-box guide-box">
      <p class="sub-title">Panduan Instalasi</p>
      {@render guideBlocks(installGuide.toggle)}
    </div>
  {/if}
  {#if tool.notes?.length}
    <ul class="notes">
      {#each tool.notes as note (note.text)}<li>{note.text}</li>{/each}
    </ul>
  {/if}
{:else if status}
  {#if tool.notes?.length}
    <ul class="notes">
      {#each tool.notes as note (note.text)}<li>{note.text}</li>{/each}
    </ul>
  {/if}

  <div class="yr-form-grid">
    <div class="yr-field">
      <label for="cli-endpoint">Endpoint</label>
      <div class="inline-row">
        <select id="cli-endpoint" class="yr-select grow" value={endpointMode} onchange={onEndpointSelect}>
          {#each endpointOptions as opt (opt.value)}
            <option value={opt.value}>{opt.label}</option>
          {/each}
          {#if endpointCanSave}<option value="__save__">+ Simpan saat ini sebagai…</option>{/if}
        </select>
        {#if endpointIsSaved}
          <button type="button" class="yr-btn ghost small yr-transition" title="Hapus endpoint tersimpan" aria-label="Hapus endpoint tersimpan" onclick={deleteSavedEndpoint}>
            <Icon name="delete" size={14} />
          </button>
        {/if}
      </div>
      {#if endpointIsCustom}
        <input
          class="yr-input" type="text" placeholder="https://example.com/v1"
          value={customEndpointInput} oninput={onCustomEndpointInput} aria-label="URL endpoint kustom"
        />
      {/if}
      {#if currentBaseUrl}
        <span class="yr-hint">Saat ini: <code>{currentBaseUrl}</code></span>
      {/if}
    </div>

    <div class="yr-field">
      <label for="cli-apikey-select">API key</label>
      {#if noKeys}
        <span class="yr-hint box">
          {cloudEnabled ? "Belum ada API key — buat di menu Endpoint & Key." : "sk_yurrouter (bawaan)"}
        </span>
      {:else}
        <div class="inline-row">
          <select id="cli-apikey-select" class="yr-select grow" value={keyMode} onchange={onKeySelect}>
            {#each keyOptions as opt (opt.value)}
              <option value={opt.value}>{opt.label}</option>
            {/each}
            {#if keyCanSave}<option value="__save_key__">+ Simpan saat ini sebagai…</option>{/if}
          </select>
          {#if keyIsSaved}
            <button type="button" class="yr-btn ghost small yr-transition" title="Hapus key tersimpan" aria-label="Hapus key tersimpan" onclick={deleteSavedKey}>
              <Icon name="delete" size={14} />
            </button>
          {/if}
        </div>
        {#if keyIsCustom}
          <input
            class="yr-input" type="password" placeholder="sk-…" autocomplete="off"
            value={keyCustomMode ? keyCustomInput : form.apiKey}
            oninput={onCustomKeyInput} aria-label="Kunci API kustom"
          />
        {/if}
      {/if}
    </div>
  </div>

  {#if toolId === "claude"}
    <div class="yr-form-grid">
      {#each tool.defaultModels || [] as model (model.alias)}
        <div class="yr-field">
          <label for="cli-claude-{model.alias}">{model.name} ({model.alias})</label>
          <input
            id="cli-claude-{model.alias}" class="yr-input" type="text" placeholder="provider/model-id"
            list="cli-model-suggestions" value={form.claudeMappings[model.alias] || ""}
            oninput={(e) => (form = { ...form, claudeMappings: { ...form.claudeMappings, [model.alias]: e.currentTarget.value } })}
          />
        </div>
      {/each}
      <div class="yr-field">
        <label for="cli-claude-compact">Jendela auto-compact</label>
        <select
          id="cli-claude-compact" class="yr-select" value={form.autoCompactWindow}
          onchange={(e) => (form = { ...form, autoCompactWindow: e.currentTarget.value })}
        >
          {#each CLAUDE_CONTEXT_OPTIONS as opt (opt.label)}
            <option value={opt.value}>{opt.label}</option>
          {/each}
          {#if form.autoCompactWindow && !CLAUDE_CONTEXT_OPTIONS.some((o) => o.value === form.autoCompactWindow)}
            <option value={form.autoCompactWindow}>{form.autoCompactWindow}</option>
          {/if}
        </select>
      </div>
    </div>
    <label class="check-row">
      <input type="checkbox" checked={form.oneMContext} onchange={toggleOneM} />
      <span>
        Konteks 1M <code>[1m]</code> untuk semua model terpetakan
        <span class="yr-hint">Claude Code mengasumsikan jendela 200K tanpa marker ini. Hanya nyalakan untuk model yang benar-benar menerima 1M.</span>
      </span>
    </label>
    <label class="check-row">
      <input type="checkbox" checked={form.ccFilterNaming} onchange={toggleCcFilterNaming} />
      <span>
        Filter penamaan topik CC
        <span class="yr-hint">Mencegat request penamaan topik Claude Code dan menjawab lokal, menghemat token API.</span>
      </span>
    </label>
    <label class="check-row">
      <input
        type="checkbox" checked={form.exaMcpEnabled}
        onchange={(e) => (form = { ...form, exaMcpEnabled: e.currentTarget.checked })}
      />
      <span>
        Exa MCP (pencarian web)
        <span class="yr-hint">Menyuntikkan Exa MCP ke ~/.claude.json agar model non-Claude punya pencarian web. Restart Claude Code setelah Apply.</span>
      </span>
    </label>
  {:else if toolId === "hermes"}
    {#if hermesProfiles.length > 1}
      <div class="yr-field">
        <span class="yr-label">Profil Hermes</span>
        <div class="chip-row">
          {#each hermesProfiles as p (p.name)}
            {@const st = hermesProfileStatus(p)}
            <button
              type="button" class="profile-chip yr-transition" class:on={p.name === activeProfile}
              title={p.isDefault ? `Profil default — ${st.label}` : `${p.command} — ${st.label}`}
              onclick={() => selectHermesProfile(p.name)}
            >
              <span class="yr-tag {st.tone}">{st.label}</span>
              {p.displayName || p.name}
              {#if p.displayName && !p.isDefault}<code>{p.name}</code>{/if}
            </button>
          {/each}
        </div>
        <span class="yr-hint">
          Perintah: <code>{hermesProfiles.find((p) => p.name === activeProfile)?.command || "hermes"}</code>
          <button
            type="button" class="yr-btn ghost small yr-transition"
            onclick={() => copyText(hermesProfiles.find((p) => p.name === activeProfile)?.command || "hermes")}
          >
            <Icon name={copied ? "check" : "content_copy"} size={13} /> Salin
          </button>
        </span>
      </div>
    {/if}
    <div class="yr-field">
      <label for="cli-model">Model bawaan</label>
      <input
        id="cli-model" class="yr-input" type="text" placeholder="provider/model-id"
        list="cli-model-suggestions" bind:value={form.model}
      />
    </div>
    <label class="check-row">
      <input
        type="checkbox" checked={form.audioEnabled}
        onchange={(e) => (form = { ...form, audioEnabled: e.currentTarget.checked })}
      />
      <span>Transkripsi suara &amp; audio lewat YurRouter (per profil)</span>
    </label>
    {#if form.audioEnabled}
      <div class="yr-field">
        <label for="cli-stt-model">Model STT</label>
        <input
          id="cli-stt-model" class="yr-input" type="text" placeholder="provider/whisper-model-id"
          list="cli-model-suggestions" bind:value={form.sttModel}
        />
      </div>
    {/if}
    <div class="yr-form-grid">
      {#each tool.roles || [] as role (role.id)}
        <div class="yr-field">
          <label for="cli-hermes-{role.id}">{role.label}</label>
          <input
            id="cli-hermes-{role.id}" class="yr-input" type="text" placeholder="warisi bawaan"
            list="cli-model-suggestions" value={form.roleModels[role.id] || ""}
            oninput={(e) => (form = { ...form, roleModels: { ...form.roleModels, [role.id]: e.currentTarget.value } })}
          />
        </div>
      {/each}
    </div>
    <p class="yr-small">Role kosong mewarisi model default.</p>
  {:else if toolId === "grok-build"}
    <div class="yr-field">
      <label for="cli-model">Model utama</label>
      <input
        id="cli-model" class="yr-input" type="text" placeholder="provider/model-id"
        list="cli-model-suggestions" bind:value={form.model}
      />
      {#if status.settings?.model?.base_url}
        <span class="yr-hint">
          Saat ini: <code>{status.settings.model.base_url}</code> · {status.settings.model.model}
          {#if status.settings.model.context_window}
            · {(status.settings.model.context_window / 1000).toLocaleString()}K ctx
          {/if}
        </span>
      {/if}
    </div>
    <div class="yr-form-grid">
      {#each GROK_SUBAGENT_TYPES as type (type.id)}
        <div class="yr-field">
          <label for="cli-grok-{type.id}">Subagent {type.label}</label>
          <input
            id="cli-grok-{type.id}" class="yr-input" type="text" placeholder="warisi model utama"
            list="cli-model-suggestions" value={form.grokSubagents[type.id] || ""}
            oninput={(e) => (form = { ...form, grokSubagents: { ...form.grokSubagents, [type.id]: e.currentTarget.value } })}
          />
          <span class="yr-hint">{type.help}</span>
        </div>
      {/each}
    </div>
  {:else if ["droid", "opencode", "cowork", "pi"].includes(toolId)}
    <div class="yr-field">
      <span class="yr-label">Model{form.models.length ? ` (${form.models.length})` : ""}</span>
      {#if form.models.length === 0}
        <p class="yr-small">Belum ada model dipilih.</p>
      {:else if toolId === "pi"}
        <div class="pi-list">
          {#each form.models as modelId (modelId)}
            {@const caps = piModelCaps(form.modelCaps[modelId])}
            <div class="pi-row">
              <span class="pi-name" title={modelId}>{modelId}</span>
              <select
                class="yr-select compact" title="Jendela konteks" value={caps.contextWindow}
                onchange={(e) => setPiCap(modelId, "contextWindow", e.currentTarget.value)}
              >
                {#each capOptions(PI_CONTEXT_WINDOWS, caps.contextWindow) as n (n)}
                  <option value={n}>{formatTokens(n)} ctx</option>
                {/each}
              </select>
              <select
                class="yr-select compact" title="Token keluaran maks" value={caps.maxTokens}
                onchange={(e) => setPiCap(modelId, "maxTokens", e.currentTarget.value)}
              >
                {#each capOptions(PI_MAX_TOKENS, caps.maxTokens) as n (n)}
                  <option value={n}>{formatTokens(n)} out</option>
                {/each}
              </select>
              <select
                class="yr-select compact" title="Masukan model" value={piInputHasImage(caps) ? "text+image" : "text"}
                onchange={(e) => setPiInput(modelId, e.currentTarget.value)}
              >
                <option value="text">Teks</option>
                <option value="text+image">Teks+Vision</option>
              </select>
              <select
                class="yr-select compact" title="Dukungan thinking" value={caps.reasoning ? "on" : "off"}
                onchange={(e) => setPiReasoning(modelId, e.currentTarget.value === "on")}
              >
                <option value="off">Tanpa thinking</option>
                <option value="on">Thinking</option>
              </select>
              <button type="button" class="yr-btn ghost small yr-transition" aria-label="Hapus {modelId}" onclick={() => removeModel(modelId)}>
                <Icon name="close" size={13} />
              </button>
              {#if caps.reasoning}
                <span class="pi-levels">
                  <span class="yr-small">Level</span>
                  {#each PI_THINKING_LEVELS as level (level)}
                    {@const enabled = (caps.thinkingLevels ?? PI_DEFAULT_THINKING_LEVELS).includes(level)}
                    <button
                      type="button" class="level-chip yr-transition" class:on={enabled}
                      title={enabled ? `${level}: didukung` : `${level}: tidak didukung`}
                      onclick={() => togglePiThinkingLevel(modelId, level)}
                    >
                      {level}
                    </button>
                  {/each}
                </span>
              {/if}
            </div>
          {/each}
        </div>
      {:else}
        <div class="chip-row">
          {#each form.models as modelId (modelId)}
            <span class="model-chip" class:active={toolId === "opencode" && modelId === form.activeModel}>
              {#if toolId === "opencode"}
                <button
                  type="button" class="chip-main"
                  title={modelId === form.activeModel ? "Klik untuk menghapus model aktif" : "Klik untuk menjadikan aktif"}
                  onclick={() => toggleOpenCodeActive(modelId)}
                >
                  {modelId}
                </button>
              {:else}
                <span>{modelId}</span>
              {/if}
              <button type="button" class="chip-x" aria-label="Hapus {modelId}" onclick={() => removeModel(modelId)}>
                <Icon name="close" size={12} />
              </button>
            </span>
          {/each}
        </div>
        {#if toolId === "opencode"}
          <span class="yr-hint">
            {#if form.models.length > 0 && form.activeModel}
              Aktif: <strong>{form.activeModel}</strong>
            {:else if form.models.length > 0}
              Belum ada model aktif — klik chip untuk memilih.
            {/if}
          </span>
        {/if}
      {/if}
      <div class="inline-row">
        <input
          class="yr-input grow" type="text" placeholder="provider/model-id"
          list="cli-model-suggestions" bind:value={modelInput}
          aria-label="Tambah model"
          onkeydown={(e) => { if (e.key === "Enter") { e.preventDefault(); addModel(); } }}
        />
        <button type="button" class="yr-btn ghost yr-transition" disabled={!modelInput.trim()} onclick={addModel}>
          <Icon name="add" size={14} /> Tambah model
        </button>
        {#if toolId === "cowork"}
          <button
            type="button" class="yr-btn ghost yr-transition"
            disabled={!hasActiveProviders} onclick={openCombo}
          >
            + Combo
          </button>
        {/if}
        {#if toolId === "pi"}
          <button type="button" class="yr-btn ghost yr-transition" disabled={busy !== ""} onclick={addAllPiModels}>
            {busy === "add-all" ? "Menambah…" : "+ Tambah semua model aktif"}
          </button>
          {#if form.models.length > 0}
            <button
              type="button" class="yr-btn ghost yr-transition"
              onclick={() => (form = { ...form, models: [] })}
            >
              Hapus semua
            </button>
          {/if}
        {/if}
      </div>
    </div>

    {#if toolId === "opencode"}
      <div class="yr-field">
        <label for="cli-subagent">Model subagent</label>
        <input
          id="cli-subagent" class="yr-input" type="text"
          placeholder="provider/model-id (bawaan: model utama)"
          list="cli-model-suggestions" bind:value={form.subagentModel}
        />
      </div>
    {/if}

    {#if toolId === "cowork"}
      <div class="yr-field">
        <span class="yr-label">MCP</span>
        {#each form.plugins.filter((p) => p.name !== "exa") as p (p.name)}
          <div class="plugin-row">
            <span class="plugin-name">{p.title || p.name}</span>
            {#if p.oauth}<span class="yr-tag warn">OAuth</span>{/if}
            {#if Array.isArray(p.toolNames)}
              <span class="yr-small">
                {p.toolNames.slice(0, 6).join(", ")}{p.toolNames.length > 6 ? ` +${p.toolNames.length - 6}` : ""}
              </span>
            {/if}
            <span class="yr-spacer"></span>
            <button
              type="button" class="yr-btn ghost small yr-transition" aria-label="Hapus {p.name}"
              onclick={() => (form = { ...form, plugins: form.plugins.filter((x) => x.name !== p.name) })}
            >
              <Icon name="close" size={13} />
            </button>
          </div>
        {/each}
        {#each form.customPlugins as p (p.name)}
          <div class="plugin-row">
            <span class="plugin-name">{p.name}</span>
            <span class="yr-tag info">kustom</span>
            <span class="yr-small break">{p.url}</span>
            <span class="yr-spacer"></span>
            <button
              type="button" class="yr-btn ghost small yr-transition" aria-label="Hapus {p.name}"
              onclick={() => (form = { ...form, customPlugins: form.customPlugins.filter((x) => x.name !== p.name) })}
            >
              <Icon name="close" size={13} />
            </button>
          </div>
        {/each}
        {#if form.plugins.filter((p) => p.name !== "exa").length === 0 && form.customPlugins.length === 0}
          <p class="yr-small">Belum ada MCP ditambahkan.</p>
        {/if}
        <div class="inline-row">
          <button type="button" class="yr-btn ghost yr-transition" onclick={openMarketplace}>+ Jelajahi</button>
          <button
            type="button" class="yr-btn ghost yr-transition"
            onclick={() => { addMcpForm = { name: "", url: "" }; addMcpOpen = true; }}
          >
            + Kustom
          </button>
          <a class="yr-small" href="https://mcp.so" target="_blank" rel="noreferrer">Cari MCP →</a>
        </div>
        {#if addMcpOpen}
          <div class="sub-box">
            <p class="sub-title">Tambah MCP kustom</p>
            <div class="yr-form-grid">
              <div class="yr-field">
                <label for="cli-mcp-name">Nama</label>
                <input id="cli-mcp-name" class="yr-input" type="text" placeholder="my-mcp" bind:value={addMcpForm.name} />
              </div>
              <div class="yr-field">
                <label for="cli-mcp-url">URL SSE</label>
                <input id="cli-mcp-url" class="yr-input" type="text" placeholder="https://your-mcp-server.com/sse" bind:value={addMcpForm.url} />
              </div>
            </div>
            <div class="yr-form-actions">
              <button type="button" class="yr-btn primary yr-transition" onclick={addCustomMcp}>Tambah</button>
              <button type="button" class="yr-btn ghost yr-transition" onclick={() => (addMcpOpen = false)}>Batal</button>
            </div>
          </div>
        {/if}
        {#if marketplaceOpen}
          <div class="sub-box">
            <p class="sub-title">Jelajahi Marketplace MCP</p>
            <div class="inline-row">
              <input
                class="yr-input grow" type="search" placeholder="Cari nama atau deskripsi…"
                bind:value={mcpSearch} aria-label="Cari MCP"
              />
              <select class="yr-select compact" bind:value={mcpFilter} aria-label="Filter MCP">
                <option value="all">Semua</option>
                <option value="authless">Tanpa auth</option>
                <option value="oauth">OAuth</option>
              </select>
              <button type="button" class="yr-btn ghost small yr-transition" onclick={() => (marketplaceOpen = false)}>
                <Icon name="close" size={14} />
              </button>
            </div>
            {#if mcpError}<p class="form-note bad" role="alert">{mcpError}</p>{/if}
            {#if mcpLoading}
              <p class="yr-small">Memuat registry…</p>
            {:else if mcpFiltered.length === 0}
              <p class="yr-small">Tidak ada server yang cocok dengan filter.</p>
            {:else}
              <div class="mcp-list">
                {#each mcpFiltered as server (server.url)}
                  {@const added = form.plugins.some((p) => p.name === (server.slug || server.name))}
                  {@const expanded = mcpExpandedUrl === server.url}
                  {@const cache = mcpToolsCache[server.url]}
                  {@const sel = mcpToolSelection[server.url] || {}}
                  {@const toolKeys = Object.keys(sel)}
                  <div class="mcp-row">
                    <div class="inline-row">
                      <span class="plugin-name">{server.title}</span>
                      <span class="yr-tag {server.oauth ? 'warn' : 'ok'}">{server.oauth ? "OAuth" : "Tanpa auth"}</span>
                      {#if server.toolCount > 0}<span class="yr-small">{server.toolCount} tool</span>{/if}
                      <span class="yr-spacer"></span>
                      <button
                        type="button" class="yr-btn ghost small yr-transition" disabled={added}
                        onclick={() => expandMcpServer(server)}
                      >
                        {added ? "Ditambahkan" : expanded ? "Batal" : "+ Tambah"}
                      </button>
                    </div>
                    {#if server.description}<p class="yr-small">{server.description}</p>{/if}
                    {#if expanded}
                      {#if mcpToolsLoading[server.url]}
                        <p class="yr-small">Memeriksa tool server…</p>
                      {:else if cache?.requiresAuth}
                        <p class="yr-small">OAuth diperlukan. Tambahkan sekarang dan autentikasi setelah Apply; daftar tool ditemukan setelah koneksi pertama.</p>
                      {:else if cache?.error}
                        <p class="form-note bad">Pemeriksaan gagal: {cache.error}</p>
                      {:else if toolKeys.length === 0}
                        <p class="yr-small">Server tidak mengiklankan tool.</p>
                      {:else}
                        <p class="yr-small">
                          {Object.values(sel).filter(Boolean).length}/{toolKeys.length} tool aktif
                          <button
                            type="button" class="link-btn"
                            onclick={() => (mcpToolSelection = { ...mcpToolSelection, [server.url]: Object.fromEntries(toolKeys.map((t) => [t, true])) })}
                          >Semua</button>
                          ·
                          <button
                            type="button" class="link-btn"
                            onclick={() => (mcpToolSelection = { ...mcpToolSelection, [server.url]: Object.fromEntries(toolKeys.map((t) => [t, false])) })}
                          >Tidak ada</button>
                        </p>
                        <div class="mcp-tools">
                          {#each toolKeys as t (t)}
                            <label class="check-row small">
                              <input
                                type="checkbox" checked={!!sel[t]}
                                onchange={() => (mcpToolSelection = { ...mcpToolSelection, [server.url]: { ...sel, [t]: !sel[t] } })}
                              />
                              <span>{t}</span>
                            </label>
                          {/each}
                        </div>
                      {/if}
                      <div class="yr-form-actions">
                        <button type="button" class="yr-btn primary yr-transition" onclick={() => confirmAddMcp(server)}>
                          Konfirmasi tambah
                        </button>
                      </div>
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {/if}
      </div>

      <div class="yr-field">
        <span class="yr-label">Tools</span>
        <label class="check-row">
          <input
            type="checkbox" checked={form.plugins.some((p) => p.name === "exa")}
            onchange={(e) => {
              if (e.currentTarget.checked && exaDef)
                form = { ...form, plugins: [...form.plugins.filter((p) => p.name !== "exa"), exaDef] };
              else form = { ...form, plugins: form.plugins.filter((p) => p.name !== "exa") };
            }}
          />
          <span>
            Pencarian &amp; ambil web (Exa)
            <span class="yr-hint">Menggantikan WebSearch/WebFetch bawaan.</span>
          </span>
        </label>
        {#if browserDef}
          <label class="check-row">
            <input
              type="checkbox" checked={form.localPlugins.includes("browsermcp")}
              onchange={(e) => (form = { ...form, localPlugins: e.currentTarget.checked ? [...form.localPlugins, "browsermcp"] : form.localPlugins.filter((n) => n !== "browsermcp") })}
            />
            <span>Kontrol browser (Browser MCP)</span>
          </label>
        {/if}
        {#if Array.isArray(status.localStdioPlugins) && status.localStdioPlugins.filter((p) => p.name !== "browsermcp").length > 0}
          <span class="yr-label">Plugin lokal</span>
          {#each status.localStdioPlugins.filter((p) => p.name !== "browsermcp") as p (p.name)}
            <label class="check-row">
              <input
                type="checkbox" checked={form.localPlugins.includes(p.name)}
                onchange={(e) => (form = { ...form, localPlugins: e.currentTarget.checked ? [...form.localPlugins, p.name] : form.localPlugins.filter((n) => n !== p.name) })}
              />
              <span>{p.title || p.name}</span>
            </label>
          {/each}
          <p class="yr-small">Plugin lokal berjalan sebagai subprocess lewat <code>npx</code>. Butuh Node.js terpasang.</p>
        {/if}
      </div>
    {/if}
  {:else if toolId === "omp"}
    <p class="yr-small">
      Oh My Pi memakai discovery otomatis — semua model muncul di <code>/model</code> setelah Apply,
      tanpa memilih model di sini.
    </p>
  {:else}
    <div class="yr-field">
      <label for="cli-model">Model</label>
      <input
        id="cli-model" class="yr-input" type="text" placeholder="provider/model-id"
        list="cli-model-suggestions" bind:value={form.model}
      />
    </div>
    {#if toolId === "codex"}
      <div class="yr-field">
        <label for="cli-subagent">Model subagent</label>
        <input
          id="cli-subagent" class="yr-input" type="text"
          placeholder={form.model || "provider/model-id (bawaan: model utama)"}
          list="cli-model-suggestions" bind:value={form.subagentModel}
        />
      </div>
    {/if}
    {#if toolId === "openclaw"}
      {#each (status.agents || []).filter((a) => a.agentDir) as agent (agent.id)}
        <div class="yr-field">
          <label for="cli-agent-{agent.id}">Agent {agent.name || agent.id}</label>
          <input
            id="cli-agent-{agent.id}" class="yr-input" type="text"
            placeholder="bawaan ({form.model || 'provider/model-id'})"
            list="cli-model-suggestions" value={form.agentModels[agent.id] || ""}
            oninput={(e) => (form = { ...form, agentModels: { ...form.agentModels, [agent.id]: e.currentTarget.value } })}
          />
        </div>
      {/each}
    {/if}
  {/if}

  {#if message}
    <p class="form-note" class:bad={!message.ok} role="status">{message.text}</p>
  {/if}

  <div class="yr-form-actions">
    <button
      type="button" class="yr-btn primary yr-transition"
      disabled={busy !== "" || checking || !canApply} onclick={apply}
    >
      {busy === "apply" ? "Menerapkan…" : "Apply"}
    </button>
    {#if toolId === "hermes" && hermesProfiles.length > 1}
      <button
        type="button" class="yr-btn ghost yr-transition" disabled={busy !== ""}
        title="Atur endpoint dan API key di setiap profil yang terhubung ke YurRouter. Tiap profil mempertahankan modelnya."
        onclick={applyHermesAll}
      >
        {busy === "apply-all" ? "Menerapkan…" : "Apply ke semua profil"}
      </button>
    {/if}
    <button
      type="button" class="yr-btn ghost yr-transition"
      disabled={busy !== "" || checking || !canReset} onclick={reset}
    >
      {busy === "reset" ? "Mereset…" : "Reset"}
    </button>
    <button type="button" class="yr-btn ghost yr-transition" onclick={openManual}>
      <Icon name="content_copy" size={14} /> Konfigurasi Manual
    </button>
  </div>
  {#if toolId === "claude" && !hasActiveProviders}
    <p class="yr-small">Apply butuh provider aktif — sambungkan provider dulu di menu Providers.</p>
  {/if}

  {#if toolId === "codex"}
    <div class="sub-box">
      <p class="sub-title">
        Model tambahan{codexProfiles.length ? ` (${codexProfiles.length})` : ""}
      </p>
      <div class="inline-row">
        <input
          class="yr-input compact-input" type="text" placeholder="Alias (mis. claude)"
          bind:value={aliasInput} aria-label="Alias profil Codex"
          onkeydown={(e) => { if (e.key === "Enter") addCodexProfile(); }}
        />
        <input
          class="yr-input grow" type="text" placeholder="provider/model-id"
          list="cli-model-suggestions" value={profileModelInput}
          aria-label="Model profil Codex" oninput={onProfileModelInput}
          onkeydown={(e) => { if (e.key === "Enter") addCodexProfile(); }}
        />
        <button
          type="button" class="yr-btn ghost yr-transition"
          disabled={!aliasInput.trim() || !profileModelInput.trim() || busy !== ""}
          onclick={addCodexProfile}
        >
          {busy === "codex-profile" ? "Menambah…" : "Tambah"}
        </button>
      </div>
      {#if codexProfiles.length === 0}
        <p class="yr-small">Belum ada profil model tambahan.</p>
      {:else}
        <ul class="yr-list">
          {#each codexProfiles as p (p.name)}
            <li class="yr-list-row">
              <span class="yr-list-main">
                <strong>{p.name}</strong> · {p.model} · <code>{p.command}</code>
              </span>
              <button type="button" class="yr-btn ghost small yr-transition" onclick={() => copyText(p.command)}>
                <Icon name={copied === p.command ? "check" : "content_copy"} size={13} /> Salin
              </button>
              <button
                type="button" class="yr-btn ghost small yr-transition"
                disabled={deletingProfile === p.name} onclick={() => deleteCodexProfile(p.name)}
              >
                <Icon name="delete" size={13} /> Hapus
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
{/if}

{#if manualOpen}
  <div
    class="modal-backdrop" role="presentation"
    onclick={(e) => e.target === e.currentTarget && (manualOpen = false)}
    onkeydown={(e) => e.key === "Escape" && (manualOpen = false)}
  >
    <div class="modal-dialog wide" role="dialog" aria-modal="true" aria-label={manualConfigTitle(toolId, tool)}>
      <div class="modal-head">
        <h3>{manualConfigTitle(toolId, tool)}</h3>
        <button
          type="button" class="yr-btn ghost small yr-transition" aria-label="Tutup konfigurasi manual"
          bind:this={manualCloseBtn} onclick={() => (manualOpen = false)}
        >
          <Icon name="close" size={15} />
        </button>
      </div>
      <div class="modal-body">
        {#each manualConfigs as config, i (config.filename)}
          <div class="manual-config">
            <div class="manual-config-head">
              <span class="manual-filename">{config.filename}</span>
              <button
                type="button" class="yr-btn ghost small yr-transition"
                onclick={() => copyManual(config.content, i)}
              >
                <Icon name={copiedManualIndex === i ? "check" : "content_copy"} size={13} />
                {copiedManualIndex === i ? "Tersalin!" : "Salin"}
              </button>
            </div>
            <pre class="manual-pre">{config.content}</pre>
          </div>
        {/each}
      </div>
    </div>
  </div>
{/if}

{#if comboOpen}
  <div
    class="modal-backdrop" role="presentation"
    onclick={(e) => e.target === e.currentTarget && !comboSaving && (comboOpen = false)}
    onkeydown={(e) => e.key === "Escape" && !comboSaving && !comboPickerOpen && (comboOpen = false)}
  >
    <div class="modal-dialog" role="dialog" aria-modal="true" aria-label="Buat Combo Cowork">
      <div class="modal-head">
        <h3>Buat Combo Cowork</h3>
        <button
          type="button" class="yr-btn ghost small yr-transition" aria-label="Tutup buat combo"
          disabled={comboSaving} onclick={() => (comboOpen = false)}
        >
          <Icon name="close" size={15} />
        </button>
      </div>
      <div class="modal-body">
        <div class="yr-field">
          <label for="cli-combo-name">Nama Combo</label>
          <div class="combo-name-row">
            <span class="combo-prefix">{COWORK_COMBO_PREFIX}</span>
            <input
              id="cli-combo-name" class="yr-input combo-name-input" type="text" placeholder="my-combo"
              value={comboName} oninput={onComboNameInput} bind:this={comboNameInput}
              aria-invalid={!!comboNameError}
            />
          </div>
          {#if comboNameError}<span class="yr-hint bad">{comboNameError}</span>{/if}
          <span class="yr-hint">
            Otomatis diberi awalan "{COWORK_COMBO_PREFIX}". Hanya huruf, angka, -, _ dan . yang diizinkan.
          </span>
        </div>
        <div class="yr-field">
          <span class="yr-label">Model</span>
          {#if comboModels.length === 0}
            <p class="yr-small combo-empty">Belum ada model ditambahkan.</p>
          {:else}
            <div class="combo-models">
              {#each comboModels as model, i (i)}
                <div class="combo-model-row">
                  <span class="combo-model-num">{i + 1}</span>
                  {#if comboEditIndex === i}
                    <input
                      class="yr-input combo-edit-input" type="text" bind:value={comboEditDraft}
                      aria-label="Sunting model {i + 1}"
                      onblur={commitComboEdit}
                      onkeydown={(e) => {
                        if (e.key === "Enter") commitComboEdit();
                        if (e.key === "Escape") comboEditIndex = null;
                      }}
                    />
                  {:else}
                    <button
                      type="button" class="combo-model-name" title="Klik untuk edit"
                      onclick={() => { comboEditIndex = i; comboEditDraft = model; }}
                    >
                      {model}
                    </button>
                  {/if}
                  <button
                    type="button" class="yr-btn ghost small yr-transition" aria-label="Geser {model} ke atas"
                    disabled={i === 0} onclick={() => (comboModels = moveComboModel(comboModels, i, -1))}
                  >
                    <Icon name="arrow_upward" size={13} />
                  </button>
                  <button
                    type="button" class="yr-btn ghost small yr-transition" aria-label="Geser {model} ke bawah"
                    disabled={i === comboModels.length - 1}
                    onclick={() => (comboModels = moveComboModel(comboModels, i, 1))}
                  >
                    <Icon name="arrow_downward" size={13} />
                  </button>
                  <button
                    type="button" class="yr-btn ghost small yr-transition" aria-label="Hapus {model}"
                    onclick={() => (comboModels = comboModels.filter((_, idx) => idx !== i))}
                  >
                    <Icon name="close" size={13} />
                  </button>
                </div>
              {/each}
            </div>
          {/if}
          <button
            type="button" class="yr-btn ghost yr-transition combo-add"
            onclick={() => (comboPickerOpen = true)}
          >
            <Icon name="add" size={14} /> Tambah Model
          </button>
        </div>
        {#if comboError}<p class="form-note bad" role="alert">{comboError}</p>{/if}
        <div class="yr-form-actions">
          <button
            type="button" class="yr-btn ghost yr-transition" disabled={comboSaving}
            onclick={() => (comboOpen = false)}
          >
            Batal
          </button>
          <button
            type="button" class="yr-btn primary yr-transition"
            disabled={!comboName.trim() || !!comboNameError || comboSaving} onclick={createCombo}
          >
            {comboSaving ? "Menyimpan…" : "Buat"}
          </button>
        </div>
      </div>
    </div>
  </div>
  <ModelPicker
    open={comboPickerOpen}
    onClose={() => (comboPickerOpen = false)}
    title="Tambah Model ke Combo"
    selectedValues={comboModels}
    closeOnSelect={false}
    onSelect={(value) => addComboModel(value)}
    onDeselect={(value) => (comboModels = comboModels.filter((m) => m !== value))}
    onSelectBatch={(values) => values.forEach(addComboModel)}
    onDeselectBatch={(values) => (comboModels = comboModels.filter((m) => !values.includes(m)))}
  />
{/if}

<style>
  .notes {
    margin: 0 0 14px;
    padding-left: 18px;
    font-size: 12.5px;
    color: var(--color-text-muted);
    display: flex;
    flex-direction: column;
    gap: 4px;
    overflow-wrap: anywhere;
  }
  .inline-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .grow {
    flex: 1;
    min-width: min(200px, 100%);
  }
  .compact {
    width: auto;
    min-width: 0;
  }
  .compact-input {
    width: 160px;
    max-width: 100%;
  }
  .box {
    display: block;
    padding: 9px 12px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
  }
  .check-row {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    margin-top: 12px;
    font-size: 13.5px;
    cursor: pointer;
    min-width: 0;
  }
  .check-row input {
    margin-top: 2px;
    flex-shrink: 0;
  }
  .check-row .yr-hint {
    display: block;
  }
  .check-row.small {
    margin-top: 0;
    font-size: 12px;
    align-items: center;
  }
  .chip-row {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
    min-width: 0;
  }
  .model-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 6px 5px 11px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-pill);
    background: var(--color-bg);
    font-size: 12.5px;
    max-width: 100%;
    overflow-wrap: anywhere;
  }
  .model-chip.active {
    border-color: var(--color-brand-500);
    background: var(--yr-menu-settings-soft, var(--color-bg));
    font-weight: 600;
  }
  .chip-main {
    color: inherit;
    font: inherit;
    overflow-wrap: anywhere;
    text-align: left;
  }
  .chip-x {
    display: inline-flex;
    color: var(--color-text-muted);
    flex-shrink: 0;
  }
  .profile-chip {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 7px 11px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-pill);
    background: var(--color-bg);
    color: var(--color-text-main);
    font-size: 12.5px;
    max-width: 100%;
    flex-wrap: wrap;
  }
  .profile-chip.on {
    border-color: var(--color-brand-500);
    font-weight: 600;
  }
  .pi-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pi-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 7px;
    padding: 9px 11px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    min-width: 0;
  }
  .pi-name {
    flex: 1;
    min-width: min(160px, 100%);
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .pi-levels {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    width: 100%;
    padding-top: 7px;
    border-top: 1px solid var(--color-border-subtle);
  }
  .level-chip {
    padding: 3px 8px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-pill);
    background: var(--color-surface);
    color: var(--color-text-muted);
    font-size: 11px;
  }
  .level-chip.on {
    border-color: var(--color-brand-500);
    color: var(--color-text-main);
    font-weight: 600;
  }
  .plugin-row,
  .mcp-row {
    padding: 8px 11px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    margin-bottom: 7px;
    min-width: 0;
  }
  .plugin-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .plugin-name {
    font-weight: 600;
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .break {
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .sub-box {
    margin-top: 16px;
    padding: 13px 15px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    min-width: 0;
  }
  .sub-title {
    margin: 0 0 10px;
    font-weight: 650;
    font-size: 13.5px;
  }
  .mcp-list {
    max-height: 420px;
    overflow-y: auto;
    margin-top: 10px;
  }
  .mcp-tools {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr));
    gap: 5px 12px;
    max-height: 180px;
    overflow-y: auto;
    margin-top: 8px;
  }
  .link-btn {
    color: var(--color-brand-500);
    font-size: 12px;
    padding: 0 2px;
  }
  .form-note {
    margin: 12px 0 0;
    font-size: 13px;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }
  .form-note.bad {
    color: var(--color-danger);
  }
  code {
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .notice-main {
    flex: 1;
    min-width: 0;
  }
  .notice-heading {
    font-weight: 650;
    margin: 0 0 4px;
  }
  .notice-main p {
    margin: 4px 0;
  }
  .notice-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
  }
  .guide-box {
    margin-top: 0;
    margin-bottom: 14px;
  }
  .guide-label {
    margin: 8px 0 4px;
  }
  .guide-code-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 4px 0 8px;
    min-width: 0;
  }
  .guide-code {
    flex: 1;
    min-width: 0;
    padding: 8px 11px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    overflow-wrap: anywhere;
  }
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: rgba(10, 10, 10, 0.45);
  }
  .modal-dialog {
    width: min(560px, 100%);
    max-height: calc(100dvh - 40px);
    overflow-y: auto;
    padding: 18px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    color: var(--color-text-main);
    box-shadow: var(--shadow-soft);
  }
  .modal-dialog.wide {
    width: min(860px, 100%);
  }
  .modal-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
  }
  .modal-head h3 {
    margin: 0;
    font-size: 15px;
    overflow-wrap: anywhere;
  }
  .modal-body {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
  }
  .manual-config-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 7px;
  }
  .manual-filename {
    font-size: 13px;
    font-weight: 600;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .manual-pre {
    margin: 0;
    padding: 10px 12px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    font-size: 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 320px;
    overflow-y: auto;
  }
  .combo-name-row {
    display: flex;
    align-items: stretch;
    min-width: 0;
  }
  .combo-prefix {
    display: inline-flex;
    align-items: center;
    padding: 0 9px;
    border: 1px solid var(--color-border);
    border-right: none;
    border-radius: var(--yr-radius-md) 0 0 var(--yr-radius-md);
    background: var(--color-bg);
    color: var(--color-text-muted);
    font-family: monospace;
    font-size: 13px;
  }
  .combo-name-input {
    flex: 1;
    min-width: 0;
    border-radius: 0 var(--yr-radius-md) var(--yr-radius-md) 0;
    font-family: monospace;
  }
  .yr-hint.bad {
    color: var(--color-danger);
  }
  .combo-empty {
    padding: 14px;
    border: 1px dashed var(--color-border);
    border-radius: var(--yr-radius-md);
    text-align: center;
  }
  .combo-models {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 350px;
    overflow-y: auto;
  }
  .combo-model-row {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 4px 7px;
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    min-width: 0;
  }
  .combo-model-num {
    width: 16px;
    text-align: center;
    font-size: 10.5px;
    color: var(--color-text-muted);
    flex-shrink: 0;
  }
  .combo-model-name {
    flex: 1;
    min-width: 0;
    text-align: left;
    font-family: monospace;
    font-size: 12px;
    color: inherit;
    overflow-wrap: anywhere;
    padding: 4px 6px;
  }
  .combo-edit-input {
    flex: 1;
    min-width: 0;
    font-family: monospace;
    font-size: 12px;
  }
  .combo-add {
    width: 100%;
    justify-content: center;
    margin-top: 8px;
  }
</style>
