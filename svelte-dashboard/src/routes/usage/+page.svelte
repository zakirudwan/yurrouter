<script>
  // Usage v2 (ringkasan): periode + kartu ringkasan + grafik token +
  // model/provider teratas + request terakhir, dari API yang sama
  // dengan UsageStats.js. Detail per request, batas provider, dan
  // penghematan rupiah masih di dashboard lama (tautan di kepala).
  import { onMount } from "svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import { fetchUsageChart, fetchUsageStats } from "../../lib/api.js";
  import {
    PERIODS,
    chartBars,
    formatCost,
    formatNumber,
    isEmptyUsage,
    modelName,
    overview,
    providerName,
    topRows,
  } from "../../lib/usage.js";

  let period = $state("today");
  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let stats = $state(null);
  let buckets = $state([]);
  let requestSeq = 0;

  const cards = $derived(overview(stats));
  const bars = $derived(chartBars(buckets));
  const models = $derived(topRows(stats?.byModel, modelName));
  const providers = $derived(topRows(stats?.byProvider, providerName));
  const recent = $derived((stats?.recentRequests || []).slice(0, 10));
  const active = $derived(stats?.activeRequests || []);

  async function load(nextPeriod) {
    const seq = ++requestSeq;
    loading = true;
    error = "";
    try {
      const [statsData, chartData] = await Promise.all([
        fetchUsageStats(nextPeriod),
        fetchUsageChart(nextPeriod).catch(() => []),
      ]);
      if (seq !== requestSeq) return; // periode sudah diganti lagi
      stats = statsData;
      buckets = chartData;
    } catch (e) {
      if (seq !== requestSeq) return;
      error = e.message || "Gagal memuat statistik usage.";
      errorStatus = e.status || 0;
    } finally {
      if (seq === requestSeq) loading = false;
    }
  }

  function setPeriod(value) {
    if (value === period && stats) return;
    period = value;
    load(value);
  }

  onMount(() => load(period));

  function recentTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  }
</script>

<svelte:head><title>Penggunaan — YurRouter</title></svelte:head>

<header class="page-head">
  <div>
    <h1>Penggunaan</h1>
    <p class="lede">Request, token, dan estimasi biaya upstream per periode.</p>
  </div>
  <div class="head-actions">
    <a class="ghost-btn yr-transition" href="/api/usage/export?source=usage&format=csv">
      <Icon name="download" size={15} /> CSV
    </a>
    <a class="ghost-btn yr-transition" href="/api/usage/export?source=usage&format=json">
      <Icon name="download" size={15} /> JSON
    </a>
    <a class="ghost-btn yr-transition" href="/dashboard/usage">Detail di dashboard lama</a>
  </div>
</header>

<div class="periods" role="group" aria-label="Periode penggunaan">
  {#each PERIODS as p (p.value)}
    <button
      type="button"
      class="period-btn yr-transition"
      class:active={period === p.value}
      aria-pressed={period === p.value}
      disabled={loading}
      onclick={() => setPeriod(p.value)}
    >
      {p.label}
    </button>
  {/each}
  <button type="button" class="period-btn yr-transition" disabled={loading} onclick={() => load(period)}>
    <Icon name="refresh" size={14} /> Muat ulang
  </button>
</div>

{#if loading && !stats}
  <div class="skeleton" aria-label="Memuat usage">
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
      <button type="button" class="primary-btn yr-transition" onclick={() => load(period)}>Coba lagi</button>
    {/if}
  </div>
{:else if isEmptyUsage(stats)}
  <div class="empty">
    <span class="empty-chip" aria-hidden="true"><Icon name="bar_chart" size={28} /></span>
    <p class="empty-title">Belum ada usage pada periode ini</p>
    <p class="empty-desc">Request yang masuk lewat endpoint akan tercatat di sini.</p>
  </div>
{:else}
  <div class="cards" class:dim={loading}>
    {#each cards as card (card.id)}
      <article class="card">
        <span class="card-head">
          <span class="chip" aria-hidden="true"><Icon name={card.icon} size={16} /></span>
          <span class="card-label">{card.label}</span>
        </span>
        <span class="card-value" title={card.value}>{card.value}</span>
        {#if card.sub}<span class="card-sub">{card.sub}</span>{/if}
      </article>
    {/each}
  </div>

  {#if active.length}
    <section class="panel" aria-label="Request berjalan">
      <h2>Request berjalan</h2>
      <ul class="plain-list">
        {#each active as item (item.model + item.provider + item.account)}
          <li>
            <span class="dot" aria-hidden="true"></span>
            <code>{item.model}</code>
            <span class="muted">{item.provider} · {item.account} · {item.count} berjalan</span>
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if bars.some((b) => b.tokens > 0)}
    <section class="panel" aria-label="Grafik token">
      <h2>Token per {period === "today" || period === "24h" ? "jam" : "hari"}</h2>
      <div class="chart" role="img" aria-label="Grafik batang token pada periode terpilih">
        {#each bars as bar, i (i)}
          <div class="bar-wrap" title={`${bar.label}: ${formatNumber(bar.tokens)} token, ${formatNumber(bar.requests)} permintaan`}>
            <div class="bar" style="height:{bar.heightPct}%"></div>
          </div>
        {/each}
      </div>
      <div class="chart-labels">
        <span>{bars[0]?.label || ""}</span>
        <span>{bars[bars.length - 1]?.label || ""}</span>
      </div>
    </section>
  {/if}

  <div class="two-col">
    <section class="panel" aria-label="Model teratas">
      <h2>Model teratas</h2>
      {#if models.length}
        <div class="table-wrap">
        <table>
          <thead><tr><th>Model</th><th class="num">Request</th><th class="num">Token</th><th class="num">Biaya</th></tr></thead>
          <tbody>
            {#each models as row (row.key)}
              <tr>
                <td class="name" title={row.name}>{row.name}</td>
                <td class="num">{formatNumber(row.requests)}</td>
                <td class="num">{formatNumber(row.promptTokens + row.completionTokens)}</td>
                <td class="num">~{formatCost(row.cost)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
        </div>
      {:else}
        <p class="muted">Belum ada data model.</p>
      {/if}
    </section>

    <section class="panel" aria-label="Provider teratas">
      <h2>Provider teratas</h2>
      {#if providers.length}
        <div class="table-wrap">
        <table>
          <thead><tr><th>Provider</th><th class="num">Request</th><th class="num">Token</th><th class="num">Biaya</th></tr></thead>
          <tbody>
            {#each providers as row (row.key)}
              <tr>
                <td class="name" title={row.name}>{row.name}</td>
                <td class="num">{formatNumber(row.requests)}</td>
                <td class="num">{formatNumber(row.promptTokens + row.completionTokens)}</td>
                <td class="num">~{formatCost(row.cost)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
        </div>
      {:else}
        <p class="muted">Belum ada data provider.</p>
      {/if}
    </section>
  </div>

  {#if recent.length}
    <section class="panel" aria-label="Request terakhir">
      <h2>Request terakhir</h2>
      <div class="table-wrap">
      <table>
        <thead><tr><th>Model</th><th class="num">Masuk / keluar</th><th class="num">Waktu</th></tr></thead>
        <tbody>
          {#each recent as item, i (i)}
            <tr>
              <td class="name" title={item.model}>
                <span class="dot" class:bad={item.status && item.status !== "ok" && item.status !== "success"} aria-hidden="true"></span>
                {item.model}
                {#if item.provider}<span class="muted"> · {item.provider}</span>{/if}
              </td>
              <td class="num">{formatNumber(item.promptTokens)} / {formatNumber(item.completionTokens)}</td>
              <td class="num muted">{recentTime(item.timestamp)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
      </div>
    </section>
  {/if}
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
    max-width: 56ch;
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
  .ghost-btn:hover {
    background: var(--color-surface-3);
  }
  .primary-btn {
    background: var(--color-brand-500);
    color: #fff;
    box-shadow: var(--shadow-warm);
  }
  .primary-btn:hover {
    background: var(--color-primary-hover);
  }
  .periods {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    padding: 4px;
    margin-bottom: 16px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface);
    width: fit-content;
    max-width: 100%;
  }
  .period-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 6px 12px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 550;
    color: var(--color-text-muted);
  }
  .period-btn:hover:not(:disabled) {
    color: var(--color-text-main);
    background: var(--color-surface-2);
  }
  .period-btn.active {
    background: var(--color-brand-500);
    color: #fff;
  }
  .period-btn:disabled {
    opacity: 0.6;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    margin-bottom: 16px;
  }
  @media (min-width: 860px) {
    .cards {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
  .cards.dim {
    opacity: 0.55;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
    padding: 15px 16px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-soft);
  }
  .card-head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    flex-shrink: 0;
    background: var(--yr-menu-usage-soft);
    color: var(--yr-menu-usage);
  }
  .card-label {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--color-text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .card-value {
    font-size: 22px;
    font-weight: 700;
    line-height: 1.15;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .card-sub {
    font-size: 11.5px;
    color: var(--color-text-muted);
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
  .panel h2 {
    margin: 0 0 12px;
    font-size: 14px;
    font-weight: 650;
  }
  .two-col {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }
  @media (min-width: 860px) {
    .two-col {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .two-col .panel {
    margin-bottom: 16px;
  }
  .table-wrap {
    overflow-x: auto;
    max-width: 100%;
    min-width: 0;
    overscroll-x: contain;
  }
  table {
    width: 100%;
    /* Di bawah ini tabel digeser mendatar di dalam wrapper, bukan
       menekan kolom angka nowrap sampai halaman ikut melebar. */
    min-width: 440px;
    border-collapse: collapse;
    font-size: 13px;
  }
  th {
    text-align: left;
    font-weight: 600;
    color: var(--color-text-muted);
    padding: 0 8px 7px 0;
    border-bottom: 1px solid var(--color-border-subtle);
  }
  td {
    padding: 7px 8px 7px 0;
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
  th.num {
    padding-right: 0;
  }
  td.num {
    padding-right: 0;
  }
  .name {
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .muted {
    color: var(--color-text-muted);
  }
  .plain-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 7px;
    font-size: 13px;
  }
  .plain-list li {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--color-success);
    flex-shrink: 0;
  }
  .dot.bad {
    background: var(--color-danger);
  }
  .chart {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 120px;
  }
  .bar-wrap {
    flex: 1;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: flex-end;
  }
  .bar {
    width: 100%;
    min-height: 2px;
    border-radius: 3px 3px 0 0;
    background: var(--color-brand-500);
  }
  .chart-labels {
    display: flex;
    justify-content: space-between;
    margin-top: 7px;
    font-size: 11.5px;
    color: var(--color-text-muted);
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
    background: var(--yr-menu-usage-soft);
    color: var(--yr-menu-usage);
    margin-bottom: 14px;
  }
  .empty-title {
    margin: 0 0 4px;
    font-weight: 650;
    font-size: 15px;
  }
  .empty-desc {
    margin: 0;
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
