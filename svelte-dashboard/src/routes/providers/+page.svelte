<script>
  // Providers v2: daftar provider dari katalog yang sama dengan legacy
  // (GET /api/providers?catalog=1 + /api/provider-nodes), dikelompokkan
  // per kategori. Detail + tambah koneksi di /v2/providers/detail/.
  // OAuth, impor, dan node compatible baru masih di dashboard lama.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import { fetchProviderNodes, fetchProvidersCatalog } from "../../lib/api.js";
  import { groupProviders, providerEntries, providersSummary } from "../../lib/providers.js";

  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let catalog = $state([]);
  let connections = $state([]);
  let nodes = $state([]);
  let query = $state("");
  let configuredOnly = $state(false);
  let showAll = $state({});

  const entries = $derived(providerEntries(catalog, nodes));
  const summary = $derived(providersSummary(entries, connections));
  const groups = $derived(groupProviders(entries, connections, { query, configuredOnly }));
  const visibleCount = $derived(groups.reduce((n, g) => n + g.items.length, 0));

  async function load() {
    loading = true;
    error = "";
    try {
      const [providers, providerNodes] = await Promise.all([
        fetchProvidersCatalog(),
        fetchProviderNodes().catch(() => []),
      ]);
      catalog = providers.catalog;
      connections = providers.connections;
      nodes = providerNodes;
    } catch (e) {
      error = e.message || "Gagal memuat provider.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  onMount(load);
</script>

<svelte:head><title>Providers — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Providers</h1>
    <p class="yr-lede">
      Provider yang bisa di-routing YurRouter. Buka satu provider untuk melihat koneksinya
      dan menambah kunci API.
    </p>
  </div>
  <div class="yr-head-actions">
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
    <a class="yr-btn ghost yr-transition" href="/dashboard/providers">OAuth &amp; impor di dashboard lama</a>
  </div>
</header>

{#if loading && catalog.length === 0}
  <div class="yr-skeleton" aria-label="Memuat provider">
    <div class="yr-skeleton-line wide"></div>
    <div class="yr-skeleton-line"></div>
    <div class="yr-skeleton-line narrow"></div>
  </div>
{:else if error && catalog.length === 0}
  <div class="yr-empty">
    <p class="yr-empty-title">{error}</p>
    {#if errorStatus === 401}
      <a class="yr-btn primary yr-transition" href="/login">Masuk lagi</a>
    {:else}
      <button type="button" class="yr-btn primary yr-transition" onclick={load}>Coba lagi</button>
    {/if}
  </div>
{:else}
  {#if error}
    <div class="yr-notice error" role="alert">
      <Icon name="warning" size={16} />
      <p>{error}</p>
    </div>
  {/if}

  <section class="yr-panel" aria-label="Ringkasan provider">
    <div class="yr-stat-grid" style="margin-top:0">
      <div class="yr-stat">
        <div class="yr-stat-value">{summary.configured}</div>
        <div class="yr-stat-label">provider terhubung</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{summary.connections}</div>
        <div class="yr-stat-label">total koneksi</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{summary.error}</div>
        <div class="yr-stat-label">koneksi error</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{summary.catalogTotal}</div>
        <div class="yr-stat-label">provider di katalog</div>
      </div>
    </div>
    <div class="yr-form-grid">
      <div class="yr-search">
        <Icon name="search" size={16} />
        <input type="search" placeholder="Cari provider" aria-label="Cari provider" bind:value={query} />
      </div>
      <div class="yr-modes" role="group" aria-label="Filter provider">
        <button
          type="button"
          class="yr-mode-btn yr-transition"
          class:active={!configuredOnly}
          aria-pressed={!configuredOnly}
          onclick={() => (configuredOnly = false)}
        >
          Semua
        </button>
        <button
          type="button"
          class="yr-mode-btn yr-transition"
          class:active={configuredOnly}
          aria-pressed={configuredOnly}
          onclick={() => (configuredOnly = true)}
        >
          Terhubung saja
        </button>
      </div>
    </div>
  </section>

  {#if visibleCount === 0}
    <div class="yr-empty">
      <p class="yr-empty-title">Tidak ada provider yang cocok</p>
      <p>
        {query
          ? `Tidak ada hasil untuk “${query}”. Coba kata lain atau matikan filter terhubung.`
          : "Belum ada provider terhubung. Matikan filter untuk melihat katalognya."}
      </p>
    </div>
  {:else}
    {#each groups as group (group.id)}
      {@const items = showAll[group.id] || query || configuredOnly ? group.items : group.items.slice(0, 24)}
      <section class="yr-panel" aria-label={group.label}>
        <div class="yr-panel-head">
          <span class="yr-chip" style="background:var(--yr-menu-providers-soft);color:var(--yr-menu-providers)">
            <Icon name="dns" size={16} />
          </span>
          <h2>{group.label}</h2>
          <span class="yr-tag">{group.items.length}</span>
        </div>
        <div class="provider-grid">
          {#each items as { entry, stats } (entry.id)}
            <a class="provider-card yr-transition" href={`/v2/providers/detail/?id=${encodeURIComponent(entry.id)}`}>
              <span class="provider-name">{entry.name || entry.id}</span>
              <span class="provider-meta">
                <code>{entry.alias && entry.alias !== entry.id ? `${entry.alias} · ${entry.id}` : entry.id}</code>
              </span>
              <span class="provider-tags">
                {#if stats.connected > 0}
                  <span class="yr-tag ok"><span class="yr-dot"></span>{stats.connected} terhubung</span>
                {/if}
                {#if stats.error > 0}
                  <span class="yr-tag bad"><span class="yr-dot"></span>{stats.error} error</span>
                {/if}
                {#if stats.total === 0 && entry.noAuth}
                  <span class="yr-tag info">tanpa kunci</span>
                {:else if stats.total === 0}
                  <span class="yr-tag">belum ada koneksi</span>
                {:else if stats.allDisabled}
                  <span class="yr-tag warn">semua nonaktif</span>
                {/if}
                {#if entry.isFree}<span class="yr-tag">gratis</span>{/if}
                {#if entry.isLocal}<span class="yr-tag">lokal</span>{/if}
              </span>
            </a>
          {/each}
        </div>
        {#if items.length < group.items.length}
          <button
            type="button"
            class="yr-btn ghost small yr-transition show-all"
            onclick={() => (showAll = { ...showAll, [group.id]: true })}
          >
            Tampilkan semua {group.items.length} provider
          </button>
        {/if}
      </section>
    {/each}
  {/if}
{/if}

<style>
  .provider-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr));
    gap: 10px;
    margin-top: 14px;
  }
  .provider-card {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 13px 14px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    min-width: 0;
  }
  .provider-card:hover {
    border-color: var(--color-border);
    background: var(--color-surface-2);
  }
  .provider-name {
    font-weight: 650;
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  .provider-meta {
    font-size: 12px;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }
  .provider-meta code {
    font-size: 12px;
  }
  .provider-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-top: 4px;
  }
  .show-all {
    margin-top: 12px;
  }
</style>
