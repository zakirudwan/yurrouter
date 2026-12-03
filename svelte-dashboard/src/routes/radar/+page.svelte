<script>
  // Radar v2 — API yang sama dengan RadarClient legacy:
  // GET /api/yur/radar (data lokal saja: combo, intel model gratis,
  // penawaran free pool, checklist penyiapan).
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import { fetchRadar } from "../../lib/api.js";
  import { fmtNum, fmtPct, fmtScore, fmtTime } from "../../lib/format.js";
  // Format limit yang sama dengan legacy (sumber tunggal di repo induk).
  import { fmtLimit } from "../../../../src/lib/yur/radarFormat.js";

  const STATUS = {
    healthy: { tone: "ok", label: "SEHAT" },
    degraded: { tone: "warn", label: "TERGANGGU" },
    down: { tone: "bad", label: "MATI" },
    idle: { tone: "", label: "IDLE" },
  };

  let data = $state(null);
  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);

  const combos = $derived(data?.combos || { items: [], total: 0, troubledCount: 0, presets: [] });
  const intel = $derived(
    data?.intel || { topFree: [], connectedProviders: [], connectedCount: 0, recentlyScanned: [] }
  );
  const offers = $derived(data?.offers || { items: [], total: 0 });
  const setup = $derived(data?.setup || { steps: [], doneCount: 0, totalCount: 0 });
  const availablePresets = $derived((combos.presets || []).filter((p) => !p.exists));

  async function load() {
    loading = true;
    error = "";
    try {
      data = await fetchRadar();
    } catch (e) {
      error = e.message || "Gagal memuat radar.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  onMount(load);
</script>

<svelte:head><title>Radar — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Radar</h1>
    <p class="yr-lede">
      Katalog penemuan dari data lokal — combo, model gratis terbaik, penawaran free pool, dan
      langkah penyiapan.
      {#if data?.checkedAt}Diperbarui {fmtTime(data.checkedAt)}, tanpa feed eksternal.{/if}
    </p>
  </div>
  <div class="yr-head-actions">
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
  </div>
</header>

{#if loading && !data}
  <div class="yr-skeleton" aria-label="Memuat radar">
    <div class="yr-skeleton-line wide"></div>
    <div class="yr-skeleton-line"></div>
    <div class="yr-skeleton-line narrow"></div>
  </div>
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

  <section class="yr-panel" aria-label="Ringkasan radar">
    <div class="yr-stat-grid" style="margin-top:0">
      <div class="yr-stat">
        <div class="yr-stat-value">{combos.total}</div>
        <div class="yr-stat-label">combo</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{intel.connectedCount}</div>
        <div class="yr-stat-label">provider terhubung</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{offers.total}</div>
        <div class="yr-stat-label">penawaran gratis routable</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{setup.doneCount}/{setup.totalCount}</div>
        <div class="yr-stat-label">langkah penyiapan selesai</div>
      </div>
    </div>
  </section>

  <section class="yr-panel" aria-label="Combos">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-combo-soft);color:var(--yr-menu-combo)">
        <Icon name="layers" size={16} />
      </span>
      <h2>Combos</h2>
      <span class="yr-spacer"></span>
      <a class="yr-btn ghost small yr-transition" href="/dashboard/combos">Lihat Combo</a>
    </div>
    {#if combos.items.length === 0}
      <p class="yr-panel-desc">
        Belum ada combo. Buat combo pertama dari preset atau susun manual — combo menggabungkan
        beberapa model jadi satu nama.
      </p>
    {:else}
      <ul class="yr-list">
        {#each combos.items as combo (combo.name)}
          {@const meta = STATUS[combo.status] || STATUS.idle}
          <li class="yr-list-row">
            <span class="yr-list-main"><strong>{combo.name}</strong></span>
            <span class="yr-small">
              {combo.members} anggota · {fmtNum(combo.requests24h)} req/24 jam · sukses {fmtPct(combo.successRate)}
            </span>
            <span class="yr-tag {meta.tone}">{meta.label}</span>
          </li>
        {/each}
      </ul>
    {/if}
    {#if combos.troubledCount > 0}
      <p class="yr-panel-desc">{combos.troubledCount} combo bermasalah (terganggu/mati) — cek di halaman Combo.</p>
    {/if}
    {#if availablePresets.length > 0}
      <p class="yr-panel-desc">Preset yang belum dibuat:</p>
      <div class="tag-cloud">
        {#each availablePresets as preset (`${preset.source}:${preset.name}`)}
          <span class="yr-tag">{preset.name} <span>({preset.source} · {preset.models.length} model)</span></span>
        {/each}
      </div>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Intel">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-scan-soft);color:var(--yr-menu-scan)">
        <Icon name="leaderboard" size={16} />
      </span>
      <h2>Intel</h2>
      <span class="yr-spacer"></span>
      <a class="yr-btn ghost small yr-transition" href="/v2/free-rankings/">Peringkat lengkap</a>
    </div>

    <h3 class="subhead">Model gratis peringkat teratas (24 jam)</h3>
    {#if intel.topFree.length === 0}
      <p class="yr-panel-desc">
        Belum ada model gratis yang cukup data — pakai model gratis sampai tercatat di health
        matrix, atau tambah lewat Free Pool.
      </p>
    {:else}
      <ul class="yr-list">
        {#each intel.topFree as entry (`${entry.provider}/${entry.model}`)}
          <li class="yr-list-row">
            <span class="yr-list-main"><code>{entry.provider}/{entry.model}</code></span>
            {#if entry.displayName}<span class="yr-small">{entry.displayName}</span>{/if}
            <span class="yr-small">skor <strong>{fmtScore(entry.score)}</strong> · sukses {fmtPct(entry.successRate)}</span>
            {#if !entry.ranked}<span class="yr-tag warn">data belum cukup</span>{/if}
          </li>
        {/each}
      </ul>
    {/if}

    <h3 class="subhead">Provider terhubung</h3>
    {#if intel.connectedProviders.length === 0}
      <p class="yr-panel-desc">Belum ada provider terhubung — hubungkan satu dulu supaya ada yang bisa di-routing.</p>
    {:else}
      <div class="tag-cloud">
        {#each intel.connectedProviders as provider (provider)}
          <span class="yr-tag">{provider}</span>
        {/each}
      </div>
    {/if}

    <h3 class="subhead">Baru lolos scan</h3>
    {#if intel.recentlyScanned.length === 0}
      <p class="yr-panel-desc">Belum ada hasil scan — jalankan scan liveness dari halaman Scan.</p>
    {:else}
      <ul class="yr-list">
        {#each intel.recentlyScanned as scan (`${scan.provider}/${scan.model}`)}
          <li class="yr-list-row">
            <span class="yr-list-main"><code>{scan.provider}/{scan.model}</code></span>
            {#if scan.verdict}
              <span class="yr-tag {scan.verdict === 'asli' || scan.verdict === 'hidup' ? 'ok' : ''}">
                {String(scan.verdict).toUpperCase()}
              </span>
            {/if}
            {#if scan.scannedAt}<span class="yr-small">{fmtTime(scan.scannedAt)}</span>{/if}
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Offers">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-freepool-soft);color:var(--yr-menu-freepool)">
        <Icon name="group" size={16} />
      </span>
      <h2>Offers</h2>
      <span class="yr-spacer"></span>
      <a class="yr-btn ghost small yr-transition" href="/dashboard/free-pool">Lihat Pool Gratis</a>
    </div>
    <p class="yr-panel-desc">Penawaran free pool — model gratis yang routable beserta limitnya.</p>
    {#if offers.items.length === 0}
      <p class="yr-panel-desc">
        Belum ada model gratis yang routable di katalog free pool. Tambah entri lewat Free Pool
        atau tunggu sinkronisasi katalog.
      </p>
    {:else}
      <div class="offer-grid">
        {#each offers.items as offer (`${offer.provider}/${offer.modelId}`)}
          {@const limits = [
            fmtLimit(offer.rpmLimit, "RPM"),
            fmtLimit(offer.tpmLimit, "TPM"),
            fmtLimit(offer.monthlyTokenBudget, "token/bulan"),
            offer.contextWindow ? `${fmtNum(offer.contextWindow)} konteks` : null,
          ].filter(Boolean)}
          <div class="offer">
            <div class="offer-name">{offer.displayName || offer.modelId}</div>
            <div class="yr-small yr-break"><code>{offer.provider}/{offer.modelId}</code></div>
            <div class="tag-cloud">
              {#if offer.power != null}<span class="yr-tag info">power {offer.power}</span>{/if}
              {#if offer.sizeLabel}<span class="yr-tag">{offer.sizeLabel}</span>{/if}
              {#if offer.source}<span class="yr-tag">{offer.source}</span>{/if}
            </div>
            <p class="yr-small offer-limits">{limits.length ? limits.join(" · ") : "Tanpa limit tercatat"}</p>
          </div>
        {/each}
      </div>
      {#if offers.total > offers.items.length}
        <p class="yr-panel-desc">
          Menampilkan {offers.items.length} dari {offers.total} penawaran — selengkapnya di Free Pool.
        </p>
      {/if}
    {/if}
  </section>

  <section class="yr-panel" aria-label="Setup">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-scan-soft);color:var(--yr-menu-scan)">
        <Icon name="route" size={16} />
      </span>
      <h2>Setup</h2>
    </div>
    <p class="yr-panel-desc">Penyiapan langkah demi langkah — centang terisi otomatis dari data yang sudah ada.</p>
    {#if setup.steps.length === 0}
      <p class="yr-panel-desc">Checklist belum tersedia.</p>
    {:else}
      <ol class="yr-list">
        {#each setup.steps as step, i (step.id)}
          <li class="yr-list-row">
            <span class="step-mark" class:done={step.done}>{step.done ? "✓" : i + 1}</span>
            <span class="yr-list-main">
              <strong>{step.label}</strong>
              <span class="yr-small step-detail">{step.detail}</span>
            </span>
            <a class="yr-btn ghost small yr-transition" href={step.href}>Buka</a>
          </li>
        {/each}
      </ol>
    {/if}
  </section>
{/if}

<style>
  .subhead {
    margin: 18px 0 4px;
    font-size: 13px;
    font-weight: 650;
  }
  .tag-cloud {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 10px;
    min-width: 0;
  }
  .offer-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr));
    gap: 10px;
    margin-top: 14px;
  }
  .offer {
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    padding: 12px 14px;
    min-width: 0;
  }
  .offer-name {
    font-weight: 650;
    overflow-wrap: anywhere;
  }
  .offer-limits {
    margin: 8px 0 0;
    overflow-wrap: anywhere;
  }
  .step-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: 1px solid var(--color-border);
    color: var(--color-text-muted);
    font-size: 12px;
    font-weight: 700;
    flex-shrink: 0;
  }
  .step-mark.done {
    border-color: transparent;
    background: rgba(21, 128, 61, 0.14);
    color: #15803d;
  }
  :global(.dark) .step-mark.done {
    color: #4ade80;
  }
  .step-detail {
    display: block;
  }
</style>
