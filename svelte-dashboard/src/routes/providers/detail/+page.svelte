<script>
  // Detail provider v2 (?id=<providerId>): koneksi tersimpan, tambah
  // kunci API/cookie, jeda/lanjutkan, uji, hapus, dan daftar model
  // live per koneksi (on-demand). API sama dengan detail legacy:
  // POST /api/providers (+ /validate dulu, seperti AddApiKeyModal),
  // PUT/DELETE /api/providers/:id, POST /api/providers/:id/test,
  // GET /api/providers/:id/models. OAuth, model kustom/alias, proxy
  // pool, dan pengaturan lanjutan tetap di dashboard lama.
  import { onMount } from "svelte";
  import "../../../lib/page.css";
  import Icon from "../../../lib/components/Icon.svelte";
  import ConfirmDialog from "../../../lib/components/ConfirmDialog.svelte";
  import {
    createProviderConnection,
    deleteProviderConnection,
    fetchConnectionModels,
    fetchProviderNodes,
    fetchProvidersCatalog,
    testProviderConnection,
    updateProviderConnection,
    validateProviderKey,
  } from "../../../lib/api.js";
  import { canAddApiKey, connectionBadge, credentialLabel, providerEntries } from "../../../lib/providers.js";
  import { fmtTime } from "../../../lib/format.js";

  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let providerId = $state("");
  let entry = $state(null);
  let connections = $state([]);
  let notice = $state("");
  let busyId = $state("");
  let testResults = $state({});
  let modelsById = $state({});
  let deleteTarget = $state(null);
  let deleteBusy = $state(false);
  let deleteError = $state("");

  // Form tambah koneksi.
  let formName = $state("");
  let formKey = $state("");
  let formPriority = $state(1);
  let formDefaultModel = $state("");
  let validating = $state(false);
  let saving = $state(false);
  let validation = $state(null); // { ok, message }
  let formError = $state("");

  const ownConnections = $derived(
    connections
      .filter((c) => c.provider === providerId)
      .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
  );
  const addable = $derived(canAddApiKey(entry));
  const isCompatible = $derived(entry?.kind === "compatible");
  const isOllamaLocal = $derived(providerId === "ollama-local");
  const keyLabel = $derived(credentialLabel(entry));

  async function load() {
    loading = true;
    error = "";
    try {
      providerId = new URLSearchParams(location.search).get("id") || "";
      const [providers, nodes] = await Promise.all([
        fetchProvidersCatalog(),
        fetchProviderNodes().catch(() => []),
      ]);
      connections = providers.connections;
      entry = providerEntries(providers.catalog, nodes).find((e) => e.id === providerId) || null;
      if (!entry && providerId) {
        // Provider tak ada di katalog terlihat (hidden / node embedding):
        // tetap tampilkan koneksinya dari data tersimpan.
        entry = { id: providerId, name: providerId, category: "other", kind: "registry" };
      }
    } catch (e) {
      error = e.message || "Gagal memuat provider.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  async function refreshConnections() {
    const providers = await fetchProvidersCatalog();
    connections = providers.connections;
  }

  async function validateKey() {
    validating = true;
    validation = null;
    try {
      const data = await validateProviderKey({ provider: providerId, apiKey: formKey });
      validation = data?.valid
        ? { ok: true, message: `${keyLabel} valid.` }
        : { ok: false, message: data?.error || `${keyLabel} tidak valid.` };
      return !!data?.valid;
    } catch (e) {
      validation = { ok: false, message: e.message || "Validasi gagal." };
      return false;
    } finally {
      validating = false;
    }
  }

  async function addConnection(event) {
    event.preventDefault();
    formError = "";
    notice = "";
    if (!isOllamaLocal && !formName.trim()) {
      formError = "Nama koneksi wajib diisi.";
      return;
    }
    if (!isOllamaLocal && !formKey.trim()) {
      formError = `${keyLabel} wajib diisi.`;
      return;
    }
    if (isCompatible && !formDefaultModel.trim()) {
      formError = "Model bawaan wajib diisi untuk node compatible.";
      return;
    }
    saving = true;
    try {
      // Seperti legacy: validasi dulu, simpan apa pun hasilnya —
      // status koneksi "active" bila valid, "unknown" bila tidak.
      let isValid = false;
      if (formKey.trim()) isValid = await validateKey();
      await createProviderConnection({
        provider: providerId,
        name: formName.trim() || (isOllamaLocal ? "Ollama Local" : ""),
        apiKey: formKey,
        priority: Number(formPriority) || 1,
        ...(isCompatible ? { defaultModel: formDefaultModel.trim() } : {}),
        testStatus: isValid ? "active" : "unknown",
      });
      formName = "";
      formKey = "";
      formDefaultModel = "";
      validation = null;
      notice = isValid
        ? "Koneksi ditambahkan dan kuncinya valid."
        : "Koneksi ditambahkan. Kuncinya belum terverifikasi — uji dari daftar koneksi.";
      await refreshConnections();
    } catch (e) {
      formError = e.message || "Gagal menambah koneksi.";
    } finally {
      saving = false;
    }
  }

  async function toggleConnection(conn) {
    busyId = conn.id;
    error = "";
    try {
      await updateProviderConnection(conn.id, { isActive: conn.isActive === false });
      await refreshConnections();
    } catch (e) {
      error = e.message || "Gagal mengubah koneksi.";
    } finally {
      busyId = "";
    }
  }

  async function testConnection(conn) {
    busyId = conn.id;
    testResults = { ...testResults, [conn.id]: { state: "testing" } };
    try {
      const data = await testProviderConnection(conn.id);
      testResults = {
        ...testResults,
        [conn.id]: data?.valid
          ? { state: "ok", message: "Uji lolos." }
          : { state: "error", message: data?.error || "Uji gagal." },
      };
      await refreshConnections();
    } catch (e) {
      testResults = {
        ...testResults,
        [conn.id]: { state: "error", message: e.message || "Uji gagal." },
      };
    } finally {
      busyId = "";
    }
  }

  async function loadModels(conn) {
    busyId = conn.id;
    modelsById = { ...modelsById, [conn.id]: { state: "loading", models: [] } };
    try {
      const models = await fetchConnectionModels(conn.id);
      modelsById = { ...modelsById, [conn.id]: { state: "ok", models } };
    } catch (e) {
      modelsById = {
        ...modelsById,
        [conn.id]: { state: "error", models: [], message: e.message || "Gagal memuat model." },
      };
    } finally {
      busyId = "";
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    deleteBusy = true;
    deleteError = "";
    try {
      await deleteProviderConnection(deleteTarget.id);
      deleteTarget = null;
      notice = "Koneksi dihapus.";
      await refreshConnections();
    } catch (e) {
      deleteError = e.message || "Gagal menghapus koneksi.";
    } finally {
      deleteBusy = false;
    }
  }

  onMount(load);
</script>

<svelte:head><title>{entry?.name || "Provider"} — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">{entry?.name || providerId || "Provider"}</h1>
    <p class="yr-lede">
      {#if entry}
        <code>{entry.id}</code>
        {#if entry.alias && entry.alias !== entry.id} · alias <code>{entry.alias}</code>{/if}
        {#if entry.categoryLabel} · {entry.categoryLabel}{/if}
        {#if entry.baseUrl} · <span class="yr-break">{entry.baseUrl}</span>{/if}
      {:else}
        Detail provider dan koneksinya.
      {/if}
    </p>
  </div>
  <div class="yr-head-actions">
    <a class="yr-btn ghost yr-transition" href="/v2/providers/">
      <Icon name="arrow_back" size={15} /> Semua provider
    </a>
    {#if providerId}
      <a class="yr-btn ghost yr-transition" href={`/dashboard/providers/${encodeURIComponent(providerId)}`}>
        Detail lengkap di dashboard lama
      </a>
    {/if}
  </div>
</header>

{#if loading}
  <div class="yr-skeleton" aria-label="Memuat provider">
    <div class="yr-skeleton-line wide"></div>
    <div class="yr-skeleton-line"></div>
    <div class="yr-skeleton-line narrow"></div>
  </div>
{:else if error && !entry}
  <div class="yr-empty">
    <p class="yr-empty-title">{error}</p>
    {#if errorStatus === 401}
      <a class="yr-btn primary yr-transition" href="/login">Masuk lagi</a>
    {:else}
      <button type="button" class="yr-btn primary yr-transition" onclick={load}>Coba lagi</button>
    {/if}
  </div>
{:else if !providerId}
  <div class="yr-empty">
    <p class="yr-empty-title">Provider tidak dipilih</p>
    <p>Buka provider dari daftar untuk melihat koneksinya.</p>
    <a class="yr-btn primary yr-transition" href="/v2/providers/">Ke daftar provider</a>
  </div>
{:else}
  {#if error}
    <div class="yr-notice error" role="alert">
      <Icon name="warning" size={16} />
      <p>{error}</p>
    </div>
  {/if}
  {#if notice}
    <div class="yr-notice ok" role="status">
      <Icon name="check" size={16} />
      <p>{notice}</p>
    </div>
  {/if}
  {#if entry?.tosAvoid}
    <div class="yr-notice warn" role="note">
      <Icon name="warning" size={16} />
      <p>
        Provider ini memakai sesi langganan yang tidak dilisensikan resmi untuk proxy/router —
        penggunaannya bisa melanggar ketentuan upstream dan akun bisa dibatasi.
      </p>
    </div>
  {/if}

  <section class="yr-panel" aria-label="Koneksi tersimpan">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-providers-soft);color:var(--yr-menu-providers)">
        <Icon name="dns" size={16} />
      </span>
      <h2>Koneksi</h2>
      <span class="yr-tag">{ownConnections.length}</span>
    </div>

    {#if ownConnections.length === 0}
      <p class="yr-panel-desc">
        {#if entry?.noAuth}
          Provider ini bisa dipakai tanpa kunci, jadi belum ada koneksi tersimpan.
        {:else if addable}
          Belum ada koneksi. Tambahkan {keyLabel.toLowerCase()} pertamamu di bawah.
        {:else}
          Belum ada koneksi. Provider ini masuk lewat OAuth di dashboard lama.
        {/if}
      </p>
    {:else}
      <ul class="yr-list">
        {#each ownConnections as conn (conn.id)}
          {@const badge = connectionBadge(conn)}
          {@const test = testResults[conn.id]}
          {@const modelState = modelsById[conn.id]}
          <li class="connection">
            <div class="connection-head">
              <div class="yr-list-main">
                <div class="connection-name">{conn.name || conn.email || conn.displayName || conn.id}</div>
                <div class="yr-small yr-break">
                  {conn.authType || "apikey"} · prioritas {conn.priority ?? "—"}
                  {#if conn.defaultModel} · model bawaan <code>{conn.defaultModel}</code>{/if}
                  {#if conn.lastError} · error terakhir: {conn.lastError}{/if}
                  {#if conn.lastErrorAt} ({fmtTime(conn.lastErrorAt)}){/if}
                </div>
              </div>
              <span class="yr-tag {badge.tone}"><span class="yr-dot"></span>{badge.label}</span>
            </div>
            <div class="connection-actions">
              <button
                type="button"
                class="yr-btn ghost small yr-transition"
                disabled={busyId === conn.id}
                onclick={() => toggleConnection(conn)}
              >
                <Icon name={conn.isActive === false ? "play_arrow" : "pause"} size={14} />
                {conn.isActive === false ? "Aktifkan" : "Nonaktifkan"}
              </button>
              <button
                type="button"
                class="yr-btn ghost small yr-transition"
                disabled={busyId === conn.id}
                onclick={() => testConnection(conn)}
              >
                <Icon name="bolt" size={14} />
                {test?.state === "testing" ? "Menguji…" : "Uji koneksi"}
              </button>
              <button
                type="button"
                class="yr-btn ghost small yr-transition"
                disabled={busyId === conn.id}
                onclick={() => loadModels(conn)}
              >
                <Icon name="layers" size={14} />
                {modelState?.state === "loading" ? "Memuat model…" : "Lihat model"}
              </button>
              <button
                type="button"
                class="yr-btn danger-ghost small yr-transition"
                disabled={busyId === conn.id}
                onclick={() => {
                  deleteTarget = conn;
                  deleteError = "";
                }}
              >
                <Icon name="delete" size={14} /> Hapus
              </button>
            </div>
            {#if test && test.state !== "testing"}
              <p class="connection-note" class:bad={test.state === "error"}>{test.message}</p>
            {/if}
            {#if modelState?.state === "error"}
              <p class="connection-note bad">{modelState.message}</p>
            {:else if modelState?.state === "ok"}
              {#if modelState.models.length === 0}
                <p class="connection-note">Provider tidak mengembalikan daftar model.</p>
              {:else}
                <div class="model-tags">
                  {#each modelState.models.slice(0, 60) as model (model.id || model.name)}
                    <span class="yr-tag"><code>{model.id || model.name}</code></span>
                  {/each}
                  {#if modelState.models.length > 60}
                    <span class="yr-tag">+{modelState.models.length - 60} lagi</span>
                  {/if}
                </div>
              {/if}
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  {#if addable}
    <section class="yr-panel" aria-label="Tambah koneksi">
      <div class="yr-panel-head">
        <span class="yr-chip" style="background:var(--yr-menu-providers-soft);color:var(--yr-menu-providers)">
          <Icon name="add" size={16} />
        </span>
        <h2>Tambah koneksi {keyLabel.toLowerCase()}</h2>
      </div>
      <p class="yr-panel-desc">
        Kunci divalidasi ke provider sebelum disimpan. Bila validasi gagal, koneksi tetap
        disimpan dengan status belum terverifikasi — sama seperti dashboard lama.
      </p>
      <form onsubmit={addConnection}>
        <div class="yr-form-grid">
          <div class="yr-field">
            <label for="conn-name">Nama koneksi</label>
            <input
              id="conn-name"
              class="yr-input"
              type="text"
              placeholder="mis. Akun utama"
              bind:value={formName}
              autocomplete="off"
            />
          </div>
          <div class="yr-field">
            <label for="conn-key">{keyLabel}</label>
            <input
              id="conn-key"
              class="yr-input"
              type="password"
              placeholder={entry?.category === "webCookie" ? "Tempel nilai cookie sesi" : "Tempel kunci API"}
              bind:value={formKey}
              autocomplete="off"
            />
          </div>
          <div class="yr-field">
            <label for="conn-priority">Prioritas</label>
            <input id="conn-priority" class="yr-input" type="number" min="1" bind:value={formPriority} />
            <span class="yr-hint">Angka kecil dipakai duluan.</span>
          </div>
          {#if isCompatible}
            <div class="yr-field">
              <label for="conn-model">Model bawaan</label>
              <input
                id="conn-model"
                class="yr-input"
                type="text"
                placeholder="mis. gpt-4o-mini"
                bind:value={formDefaultModel}
                autocomplete="off"
              />
            </div>
          {/if}
        </div>
        {#if validation}
          <p class="connection-note" class:bad={!validation.ok} role="status">{validation.message}</p>
        {/if}
        {#if formError}
          <p class="connection-note bad" role="alert">{formError}</p>
        {/if}
        <div class="yr-form-actions">
          <button type="submit" class="yr-btn primary yr-transition" disabled={saving || validating}>
            {saving ? "Menyimpan…" : "Tambah koneksi"}
          </button>
          <button
            type="button"
            class="yr-btn ghost yr-transition"
            disabled={saving || validating || !formKey.trim()}
            onclick={validateKey}
          >
            {validating ? "Memvalidasi…" : "Validasi saja"}
          </button>
        </div>
      </form>
    </section>
  {:else}
    <section class="yr-panel" aria-label="Cara menghubungkan">
      <div class="yr-panel-head">
        <span class="yr-chip" style="background:var(--yr-menu-providers-soft);color:var(--yr-menu-providers)">
          <Icon name="lock" size={16} />
        </span>
        <h2>Hubungkan lewat dashboard lama</h2>
      </div>
      <p class="yr-panel-desc">
        {#if entry?.noAuth}
          Provider ini tidak butuh kunci — modelnya langsung bisa dipakai routing.
        {:else}
          Provider ini masuk lewat OAuth (atau cara khusus lain) yang belum pindah ke v2.
          Koneksi yang sudah ada tetap bisa diuji, dinonaktifkan, dan dihapus dari sini.
        {/if}
      </p>
      <div class="yr-form-actions">
        <a class="yr-btn primary yr-transition" href={`/dashboard/providers/${encodeURIComponent(providerId)}`}>
          Buka di dashboard lama
        </a>
      </div>
    </section>
  {/if}
{/if}

<ConfirmDialog
  open={!!deleteTarget}
  title="Hapus koneksi?"
  message={deleteTarget
    ? `Koneksi “${deleteTarget.name || deleteTarget.id}” dihapus permanen. Kunci yang tersimpan ikut hilang dan tidak bisa dikembalikan.`
    : ""}
  confirmLabel="Hapus koneksi"
  danger
  busy={deleteBusy}
  error={deleteError}
  onConfirm={confirmDelete}
  onCancel={() => (deleteTarget = null)}
/>

<style>
  .connection {
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    padding: 12px 14px;
    min-width: 0;
  }
  .connection-head {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    flex-wrap: wrap;
  }
  .connection-name {
    font-weight: 650;
    overflow-wrap: anywhere;
  }
  .connection-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
    margin-top: 10px;
  }
  .connection-note {
    margin: 10px 0 0;
    font-size: 13px;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }
  .connection-note.bad {
    color: var(--color-danger);
  }
  .model-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-top: 10px;
    min-width: 0;
  }
  .model-tags code {
    font-size: 11px;
    overflow-wrap: anywhere;
  }
</style>
