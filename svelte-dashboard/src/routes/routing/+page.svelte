<script>
  // Routing v2 (ringkasan baca): konfigurasi aktif, tangga model, dan
  // log keputusan terakhir dari API yang sama dengan halaman Routing
  // legacy. Mengubah ambang/preset/power/label/job masih di dashboard
  // lama (tautan di kepala) — halaman ini tidak menyimpan apa pun.
  import { onMount } from "svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import {
    fetchRoutingConfig,
    fetchRoutingDecisions,
    fetchRoutingLadder,
  } from "../../lib/api.js";
  import {
    configRows,
    decisionSummary,
    ladderCounts,
    ladderPrice,
    sortedLadder,
    tierLabel,
  } from "../../lib/routing.js";

  const MODES = [
    { value: "live", label: "Live" },
    { value: "shadow", label: "Shadow" },
    { value: "combo", label: "Combo" },
  ];

  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let config = $state(null);
  let ladder = $state([]);
  let decisions = $state([]);
  let decisionCounts = $state({ total: null, liveCount: null, shadowCount: null });
  let mode = $state("live");
  let ladderSearch = $state("");

  const rows = $derived(configRows(config));
  const counts = $derived(ladderCounts(ladder));
  const visibleLadder = $derived(
    sortedLadder(ladder).filter(
      (e) =>
        !ladderSearch.trim() ||
        String(e.modelStr || "").toLowerCase().includes(ladderSearch.trim().toLowerCase())
    )
  );

  async function load() {
    loading = true;
    error = "";
    try {
      const [cfg, lad, dec] = await Promise.all([
        fetchRoutingConfig(),
        fetchRoutingLadder(),
        fetchRoutingDecisions(mode, 20),
      ]);
      config = cfg;
      ladder = lad;
      decisions = dec.decisions;
      decisionCounts = dec;
    } catch (e) {
      error = e.message || "Gagal memuat routing.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  async function setMode(value) {
    if (value === mode) return;
    mode = value;
    try {
      const dec = await fetchRoutingDecisions(value, 20);
      decisions = dec.decisions;
      decisionCounts = dec;
    } catch (e) {
      error = e.message || "Gagal memuat log keputusan.";
      errorStatus = e.status || 0;
    }
  }

  onMount(load);
</script>

<svelte:head><title>Routing — YurRouter</title></svelte:head>

<header class="page-head">
  <div>
    <h1>Routing</h1>
    <p class="lede">
      Ringkasan smart routing: konfigurasi aktif, tangga model, dan keputusan terakhir.
      {#if decisionCounts.total !== null}
        {decisionCounts.total} keputusan tercatat ({decisionCounts.liveCount ?? 0} live,
        {decisionCounts.shadowCount ?? 0} shadow).
      {/if}
    </p>
  </div>
  <div class="head-actions">
    <button type="button" class="ghost-btn yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
    <a class="ghost-btn yr-transition" href="/dashboard/routing">Ubah di dashboard lama</a>
  </div>
</header>

{#if loading && !config}
  <div class="skeleton" aria-label="Memuat routing">
    <div class="skeleton-line wide"></div>
    <div class="skeleton-line"></div>
    <div class="skeleton-line narrow"></div>
  </div>
{:else if error && !config}
  <div class="empty">
    <p class="empty-title">{error}</p>
    {#if errorStatus === 401}
      <a class="primary-btn yr-transition" href="/login">Masuk lagi</a>
    {:else}
      <button type="button" class="primary-btn yr-transition" onclick={load}>Coba lagi</button>
    {/if}
  </div>
{:else}
  {#if error}
    <div class="notice-error" role="alert">
      <Icon name="warning" size={16} />
      <p>{error}</p>
    </div>
  {/if}

  <section class="panel" aria-label="Konfigurasi aktif">
    <div class="panel-head">
      <span class="chip"><Icon name="route" size={16} /></span>
      <h2>Konfigurasi aktif</h2>
    </div>
    <dl class="rows">
      {#each rows as row (row.label)}
        <div class="row">
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      {/each}
    </dl>
  </section>

  <section class="panel" aria-label="Tangga model">
    <div class="panel-head">
      <span class="chip"><Icon name="layers" size={16} /></span>
      <h2>Tangga model</h2>
      <span class="tag">{counts.total} model</span>
      <span class="tag">{counts.light} ringan</span>
      <span class="tag">{counts.medium} menengah</span>
      <span class="tag">{counts.heavy} berat</span>
    </div>
    <p class="panel-desc">
      Termurah yang sehat dulu, naik bila gagal atau kuota habis. Power 1–4 ringan,
      5–7 menengah, 8–10 berat.
    </p>
    {#if ladder.length > 8}
      <div class="search">
        <Icon name="search" size={16} />
        <input type="search" placeholder="Cari model" aria-label="Cari model" bind:value={ladderSearch} />
      </div>
    {/if}
    {#if ladder.length === 0}
      <p class="muted">Belum ada model di tangga — sambungkan provider dulu di dashboard lama.</p>
    {:else if visibleLadder.length === 0}
      <p class="muted">Tidak ada model cocok dengan “{ladderSearch}”.</p>
    {:else}
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Model</th><th class="num">Power</th><th>Tingkat</th><th>Capability</th><th class="num">Harga/1jt</th><th>Sehat</th></tr>
          </thead>
          <tbody>
            {#each visibleLadder as entry (entry.modelStr)}
              <tr>
                <td class="name">
                  <code>{entry.modelStr}</code>
                  {#if entry.source}<span class="muted"> · {entry.source}</span>{/if}
                </td>
                <td class="num">{entry.power ?? "—"}</td>
                <td><span class="tag tier-{entry.tier}">{tierLabel(entry.tier)}</span></td>
                <td class="muted">{(entry.capabilities || []).join(", ") || "—"}</td>
                <td class="num">{ladderPrice(entry)}</td>
                <td class="muted">{entry.health === "healthy" ? "Sehat" : entry.health === "unknown" || !entry.health ? "—" : entry.health}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>

  <section class="panel" aria-label="Log keputusan">
    <div class="panel-head">
      <span class="chip"><Icon name="assessment" size={16} /></span>
      <h2>Kenapa model ini dipilih</h2>
    </div>
    <div class="modes" role="group" aria-label="Mode keputusan">
      {#each MODES as m (m.value)}
        <button
          type="button"
          class="mode-btn yr-transition"
          class:active={mode === m.value}
          aria-pressed={mode === m.value}
          onclick={() => setMode(m.value)}
        >
          {m.label}
        </button>
      {/each}
      <a class="mode-link" href={`/api/usage/export?source=routing&format=csv&mode=${mode}`}>
        <Icon name="download" size={14} /> CSV
      </a>
    </div>
    {#if decisions.length === 0}
      <p class="muted">
        Belum ada keputusan {mode === "shadow" ? "shadow" : mode === "combo" ? "combo" : "live"}.
      </p>
    {:else}
      {#each decisions as d (d.id)}
        <details class="decision">
          <summary>{decisionSummary(d)}</summary>
          {#if (d.reasons || []).length}
            <ul class="reasons">
              {#each d.reasons as reason, i (i)}<li>{reason}</li>{/each}
            </ul>
          {/if}
          {#if (d.candidates || []).filter((c) => c.model !== d.chosenModel).length}
            <p class="alt-title">Alternatif (kenapa tidak dipilih)</p>
            <ul class="reasons">
              {#each d.candidates.filter((c) => c.model !== d.chosenModel) as c, i (i)}
                <li>{c.model}{c.tier ? ` (${tierLabel(c.tier)})` : ""} — {c.reason || c.whyNot || "tanpa alasan tercatat"}</li>
              {/each}
            </ul>
          {/if}
        </details>
      {/each}
    {/if}
  </section>
{/if}

<style>
  .page-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    margin-bottom: 18px;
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
    max-width: 62ch;
  }
  .head-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .ghost-btn,
  .primary-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 9px 14px;
    border-radius: var(--yr-radius-md);
    font-size: 13.5px;
    font-weight: 600;
    white-space: nowrap;
  }
  .ghost-btn {
    background: var(--color-surface-2);
    color: var(--color-text-main);
  }
  .ghost-btn:hover:not(:disabled) {
    background: var(--color-surface-3);
  }
  .ghost-btn:disabled {
    opacity: 0.6;
  }
  .primary-btn {
    background: var(--color-brand-500);
    color: #fff;
    box-shadow: var(--shadow-warm);
  }
  .notice-error {
    display: flex;
    gap: 9px;
    align-items: flex-start;
    padding: 11px 14px;
    margin-bottom: 16px;
    border: 1px solid rgba(207, 34, 46, 0.35);
    border-radius: var(--yr-radius-md);
    background: rgba(207, 34, 46, 0.08);
    color: var(--color-danger);
    font-size: 13.5px;
  }
  .notice-error p {
    margin: 0;
  }
  .panel {
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-soft);
    padding: 16px 18px;
    margin-bottom: 16px;
    min-width: 0;
  }
  .panel-head {
    display: flex;
    align-items: center;
    gap: 9px;
    flex-wrap: wrap;
  }
  .panel-head h2 {
    margin: 0;
    font-size: 14px;
    font-weight: 650;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    flex-shrink: 0;
    background: var(--yr-menu-routing-soft);
    color: var(--yr-menu-routing);
  }
  .panel-desc {
    margin: 10px 0 0;
    font-size: 13px;
    color: var(--color-text-muted);
  }
  .tag {
    font-size: 11px;
    font-weight: 650;
    padding: 2px 8px;
    border-radius: var(--yr-radius-pill);
    background: var(--color-surface-2);
    color: var(--color-text-muted);
    white-space: nowrap;
  }
  .tag.tier-light {
    background: rgba(21, 128, 61, 0.12);
    color: #15803d;
  }
  .tag.tier-medium {
    background: rgba(245, 158, 11, 0.14);
    color: #b45309;
  }
  .tag.tier-heavy {
    background: rgba(207, 34, 46, 0.1);
    color: var(--color-danger);
  }
  :global(.dark) .tag.tier-light {
    color: #4ade80;
  }
  :global(.dark) .tag.tier-medium {
    color: #fbbf24;
  }
  .rows {
    margin: 10px 0 0;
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
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    margin: 14px 0 4px;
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
  .table-wrap {
    overflow-x: auto;
    margin-top: 12px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  th {
    text-align: left;
    font-weight: 600;
    color: var(--color-text-muted);
    padding: 0 10px 7px 0;
    border-bottom: 1px solid var(--color-border-subtle);
    white-space: nowrap;
  }
  td {
    padding: 7px 10px 7px 0;
    border-bottom: 1px solid var(--color-border-subtle);
    vertical-align: top;
  }
  tbody tr:last-child td {
    border-bottom: 0;
  }
  .num {
    text-align: right;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .name {
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .name code {
    font-size: 12.5px;
  }
  .muted {
    color: var(--color-text-muted);
    font-size: 13px;
  }
  .modes {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
    padding: 4px;
    margin: 14px 0 8px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    width: fit-content;
    max-width: 100%;
  }
  .mode-btn {
    padding: 6px 12px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 550;
    color: var(--color-text-muted);
  }
  .mode-btn:hover {
    color: var(--color-text-main);
    background: var(--color-surface-2);
  }
  .mode-btn.active {
    background: var(--color-brand-500);
    color: #fff;
  }
  .mode-link {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 6px 10px;
    font-size: 13px;
    font-weight: 550;
    color: var(--color-text-muted);
  }
  .mode-link:hover {
    color: var(--color-text-main);
  }
  .decision {
    border-top: 1px solid var(--color-border-subtle);
    padding: 9px 0;
    font-size: 13px;
  }
  .decision summary {
    cursor: pointer;
    overflow-wrap: anywhere;
  }
  .reasons {
    margin: 8px 0 0;
    padding-left: 20px;
    color: var(--color-text-muted);
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .alt-title {
    margin: 10px 0 0;
    font-weight: 600;
    font-size: 13px;
  }
  .empty {
    text-align: center;
    padding: 48px 20px;
    border: 1px dashed var(--color-border);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
  }
  .empty-title {
    margin: 0 0 14px;
    font-weight: 650;
    font-size: 15px;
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
