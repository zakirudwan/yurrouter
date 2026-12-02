<script>
  // Console Log v2 — API yang sama dengan ConsoleLogClient legacy:
  // SSE GET /api/translator/console-logs/stream (init/line/lines/clear)
  // dan DELETE /api/translator/console-logs untuk mengosongkan.
  // Batas baris 200 = CONSOLE_LOG_CONFIG.maxLines legacy.
  import { onMount, tick } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";

  const MAX_LINES = 200;

  let logs = $state([]);
  let connected = $state(false);
  let follow = $state(true);
  let filter = $state("");
  let clearing = $state(false);
  let logEl = null;

  const visibleLogs = $derived.by(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((line) => line.toLowerCase().includes(q));
  });

  function levelOf(line) {
    const match = line.match(/\[(\w+)\]/g);
    return match ? match[1]?.replace(/\[|\]/g, "") : null;
  }

  async function handleClear() {
    clearing = true;
    try {
      await fetch("/api/translator/console-logs", { method: "DELETE" });
      // UI dikosongkan lewat event SSE "clear", sama seperti legacy.
    } catch {
      /* gagal kosongkan = non-fatal */
    } finally {
      clearing = false;
    }
  }

  $effect(() => {
    void visibleLogs.length;
    if (!follow) return;
    tick().then(() => {
      if (logEl) logEl.scrollTop = logEl.scrollHeight;
    });
  });

  onMount(() => {
    const es = new EventSource("/api/translator/console-logs/stream");
    es.onopen = () => (connected = true);
    es.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.type === "init") {
        logs = (msg.logs || []).slice(-MAX_LINES);
      } else if (msg.type === "line") {
        logs = [...logs, msg.line].slice(-MAX_LINES);
      } else if (msg.type === "lines") {
        logs = [...logs, ...(msg.lines || [])].slice(-MAX_LINES);
      } else if (msg.type === "clear") {
        logs = [];
      }
    };
    es.onerror = () => (connected = false);
    return () => es.close();
  });
</script>

<svelte:head><title>Console Log — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Console Log</h1>
    <p class="yr-lede">
      Log konsol server secara langsung (maks {MAX_LINES} baris terakhir).
    </p>
  </div>
  <div class="yr-head-actions">
    <span class="yr-tag {connected ? 'ok' : 'bad'}">
      <span class="yr-dot"></span>{connected ? "Terhubung" : "Terputus"}
    </span>
    <span class="yr-tag">{logs.length} baris</span>
  </div>
</header>

<section class="yr-panel log-panel" aria-label="Log konsol">
  <div class="log-toolbar">
    <label class="yr-search log-search">
      <Icon name="search" size={15} />
      <input type="search" placeholder="Saring baris…" bind:value={filter} aria-label="Saring baris log" />
    </label>
    <label class="follow-row">
      <input type="checkbox" bind:checked={follow} />
      Ikuti baris terbaru
    </label>
    <button
      type="button"
      class="yr-btn ghost small yr-transition"
      disabled={clearing || logs.length === 0}
      onclick={handleClear}
    >
      <Icon name="delete" size={14} /> {clearing ? "Mengosongkan…" : "Kosongkan"}
    </button>
  </div>
  <div class="log-body" bind:this={logEl} role="log" aria-label="Isi log konsol">
    {#if visibleLogs.length === 0}
      <span class="log-empty">
        {logs.length === 0 ? "Belum ada log konsol." : "Tidak ada baris yang cocok dengan saringan."}
      </span>
    {:else}
      {#each visibleLogs as line, i (i)}
        <div class="log-line level-{levelOf(line) || 'LOG'}">{line}</div>
      {/each}
    {/if}
  </div>
</section>

<style>
  .log-panel {
    padding: 0;
    overflow: hidden;
  }
  .log-toolbar {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    padding: 12px 14px;
  }
  .log-search {
    flex: 1;
    min-width: min(200px, 100%);
  }
  .follow-row {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 13px;
    min-height: 38px;
    cursor: pointer;
  }
  .follow-row input {
    width: 18px;
    height: 18px;
    accent-color: var(--color-brand-500);
  }
  .log-body {
    background: #000;
    padding: 14px 16px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    line-height: 1.6;
    height: min(62vh, calc(100vh - 280px));
    min-height: 260px;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .log-empty {
    color: #9ca3af;
  }
  .log-line {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: #4ade80;
  }
  .log-line.level-INFO {
    color: #60a5fa;
  }
  .log-line.level-WARN {
    color: #facc15;
  }
  .log-line.level-ERROR {
    color: #f87171;
  }
  .log-line.level-DEBUG {
    color: #c084fc;
  }
</style>
