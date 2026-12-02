<script>
  // API Keys v2 (S1: paritas baca). Data dari API yang sama dengan
  // halaman Next Endpoint & Key; tidak ada perubahan yang disimpan
  // dari halaman ini — buat/jeda/hapus key masih di dashboard lama.
  // Ide daftar + cari dari ApiKeysTable 9RouterX (MIT), ditulis ulang
  // untuk bentuk data YurRouter.
  import { onMount } from "svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import { fetchKeys, fetchSettings } from "../../lib/api.js";
  import {
    accessSummary,
    formatCreatedAt,
    isKeyBlocked,
    isKeyPaused,
    maskKey,
    pageWarnings,
    routingRows,
  } from "../../lib/keys.js";

  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let keys = $state([]);
  let requireApiKey = $state(false);
  let search = $state("");
  let visibleIds = $state(new Set());
  let copiedId = $state(null);
  let openRouting = $state(new Set());

  const isRemoteHost = $derived(
    typeof location !== "undefined" &&
      !["localhost", "127.0.0.1", "::1"].includes(location.hostname)
  );
  const warnings = $derived(pageWarnings({ keys, requireApiKey, isRemoteHost }));
  const visibleKeys = $derived(
    search.trim()
      ? keys.filter((k) => (k.name || "").toLowerCase().includes(search.trim().toLowerCase()))
      : keys
  );
  const activeCount = $derived(keys.filter((k) => !isKeyPaused(k)).length);

  async function load() {
    loading = true;
    error = "";
    try {
      const [keyList, settings] = await Promise.all([fetchKeys(), fetchSettings()]);
      keys = keyList;
      requireApiKey = settings?.requireApiKey === true;
    } catch (e) {
      error = e.message || "Gagal memuat API key.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  onMount(load);

  function toggleVisible(id) {
    const next = new Set(visibleIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    visibleIds = next;
  }

  function toggleRouting(id) {
    const next = new Set(openRouting);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    openRouting = next;
  }

  async function copyKey(key) {
    try {
      await navigator.clipboard.writeText(key.key);
      copiedId = key.id;
      setTimeout(() => (copiedId = null), 1600);
    } catch {}
  }
</script>

<svelte:head><title>API Keys — YurRouter</title></svelte:head>

<header class="page-head">
  <div>
    <h1>API Keys</h1>
    <p class="lede">
      Key untuk memanggil endpoint YurRouter dari aplikasi lain.
      {#if !loading && !error}{keys.length} key, {activeCount} aktif.{/if}
    </p>
  </div>
  <a class="primary-btn yr-transition" href="/dashboard/endpoint">
    Kelola di dashboard lama
  </a>
</header>

{#if warnings.length}
  <div class="warnings">
    {#each warnings as warning (warning.id)}
      <div class="warning" role="alert">
        <Icon name="warning" size={17} />
        <p>{warning.message}</p>
      </div>
    {/each}
  </div>
{/if}

<section class="panel" aria-label="Pengaturan wajib API key">
  <div class="panel-row">
    <div>
      <p class="panel-title">Wajib pakai API key</p>
      <p class="panel-desc">Permintaan tanpa key yang valid akan ditolak.</p>
    </div>
    <span class="state-pill" class:on={requireApiKey}>{requireApiKey ? "Menyala" : "Mati"}</span>
  </div>
</section>

{#if keys.length > 1}
  <div class="search">
    <Icon name="search" size={16} />
    <input type="search" placeholder="Cari nama key" aria-label="Cari nama key" bind:value={search} />
  </div>
{/if}

{#if loading}
  <div class="skeleton" aria-label="Memuat API key">
    <div class="skeleton-line wide"></div>
    <div class="skeleton-line"></div>
    <div class="skeleton-line narrow"></div>
  </div>
{:else if error}
  <div class="empty">
    <p class="empty-title">{error}</p>
    {#if errorStatus === 401}
      <a class="primary-btn yr-transition" href="/login">Masuk lagi</a>
    {:else}
      <button type="button" class="primary-btn yr-transition" onclick={load}>Coba lagi</button>
    {/if}
  </div>
{:else if keys.length === 0}
  <div class="empty">
    <span class="empty-chip"><Icon name="vpn_key" size={28} /></span>
    <p class="empty-title">Belum ada API key</p>
    <p class="empty-desc">Buat API key pertamamu di dashboard lama untuk mulai.</p>
    <a class="primary-btn yr-transition" href="/dashboard/endpoint">Buat key</a>
  </div>
{:else if visibleKeys.length === 0}
  <p class="no-result">Tidak ada key bernama “{search}”.</p>
{:else}
  <div class="key-list">
    {#each visibleKeys as key (key.id)}
      {@const access = accessSummary(key)}
      {@const rows = routingRows(key)}
      {@const blocked = isKeyBlocked(key)}
      <article class="key-card" class:paused={isKeyPaused(key)}>
        <!-- Bagian: Key -->
        <section class="key-section" aria-label="Key">
          <div class="section-head">
            <span class="section-chip endpoint"><Icon name="vpn_key" size={16} /></span>
            <h2>Key</h2>
            {#if isKeyPaused(key)}<span class="tag amber">Dijeda</span>{/if}
            {#if blocked}<span class="tag red">Tidak bisa dipakai</span>{/if}
            {#if key.keyGroup}<span class="tag neutral">{key.keyGroup}</span>{/if}
          </div>
          <p class="key-name">{key.name}</p>
          <div class="key-value">
            <code>{visibleIds.has(key.id) ? key.key : maskKey(key.key)}</code>
            <button
              type="button"
              class="icon-btn yr-transition"
              title={visibleIds.has(key.id) ? "Sembunyikan key" : "Tampilkan key"}
              aria-label={visibleIds.has(key.id) ? "Sembunyikan key" : "Tampilkan key"}
              onclick={() => toggleVisible(key.id)}
            >
              <Icon name={visibleIds.has(key.id) ? "visibility_off" : "visibility"} size={16} />
            </button>
            <button
              type="button"
              class="icon-btn yr-transition"
              title="Salin key"
              aria-label="Salin key"
              onclick={() => copyKey(key)}
            >
              <Icon name={copiedId === key.id ? "check" : "content_copy"} size={16} />
            </button>
          </div>
          {#if formatCreatedAt(key.createdAt)}
            <p class="key-meta">Dibuat {formatCreatedAt(key.createdAt)}</p>
          {/if}
        </section>

        <!-- Bagian: Batas akses -->
        <section class="key-section" aria-label="Batas akses">
          <div class="section-head">
            <span class="section-chip scan"><Icon name="lock" size={16} /></span>
            <h2>Batas akses</h2>
            {#if access.restricted && !blocked}
              <span class="tag neutral">{access.allow.length} diizinkan</span>
            {/if}
          </div>
          {#if blocked}
            <div class="warning inline" role="alert">
              <Icon name="warning" size={17} />
              <p>
                <strong>Key ini tidak bisa dipakai.</strong>
                Batas akses menyala, tapi daftar izinnya kosong — semua permintaan
                dengan key ini akan ditolak.
              </p>
            </div>
          {:else}
            <p class="section-desc">{access.label}</p>
            {#if access.allow.length}
              <ul class="allow-list">
                {#each access.allow as entry (entry)}
                  <li><code>{entry}</code></li>
                {/each}
              </ul>
            {/if}
          {/if}
        </section>

        <!-- Bagian: Aturan routing & templat (dilipat secara bawaan) -->
        <section class="key-section" aria-label="Aturan routing dan templat">
          <button
            type="button"
            class="section-toggle yr-transition"
            aria-expanded={openRouting.has(key.id)}
            onclick={() => toggleRouting(key.id)}
          >
            <span class="section-chip routing"><Icon name="route" size={16} /></span>
            <span class="section-title">Aturan routing &amp; templat</span>
            {#if rows.length}<span class="tag neutral">{rows.length} aturan</span>{/if}
            <span class="chevron" class:open={openRouting.has(key.id)}>
              <Icon name="expand_more" size={18} />
            </span>
          </button>
          <div class="collapse" class:open={openRouting.has(key.id)}>
            <div class="collapse-inner">
              {#if rows.length}
                <dl class="rows">
                  {#each rows as row (row.label)}
                    <div class="row">
                      <dt>{row.label}</dt>
                      <dd>{row.value}</dd>
                    </div>
                  {/each}
                </dl>
              {:else}
                <p class="section-desc">Belum ada grup, templat, atau aturan routing untuk key ini.</p>
              {/if}
            </div>
          </div>
        </section>
      </article>
    {/each}
  </div>
{/if}

<style>
  .page-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    margin-bottom: 20px;
  }
  h1 {
    margin: 0 0 4px;
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .lede {
    margin: 0;
    color: var(--color-text-muted);
    max-width: 56ch;
  }
  .primary-btn {
    display: inline-flex;
    align-items: center;
    padding: 9px 16px;
    border-radius: var(--yr-radius-md);
    background: var(--color-brand-500);
    color: #fff;
    font-size: 13.5px;
    font-weight: 600;
    box-shadow: var(--shadow-warm);
    white-space: nowrap;
  }
  .primary-btn:hover {
    background: var(--color-primary-hover);
  }
  .primary-btn:active {
    transform: scale(0.98);
  }

  .warnings {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 16px;
  }
  .warning {
    display: flex;
    gap: 9px;
    align-items: flex-start;
    padding: 11px 14px;
    border: 1px solid rgba(245, 158, 11, 0.35);
    border-radius: var(--yr-radius-md);
    background: rgba(245, 158, 11, 0.1);
    color: #92400e;
  }
  :global(.dark) .warning {
    color: #fbbf24;
  }
  .warning p {
    margin: 0;
    font-size: 13px;
  }
  .warning.inline {
    margin-top: 10px;
  }

  .panel {
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-soft);
    padding: 16px 18px;
    margin-bottom: 16px;
  }
  .panel-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .panel-title {
    margin: 0;
    font-weight: 600;
  }
  .panel-desc {
    margin: 2px 0 0;
    font-size: 13px;
    color: var(--color-text-muted);
  }
  .state-pill {
    flex-shrink: 0;
    font-size: 12px;
    font-weight: 650;
    padding: 3px 11px;
    border-radius: var(--yr-radius-pill);
    background: var(--color-surface-2);
    color: var(--color-text-muted);
  }
  .state-pill.on {
    background: var(--yr-menu-providers-soft);
    color: #15803d;
  }
  :global(.dark) .state-pill.on {
    color: #4ade80;
  }

  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    margin-bottom: 16px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface);
    color: var(--color-text-muted);
  }
  .search input {
    border: 0;
    outline: 0;
    background: none;
    color: var(--color-text-main);
    font: inherit;
    font-size: 13.5px;
    width: 100%;
    min-width: 0;
  }

  .key-list {
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .key-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .key-card.paused {
    opacity: 0.65;
  }
  .key-section {
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-soft);
    padding: 14px 16px;
  }
  .section-head {
    display: flex;
    align-items: center;
    gap: 9px;
    flex-wrap: wrap;
  }
  .section-head h2,
  .section-title {
    margin: 0;
    font-size: 13.5px;
    font-weight: 650;
  }
  .section-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    flex-shrink: 0;
  }
  .section-chip.endpoint {
    background: var(--yr-menu-endpoint-soft);
    color: var(--yr-menu-endpoint);
  }
  .section-chip.scan {
    background: var(--yr-menu-scan-soft);
    color: var(--yr-menu-scan);
  }
  .section-chip.routing {
    background: var(--yr-menu-routing-soft);
    color: var(--yr-menu-routing);
  }
  .tag {
    font-size: 11px;
    font-weight: 650;
    padding: 2px 8px;
    border-radius: var(--yr-radius-pill);
  }
  .tag.amber {
    background: rgba(245, 158, 11, 0.14);
    color: #b45309;
  }
  .tag.red {
    background: rgba(207, 34, 46, 0.1);
    color: var(--color-danger);
  }
  .tag.neutral {
    background: var(--color-surface-2);
    color: var(--color-text-muted);
  }
  :global(.dark) .tag.amber {
    color: #fbbf24;
  }

  .key-name {
    margin: 12px 0 2px;
    font-weight: 600;
    font-size: 15px;
    overflow-wrap: anywhere;
  }
  .key-value {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
  }
  .key-value code {
    font-size: 12.5px;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: 8px;
    color: var(--color-text-muted);
    flex-shrink: 0;
  }
  .icon-btn:hover {
    background: var(--color-surface-2);
    color: var(--color-primary-text);
  }
  .key-meta {
    margin: 4px 0 0;
    font-size: 12px;
    color: var(--color-text-subtle);
  }
  .section-desc {
    margin: 10px 0 0;
    font-size: 13px;
    color: var(--color-text-muted);
  }
  .allow-list {
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .allow-list code {
    font-size: 12px;
    background: var(--color-surface-2);
    border-radius: 7px;
    padding: 3px 8px;
    overflow-wrap: anywhere;
  }

  .section-toggle {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    text-align: left;
    padding: 0;
  }
  .chevron {
    margin-left: auto;
    display: inline-flex;
    color: var(--color-text-muted);
    transition: transform var(--yr-anim-base) var(--yr-ease-standard);
  }
  .chevron.open {
    transform: rotate(180deg);
  }
  .collapse {
    display: grid;
    grid-template-rows: 0fr;
    transition: grid-template-rows var(--yr-anim-slow) var(--yr-ease-in-out);
  }
  .collapse.open {
    grid-template-rows: 1fr;
  }
  .collapse-inner {
    overflow: hidden;
  }
  .rows {
    margin: 12px 0 2px;
    display: flex;
    flex-direction: column;
  }
  .row {
    display: flex;
    justify-content: space-between;
    gap: 16px;
    padding: 7px 0;
    border-top: 1px solid var(--color-border-subtle);
    font-size: 13px;
  }
  .row dt {
    color: var(--color-text-muted);
    flex-shrink: 0;
  }
  .row dd {
    margin: 0;
    font-weight: 550;
    text-align: right;
    overflow-wrap: anywhere;
  }

  .empty {
    text-align: center;
    padding: 48px 20px;
    border: 1px dashed var(--color-border);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
  }
  .empty-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 56px;
    height: 56px;
    border-radius: 50%;
    background: var(--yr-menu-endpoint-soft);
    color: var(--color-primary-text);
    margin-bottom: 14px;
  }
  .empty-title {
    margin: 0 0 4px;
    font-weight: 650;
    font-size: 15px;
  }
  .empty-desc {
    margin: 0 0 18px;
    color: var(--color-text-muted);
    font-size: 13.5px;
  }
  .no-result {
    color: var(--color-text-muted);
    font-size: 13.5px;
  }

  .skeleton {
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    padding: 20px 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .skeleton-line {
    height: 14px;
    width: 60%;
    border-radius: 7px;
    background: var(--color-surface-2);
    animation: pulse 1.4s var(--yr-ease-in-out) infinite;
  }
  .skeleton-line.wide {
    width: 85%;
  }
  .skeleton-line.narrow {
    width: 38%;
  }
  @keyframes pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.45;
    }
  }
</style>
