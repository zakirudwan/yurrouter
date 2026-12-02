<script>
  // Traffic Inspector v2 — API yang sama dengan dashboard/traffic/page.js
  // legacy: GET /api/yur/traffic (filter + pagination), SSE
  // /api/yur/traffic/stream (fallback polling 5 detik), detail
  // GET /api/yur/traffic/:id. Isi request/response tidak pernah tampil
  // (teredaksi di API); kaitan routing heuristik, dilabeli apa adanya.
  import { onDestroy, onMount } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import { fmtNum } from "../../lib/format.js";

  let provider = $state("");
  let model = $state("");
  let status = $state("");
  let applied = $state({ provider: "", model: "", status: "" });
  let requests = $state([]);
  let routing = $state([]);
  let pagination = $state(null);
  let page = $state(1);
  let live = $state(false);
  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let selected = $state(null);
  let detail = $state(null);
  let detailLoading = $state(false);

  let es = null;
  let pollTimer = null;
  let destroyed = false;

  function fmtDate(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString("id-ID", {
      day: "numeric", month: "short",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
  }
  function statusTone(s) {
    if (s === "ok" || s === "success") return "ok";
    if (s === "error" || s === "failed") return "bad";
    return "";
  }
  function filterParams() {
    const q = new URLSearchParams();
    if (applied.provider) q.set("provider", applied.provider);
    if (applied.model) q.set("model", applied.model);
    if (applied.status) q.set("status", applied.status);
    return q;
  }

  async function fetchList(pageNum) {
    const q = filterParams();
    q.set("page", String(pageNum));
    q.set("pageSize", "20");
    let res;
    try {
      res = await fetch(`/api/yur/traffic?${q.toString()}`, { cache: "no-store" });
    } catch {
      throw new Error("Tidak bisa menjangkau server. Periksa koneksi lalu coba lagi.");
    }
    if (!res.ok) {
      const err = new Error(
        res.status === 401 ? "Sesi berakhir. Masuk lagi untuk melanjutkan."
        : res.status === 403 ? "MFA diperlukan"
        : `Permintaan gagal (${res.status})`
      );
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    if (destroyed) return;
    requests = data.requests || [];
    routing = data.routing || [];
    pagination = data.pagination || null;
    error = "";
  }

  async function load() {
    loading = true;
    try {
      await fetchList(page);
    } catch (e) {
      error = e.message || "Gagal memuat traffic.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  function stopStream() {
    es?.close();
    es = null;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  // SSE live: snapshot + baris baru didorong ke atas tabel (halaman 1).
  // Bila SSE gagal/putus, fallback polling daftar tiap 5 detik.
  function startStream() {
    stopStream();
    const q = filterParams();
    es = new EventSource(`/api/yur/traffic/stream?${q.toString()}`);
    es.onopen = () => {
      live = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.type === "snapshot") {
          if (page === 1) {
            requests = data.requests || [];
            routing = data.routing || [];
          }
          live = true;
        } else if (data.type === "rows" && page === 1) {
          if (data.requests?.length)
            requests = [...data.requests, ...requests].slice(0, 20);
          if (data.routing?.length)
            routing = [...data.routing, ...routing].slice(0, 20);
        }
      } catch {
        /* abaikan pesan rusak */
      }
    };
    es.onerror = () => {
      live = false;
      if (!pollTimer && !destroyed) {
        pollTimer = setInterval(() => fetchList(1).catch(() => {}), 5000);
      }
    };
  }

  function applyFilters() {
    page = 1;
    applied = { provider: provider.trim(), model: model.trim(), status: status.trim() };
    load();
    startStream();
  }
  function resetFilters() {
    provider = "";
    model = "";
    status = "";
    page = 1;
    applied = { provider: "", model: "", status: "" };
    load();
    startStream();
  }
  function gotoPage(next) {
    page = Math.max(1, next);
    load();
  }

  async function openDetail(row) {
    selected = row;
    detail = null;
    detailLoading = true;
    try {
      const res = await fetch(`/api/yur/traffic/${encodeURIComponent(row.id)}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      detail = await res.json();
    } catch {
      detail = { error: "Gagal memuat detail" };
    } finally {
      detailLoading = false;
    }
  }
  function closeDetail() {
    selected = null;
    detail = null;
  }

  onMount(() => {
    load();
    startStream();
  });
  onDestroy(() => {
    destroyed = true;
    stopStream();
  });
</script>

<svelte:head><title>Traffic Inspector — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Traffic Inspector</h1>
    <p class="yr-lede">
      Request terbaru yang lewat router — hanya data teredaksi. Latensi usage tidak disimpan;
      latensi routing ada di detail.
    </p>
  </div>
  <div class="yr-head-actions">
    <span class="yr-tag {live ? 'ok' : 'warn'}"><span class="yr-dot"></span>{live ? "Live (SSE)" : "Polling"}</span>
    <a class="yr-btn ghost yr-transition" href="/dashboard/traffic">Dashboard lama</a>
  </div>
</header>

<section class="yr-panel" aria-label="Filter traffic">
  <div class="filter-grid">
    <div class="yr-field">
      <label for="tf-provider">Provider</label>
      <input id="tf-provider" class="yr-input" type="text" placeholder="mis. antigravity" autocomplete="off" bind:value={provider} />
    </div>
    <div class="yr-field">
      <label for="tf-model">Model</label>
      <input id="tf-model" class="yr-input" type="text" placeholder="mis. gemini-2.5-flash" autocomplete="off" bind:value={model} />
    </div>
    <div class="yr-field">
      <label for="tf-status">Status</label>
      <input id="tf-status" class="yr-input" type="text" placeholder="ok / error" autocomplete="off" bind:value={status} />
    </div>
    <div class="filter-actions">
      <button type="button" class="yr-btn primary yr-transition" onclick={applyFilters}>Filter</button>
      <button type="button" class="yr-btn ghost yr-transition" onclick={resetFilters}>Reset</button>
    </div>
  </div>
</section>

{#if error}
  <div class="yr-notice error" role="alert">
    <Icon name="error" size={16} />
    <p>{error}</p>
    {#if errorStatus === 401}<a class="yr-btn primary small yr-transition" href="/login">Masuk lagi</a>{/if}
  </div>
{/if}

<section class="yr-panel" aria-label="Request terbaru">
  {#if loading && !requests.length}
    <p class="yr-muted">Memuat…</p>
  {:else if !requests.length}
    <p class="yr-muted">
      Belum ada request tercatat{applied.provider || applied.model || applied.status ? " untuk filter ini" : ""}.
      Tabel terisi begitu ada trafik lewat router.
    </p>
  {:else}
    <div class="yr-table-wrap" style="margin-top:0">
      <table class="yr-table traffic-table">
        <thead>
          <tr>
            <th>Waktu</th><th>Provider</th><th>Model</th><th>Status</th>
            <th class="num">Token in/out</th><th class="num">Biaya</th>
          </tr>
        </thead>
        <tbody>
          {#each requests as r (r.id)}
            <tr class="clickable" onclick={() => openDetail(r)}>
              <td class="nowrap">{fmtDate(r.timestamp)}</td>
              <td>{r.provider || "—"}</td>
              <td class="yr-break"><code>{r.model || "—"}</code></td>
              <td><span class="yr-tag {statusTone(r.status)}">{r.status || "—"}</span></td>
              <td class="num">{fmtNum(r.promptTokens ?? 0)} / {fmtNum(r.completionTokens ?? 0)}</td>
              <td class="num">${Number(r.cost || 0).toFixed(4)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
  {#if pagination && pagination.totalPages > 1}
    <div class="pager">
      <span class="yr-muted">Halaman {pagination.page} dari {pagination.totalPages} ({pagination.totalItems} request)</span>
      <div class="pager-btns">
        <button type="button" class="yr-btn ghost small yr-transition" disabled={page <= 1} onclick={() => gotoPage(page - 1)}>← Sebelumnya</button>
        <button type="button" class="yr-btn ghost small yr-transition" disabled={page >= pagination.totalPages} onclick={() => gotoPage(page + 1)}>Berikutnya →</button>
      </div>
    </div>
  {/if}
</section>

{#if routing.length}
  <section class="yr-panel" aria-label="Keputusan routing terbaru">
    <div class="yr-panel-head">
      <span class="yr-chip"><Icon name="route" size={16} /></span>
      <h2>Keputusan routing terbaru</h2>
    </div>
    <div class="yr-table-wrap">
      <table class="yr-table traffic-table">
        <thead>
          <tr>
            <th>Waktu</th><th>Strategi</th><th>Tier</th><th>Model terpilih</th>
            <th class="num">Latensi</th><th>Outcome</th>
          </tr>
        </thead>
        <tbody>
          {#each routing.slice(0, 10) as d (d.id)}
            <tr>
              <td class="nowrap">{fmtDate(d.timestamp)}</td>
              <td>{d.strategy || "—"}</td>
              <td>{d.tier || "—"}</td>
              <td class="yr-break"><code>{d.chosenModel || d.actualModel || "—"}</code></td>
              <td class="num">{d.latencyMs != null ? `${d.latencyMs} ms` : "—"}</td>
              <td>{d.outcome || "—"}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </section>
{/if}

{#if selected}
  <div
    class="backdrop"
    role="presentation"
    onclick={(e) => e.target === e.currentTarget && closeDetail()}
  >
    <div class="drawer" role="dialog" aria-modal="true" aria-label="Detail request">
      <div class="drawer-head">
        <h2>Request <code>{selected.model || ""}</code></h2>
        <button type="button" class="yr-btn ghost small yr-transition" aria-label="Tutup detail" onclick={closeDetail}>
          <Icon name="close" size={15} />
        </button>
      </div>
      <dl class="yr-rows">
        <div class="yr-row"><dt>Waktu</dt><dd>{fmtDate(selected.timestamp)}</dd></div>
        <div class="yr-row"><dt>Provider</dt><dd>{selected.provider || "—"}</dd></div>
        <div class="yr-row"><dt>Model</dt><dd>{selected.model || "—"}</dd></div>
        <div class="yr-row"><dt>Connection</dt><dd>{selected.connectionId || "—"}</dd></div>
        <div class="yr-row"><dt>Status</dt><dd>{selected.status || "—"}</dd></div>
        <div class="yr-row"><dt>Token in/out</dt><dd>{fmtNum(selected.promptTokens ?? 0)} / {fmtNum(selected.completionTokens ?? 0)}</dd></div>
        <div class="yr-row"><dt>Biaya</dt><dd>${Number(selected.cost || 0).toFixed(4)}</dd></div>
        <div class="yr-row"><dt>Endpoint</dt><dd>{selected.endpoint || "—"}</dd></div>
        <div class="yr-row"><dt>API key</dt><dd>{selected.apiKeyMasked || "—"}</dd></div>
      </dl>

      <h3 class="drawer-h">Isi request / response</h3>
      <p class="redacted">{"{ redacted: true }"} — isi tidak pernah ditampilkan inspector.</p>

      <h3 class="drawer-h">Keputusan routing (kemungkinan terkait)</h3>
      {#if detailLoading}
        <p class="yr-muted">Memuat…</p>
      {:else if detail?.error}
        <p class="danger-text">{detail.error}</p>
      {:else if detail?.routingCandidates?.length}
        {#each detail.routingCandidates as d (d.id)}
          <div class="candidate">
            <p><span class="yr-muted">Strategi:</span> {d.strategy || "—"} · <span class="yr-muted">Tier:</span> {d.tier || "—"} · <span class="yr-muted">Skor:</span> {d.score ?? "—"}</p>
            <p><span class="yr-muted">Model terpilih:</span> <code>{d.chosenModel || d.actualModel || "—"}</code></p>
            <p><span class="yr-muted">Latensi:</span> {d.latencyMs != null ? `${d.latencyMs} ms` : "—"} · <span class="yr-muted">Outcome:</span> {d.outcome || "—"}</p>
            {#if d.reasons?.length}<p><span class="yr-muted">Alasan:</span> {d.reasons.join("; ")}</p>{/if}
          </div>
        {/each}
      {:else}
        <p class="yr-muted">Tidak ada keputusan routing yang cocok (model sama + waktu dekat ±2 menit).</p>
      {/if}
      <p class="yr-small" style="margin-top:8px">
        Kaitan ini heuristik, bukan kaitan pasti — usageHistory dan yurRoutingLog tidak berbagi id/session.
      </p>
    </div>
  </div>
{/if}

<style>
  .filter-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr));
    gap: 12px;
    align-items: end;
  }
  .filter-actions {
    display: flex;
    gap: 8px;
  }
  .traffic-table {
    min-width: 640px;
  }
  .nowrap {
    white-space: nowrap;
  }
  .clickable {
    cursor: pointer;
  }
  .clickable:hover td {
    background: var(--color-surface-2);
  }
  .pager {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-top: 12px;
  }
  .pager-btns {
    display: flex;
    gap: 8px;
  }
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    justify-content: flex-end;
    background: rgba(10, 10, 10, 0.45);
  }
  .drawer {
    width: min(520px, 100%);
    height: 100%;
    overflow-y: auto;
    padding: 20px;
    background: var(--color-surface);
    box-shadow: var(--shadow-elevated);
    font-size: 13.5px;
  }
  .drawer-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .drawer-head h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .drawer-h {
    margin: 18px 0 8px;
    font-size: 13.5px;
    font-weight: 650;
  }
  .redacted {
    margin: 0;
    padding: 9px 12px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
    font-family: monospace;
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .candidate {
    margin-bottom: 8px;
    padding: 10px 12px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
  }
  .candidate p {
    margin: 0 0 4px;
    overflow-wrap: anywhere;
  }
  .danger-text {
    color: var(--color-danger);
  }
</style>
