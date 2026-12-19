<script>
  // PXPIPE v2 — API yang sama dengan PxpipeClient legacy:
  // GET /api/pxpipe/status|stats|logs?limit=50, POST /api/pxpipe/health.
  // Panel "Kelola" memindahkan aksi yang di legacy tersembunyi di
  // Token Saver (install/start/stop/restart + toggle + min chars,
  // POST /api/pxpipe/<aksi> dan PATCH /api/settings) supaya halaman
  // ini tidak buntu saat PXPIPE belum terpasang.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import Skeleton from "../../lib/components/Skeleton.svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import { fmtNum, fmtTime } from "../../lib/format.js";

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
      throw err;
    }
    return data;
  }
  const json = (method, body) => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const WINDOWS = [
    { id: "today", label: "Hari ini" },
    { id: "yesterday", label: "Kemarin" },
    { id: "last7d", label: "7 hari" },
    { id: "last30d", label: "30 hari" },
    { id: "all", label: "Semua" },
  ];

  const REASON_LABELS = {
    applied: "Prompt melewati ambang",
    below_threshold: "Di bawah ambang ukuran",
    not_profitable: "Kompresi tidak menguntungkan",
    below_min_chars: "Di bawah minimum karakter",
    below_min_tokens: "Di bawah minimum token",
    unsupported_model: "Model tidak di allowlist",
    unsupported_format: "Format request bukan Claude",
    timeout: "Kompresi timeout",
    transform_error: "Error transform",
    passthrough: "Passthrough",
    disabled: "Nonaktif",
    not_installed: "Belum terpasang",
  };

  function fmtTokens(n) {
    const value = Number(n) || 0;
    if (value >= 1000000) return `${(value / 1000000).toFixed(2)}M`;
    if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
    return String(value);
  }
  function fmtUptime(ms) {
    if (!ms || ms <= 0) return "—";
    const m = Math.floor(ms / 60000);
    const h = Math.floor(m / 60);
    return h > 0 ? `${h}j${String(m % 60).padStart(2, "0")}m` : `${m}m`;
  }

  let status = $state(null);
  let health = $state(null);
  let stats = $state(null);
  let logs = $state(null);
  let windowId = $state("last7d");
  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let actionBusy = $state("");
  let actionError = $state("");
  let notice = $state("");
  let enabled = $state(false);
  let minChars = $state(25000);
  let pxpipeTimeoutMs = $state(15000);

  const w = $derived(stats?.windows?.[windowId] || null);
  const statusLabel = $derived(
    !status
      ? "—"
      : status.installing
        ? "Memasang…"
        : !status.installed
          ? "Belum terpasang"
          : health?.healthy
            ? "Sehat"
            : status.running
              ? "Berjalan"
              : "Berhenti"
  );
  const timeline = $derived(Array.isArray(stats?.timeline) ? stats.timeline : []);
  const timelineMax = $derived(Math.max(0, ...timeline.map((d) => d.tokensSavedEst || 0)));
  const recent = $derived(Array.isArray(stats?.recent) ? stats.recent.slice(0, 50) : []);

  async function load() {
    loading = true;
    error = "";
    try {
      const [statusData, statsData, logsData] = await Promise.all([
        req("/api/pxpipe/status"),
        req("/api/pxpipe/stats"),
        req("/api/pxpipe/logs?limit=50"),
      ]);
      status = statusData;
      stats = statsData;
      logs = logsData;
      enabled = statusData?.enabled === true;
      autoInstall = statusData?.autoInstall !== false;
      if (typeof statusData?.minChars === "number") minChars = statusData.minChars;
      if (typeof statusData?.timeoutMs === "number") pxpipeTimeoutMs = statusData.timeoutMs;
      health = await req("/api/pxpipe/health", { method: "POST" }).catch((e) => ({
        healthy: false,
        checks: [],
        error: e.message,
      }));
    } catch (e) {
      error = e.message || "Gagal memuat PXPIPE.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  async function action(name) {
    actionBusy = name;
    actionError = "";
    notice = "";
    try {
      await req(`/api/pxpipe/${name}`, { method: "POST" });
      notice =
        name === "install"
          ? "PXPIPE terpasang."
          : name === "start"
            ? "PXPIPE dimulai."
            : name === "stop"
              ? "PXPIPE dihentikan."
              : "PXPIPE direstart.";
      await load();
    } catch (e) {
      actionError = e.message || `Aksi PXPIPE ${name} gagal.`;
    } finally {
      actionBusy = "";
    }
  }

  async function patchSetting(patch, revert) {
    actionError = "";
    try {
      await req("/api/settings", json("PATCH", patch));
    } catch (e) {
      revert?.();
      actionError = e.message || "Gagal menyimpan pengaturan PXPIPE.";
    }
  }

  async function toggleEnabled() {
    const next = !enabled;
    enabled = next;
    await patchSetting({ pxpipeEnabled: next }, () => (enabled = !next));
    // Menyalakan = aktifkan beneran (start memasang bila auto-install +
    // memuat modul); mematikan = stop + nonaktifkan pipeline.
    await action(next ? "start" : "stop");
  }

  let autoInstall = $state(true);
  function toggleAutoInstall() {
    const next = !autoInstall;
    autoInstall = next;
    patchSetting({ pxpipeAutoInstall: next }, () => (autoInstall = !next));
  }

  function saveMinChars() {
    const next = Math.max(0, Number(minChars) || 25000);
    minChars = next;
    patchSetting({ pxpipeMinChars: next });
  }

  function savePxpipeTimeout() {
    const raw = Math.round(Number(pxpipeTimeoutMs));
    const next = Number.isFinite(raw) && raw > 0
      ? Math.min(120000, Math.max(1000, raw))
      : 15000;
    pxpipeTimeoutMs = next;
    patchSetting({ pxpipeTimeoutMs: next });
  }

  onMount(load);
</script>

<svelte:head><title>PXPIPE — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">PXPIPE</h1>
    <p class="yr-lede">
      Kompresi prompt besar menjadi gambar sebelum dikirim ke model. Angka penghematan adalah
      estimasi dari ukuran body; pemakaian tertagih di halaman Usage tetap acuan utama.
    </p>
  </div>
  <div class="yr-head-actions">
    <a class="yr-btn ghost yr-transition" href="/v2/token-saver/">Pengaturan Token Saver</a>
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> {loading ? "Memuat…" : "Muat ulang"}
    </button>
  </div>
</header>

{#if loading && !status}
  <Skeleton label="Memuat PXPIPE" />
{:else if error && !status}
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

  <section class="yr-panel" aria-label="Ringkasan PXPIPE">
    <div class="yr-stat-grid" style="margin-top:0">
      <div class="yr-stat">
        <div class="yr-stat-value">{statusLabel}</div>
        <div class="yr-stat-label">
          status · {status?.enabled ? "aktif di pipeline" : "nonaktif di pipeline"}
        </div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{status?.version ? `v${status.version}` : "—"}</div>
        <div class="yr-stat-label">versi pxpipe-proxy</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{fmtUptime(status?.uptimeMs)}</div>
        <div class="yr-stat-label">waktu aktif modul</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{w ? fmtNum(w.requests) : "—"}</div>
        <div class="yr-stat-label">request ({WINDOWS.find((t) => t.id === windowId)?.label})</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{w ? fmtNum(w.compressed) : "—"}</div>
        <div class="yr-stat-label">terkompresi</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{w ? fmtNum(w.bypassed) : "—"}</div>
        <div class="yr-stat-label">bypass</div>
      </div>
    </div>
  </section>

  <section class="yr-panel" aria-label="Kelola PXPIPE">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-utilitas-soft);color:var(--yr-menu-utilitas)">
        <Icon name="bolt" size={16} />
      </span>
      <h2>Kelola</h2>
      <span class="yr-tag warn">eksperimental</span>
      <span class="yr-spacer"></span>
      <span class="yr-tag {health?.healthy || status?.running ? 'ok' : 'warn'}">
        <span class="yr-dot"></span>{statusLabel}
      </span>
    </div>
    <p class="yr-panel-desc">
      Berjalan in-process — tanpa server tambahan. Aktif secara default: paket npm
      <code>pxpipe-proxy</code> dipasang otomatis ke direktori data YurRouter saat boot (bila
      auto-install menyala) dan hanya prompt format Claude yang besar yang dikompresi; sisanya
      fail-open apa adanya. Pemasangan pertama bisa makan beberapa menit.
      {#if status?.installing}Sedang memasang…{/if}
      {#if status?.boot?.phase === "error"}Percobaan terakhir gagal: {status.boot.error}{/if}
    </p>

    {#if health?.checks?.length}
      <ul class="yr-list">
        {#each health.checks as check (check.id)}
          <li class="yr-list-row">
            <span class="yr-tag {check.ok ? 'ok' : 'warn'}">{check.ok ? "OK" : "Perhatian"}</span>
            <span class="yr-list-main">{check.label}</span>
            {#if check.detail}<span class="yr-small yr-break"><code>{check.detail}</code></span>{/if}
          </li>
        {/each}
      </ul>
      {#if health.error}<p class="yr-panel-desc">{health.error}</p>{/if}
    {/if}

    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Aktifkan di pipeline</div>
        <div class="yr-toggle-desc">
          Prompt teks besar diubah jadi gambar teroptimasi sebelum ke LLM. Cocok untuk prompt
          raksasa, output tool, dan percakapan panjang.
        </div>
      </div>
      <button
        type="button"
        class="yr-switch"
        role="switch"
        aria-checked={enabled}
        aria-label="Aktifkan PXPIPE di pipeline"
        disabled={!!actionBusy}
        onclick={toggleEnabled}
      ></button>
    </div>

    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Pasang otomatis saat boot</div>
        <div class="yr-toggle-desc">
          Bila paket belum terpasang, YurRouter memasangnya sendiri saat server menyala (dan
          memuat modulnya) selama pipeline aktif. Matikan bila ingin memasang manual saja.
        </div>
      </div>
      <button
        type="button"
        class="yr-switch"
        role="switch"
        aria-checked={autoInstall}
        aria-label="Pasang PXPIPE otomatis saat boot"
        onclick={toggleAutoInstall}
      ></button>
    </div>

    <div class="yr-form-grid">
      <div class="yr-field">
        <label for="pxpipe-min-chars">Ukuran prompt minimum (karakter)</label>
        <input
          id="pxpipe-min-chars"
          class="yr-input"
          type="number"
          min="0"
          inputmode="numeric"
          bind:value={minChars}
          onblur={saveMinChars}
        />
        <span class="yr-hint">Request lebih kecil dari ini bypass PXPIPE dan dikirim apa adanya.</span>
      </div>
      <div class="yr-field">
        <label for="pxpipe-timeout">Timeout kompresi (ms)</label>
        <input
          id="pxpipe-timeout"
          class="yr-input"
          type="number"
          min="1000"
          max="120000"
          inputmode="numeric"
          bind:value={pxpipeTimeoutMs}
          onblur={savePxpipeTimeout}
        />
        <span class="yr-hint">Batas waktu kompresi per request, 1000–120000 ms (bawaan 15000). Lewat batas = dikirim apa adanya.</span>
      </div>
    </div>

    <div class="yr-form-actions">
      {#if !status?.installed}
        <button
          type="button"
          class="yr-btn primary yr-transition"
          disabled={!!actionBusy || status?.installing}
          onclick={() => action("install")}
        >
          {actionBusy === "install" || status?.installing ? "Memasang…" : "Pasang PXPIPE"}
        </button>
      {:else if status?.running}
        <button type="button" class="yr-btn ghost yr-transition" disabled={!!actionBusy} onclick={() => action("restart")}>
          {actionBusy === "restart" ? "Merestart…" : "Restart"}
        </button>
        <button type="button" class="yr-btn ghost yr-transition" disabled={!!actionBusy} onclick={() => action("stop")}>
          {actionBusy === "stop" ? "Menghentikan…" : "Stop"}
        </button>
        <button type="button" class="yr-btn ghost yr-transition" disabled={!!actionBusy} onclick={() => action("install")}>
          {actionBusy === "install" ? "Memperbaiki…" : "Perbaiki instalasi"}
        </button>
      {:else}
        <button type="button" class="yr-btn primary yr-transition" disabled={!!actionBusy} onclick={() => action("start")}>
          {actionBusy === "start" ? "Memulai…" : "Start"}
        </button>
        <button type="button" class="yr-btn ghost yr-transition" disabled={!!actionBusy} onclick={() => action("install")}>
          {actionBusy === "install" ? "Memperbaiki…" : "Perbaiki instalasi"}
        </button>
      {/if}
      <a class="yr-btn ghost yr-transition" href="#logs">Lihat log</a>
    </div>
  </section>

  <section class="yr-panel" aria-label="Penghematan token">
    <div class="yr-panel-head">
      <h2>Penghematan token (estimasi)</h2>
      <span class="yr-spacer"></span>
      <div class="yr-modes" role="group" aria-label="Rentang waktu">
        {#each WINDOWS as tab (tab.id)}
          <button
            type="button"
            class="yr-mode-btn yr-transition"
            class:active={windowId === tab.id}
            onclick={() => (windowId = tab.id)}
          >
            {tab.label}
          </button>
        {/each}
      </div>
    </div>
    <div class="yr-stat-grid">
      <div class="yr-stat">
        <div class="yr-stat-value">{w ? fmtTokens(w.tokensBeforeEst) : "—"}</div>
        <div class="yr-stat-label">token asli</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{w ? fmtTokens(w.tokensAfterEst) : "—"}</div>
        <div class="yr-stat-label">sesudah PXPIPE</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value saved">{w ? fmtTokens(w.tokensSavedEst) : "—"}</div>
        <div class="yr-stat-label">terhemat</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value saved">{w ? `${w.savedPct}%` : "—"}</div>
        <div class="yr-stat-label">pengurangan</div>
      </div>
    </div>
    <p class="yr-panel-desc">
      Gambar dibuat: {w ? fmtNum(w.imagesGenerated) : "—"} · rata-rata kompresi:
      {w ? `${w.avgCompressionMs} ms` : "—"} · error: {w ? fmtNum(w.errors) : "—"}
    </p>
  </section>

  <section class="yr-panel" aria-label="Grafik token terhemat">
    <div class="yr-panel-head">
      <h2>Token terhemat — 30 hari terakhir</h2>
    </div>
    {#if timelineMax > 0}
      <svg class="chart" viewBox="0 0 600 180" role="img" aria-label="Grafik batang token terhemat per hari">
        {#each timeline as day, i (day.date)}
          {@const barW = 600 / Math.max(timeline.length, 1)}
          {@const barH = ((day.tokensSavedEst || 0) / timelineMax) * 160}
          <rect
            x={i * barW + 1}
            y={170 - barH}
            width={Math.max(barW - 2, 1)}
            height={barH}
            rx="2"
            class="bar"
          >
            <title>{day.date}: {fmtTokens(day.tokensSavedEst)} token terhemat</title>
          </rect>
        {/each}
        <line x1="0" y1="170" x2="600" y2="170" class="axis" />
      </svg>
      <div class="chart-labels yr-small">
        <span>{timeline[0]?.date?.slice(5) || ""}</span>
        <span>maks {fmtTokens(timelineMax)}/hari</span>
        <span>{timeline[timeline.length - 1]?.date?.slice(5) || ""}</span>
      </div>
    {:else}
      <p class="yr-panel-desc">
        Belum ada penghematan tercatat — aktifkan PXPIPE di panel Kelola lalu kirim request format
        Claude yang besar.
      </p>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Riwayat PXPIPE">
    <div class="yr-panel-head">
      <h2>Riwayat</h2>
    </div>
    {#if recent.length === 0}
      <p class="yr-panel-desc">Belum ada aktivitas PXPIPE.</p>
    {:else}
      <div class="yr-table-wrap">
        <table class="yr-table">
          <thead>
            <tr>
              <th>Waktu</th>
              <th>Model</th>
              <th class="num">Asli</th>
              <th class="num">Terkompresi</th>
              <th class="num">Hemat</th>
              <th class="num">%</th>
              <th class="num">Durasi</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {#each recent as ev, i (`${ev.ts}-${i}`)}
              <tr>
                <td class="yr-small">{fmtTime(ev.ts)}</td>
                <td><code>{ev.provider ? `${ev.provider}/${ev.model}` : ev.model || "—"}</code></td>
                <td class="num">{ev.applied ? fmtTokens(ev.tokensBeforeEst) : "—"}</td>
                <td class="num">{ev.applied ? fmtTokens(ev.tokensAfterEst) : "—"}</td>
                <td class="num saved">{ev.applied ? fmtTokens(ev.tokensSavedEst) : "—"}</td>
                <td class="num">{ev.applied ? `${ev.savedPct}%` : "—"}</td>
                <td class="num">{ev.durationMs != null ? `${ev.durationMs} ms` : "—"}</td>
                <td>
                  <span
                    class="yr-tag {ev.applied
                      ? 'ok'
                      : ev.reason === 'transform_error' || ev.reason === 'timeout'
                        ? 'bad'
                        : 'warn'}"
                    title={ev.detail || ""}
                  >
                    {ev.applied ? "Terkompresi" : REASON_LABELS[ev.reason] || ev.reason || "—"}
                  </span>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>

  <section class="yr-panel" id="logs" aria-label="Log PXPIPE">
    <div class="yr-panel-head">
      <h2>Log instalasi</h2>
    </div>
    {#if logs?.installLog}
      <pre class="log">{logs.installLog}</pre>
    {:else}
      <p class="yr-panel-desc">Belum ada log instalasi.</p>
    {/if}
  </section>
{/if}

<style>
  .saved {
    color: #15803d;
  }
  :global(.dark) .saved {
    color: #4ade80;
  }
  .chart {
    display: block;
    width: 100%;
    height: auto;
    margin-top: 14px;
  }
  .chart .bar {
    fill: #10b981;
    opacity: 0.85;
  }
  .chart .axis {
    stroke: var(--color-border);
    stroke-width: 1;
  }
  .chart-labels {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin-top: 6px;
  }
  .log {
    margin: 12px 0 0;
    padding: 12px;
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    font-size: 12px;
    line-height: 1.5;
    overflow: auto;
    max-height: 260px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
