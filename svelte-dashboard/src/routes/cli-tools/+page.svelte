<script>
  // CLI Tools v2 — paritas halaman indeks legacy
  // (CLIToolsPageClient): grid tool + status dari
  // GET /api/cli-tools/all-statuses, bagian MITM Tools.
  // Katalog tool diimpor dari sumber tunggal yang sama
  // (src/shared/constants/cliTools.js, modul murni tanpa React).
  //
  // Klik kartu membuka panel detail di halaman ini: untuk tool
  // "guide" panduan langkahnya dirender penuh (substitusi
  // {{baseUrl}}/{{apiKey}}/{{model}} + salin, sama seperti
  // DefaultToolCard legacy). Untuk tool custom/env, panel
  // CliToolConfig menjalankan apply/reset per-tool setara kartu legacy
  // (POST/DELETE /api/cli-tools/<tool>-settings, payload per tool di
  // lib/cliTools.js), termasuk Konfigurasi Manual + panduan instalasi
  // per-tool dan buat combo dari kartu Cowork. Data pendukung sama
  // dengan ToolDetailClient legacy:
  // /api/providers?catalog=1, /api/settings, /api/tunnel/status,
  // /api/keys, ditambah /api/models + /api/models/alias untuk
  // saran/caps model. Katalog dipakai saran model: provider free
  // no-auth (opencode, devin-cli, pollinations) tidak punya baris
  // koneksi, jadi saran dari koneksi aktif saja menghilangkan mereka
  // (pola noAuth+deactivated lib/freeNoAuth.js).
  import { onMount, tick } from "svelte";
  import "../../lib/page.css";
  import EmptyState from "../../lib/components/EmptyState.svelte";
  import PageHeader from "../../lib/components/PageHeader.svelte";
  import Skeleton from "../../lib/components/Skeleton.svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import CliToolConfig from "../../lib/components/CliToolConfig.svelte";
  import { fetchKeys } from "../../lib/api.js";
  import { freeNoAuthModelKeys } from "../../lib/freeNoAuth.js";
  import { isConfigurableTool, maskKeyLabel } from "../../lib/cliTools.js";
  import {
    CLI_TOOLS,
    MITM_TOOLS,
  } from "../../../../src/shared/constants/cliTools.js";

  let loading = $state(true);
  let statuses = $state({});
  let statusError = $state("");
  let search = $state("");
  let selectedId = $state("");
  let apiKeys = $state([]);
  let selectedApiKey = $state("");
  let modelValue = $state("");
  let copiedField = $state("");
  let detailEl = $state(null);
  let cloudEnabled = $state(false);
  let cloudUrl = $state("");
  let ccFilterNaming = $state(false);
  let tunnelEnabled = $state(false);
  let tunnelPublicUrl = $state("");
  let tailscaleEnabled = $state(false);
  let tailscaleUrl = $state("");
  let activeProviderIds = $state([]);
  let modelSuggestions = $state([]);
  let modelCatalog = $state([]);
  let modelInfo = $state({});
  let contextLoaded = $state(false);

  const tools = Object.entries(CLI_TOOLS).map(([toolId, tool]) => ({ toolId, tool }));
  const mitmTools = Object.entries(MITM_TOOLS).map(([toolId, tool]) => ({ toolId, tool }));

  const visibleTools = $derived.by(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      ({ toolId, tool }) =>
        tool.name.toLowerCase().includes(q) ||
        toolId.toLowerCase().includes(q) ||
        (tool.description || "").toLowerCase().includes(q)
    );
  });
  const selected = $derived(tools.find((t) => t.toolId === selectedId) || null);
  const hasActiveProviders = $derived(activeProviderIds.length > 0);
  // getBaseUrl ToolDetailClient legacy.
  const detailBaseUrl = $derived.by(() => {
    if (tunnelEnabled && tunnelPublicUrl) return tunnelPublicUrl;
    if (cloudEnabled && cloudUrl) return cloudUrl;
    return typeof location !== "undefined" ? location.origin : "http://localhost:20129";
  });

  function statusOf(toolId, tool) {
    if (tool?.configType === "guide") return { label: "Panduan", tone: "info" };
    const status = statuses[toolId];
    if (!status) return { label: "Tidak diketahui", tone: "" };
    if (!status.installed) return { label: "Belum terpasang", tone: "" };
    if (status.hasYurRouter) return { label: "Terhubung", tone: "ok" };
    return { label: "Belum dikonfigurasi", tone: "warn" };
  }

  // replaceVars DefaultToolCard legacy: baseUrl dari getBaseUrl
  // (tunnel > cloud > origin) + /v1; key kosong jatuh ke sk_yurrouter
  // bila cloud mati, "your-api-key" bila cloud nyala.
  function replaceVars(text) {
    const keyToUse = selectedApiKey?.trim()
      ? selectedApiKey
      : !cloudEnabled
        ? "sk_yurrouter"
        : "your-api-key";
    const base = detailBaseUrl || "http://localhost:20129";
    const baseUrlWithV1 = base.endsWith("/v1") ? base : `${base}/v1`;
    return String(text)
      .replace(/\{\{baseUrl\}\}/g, baseUrlWithV1)
      .replace(/\{\{apiKey\}\}/g, keyToUse)
      .replace(/\{\{model\}\}/g, modelValue || "provider/model-id");
  }

  // canShowGuide + renderNotes DefaultToolCard legacy.
  function canShowGuide(tool) {
    if (tool.requiresExternalUrl && !cloudEnabled && !tunnelEnabled) return false;
    if (tool.requiresCloud && !cloudEnabled) return false;
    return true;
  }
  function visibleNotes(tool) {
    return (tool.notes || []).filter(
      (note) => !(note.type === "cloudCheck" && (cloudEnabled || tunnelEnabled))
    );
  }
  function noteTone(note) {
    // Persis legacy: warning = kuning, cloudCheck yang lolos filter
    // (tanpa cloud/tunnel) = merah, sisanya (termasuk type "error")
    // biru info.
    if (note.type === "warning") return "warn";
    if (note.type === "cloudCheck") return "error";
    return "info";
  }

  async function copyValue(text, field) {
    try {
      await navigator.clipboard.writeText(replaceVars(text));
      copiedField = field;
      setTimeout(() => (copiedField = ""), 2000);
    } catch {
      /* salin gagal = abaikan */
    }
  }

  async function selectTool(toolId) {
    selectedId = selectedId === toolId ? "" : toolId;
    if (selectedId) {
      await tick();
      detailEl?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function hideBrokenImage(event) {
    event.currentTarget.style.display = "none";
  }

  async function fetchJson(path) {
    const res = await fetch(path, { cache: "no-store" });
    if (!res.ok) throw new Error(`${path} (${res.status})`);
    return res.json();
  }

  onMount(async () => {
    try {
      const res = await fetch("/api/cli-tools/all-statuses", { cache: "no-store" });
      if (!res.ok) throw new Error(`Status tool gagal dimuat (${res.status})`);
      statuses = await res.json();
    } catch (e) {
      statusError = e.message || "Status tool gagal dimuat.";
    } finally {
      loading = false;
    }
    const [keys, settings, tunnel, providers, models, aliases] = await Promise.allSettled([
      fetchKeys(),
      fetchJson("/api/settings"),
      fetchJson("/api/tunnel/status"),
      fetchJson("/api/providers?catalog=1"),
      fetchJson("/api/models"),
      fetchJson("/api/models/alias"),
    ]);
    if (keys.status === "fulfilled") {
      apiKeys = keys.value;
      if (apiKeys.length > 0) selectedApiKey = apiKeys[0].key || "";
    }
    if (settings.status === "fulfilled") {
      cloudEnabled = settings.value.cloudEnabled || false;
      cloudUrl = settings.value.cloudUrl || "";
      ccFilterNaming = !!settings.value.ccFilterNaming;
    }
    if (tunnel.status === "fulfilled") {
      tunnelEnabled = !!(tunnel.value.tunnel?.enabled || tunnel.value.tunnel?.settingsEnabled);
      tunnelPublicUrl = tunnel.value.tunnel?.publicUrl || "";
      tailscaleEnabled = !!(tunnel.value.tailscale?.enabled || tunnel.value.tailscale?.settingsEnabled);
      tailscaleUrl = tunnel.value.tailscale?.tunnelUrl || "";
    }
    // Kunci model statis (id + alias) provider free no-auth yang
    // hidup; baris /api/models dikunci alias registry ("oc" dll).
    let noAuthModelKeys = new Set();
    if (providers.status === "fulfilled") {
      activeProviderIds = [
        ...new Set(
          (providers.value.connections || [])
            .filter((c) => c.isActive !== false)
            .map((c) => c.provider)
            .filter(Boolean)
        ),
      ];
      noAuthModelKeys = freeNoAuthModelKeys(
        providers.value.catalog,
        providers.value.connections
      );
    }
    const suggestions = new Set();
    if (models.status === "fulfilled") {
      const info = {};
      const catalog = [];
      for (const m of models.value.models || []) {
        const value = m.routedModel || m.fullModel;
        if (!value) continue;
        const entry = { ...(m.caps || {}), thinking_levels: m.thinking_levels };
        info[value] = entry;
        if (m.fullModel) info[m.fullModel] = entry;
        if (m.model && !info[m.model]) info[m.model] = entry;
        catalog.push({ value, provider: m.provider });
        if (activeProviderIds.includes(m.provider)) suggestions.add(value);
        // Free no-auth: model LLM statisnya ikut disarankan walau
        // tanpa koneksi (kind non-LLM, mis. systemone, tidak).
        else if (noAuthModelKeys.has(m.provider) && (!m.kind || m.kind === "llm")) {
          suggestions.add(value);
        }
      }
      modelInfo = info;
      modelCatalog = catalog;
    }
    if (aliases.status === "fulfilled") {
      for (const v of Object.values(aliases.value.aliases || {})) if (v) suggestions.add(v);
    }
    modelSuggestions = [...suggestions].sort();
    contextLoaded = true;
  });
</script>

<svelte:head><title>CLI Tools — YurRouter</title></svelte:head>

<PageHeader
  title="CLI Tools"
  lede="Hubungkan tool CLI/AI kamu ke YurRouter. Klik kartu untuk panduan atau konfigurasi apply/reset-nya."
  accent="cli"
  icon="terminal"
  eyebrow="Utilitas"
>
  {#snippet actions()}
    <label class="yr-search">
      <Icon name="search" size={15} />
      <input type="search" placeholder="Cari tool…" bind:value={search} aria-label="Cari tool" />
    </label>
  {/snippet}
</PageHeader>

{#if statusError}
  <div class="yr-notice warn" role="alert">
    <Icon name="warning" size={16} />
    <p>{statusError} Daftar tool tetap ditampilkan tanpa status.</p>
  </div>
{/if}

{#if loading}
  <Skeleton label="Memuat CLI tools" />
{:else}
  {#if visibleTools.length === 0}
    <EmptyState
      title="Tidak ada tool yang cocok"
      desc="Coba kata kunci lain."
      icon="search_off"
      accent="cli"
      compact
    >
      <button type="button" class="yr-btn ghost yr-transition" onclick={() => (search = "")}>
        Kosongkan pencarian
      </button>
    </EmptyState>
  {:else}
    <div class="tool-grid">
      {#each visibleTools as { toolId, tool } (toolId)}
        {@const s = statusOf(toolId, tool)}
        <button
          type="button"
          class="tool-card"
          class:selected={selectedId === toolId}
          aria-expanded={selectedId === toolId}
          onclick={() => selectTool(toolId)}
        >
          <span class="tool-icon">
            {#if tool.image}
              <img src={tool.image} alt="" width="32" height="32" loading="lazy" onerror={hideBrokenImage} />
            {:else}
              <Icon name="terminal" size={26} />
            {/if}
          </span>
          <span class="tool-main">
            <span class="tool-name">{tool.name}</span>
            <span class="yr-tag {s.tone}">{s.label}</span>
          </span>
          <span class="tool-chevron" class:open={selectedId === toolId}>
            <Icon name="expand_more" size={18} />
          </span>
        </button>
      {/each}
    </div>
  {/if}

  {#if selected}
    {@const { toolId, tool } = selected}
    {@const s = statusOf(toolId, tool)}
    {@const status = statuses[toolId]}
    <section class="yr-panel detail-panel" bind:this={detailEl} aria-label="Detail {tool.name}">
      <div class="yr-panel-head">
        {#if tool.image}
          <img class="detail-icon" src={tool.image} alt="" width="36" height="36" onerror={hideBrokenImage} />
        {/if}
        <div class="detail-title">
          <h2>{tool.name}</h2>
          <p class="yr-small">{tool.description}</p>
        </div>
        <span class="yr-spacer"></span>
        <span class="yr-tag {s.tone}">{s.label}</span>
        {#if tool.docsUrl}
          <a class="yr-btn ghost small yr-transition" href={tool.docsUrl} target="_blank" rel="noreferrer">
            Dokumentasi <Icon name="open_in_new" size={14} />
          </a>
        {/if}
        <button type="button" class="yr-btn ghost small yr-transition" aria-label="Tutup detail" onclick={() => (selectedId = "")}>
          <Icon name="close" size={15} />
        </button>
      </div>

      {#if tool.configType === "guide" && tool.guideSteps?.length}
        {#if visibleNotes(tool).length}
          <div class="guide-notes">
            {#each visibleNotes(tool) as note, i (i)}
              <div class="yr-notice {noteTone(note)}">
                <Icon name={note.type === "warning" ? "warning" : "info"} size={16} />
                <p>{note.text}</p>
              </div>
            {/each}
          </div>
        {/if}
        {#if canShowGuide(tool)}
        <ol class="guide-steps">
          {#each tool.guideSteps as item (item.step)}
            <li class="guide-step">
              <span class="guide-num" style="background:{tool.color || 'var(--color-brand-500)'}">{item.step}</span>
              <div class="guide-main">
                <p class="guide-title">{item.title}</p>
                {#if item.desc}<p class="yr-small">{item.desc}</p>{/if}
                {#if item.type === "apiKeySelector"}
                  <div class="yr-field guide-field">
                    <label for="cli-apikey">API key</label>
                    {#if apiKeys.length > 0}
                      <select id="cli-apikey" class="yr-select" bind:value={selectedApiKey}>
                        {#each apiKeys as k (k.id)}
                          <option value={k.key}>{k.name || maskKeyLabel(k.key)}</option>
                        {/each}
                      </select>
                    {:else}
                      <input id="cli-apikey" class="yr-input" type="password" placeholder="sk_yurrouter" autocomplete="off" bind:value={selectedApiKey} />
                      <span class="yr-hint">Belum ada API key — buat di menu Endpoint &amp; Key, atau pakai nilai bawaan bila key tidak diwajibkan.</span>
                    {/if}
                  </div>
                {/if}
                {#if item.type === "modelSelector"}
                  <div class="yr-field guide-field">
                    <label for="cli-model">Model</label>
                    <input id="cli-model" class="yr-input" type="text" placeholder="provider/model-id" list="cli-guide-models" bind:value={modelValue} />
                    <datalist id="cli-guide-models">
                      {#each modelSuggestions as m (m)}<option value={m}></option>{/each}
                    </datalist>
                  </div>
                {/if}
                {#if item.value}
                  <div class="guide-value-row">
                    <code class="guide-value">{replaceVars(item.value)}</code>
                    {#if item.copyable}
                      <button
                        type="button"
                        class="yr-btn ghost small yr-transition"
                        aria-label="Salin nilai langkah {item.step}"
                        onclick={() => copyValue(item.value, `${item.step}-${item.title}`)}
                      >
                        <Icon name={copiedField === `${item.step}-${item.title}` ? "check" : "content_copy"} size={14} />
                      </button>
                    {/if}
                  </div>
                {/if}
              </div>
            </li>
          {/each}
        </ol>
        {#if tool.codeBlock}
          <div class="guide-codeblock">
            <div class="guide-codeblock-head">
              <span class="guide-codeblock-lang">{tool.codeBlock.language}</span>
              <button
                type="button"
                class="yr-btn ghost small yr-transition"
                onclick={() => copyValue(tool.codeBlock.code, "codeblock")}
              >
                <Icon name={copiedField === "codeblock" ? "check" : "content_copy"} size={13} />
                {copiedField === "codeblock" ? "Tersalin!" : "Salin"}
              </button>
            </div>
            <pre class="guide-codeblock-pre">{replaceVars(tool.codeBlock.code)}</pre>
          </div>
        {/if}
        {/if}
      {:else if isConfigurableTool(toolId) && !contextLoaded}
        <Skeleton label="Memuat konfigurasi {tool.name}" />
      {:else if isConfigurableTool(toolId)}
        {#key toolId}
          <CliToolConfig
            {toolId}
            {tool}
            {apiKeys}
            {cloudEnabled}
            {cloudUrl}
            {tunnelEnabled}
            {tunnelPublicUrl}
            {tailscaleEnabled}
            {tailscaleUrl}
            baseUrl={detailBaseUrl}
            {hasActiveProviders}
            {activeProviderIds}
            {modelSuggestions}
            {modelCatalog}
            {modelInfo}
            ccFilterNamingInitial={ccFilterNaming}
            onStatus={(data) => (statuses = { ...statuses, [toolId]: data })}
          />
        {/key}
      {/if}
    </section>
  {/if}

  <h2 class="mitm-head"><Icon name="shield_lock" size={17} /> MITM Tools</h2>
  <div class="tool-grid">
    {#each mitmTools as { toolId, tool } (toolId)}
      <a class="tool-card" href="/v2/mitm/">
        <span class="tool-icon">
          {#if tool.image}
            <img src={tool.image} alt="" width="32" height="32" loading="lazy" onerror={hideBrokenImage} />
          {:else}
            <Icon name="terminal" size={26} />
          {/if}
        </span>
        <span class="tool-main">
          <span class="tool-name-row">
            <span class="tool-name">{tool.name}</span>
            <span class="yr-tag info">MITM</span>
          </span>
          <span class="tool-desc">{tool.description}</span>
        </span>
        <span class="tool-chevron side"><Icon name="expand_more" size={18} /></span>
      </a>
    {/each}
  </div>
{/if}

<style>
  .tool-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr));
    gap: 12px;
    margin-bottom: 20px;
  }
  .tool-card {
    display: flex;
    align-items: center;
    gap: 12px;
    text-align: left;
    padding: 14px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-soft);
    color: var(--color-text-main);
    min-width: 0;
    text-decoration: none;
  }
  .tool-card:hover {
    border-color: var(--color-brand-400);
  }
  .tool-card.selected {
    border-color: var(--color-brand-500);
  }
  .tool-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    flex-shrink: 0;
    color: var(--color-text-muted);
  }
  .tool-icon img {
    width: 32px;
    height: 32px;
    object-fit: contain;
    border-radius: 8px;
  }
  .tool-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 5px;
  }
  .tool-name-row {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  .tool-name {
    font-weight: 600;
    font-size: 14px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }
  .tool-desc {
    font-size: 12px;
    color: var(--color-text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }
  .tool-chevron {
    display: inline-flex;
    color: var(--color-text-muted);
    flex-shrink: 0;
    transition: transform var(--yr-anim-fast, 150ms) ease;
  }
  .tool-chevron.open {
    transform: rotate(180deg);
  }
  .tool-chevron.side {
    transform: rotate(-90deg);
  }
  .detail-panel {
    scroll-margin-top: 12px;
  }
  .detail-icon {
    width: 36px;
    height: 36px;
    object-fit: contain;
    border-radius: 8px;
  }
  .detail-title {
    min-width: 0;
  }
  .detail-title h2 {
    overflow-wrap: anywhere;
  }
  .detail-title p {
    margin: 2px 0 0;
    overflow-wrap: anywhere;
  }
  .guide-steps {
    list-style: none;
    margin: 18px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .guide-step {
    display: flex;
    gap: 14px;
    align-items: flex-start;
  }
  .guide-num {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    color: #fff;
    font-size: 13px;
    font-weight: 700;
    flex-shrink: 0;
  }
  .guide-main {
    flex: 1;
    min-width: 0;
  }
  .guide-title {
    margin: 4px 0 2px;
    font-weight: 600;
    font-size: 14px;
  }
  .guide-main .yr-small {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .guide-field {
    margin-top: 10px;
    max-width: 420px;
  }
  .guide-value-row {
    display: flex;
    gap: 8px;
    align-items: center;
    margin-top: 10px;
    flex-wrap: wrap;
  }
  .guide-value {
    flex: 1;
    min-width: min(220px, 100%);
    padding: 9px 12px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .guide-notes {
    margin-top: 16px;
  }
  .guide-notes .yr-notice {
    margin-bottom: 9px;
  }
  .guide-notes .yr-notice.info {
    border: 1px solid var(--color-border-subtle);
    background: var(--color-bg);
    color: var(--color-text-muted);
  }
  .guide-codeblock {
    margin-top: 18px;
  }
  .guide-codeblock-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 7px;
  }
  .guide-codeblock-lang {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--color-text-muted);
  }
  .guide-codeblock-pre {
    margin: 0;
    padding: 13px 15px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    font-size: 12.5px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    overflow-x: auto;
  }
  .mitm-head {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 15px;
    font-weight: 650;
    margin: 4px 0 12px;
  }
</style>
