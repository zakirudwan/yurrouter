<script>
  // Gamifikasi v2 — API yang sama dengan GamifikasiClient legacy:
  // GET /api/yur/gamification (badge + poin/level + leaderboard dari
  // data lokal saja). Tahan data kosong: pesan ajakan, bukan error.
  // Helper fetch lokal (bukan lib/api.js) supaya halaman grup ini
  // tidak bentrok dengan worker lain yang mengedit api.js paralel.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import { fmtNum } from "../../lib/format.js";

  let data = $state(null);
  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);

  const badges = $derived(data?.badges || []);
  const earned = $derived(badges.filter((b) => b.didapat));
  const notEarned = $derived(badges.filter((b) => !b.didapat));
  const combos = $derived(data?.leaderboard?.combos || []);
  const models = $derived(data?.leaderboard?.models || []);
  const stats = $derived(data?.stats || {});

  function fmtDate(iso) {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
  }

  async function load() {
    loading = true;
    error = "";
    try {
      const res = await fetch("/api/yur/gamification", { cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (res.status === 401) {
        const err = new Error("Sesi berakhir. Masuk lagi untuk melanjutkan.");
        err.status = 401;
        throw err;
      }
      if (!res.ok) throw new Error(json?.error || "Gagal memuat gamifikasi.");
      data = json;
    } catch (e) {
      error = e.message || "Gagal memuat gamifikasi.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  onMount(load);
</script>

<svelte:head><title>Gamifikasi — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Gamifikasi</h1>
    <p class="yr-lede">
      Badge, poin, dan peringkat dari aktivitas lokal — tanpa target luar, tanpa misi harian.
    </p>
  </div>
  <div class="yr-head-actions">
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
  </div>
</header>

{#if loading && !data}
  <div class="yr-skeleton" aria-label="Memuat gamifikasi">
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

  <section class="yr-panel" aria-label="Poin dan level">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="emoji_events" size={16} />
      </span>
      <h2>Poin &amp; level</h2>
      {#if data?.level}
        <span class="yr-tag info">Level {data.level.level} · {data.level.title} ({data.level.tier})</span>
      {/if}
    </div>
    <div class="yr-stat-grid">
      <div class="yr-stat">
        <div class="yr-stat-value">{fmtNum(data?.poin)}</div>
        <div class="yr-stat-label">total poin</div>
        {#if data?.level}
          <div class="yr-small">{fmtNum(data.level.xpToNextLevel)} XP ke level berikutnya</div>
        {/if}
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{earned.length}/{badges.length}</div>
        <div class="yr-stat-label">badge didapat</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{fmtNum(stats.routedRequests)}</div>
        <div class="yr-stat-label">request ter-routing</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{fmtNum(stats.smartRequests)}</div>
        <div class="yr-stat-label">request smart-routing</div>
      </div>
    </div>
    <p class="yr-panel-desc">
      Poin: +1 per request ter-routing · +10 per combo · +5 per provider terhubung ·
      +20 bila scan liveness terakhir semua provider lolos.
    </p>
  </section>

  <section class="yr-panel" aria-label="Badge">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="emoji_events" size={16} />
      </span>
      <h2>Badge</h2>
      <span class="yr-tag">{earned.length} didapat</span>
    </div>
    <p class="yr-panel-desc">
      Didapat otomatis dari aktivitas — buka halaman ini lagi setelah memakai router untuk memperbarui.
    </p>
    {#if badges.length === 0}
      <div class="yr-form-actions">
        <p class="yr-muted" style="flex:1;min-width:min(220px,100%)">
          Belum ada badge. Hubungkan provider pertama, buat combo, lalu pakai router — badge pertama menanti.
        </p>
        <a class="yr-btn ghost yr-transition" href="/v2/providers/">Hubungkan provider</a>
      </div>
    {:else}
      {#if earned.length > 0}
        <p class="yr-small group-label">DIDAPAT ({earned.length})</p>
        <ul class="yr-list">
          {#each earned as b (b.id)}
            <li class="yr-list-row">
              <span class="badge-name">{b.nama}</span>
              <span class="yr-list-main yr-small">{b.deskripsi}</span>
              <span class="yr-tag ok">DIDAPAT</span>
              {#if fmtDate(b.tanggalDidapat)}
                <span class="yr-small">{fmtDate(b.tanggalDidapat)}</span>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
      {#if notEarned.length > 0}
        <p class="yr-small group-label">BELUM DIDAPAT ({notEarned.length})</p>
        <ul class="yr-list">
          {#each notEarned as b (b.id)}
            <li class="yr-list-row dim">
              <span class="badge-name">{b.nama}</span>
              <span class="yr-list-main yr-small">{b.deskripsi}</span>
              <span class="yr-small">Syarat: {b.syarat}</span>
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  </section>

  <section class="yr-panel" aria-label="Peringkat combo">
    <div class="yr-panel-head">
      <span class="yr-chip"><Icon name="leaderboard" size={16} /></span>
      <h2>Peringkat Combo</h2>
      <span class="yr-spacer"></span>
      <a class="yr-btn ghost small yr-transition" href="/dashboard/combos">Lihat Combo</a>
    </div>
    <p class="yr-panel-desc">Combo dengan request terbanyak di log routing (top 5).</p>
    {#if combos.length === 0}
      <div class="yr-form-actions">
        <p class="yr-muted" style="flex:1;min-width:min(220px,100%)">
          Belum ada combo yang tercatat di log routing. Pakai combo lewat chat/API supaya muncul di peringkat.
        </p>
        <a class="yr-btn ghost yr-transition" href="/dashboard/combos">Buat combo</a>
      </div>
    {:else}
      <ol class="yr-list">
        {#each combos as c, i (c.name)}
          <li class="yr-list-row">
            <span class="rank">{i + 1}</span>
            <span class="yr-list-main"><code>{c.name}</code></span>
            <span>{fmtNum(c.requests)} request</span>
          </li>
        {/each}
      </ol>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Peringkat model">
    <div class="yr-panel-head">
      <span class="yr-chip"><Icon name="bar_chart" size={16} /></span>
      <h2>Peringkat Model</h2>
      <span class="yr-spacer"></span>
      <a class="yr-btn ghost small yr-transition" href="/v2/usage/">Lihat Penggunaan</a>
    </div>
    <p class="yr-panel-desc">Model dengan request terbanyak di riwayat pemakaian (top 5).</p>
    {#if models.length === 0}
      <p class="yr-panel-desc">
        Belum ada pemakaian tercatat — pakai router dulu, model yang dipakai akan muncul di sini.
      </p>
    {:else}
      <ol class="yr-list">
        {#each models as m, i (`${m.provider}/${m.model}`)}
          <li class="yr-list-row">
            <span class="rank">{i + 1}</span>
            <span class="yr-list-main"><code>{m.provider}/{m.model}</code></span>
            <span>{fmtNum(m.requests)} request</span>
          </li>
        {/each}
      </ol>
    {/if}
  </section>
{/if}

<style>
  .group-label {
    margin: 16px 0 0;
    font-weight: 700;
    letter-spacing: 0.04em;
  }
  .badge-name {
    font-weight: 600;
    flex: 0 1 160px;
    min-width: min(140px, 100%);
    overflow-wrap: anywhere;
  }
  .dim {
    opacity: 0.7;
  }
  .rank {
    width: 24px;
    text-align: center;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  code {
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }
</style>
