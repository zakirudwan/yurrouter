<script>
  // Providers v2: daftar provider dari katalog yang sama dengan legacy
  // (GET /api/providers?catalog=1 + /api/provider-nodes), dikelompokkan
  // per kategori. Detail + tambah koneksi di /v2/providers/detail/.
  // OAuth, impor, dan node compatible baru masih di dashboard lama.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import FilterBar from "../../lib/components/FilterBar.svelte";
  import PageHeader from "../../lib/components/PageHeader.svelte";
  import Skeleton from "../../lib/components/Skeleton.svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import EmptyState from "../../lib/components/EmptyState.svelte";
  import StatusPill from "../../lib/components/StatusPill.svelte";
  import StatusLegend from "../../lib/components/StatusLegend.svelte";
  import StatCard from "../../lib/components/StatCard.svelte";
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

<svelte:head><title>Penyedia — YurRouter</title></svelte:head>

<PageHeader
  title="Penyedia"
  lede="Provider yang bisa di-routing YurRouter. Buka satu provider untuk melihat koneksinya dan menambah kunci API."
  accent="providers"
  icon="dns"
  eyebrow="Inti"
>
  {#snippet actions()}
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
    <a class="yr-btn ghost yr-transition" href="/dashboard/providers">OAuth &amp; impor di dashboard lama</a>
  {/snippet}
</PageHeader>

{#if loading && catalog.length === 0}
  <Skeleton label="Memuat provider" variant="cards" count={4} />
{:else if error && catalog.length === 0}
  <EmptyState title={error} tone="error" icon="warning" accent="providers">
    {#if errorStatus === 401}
      <a class="yr-btn primary yr-transition" href="/login">Masuk lagi</a>
    {:else}
      <button type="button" class="yr-btn primary yr-transition" onclick={load}>Coba lagi</button>
    {/if}
  </EmptyState>
{:else}
  {#if error}
    <div class="yr-notice error" role="alert">
      <Icon name="warning" size={16} />
      <p>{error}</p>
    </div>
  {/if}

  <div class="yr-summary-strip">
    {#if summary.configured > 0 || summary.connections > 0}
      <StatusPill tone="ok" dot label={`${summary.configured} provider terhubung`} />
    {/if}
    {#if summary.error > 0}
      <StatusPill tone="bad" dot label={`${summary.error} koneksi error`} />
    {/if}
    <StatusPill label={`${summary.connections} total koneksi`} />
    <StatusLegend />
  </div>

  <section class="yr-panel" aria-label="Ringkasan penyedia">
    <div class="yr-stat-strip" style="margin-top:0">
      <StatCard value={summary.configured} label="provider terhubung" tone={summary.configured > 0 ? "ok" : ""} />
      <StatCard value={summary.connections} label="total koneksi" />
      <StatCard value={summary.error} label="koneksi error" tone={summary.error > 0 ? "bad" : ""} toneLabel={summary.error > 0 ? "error" : ""} />
      <StatCard value={summary.catalogTotal} label="penyedia di katalog" />
    </div>
    <FilterBar
      class="provider-filter"
      bind:value={query}
      placeholder="Cari provider"
      label="Cari provider"
      accent="providers"
      count={visibleCount}
      total={entries.length}
    >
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
    </FilterBar>
  </section>

  {#if visibleCount === 0}
    <EmptyState
      title="Tidak ada provider yang cocok"
      icon="search_off"
      accent="providers"
      compact
      mascot
      desc={query
        ? `Tidak ada hasil untuk “${query}”. Coba kata lain atau matikan filter terhubung.`
        : "Belum ada provider terhubung. Matikan filter untuk melihat katalognya."}
    />
  {:else}
    {#each groups as group (group.id)}
      {@const items = showAll[group.id] || query || configuredOnly ? group.items : group.items.slice(0, 24)}
      <section class="yr-panel" aria-label={group.label}>
        <div class="yr-panel-head">
          <span class="yr-chip" style="background:var(--yr-menu-providers-soft);color:var(--yr-menu-providers)">
            <Icon name="dns" size={16} />
          </span>
          <h2>{group.label}</h2>
          <StatusPill label={String(group.items.length)} />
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
                  <StatusPill tone="ok" dot pulse label={`${stats.connected} terhubung`} />
                {/if}
                {#if stats.error > 0}
                  <StatusPill tone="bad" dot label={`${stats.error} error`} />
                {/if}
                {#if stats.total === 0 && entry.noAuth}
                  <StatusPill tone="info" label="tanpa kunci" />
                {:else if stats.total === 0}
                  <StatusPill label="belum ada koneksi" />
                {:else if stats.allDisabled}
                  <StatusPill tone="warn" label="semua nonaktif" />
                {/if}
                {#if entry.isFree}<StatusPill label="gratis" />{/if}
                {#if entry.isLocal}<StatusPill label="lokal" />{/if}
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
  :global(.provider-filter) {
    margin-top: 14px;
  }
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
    border: 1px solid var(--yr-accent-border);
    border-radius: var(--yr-radius-md);
    background: color-mix(in srgb, var(--yr-accent-soft) 45%, var(--color-surface));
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
