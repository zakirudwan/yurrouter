<script>
  // Peringkat Gratis v2 — API yang sama dengan FreeRankingsClient
  // legacy: GET /api/yur/free-rankings?range=. Skor kesehatan model
  // gratis; model berverdict palsu tidak diranking.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import FilterBar from "../../lib/components/FilterBar.svelte";
  import Skeleton from "../../lib/components/Skeleton.svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import { fetchFreeRankings } from "../../lib/api.js";
  import { fmtLatency, fmtPct, fmtScore, fmtTime } from "../../lib/format.js";

  const RANGES = [
    { value: "1h", label: "1 jam" },
    { value: "24h", label: "24 jam" },
    { value: "7d", label: "7 hari" },
    { value: "30d", label: "30 hari" },
  ];
  const VERDICT = {
    asli: { tone: "ok", label: "ASLI" },
    "lolos-ringan": { tone: "info", label: "LOLOS RINGAN" },
    curiga: { tone: "warn", label: "CURIGA" },
    "belum-terverifikasi": { tone: "", label: "BELUM TERVERIFIKASI" },
    palsu: { tone: "bad", label: "PALSU" },
  };
  const BREAKDOWN = [
    { key: "s", label: "S sukses" },
    { key: "l", label: "L latensi" },
    { key: "a", label: "A probe" },
    { key: "q", label: "Q keaslian" },
    { key: "c", label: "C kuota" },
  ];

  let data = $state(null);
  let range = $state("24h");
  let query = $state("");
  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);

  const summary = $derived(
    data?.summary || { total: 0, rankedCount: 0, insufficientCount: 0, excludedCount: 0 }
  );
  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const list = data?.rankings || [];
    if (!q) return list;
    return list.filter(
      (e) =>
        `${e.provider}/${e.model}`.toLowerCase().includes(q) ||
        (e.displayName || "").toLowerCase().includes(q)
    );
  });

  async function load() {
    loading = true;
    error = "";
    try {
      data = await fetchFreeRankings(range);
    } catch (e) {
      error = e.message || "Gagal memuat peringkat.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  async function setRange(value) {
    if (value === range) return;
    range = value;
    await load();
  }

  onMount(load);
</script>

<svelte:head><title>Peringkat Gratis — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Peringkat Gratis</h1>
    <p class="yr-lede">
      Model gratis terbaik menurut skor kesehatan — biar gampang milih yang paling bisa diandalkan.
      {#if data?.checkedAt}Diperbarui {fmtTime(data.checkedAt)} · rentang {data.range}.{/if}
    </p>
  </div>
  <div class="yr-head-actions">
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
  </div>
</header>

{#if loading && !data}
  <Skeleton label="Memuat peringkat" />
{:else if error && !data}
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

  <section class="yr-panel" aria-label="Ringkasan peringkat">
    <div class="yr-stat-grid" style="margin-top:0">
      <div class="yr-stat">
        <div class="yr-stat-value">{summary.total}</div>
        <div class="yr-stat-label">model gratis</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{summary.rankedCount}</div>
        <div class="yr-stat-label">cukup data (diranking)</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{summary.insufficientCount}</div>
        <div class="yr-stat-label">data belum cukup</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{summary.excludedCount}</div>
        <div class="yr-stat-label">dikeluarkan (palsu)</div>
      </div>
    </div>
    <div class="yr-form-grid">
      <div class="yr-field">
        <span class="yr-label">Rentang</span>
        <div class="yr-modes" role="group" aria-label="Rentang peringkat">
          {#each RANGES as r (r.value)}
            <button
              type="button"
              class="yr-mode-btn yr-transition"
              class:active={range === r.value}
              aria-pressed={range === r.value}
              disabled={loading}
              onclick={() => setRange(r.value)}
            >
              {r.label}
            </button>
          {/each}
        </div>
      </div>
      <div class="yr-field">
        <span class="yr-label">Cari model</span>
        <FilterBar
          bind:value={query}
          placeholder="mis. antigravity/gemini…"
          label="Cari model"
          accent="quota"
          count={filtered.length}
          total={data?.rankings?.length ?? filtered.length}
        />
      </div>
    </div>
  </section>

  <section class="yr-panel" aria-label="Peringkat">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-quota-soft);color:var(--yr-menu-quota)">
        <Icon name="leaderboard" size={16} />
      </span>
      <h2>Peringkat</h2>
      <span class="yr-tag">{filtered.length} model</span>
    </div>
    {#if filtered.length === 0}
      <p class="yr-panel-desc">
        {query
          ? "Tidak ada model yang cocok dengan pencarian."
          : "Belum ada model gratis — tambah lewat Free Pool atau pakai model gratis sampai tercatat di health matrix."}
      </p>
    {:else}
      <div class="yr-table-wrap">
        <table class="yr-table rankings">
          <thead>
            <tr>
              <th>#</th><th>Model</th><th>Skor</th><th>Breakdown</th><th class="num">n</th>
              <th class="num">Sukses</th><th class="num">p95</th><th>Keaslian</th><th class="num">Kuota</th>
            </tr>
          </thead>
          <tbody>
            {#each filtered as entry (`${entry.provider}/${entry.model}`)}
              {@const verdict = VERDICT[entry.authenticityVerdict] || VERDICT["belum-terverifikasi"]}
              <tr>
                <td class="rank">{entry.rank ?? "—"}</td>
                <td class="model-cell">
                  <div class="yr-break"><code>{entry.provider}/{entry.model}</code></div>
                  {#if entry.displayName}<div class="yr-small">{entry.displayName}</div>{/if}
                  {#if !entry.ranked}<span class="yr-tag warn">data belum cukup</span>{/if}
                </td>
                <td class="score">{fmtScore(entry.score)}<span class="yr-small"> / 100</span></td>
                <td>
                  <div class="breakdown">
                    {#each BREAKDOWN as part (part.key)}
                      {@const value = entry.breakdown?.[part.key]}
                      <div class="breakdown-row" title={part.label}>
                        <span class="breakdown-key">{part.key.toUpperCase()}</span>
                        <span class="breakdown-track">
                          <span
                            class="breakdown-fill"
                            style="width:{value == null ? 0 : Math.round(value * 100)}%"
                          ></span>
                        </span>
                        <span class="breakdown-value">{value == null ? "—" : value.toFixed(2)}</span>
                      </div>
                    {/each}
                  </div>
                </td>
                <td class="num">{entry.n ?? "—"}</td>
                <td class="num">{fmtPct(entry.successRate)}</td>
                <td class="num">{fmtLatency(entry.p95LatencyMs)}</td>
                <td><span class="yr-tag {verdict.tone}">{verdict.label}</span></td>
                <td class="num">{fmtPct(entry.quotaHeadroom)}{entry.quotaExhausted ? " (habis)" : ""}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
    <p class="yr-small footnote">
      Skor menggabungkan sukses (S), latensi (L), probe liveness (A), keaslian (Q), dan sisa
      kuota (C), menyusut ke nilai tengah untuk data tipis. p95 adalah estimasi batas atas
      bucket. Bobot belum dikalibrasi — tuning setelah ada data nyata.
    </p>
  </section>

  {#if data?.excluded?.length}
    <section class="yr-panel" aria-label="Dikeluarkan dari peringkat">
      <div class="yr-panel-head">
        <span class="yr-chip"><Icon name="warning" size={16} /></span>
        <h2>Dikeluarkan dari peringkat</h2>
      </div>
      <p class="yr-panel-desc">Model berverdict palsu — skor tidak dihitung.</p>
      <ul class="yr-list">
        {#each data.excluded as entry (`${entry.provider}/${entry.model}`)}
          <li class="yr-list-row">
            <span class="yr-tag bad">PALSU</span>
            <span class="yr-list-main"><code>{entry.provider}/{entry.model}</code></span>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
{/if}

<style>
  .rankings {
    min-width: 680px;
  }
  .rank {
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .model-cell {
    min-width: 170px;
  }
  .score {
    font-size: 16px;
    font-weight: 700;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .breakdown {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 118px;
  }
  .breakdown-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .breakdown-key {
    font-size: 11px;
    font-weight: 700;
    color: var(--color-text-muted);
    width: 12px;
  }
  .breakdown-track {
    flex: 1;
    height: 6px;
    border-radius: 3px;
    background: var(--color-surface-2);
    overflow: hidden;
  }
  .breakdown-fill {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--color-brand-500);
  }
  .breakdown-value {
    font-size: 11px;
    color: var(--color-text-muted);
    width: 32px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .footnote {
    margin: 14px 0 0;
  }
</style>
