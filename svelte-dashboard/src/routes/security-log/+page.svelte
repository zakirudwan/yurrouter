<script>
  // Log Keamanan & Audit v2 — API yang sama dengan SecurityLogClient
  // legacy: GET /api/yur/security-log?kind=&limit=100 (flag mati -> 503),
  // DELETE /api/yur/security-log untuk mengosongkan.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import ConfirmDialog from "../../lib/components/ConfirmDialog.svelte";
  import { clearSecurityLog, fetchSecurityLog } from "../../lib/api.js";
  import { fmtTime } from "../../lib/format.js";

  const SEVERITY = {
    critical: { tone: "bad", label: "Kritis" },
    warn: { tone: "warn", label: "Peringatan" },
    info: { tone: "", label: "Info" },
  };

  let kind = $state("security");
  let events = $state([]);
  let summary = $state(null);
  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let confirmClear = $state(false);
  let clearing = $state(false);

  async function load() {
    loading = true;
    error = "";
    errorStatus = 0;
    try {
      const data = await fetchSecurityLog(kind, 100);
      events = Array.isArray(data?.events) ? data.events : [];
      summary = data?.summary || null;
    } catch (e) {
      error =
        e.status === 503
          ? "Log keamanan belum diaktifkan (flag securityLog masih mati)."
          : e.message || "Gagal memuat log.";
      errorStatus = e.status || 0;
      events = [];
      summary = null;
    } finally {
      loading = false;
    }
  }

  async function setKind(value) {
    if (value === kind) return;
    kind = value;
    await load();
  }

  async function clearLog() {
    clearing = true;
    try {
      await clearSecurityLog();
      confirmClear = false;
      await load();
    } catch (e) {
      error = e.message || "Gagal mengosongkan log.";
      confirmClear = false;
    } finally {
      clearing = false;
    }
  }

  function detailText(detail) {
    if (detail == null) return "—";
    return typeof detail === "string" ? detail : JSON.stringify(detail);
  }

  onMount(load);
</script>

<svelte:head><title>Log Keamanan — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Log Keamanan &amp; Audit</h1>
    <p class="yr-lede">
      {#if summary}
        Total {summary.total} event — kritis {summary.counts?.critical ?? 0}, peringatan
        {summary.counts?.warn ?? 0}, info {summary.counts?.info ?? 0}. Log tersimpan di memori
        server dan hilang saat restart.
      {:else}
        Event keamanan dan audit dari server YurRouter.
      {/if}
    </p>
  </div>
  <div class="yr-head-actions">
    <div class="yr-modes" role="group" aria-label="Jenis log">
      <button type="button" class="yr-mode-btn yr-transition" class:active={kind === "security"} aria-pressed={kind === "security"} onclick={() => setKind("security")}>
        Keamanan
      </button>
      <button type="button" class="yr-mode-btn yr-transition" class:active={kind === "audit"} aria-pressed={kind === "audit"} onclick={() => setKind("audit")}>
        Audit
      </button>
    </div>
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
    <button type="button" class="yr-btn danger-ghost yr-transition" disabled={loading || events.length === 0} onclick={() => (confirmClear = true)}>
      Kosongkan
    </button>
  </div>
</header>

{#if error}
  <div class="yr-notice {errorStatus === 503 ? 'warn' : 'error'}" role="alert">
    <Icon name="warning" size={16} />
    <p>{error}</p>
  </div>
{/if}

{#if loading && events.length === 0}
  <div class="yr-skeleton" aria-label="Memuat log">
    <div class="yr-skeleton-line wide"></div>
    <div class="yr-skeleton-line"></div>
    <div class="yr-skeleton-line narrow"></div>
  </div>
{:else if events.length === 0 && !error}
  <div class="yr-empty">
    <p class="yr-empty-title">Belum ada event {kind === "audit" ? "audit" : "keamanan"}</p>
    <p>Event baru akan muncul di sini begitu tercatat di server.</p>
  </div>
{:else if events.length > 0}
  <section class="yr-panel" aria-label="Daftar event">
    <div class="yr-table-wrap" style="margin-top:0">
      <table class="yr-table">
        <thead>
          <tr><th>Waktu</th><th>Tingkat</th><th>Event</th><th>Pelaku / IP</th><th>Detail</th></tr>
        </thead>
        <tbody>
          {#each events as event (event.id)}
            {@const sev = SEVERITY[event.severity] || { tone: "", label: event.severity || "Info" }}
            <tr>
              <td class="nowrap yr-muted">{fmtTime(event.at)}</td>
              <td><span class="yr-tag {sev.tone}">{sev.label}</span></td>
              <td><code>{event.type}</code></td>
              <td class="yr-muted yr-break">{[event.actor, event.ip].filter(Boolean).join(" · ") || "—"}</td>
              <td class="yr-muted detail">{detailText(event.detail)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </section>
{/if}

<ConfirmDialog
  open={confirmClear}
  title="Kosongkan log?"
  message="Semua event keamanan dan audit di memori server dihapus. Tindakan ini tidak bisa dibatalkan."
  confirmLabel="Kosongkan log"
  danger
  busy={clearing}
  onConfirm={clearLog}
  onCancel={() => (confirmClear = false)}
/>

<style>
  .nowrap {
    white-space: nowrap;
  }
  .detail {
    overflow-wrap: anywhere;
    min-width: 140px;
  }
</style>
