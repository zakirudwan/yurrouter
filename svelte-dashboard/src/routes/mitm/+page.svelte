<script>
  // MITM v2 — API yang sama dengan MitmPageClient + MitmServerCard +
  // MitmToolCard legacy: GET/POST/PATCH/DELETE
  // /api/cli-tools/antigravity-mitm, GET/PUT
  // /api/cli-tools/antigravity-mitm/alias, GET /api/keys,
  // GET /api/settings. Pemetaan model: input manual + tombol Pilih
  // membuka pemilih model bersama (port ModelSelectModal legacy),
  // sama seperti kartu MITM legacy. TOOL_HOSTS disalin manual karena sumbernya
  // CommonJS (src/shared/constants/mitmToolHosts.js) — sinkronkan bila
  // berubah. Kata sandi sudo hanya di memori sesaat, tidak disimpan.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import ModelPicker from "../../lib/components/ModelPicker.svelte";
  import { MITM_TOOLS } from "../../../../src/shared/constants/cliTools.js";

  async function req(path, options = {}) {
    let res;
    try {
      res = await fetch(path, { cache: "no-store", ...options });
    } catch {
      const err = new Error("Tidak bisa menjangkau server. Periksa koneksi lalu coba lagi.");
      err.status = 0;
      throw err;
    }
    const data = await res.json().catch(() => null);
    if (res.status === 401) {
      const err = new Error("Sesi berakhir. Masuk lagi untuk melanjutkan.");
      err.status = 401;
      throw err;
    }
    if (!res.ok) {
      const err = new Error(data?.error || `Permintaan gagal (${res.status})`);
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

  const DEFAULT_BASE = "http://localhost:20129";
  const TOOL_HOSTS = {
    antigravity: ["daily-cloudcode-pa.googleapis.com", "cloudcode-pa.googleapis.com"],
    copilot: ["api.individual.githubcopilot.com"],
    kiro: ["runtime.us-east-1.kiro.dev", "q.us-east-1.amazonaws.com", "codewhisperer.us-east-1.amazonaws.com"],
    cursor: ["api2.cursor.sh"],
  };
  const tools = Object.entries(MITM_TOOLS);

  let status = $state(null);
  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let notice = $state("");
  let apiKeys = $state([]);
  let cloudEnabled = $state(false);
  let pickerTarget = $state(null); // { toolId, alias, name }
  let expandedTool = $state(null);
  let mappings = $state({});
  let toolWarnings = $state({});
  let toolBusy = $state({});
  let baseUrl = $state(DEFAULT_BASE);
  let selectedApiKey = $state("");
  let serverBusy = $state(false);
  let actionError = $state("");
  let pendingSudo = $state(null); // { kind: "server"|"dns", action, toolId? }
  let sudoPassword = $state("");
  let sudoError = $state("");
  let port443 = $state(null); // { owner, password }

  const isWin = $derived(status?.isWin === true);
  const isAdmin = $derived(status?.isAdmin !== false);
  const canRunWithoutPassword = $derived(
    isWin || status?.hasCachedPassword || status?.needsSudoPassword === false
  );

  async function fetchStatus() {
    const data = await req("/api/cli-tools/antigravity-mitm");
    status = data;
    if (data.mitmRouterBaseUrl) baseUrl = data.mitmRouterBaseUrl;
  }

  async function load() {
    loading = true;
    error = "";
    try {
      await fetchStatus();
    } catch (e) {
      status = { running: false, certExists: false, dnsStatus: {} };
      error = e.message || "Gagal memuat status MITM.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
    req("/api/keys")
      .then((data) => {
        apiKeys = data.keys || [];
        if (!selectedApiKey && apiKeys[0]?.key) selectedApiKey = apiKeys[0].key;
      })
      .catch(() => {});
    req("/api/settings")
      .then((data) => (cloudEnabled = data.cloudEnabled || false))
      .catch(() => {});
  }

  async function doServerAction(action, password, forceKillPort443 = false) {
    serverBusy = true;
    actionError = "";
    notice = "";
    try {
      if (action === "trust-cert") {
        await req(
          "/api/cli-tools/antigravity-mitm",
          json("PATCH", { action: "trust-cert", sudoPassword: password })
        );
      } else if (action === "start") {
        const keyToUse =
          selectedApiKey.trim() ||
          (apiKeys.length > 0 ? apiKeys[0].key : null) ||
          (!cloudEnabled ? "sk_yurrouter" : null);
        await req(
          "/api/cli-tools/antigravity-mitm",
          json("POST", {
            apiKey: keyToUse,
            sudoPassword: password,
            mitmRouterBaseUrl: baseUrl.trim() || DEFAULT_BASE,
            forceKillPort443,
          })
        );
      } else {
        await req("/api/cli-tools/antigravity-mitm", json("DELETE", { sudoPassword: password }));
      }
      pendingSudo = null;
      sudoPassword = "";
      port443 = null;
      notice =
        action === "start"
          ? "Server MITM berjalan. Aktifkan DNS per tool di bawah."
          : action === "stop"
            ? "Server MITM dihentikan."
            : "Sertifikat dipercaya.";
      await fetchStatus();
    } catch (e) {
      if (e.data?.code === "PORT_443_BUSY" && e.data?.portOwner) {
        pendingSudo = null;
        sudoPassword = "";
        port443 = { owner: e.data.portOwner, password };
        return;
      }
      actionError = e.message || `Aksi ${action} server MITM gagal.`;
    } finally {
      serverBusy = false;
    }
  }

  function handleServerAction(action) {
    actionError = "";
    if (!status) return;
    if (canRunWithoutPassword) doServerAction(action, "");
    else {
      pendingSudo = { kind: "server", action };
      sudoError = "";
    }
  }

  async function doDnsAction(tool, action, password) {
    toolBusy = { ...toolBusy, [tool.id]: true };
    toolWarnings = { ...toolWarnings, [tool.id]: "" };
    actionError = "";
    try {
      const data = await req(
        "/api/cli-tools/antigravity-mitm",
        json("PATCH", { tool: tool.id, action, sudoPassword: password })
      );
      if (action === "enable") {
        toolWarnings = {
          ...toolWarnings,
          [tool.id]: `Restart ${tool.name} untuk menerapkan perubahan.`,
        };
      }
      pendingSudo = null;
      sudoPassword = "";
      if (data?.dnsStatus) status = { ...status, dnsStatus: data.dnsStatus };
      else await fetchStatus();
    } catch (e) {
      actionError = e.message || "Gagal mengubah DNS.";
    } finally {
      toolBusy = { ...toolBusy, [tool.id]: false };
    }
  }

  function handleDnsToggle(tool) {
    if (!status?.running) return;
    const action = status.dnsStatus?.[tool.id] ? "disable" : "enable";
    if (canRunWithoutPassword) doDnsAction(tool, action, "");
    else {
      pendingSudo = { kind: "dns", action, toolId: tool.id };
      sudoError = "";
    }
  }

  function confirmSudo(event) {
    event.preventDefault();
    if (!sudoPassword.trim()) {
      sudoError = "Kata sandi sudo wajib diisi.";
      return;
    }
    const pending = pendingSudo;
    if (!pending) return;
    if (pending.kind === "server") doServerAction(pending.action, sudoPassword);
    else {
      const tool = MITM_TOOLS[pending.toolId];
      if (tool) doDnsAction(tool, pending.action, sudoPassword);
    }
  }

  function closeSudo() {
    if (serverBusy) return;
    pendingSudo = null;
    sudoPassword = "";
    sudoError = "";
  }

  async function loadMappings(toolId) {
    try {
      const data = await req(`/api/cli-tools/antigravity-mitm/alias?tool=${encodeURIComponent(toolId)}`);
      if (Object.keys(data.aliases || {}).length > 0) {
        mappings = { ...mappings, [toolId]: data.aliases };
      }
    } catch {
      /* sama seperti legacy: abaikan */
    }
  }

  function toggleTool(toolId) {
    expandedTool = expandedTool === toolId ? null : toolId;
    if (expandedTool === toolId) loadMappings(toolId);
  }

  async function saveMappings(toolId, next) {
    mappings = { ...mappings, [toolId]: next };
    try {
      await req(
        "/api/cli-tools/antigravity-mitm/alias",
        json("PUT", { tool: toolId, mappings: next })
      );
    } catch (e) {
      actionError = e.message || "Gagal menyimpan pemetaan model.";
    }
  }

  function mappingValue(toolId, alias) {
    return mappings[toolId]?.[alias] || "";
  }
  function setMapping(toolId, alias, value) {
    mappings = { ...mappings, [toolId]: { ...(mappings[toolId] || {}), [alias]: value } };
  }
  function commitMapping(toolId, alias, value) {
    saveMappings(toolId, { ...(mappings[toolId] || {}), [alias]: value });
  }

  onMount(load);
</script>

<svelte:head><title>MITM — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">MITM</h1>
    <p class="yr-lede">
      Sadap request IDE lewat proxy MITM lokal supaya bisa diarahkan ke provider/model YurRouter
      mana pun.
    </p>
  </div>
  <div class="yr-head-actions">
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
  </div>
</header>

<div class="yr-notice warn" role="alert">
  <Icon name="warning" size={16} />
  <p>
    MITM menyadap trafik HTTPS tool IDE (Antigravity, GitHub Copilot, Kiro) lewat CA lokal untuk
    mengalihkan request ke provider kamu. Bisa melanggar ToS → akun diban. Risiko ditanggung
    sendiri.
  </p>
</div>

{#if loading && !status}
  <div class="yr-skeleton" aria-label="Memuat MITM">
    <div class="yr-skeleton-line wide"></div>
    <div class="yr-skeleton-line"></div>
    <div class="yr-skeleton-line narrow"></div>
  </div>
{:else if errorStatus === 401}
  <div class="yr-empty">
    <p class="yr-empty-title">{error}</p>
    <a class="yr-btn primary yr-transition" href="/login">Masuk lagi</a>
  </div>
{:else}
  {#if error}
    <div class="yr-notice error" role="alert">
      <Icon name="warning" size={16} />
      <p>{error}</p>
    </div>
  {/if}
  {#if actionError}
    <div class="yr-notice error" role="alert">
      <Icon name="warning" size={16} />
      <p>{actionError}</p>
    </div>
  {/if}
  {#if notice}
    <div class="yr-notice ok" role="status">
      <Icon name="check_circle" size={16} />
      <p>{notice}</p>
    </div>
  {/if}

  <section class="yr-panel" aria-label="Server MITM">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-console-soft);color:var(--yr-menu-console)">
        <Icon name="shield_lock" size={16} />
      </span>
      <h2>Server MITM</h2>
      <span class="yr-tag {status?.running ? 'ok' : ''}">
        <span class="yr-dot"></span>{status?.running ? "Berjalan" : "Berhenti"}
      </span>
      <span class="yr-spacer"></span>
      <span class="yr-tag {status?.certExists ? 'ok' : ''}">Cert {status?.certExists ? "ada" : "belum"}</span>
      <span class="yr-tag {status?.certTrusted ? 'ok' : ''}">Trusted {status?.certTrusted ? "ya" : "belum"}</span>
      <span class="yr-tag {status?.running ? 'ok' : ''}">Server {status?.running ? "jalan" : "mati"}</span>
    </div>

    <div class="explain">
      <p>
        <strong>Tujuan:</strong> pakai Antigravity IDE &amp; GitHub Copilot dengan provider/model
        YurRouter apa pun.
      </p>
      <p>
        <strong>Cara kerja:</strong> request IDE → DNS dialihkan ke localhost:443 → proxy MITM
        menyadap → YurRouter → respons kembali ke IDE.
      </p>
    </div>

    <div class="yr-form-grid">
      <div class="yr-field">
        <label for="mitm-base-url">Base URL YurRouter</label>
        <input
          id="mitm-base-url"
          class="yr-input"
          bind:value={baseUrl}
          placeholder={DEFAULT_BASE}
          disabled={status?.running}
        />
      </div>
      {#if !status?.running}
        <div class="yr-field">
          <label for="mitm-api-key">API Key</label>
          <input
            id="mitm-api-key"
            class="yr-input"
            list="mitm-api-keys"
            bind:value={selectedApiKey}
            placeholder={cloudEnabled ? "Isi atau pilih API key" : "sk_yurrouter (bawaan)"}
            autocomplete="off"
          />
          {#if apiKeys.length > 0}
            <datalist id="mitm-api-keys">
              {#each apiKeys as key (key.id)}
                <option value={key.key}>{key.name || key.key}</option>
              {/each}
            </datalist>
          {/if}
        </div>
      {/if}
    </div>

    <div class="yr-form-actions">
      {#if status?.certExists && !status?.certTrusted}
        <button type="button" class="yr-btn ghost yr-transition" disabled={serverBusy} onclick={() => handleServerAction("trust-cert")}>
          <Icon name="shield_lock" size={15} /> Trust cert
        </button>
      {/if}
      {#if status?.running}
        <button type="button" class="yr-btn danger-ghost yr-transition" disabled={serverBusy} onclick={() => handleServerAction("stop")}>
          <Icon name="pause" size={15} /> {serverBusy ? "Menghentikan…" : "Stop server"}
        </button>
        <span class="yr-small">Aktifkan DNS per tool di bawah untuk mulai menyadap.</span>
      {:else}
        <button
          type="button"
          class="yr-btn primary yr-transition"
          disabled={serverBusy || !status || (isWin && !isAdmin)}
          title={isWin && !isAdmin ? "Butuh Administrator" : undefined}
          onclick={() => handleServerAction("start")}
        >
          <Icon name="play_arrow" size={15} /> {serverBusy ? "Memulai…" : "Start server"}
        </button>
      {/if}
    </div>

    {#if isWin && !isAdmin}
      <div class="yr-notice error" role="alert" style="margin:14px 0 0">
        <Icon name="shield_lock" size={16} />
        <p>Butuh Administrator — restart YurRouter sebagai Administrator untuk memakai MITM.</p>
      </div>
    {/if}
  </section>

  {#each tools as [toolId, tool] (toolId)}
    {@const dnsActive = !!status?.dnsStatus?.[toolId]}
    {@const hosts = TOOL_HOSTS[toolId] || []}
    <section class="yr-panel" aria-label="MITM {tool.name}">
      <button
        type="button"
        class="tool-head"
        aria-expanded={expandedTool === toolId}
        onclick={() => toggleTool(toolId)}
      >
        {#if tool.image}
          <img
            class="tool-img"
            src={tool.image}
            alt=""
            width="32"
            height="32"
            loading="lazy"
            onerror={(e) => (e.currentTarget.style.display = "none")}
          />
        {/if}
        <span class="tool-title">
          <span class="tool-name">
            {tool.name}
            {#if !status?.running}
              <span class="yr-tag">Server mati</span>
            {:else if dnsActive}
              <span class="yr-tag ok"><span class="yr-dot"></span>Aktif</span>
            {:else}
              <span class="yr-tag warn">DNS mati</span>
            {/if}
          </span>
          <span class="yr-small">Sadap request {tool.name} lewat proxy MITM</span>
        </span>
        <span class="chevron" class:open={expandedTool === toolId}>
          <Icon name="expand_more" size={20} />
        </span>
      </button>

      {#if expandedTool === toolId}
        <div class="tool-body">
          {#if hosts.length > 0}
            <div class="hosts">
              <p class="hosts-title">Edit hosts file manual untuk menambah entri berikut:</p>
              <ul>
                {#each hosts as host (host)}
                  <li><code>127.0.0.1 {host}</code></li>
                {/each}
              </ul>
            </div>
          {/if}

          <p class="yr-panel-desc" style="margin-top:0">
            Nyalakan DNS untuk mengalihkan trafik {tool.name} lewat YurRouter via MITM.
            {#if !dnsActive}
              <span class="dns-hint">Aktifkan DNS untuk mengedit pemetaan model.</span>
            {/if}
          </p>

          {#if tool.defaultModels?.length > 0}
            <div class="mapping-list">
              {#each tool.defaultModels as model (model.alias)}
                <div class="mapping-row">
                  <label class="mapping-label" for="map-{toolId}-{model.alias}">{model.name}</label>
                  <span class="mapping-arrow"><Icon name="arrow_forward" size={14} /></span>
                  <span class="mapping-input-wrap">
                    <input
                      id="map-{toolId}-{model.alias}"
                      class="yr-input mapping-input"
                      type="text"
                      placeholder="provider/model-id"
                      disabled={!dnsActive}
                      value={mappingValue(toolId, model.alias)}
                      oninput={(e) => setMapping(toolId, model.alias, e.currentTarget.value)}
                      onblur={(e) => commitMapping(toolId, model.alias, e.currentTarget.value)}
                    />
                    {#if mappingValue(toolId, model.alias)}
                      <button
                        type="button"
                        class="clear-btn"
                        aria-label="Bersihkan pemetaan {model.name}"
                        disabled={!dnsActive}
                        onclick={() => commitMapping(toolId, model.alias, "")}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    {/if}
                  </span>
                  <button
                    type="button"
                    class="yr-btn ghost small yr-transition mapping-pick"
                    disabled={!dnsActive}
                    onclick={() =>
                      (pickerTarget = { toolId, alias: model.alias, name: model.name })}
                  >
                    Pilih
                  </button>
                </div>
              {/each}
            </div>
          {:else}
            <p class="yr-panel-desc">Pemetaan model segera tersedia.</p>
          {/if}

          <div class="yr-form-actions">
            {#if dnsActive}
              <button
                type="button"
                class="yr-btn danger-ghost yr-transition"
                disabled={!status?.running || toolBusy[toolId]}
                onclick={() => handleDnsToggle(tool)}
              >
                <Icon name="pause" size={15} /> {toolBusy[toolId] ? "Menghentikan…" : "Stop DNS"}
              </button>
            {:else}
              <button
                type="button"
                class="yr-btn primary yr-transition"
                disabled={!status?.running || toolBusy[toolId]}
                onclick={() => handleDnsToggle(tool)}
              >
                <Icon name="play_arrow" size={15} /> {toolBusy[toolId] ? "Memulai…" : "Start DNS"}
              </button>
            {/if}
          </div>
          {#if toolWarnings[toolId]}
            <p class="tool-warning" role="status">
              <Icon name="warning" size={14} /> {toolWarnings[toolId]}
            </p>
          {/if}
        </div>
      {/if}
    </section>
  {/each}
{/if}

{#if pickerTarget}
  <ModelPicker
    open
    title={`Pilih model untuk ${pickerTarget.name}`}
    selectedValues={
      mappingValue(pickerTarget.toolId, pickerTarget.alias)
        ? [mappingValue(pickerTarget.toolId, pickerTarget.alias)]
        : []
    }
    onSelect={(v) => commitMapping(pickerTarget.toolId, pickerTarget.alias, v)}
    onClose={() => (pickerTarget = null)}
  />
{/if}

{#if pendingSudo}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && closeSudo()}>
    <form class="dialog" aria-label="Kata sandi sudo diperlukan" onsubmit={confirmSudo}>
      <h2>Kata sandi sudo diperlukan</h2>
      <div class="yr-notice warn" style="margin-bottom:14px">
        <Icon name="warning" size={16} />
        <p>
          {pendingSudo.kind === "dns"
            ? "Diperlukan untuk mengubah /etc/hosts dan flush cache DNS."
            : "Diperlukan untuk sertifikat SSL dan start server."}
        </p>
      </div>
      <div class="yr-field">
        <label for="sudo-password">Kata sandi sudo</label>
        <input
          id="sudo-password"
          class="yr-input"
          type="password"
          autocomplete="current-password"
          placeholder="Isi kata sandi sudo"
          bind:value={sudoPassword}
        />
      </div>
      {#if sudoError}
        <p class="dialog-error" role="alert">{sudoError}</p>
      {/if}
      <div class="dialog-actions">
        <button type="button" class="yr-btn ghost yr-transition" disabled={serverBusy} onclick={closeSudo}>
          Batal
        </button>
        <button type="submit" class="yr-btn primary yr-transition" disabled={serverBusy}>
          {serverBusy ? "Memproses…" : "Konfirmasi"}
        </button>
      </div>
    </form>
  </div>
{/if}

{#if port443}
  <div class="backdrop" role="presentation">
    <div class="dialog" role="alertdialog" aria-modal="true" aria-label="Port 443 sudah dipakai">
      <h2>Port 443 sudah dipakai</h2>
      <div class="yr-notice warn" style="margin-bottom:14px">
        <Icon name="warning" size={16} />
        <div>
          <p>Port 443 sedang dipakai proses lain:</p>
          <p><code>{port443.owner.name} (PID {port443.owner.pid})</code></p>
          <p>Bunuh proses ini untuk memulai server MITM?</p>
        </div>
      </div>
      <div class="dialog-actions">
        <button
          type="button"
          class="yr-btn ghost yr-transition"
          disabled={serverBusy}
          onclick={() => (port443 = null)}
        >
          Batal
        </button>
        <button
          type="button"
          class="yr-btn primary yr-transition"
          disabled={serverBusy}
          onclick={() => doServerAction("start", port443.password, true)}
        >
          {serverBusy ? "Memproses…" : "Bunuh & start"}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .explain {
    margin-top: 14px;
    padding: 12px 14px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    font-size: 13px;
    color: var(--color-text-muted);
    min-width: 0;
  }
  .explain p {
    margin: 0 0 6px;
    overflow-wrap: anywhere;
  }
  .explain p:last-child {
    margin-bottom: 0;
  }
  .tool-head {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    text-align: left;
    color: var(--color-text-main);
    min-width: 0;
    padding: 2px 0;
  }
  .tool-img {
    width: 32px;
    height: 32px;
    object-fit: contain;
    border-radius: 8px;
    flex-shrink: 0;
  }
  .tool-title {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .tool-name {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    font-weight: 650;
    font-size: 14px;
  }
  .chevron {
    display: inline-flex;
    color: var(--color-text-muted);
    transition: transform var(--yr-anim-fast) var(--yr-ease-standard);
    flex-shrink: 0;
  }
  .chevron.open {
    transform: rotate(180deg);
  }
  .tool-body {
    margin-top: 16px;
    padding-top: 16px;
    border-top: 1px solid var(--color-border-subtle);
    min-width: 0;
  }
  .hosts {
    margin-bottom: 14px;
    padding: 10px 12px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    min-width: 0;
  }
  .hosts-title {
    margin: 0 0 6px;
    font-size: 12px;
    font-weight: 600;
  }
  .hosts ul {
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 12px;
    color: var(--color-text-muted);
  }
  .hosts li {
    overflow-wrap: anywhere;
  }
  .dns-hint {
    display: block;
    margin-top: 4px;
    color: #b45309;
    font-weight: 550;
  }
  :global(.dark) .dns-hint {
    color: #fbbf24;
  }
  .mapping-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 14px;
  }
  .mapping-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
    align-items: center;
  }
  .mapping-label {
    font-size: 12.5px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .mapping-arrow {
    display: none;
    color: var(--color-text-muted);
  }
  .mapping-input-wrap {
    position: relative;
    min-width: 0;
  }
  .mapping-input {
    padding-right: 34px;
    font-size: 13px;
  }
  .mapping-input:disabled {
    opacity: 0.55;
  }
  .clear-btn {
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    display: inline-flex;
    padding: 4px;
    border-radius: 6px;
    color: var(--color-text-muted);
  }
  .clear-btn:hover:not(:disabled) {
    color: var(--color-danger);
    background: var(--color-surface-2);
  }
  .tool-warning {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 12px 0 0;
    font-size: 13px;
    color: #b45309;
  }
  :global(.dark) .tool-warning {
    color: #fbbf24;
  }
  @media (min-width: 640px) {
    .mapping-row {
      grid-template-columns: 11rem auto minmax(0, 1fr) auto;
      gap: 8px;
    }
    .mapping-label {
      text-align: right;
    }
    .mapping-arrow {
      display: inline-flex;
    }
  }
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: rgba(10, 10, 10, 0.45);
  }
  .dialog {
    width: 100%;
    max-width: 420px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-elevated);
    padding: 20px;
    min-width: 0;
  }
  .dialog h2 {
    margin: 0 0 14px;
    font-size: 16px;
    font-weight: 700;
  }
  .dialog-error {
    margin: 12px 0 0;
    padding: 9px 12px;
    border-radius: var(--yr-radius-md);
    background: rgba(207, 34, 46, 0.09);
    color: var(--color-danger);
    font-size: 13px;
  }
  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 18px;
    flex-wrap: wrap;
  }
</style>
