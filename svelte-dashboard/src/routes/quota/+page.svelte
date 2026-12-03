<script>
  // Quota v2 — padanan dashboard/quota/page.js legacy:
  // ProviderLimits + FreePoolQuotaSection, API yang sama:
  // GET /api/providers/client, GET /api/usage/:id[?force=1],
  // PUT/DELETE /api/providers/:id, POST /api/usage/:id/claude-reset,
  // GET/POST /api/usage/:id/codex-reset-credits, PATCH /api/settings
  // (quotaVisibility, claudeAutoPing/codexAutoPing), GET /api/free-pool/quota.
  // Parser semua provider (parseQuotaData) + visibilitas baris + jadwal
  // auto-ping di-port verbatim dari legacy ke lib/quota.js (utils.js
  // legacy tidak bisa diimpor: bare specifier open-sse tanpa alias di
  // build Svelte).
  import { onDestroy, onMount } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import ConfirmDialog from "../../lib/components/ConfirmDialog.svelte";
  import AutoPingScheduleModal from "../../lib/components/AutoPingScheduleModal.svelte";
  import {
    autoPingState,
    filterQuotasByVisibility,
    getHiddenQuotaRows,
    getQuotaVisibilityKey,
    getRemainingPercentage,
    parseQuotaData,
  } from "../../lib/quota.js";
  import {
    deleteProviderConnection,
    fetchSettings,
    patchSettings,
    updateProviderConnection,
  } from "../../lib/api.js";
  import { fmtNum } from "../../lib/format.js";

  const PAGE_SIZES = [10, 20, 50, 100];
  const DEPLETED_THRESHOLD = 5;
  const AUTO_PING_KEYS = { claude: "claudeAutoPing", codex: "codexAutoPing" };

  async function req(path, options = {}) {
    let res;
    try {
      res = await fetch(path, { cache: "no-store", ...options });
    } catch {
      throw new Error("Tidak bisa menjangkau server. Periksa koneksi lalu coba lagi.");
    }
    const data = await res.json().catch(() => null);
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

  let connections = $state([]);
  let providerOptions = $state([]);
  let pagination = $state({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
  let totals = $state({ eligibleConnections: 0, providerFilteredConnections: 0 });
  let quotaData = $state({}); // id -> { quotas, raw }
  let quotaLoading = $state({});
  let quotaErrors = $state({});
  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let notice = $state("");
  let lastUpdated = $state(null);
  let refreshingAll = $state(false);
  let autoRefresh = $state(true);
  let countdown = $state(60);

  let providerFilter = $state("all");
  let accountFilter = $state("all");
  let sortMode = $state("default");
  let expiringFirst = $state(false);
  let page = $state(1);
  let pageSize = $state(20);

  let quotaVisibility = $state({});
  let autoPingConfigs = $state({ claude: {}, codex: {} });
  let busyId = $state("");
  let bulkBusy = $state(false);
  let collapsed = $state({});
  let editId = $state("");
  let editName = $state("");
  let creditsView = $state(null); // { connection, loading, error, data }
  let scheduleConn = $state(null); // koneksi yang modal auto-ping-nya terbuka

  let confirm = $state(null);
  let confirmBusy = $state(false);
  let confirmError = $state("");

  let freeRows = $state([]);
  let freeLoading = $state(true);
  let freeError = $state("");

  let timer = null;
  let tick = 0;
  let destroyed = false;

  // ─── Parser + format kuota ─────────────────────────────────────────
  // parseQuotaData legacy verbatim (lib/quota.js): cabang per provider
  // (codex 5h/Weekly, qoder bucket 0/0 dibuang, claude urutan sesi/
  // mingguan, kredit mata uang, dll.) + fallback generik.
  function parseQuotas(provider, data) {
    return parseQuotaData(provider, data);
  }
  function remainingPct(q) {
    // getRemainingPercentage legacy (percentage/percentageIsUsed/
    // remaining/remainingPercentage/used-total), dijepit 0–100 untuk bar.
    const pct = getRemainingPercentage(q);
    return Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  }
  function pctTone(pct) {
    return pct > 70 ? "ok" : pct >= 30 ? "warn" : "bad";
  }
  function fmtReset(resetAt) {
    if (!resetAt) return "—";
    const diffMs = new Date(resetAt).getTime() - Date.now();
    if (!Number.isFinite(diffMs) || diffMs <= 0) return "—";
    const totalMinutes = Math.ceil(diffMs / 60000);
    if (totalMinutes < 60) return `${totalMinutes} mnt lagi`;
    const hours = Math.floor(totalMinutes / 60);
    if (hours < 24) return `${hours} jam ${totalMinutes % 60} mnt lagi`;
    return `${Math.floor(hours / 24)} hari ${hours % 24} jam lagi`;
  }
  function connLabel(conn) {
    return conn.name?.trim() || conn.email?.trim() || conn.displayName?.trim() || conn.id;
  }
  function isDepleted(conn) {
    const quotas = quotaData[conn.id]?.quotas;
    if (!quotas?.length) return false;
    return quotas.some((q) => q.total > 0 && remainingPct(q) <= DEPLETED_THRESHOLD);
  }
  function minRemaining(conn) {
    const quotas = (quotaData[conn.id]?.quotas || []).filter((q) => q.total > 0);
    if (!quotas.length) return null;
    return Math.min(...quotas.map(remainingPct));
  }
  function earliestReset(conn) {
    const times = (quotaData[conn.id]?.quotas || [])
      .map((q) => (q.resetAt ? new Date(q.resetAt).getTime() : NaN))
      .filter((t) => Number.isFinite(t) && t > Date.now());
    return times.length ? Math.min(...times) : Infinity;
  }
  function visibleQuotas(conn) {
    return filterQuotasByVisibility(conn.provider, quotaData[conn.id]?.quotas || [], quotaVisibility);
  }
  function hiddenQuotas(conn) {
    return getHiddenQuotaRows(conn.provider, quotaData[conn.id]?.quotas || [], quotaVisibility);
  }
  function resetCreditCount(conn) {
    const value = quotaData[conn.id]?.raw?.resetCredits?.availableCount;
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, n) : 0;
  }

  const sorted = $derived.by(() => {
    let list = [...connections];
    if (sortMode === "remaining-asc" || sortMode === "remaining-desc") {
      const dir = sortMode === "remaining-asc" ? 1 : -1;
      list.sort((a, b) => {
        const ra = minRemaining(a);
        const rb = minRemaining(b);
        if (ra === null && rb === null) return 0;
        if (ra === null) return 1;
        if (rb === null) return -1;
        return (ra - rb) * dir;
      });
    }
    if (expiringFirst) list.sort((a, b) => earliestReset(a) - earliestReset(b));
    return list;
  });
  const grouped = $derived.by(() => {
    const groups = [];
    const byProvider = new Map();
    for (const conn of sorted) {
      const key = conn.provider || "";
      if (!byProvider.has(key)) {
        const group = { provider: key, connections: [] };
        byProvider.set(key, group);
        groups.push(group);
      }
      byProvider.get(key).connections.push(conn);
    }
    return groups;
  });

  // ─── Muat data ─────────────────────────────────────────────────────
  async function fetchConnections() {
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
      accountStatus: accountFilter,
      sort: "priority",
    });
    if (providerFilter !== "all") params.set("provider", providerFilter);
    const data = await req(`/api/providers/client?${params.toString()}`);
    connections = data.connections || [];
    providerOptions = Array.isArray(data.providerOptions) ? data.providerOptions : [];
    pagination = data.pagination || pagination;
    totals = data.totals || totals;
    page = pagination.page || page;
    return connections;
  }

  async function fetchQuota(conn, force = false) {
    quotaLoading = { ...quotaLoading, [conn.id]: true };
    quotaErrors = { ...quotaErrors, [conn.id]: null };
    try {
      const data = await req(`/api/usage/${encodeURIComponent(conn.id)}${force ? "?force=1" : ""}`);
      if (destroyed) return;
      quotaData = {
        ...quotaData,
        [conn.id]: { quotas: parseQuotas(conn.provider, data), raw: data },
      };
    } catch (e) {
      if (!destroyed) quotaErrors = { ...quotaErrors, [conn.id]: e.message || "Gagal memuat kuota" };
    } finally {
      if (!destroyed) quotaLoading = { ...quotaLoading, [conn.id]: false };
    }
  }

  async function refreshAll(force = false) {
    if (refreshingAll) return;
    refreshingAll = true;
    countdown = 60;
    tick += 1;
    try {
      const list = await fetchConnections();
      error = "";
      // Claude di-throttle: endpoint kuotanya rate-limit (legacy 10 mnt).
      const targets = list.filter((c) => force || c.provider !== "claude" || tick % 10 === 0);
      await Promise.all(targets.map((c) => fetchQuota(c, force)));
      lastUpdated = new Date();
    } catch (e) {
      error = e.message || "Gagal memuat koneksi.";
      errorStatus = e.status || 0;
    } finally {
      refreshingAll = false;
      loading = false;
    }
  }

  async function loadSettings() {
    try {
      const s = await fetchSettings();
      autoPingConfigs = { claude: s?.claudeAutoPing || {}, codex: s?.codexAutoPing || {} };
      quotaVisibility = s?.quotaVisibility || {};
    } catch {
      /* non-fatal */
    }
  }

  async function loadFreePool() {
    freeLoading = true;
    freeError = "";
    try {
      const data = await req("/api/free-pool/quota");
      freeRows = Array.isArray(data.rows) ? data.rows : [];
    } catch (e) {
      freeError = e.message || "Gagal memuat kuota free pool.";
    } finally {
      freeLoading = false;
    }
  }
  const freeVisible = $derived(
    freeRows.filter((r) => r.connected && (r.routable || r.used?.rpm > 0 || r.used?.tpm > 0))
  );
  const freeExhausted = $derived(freeVisible.filter((r) => r.exhausted));

  function startTimer() {
    stopTimer();
    if (!autoRefresh) return;
    timer = setInterval(() => {
      if (document.hidden) return;
      countdown -= 1;
      if (countdown <= 0) {
        countdown = 60;
        refreshAll(false);
      }
    }, 1000);
  }
  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
  }
  function toggleAutoRefresh() {
    autoRefresh = !autoRefresh;
    try {
      localStorage.setItem("quotaAutoRefresh", String(autoRefresh));
    } catch { /* abaikan */ }
    countdown = 60;
    startTimer();
  }

  onMount(() => {
    try {
      const stored = localStorage.getItem("quotaAutoRefresh");
      autoRefresh = stored === null ? true : stored === "true";
    } catch { /* abaikan */ }
    const initial = new URLSearchParams(location.search).get("provider");
    if (initial) providerFilter = initial;
    loadSettings();
    refreshAll(true);
    loadFreePool();
    startTimer();
  });
  onDestroy(() => {
    destroyed = true;
    stopTimer();
  });

  function applyFilter() {
    page = 1;
    loading = true;
    refreshAll(true);
  }
  function gotoPage(next) {
    page = Math.max(1, Math.min(pagination.totalPages || 1, next));
    loading = true;
    refreshAll(true);
  }

  // ─── Mutasi koneksi ────────────────────────────────────────────────
  async function toggleActive(conn) {
    busyId = conn.id;
    try {
      await updateProviderConnection(conn.id, { isActive: !(conn.isActive ?? true) });
      await refreshAll(true);
    } catch (e) {
      error = e.message || "Gagal mengubah status koneksi.";
    } finally {
      busyId = "";
    }
  }
  async function bulkSetActive(ids, isActive) {
    if (!ids.length || bulkBusy) return;
    bulkBusy = true;
    try {
      await Promise.all(ids.map((id) => updateProviderConnection(id, { isActive })));
      notice = `${ids.length} koneksi ${isActive ? "diaktifkan" : "dinonaktifkan"}.`;
      await refreshAll(true);
    } catch (e) {
      error = e.message || "Gagal mengubah koneksi massal.";
    } finally {
      bulkBusy = false;
    }
  }
  function disableDepleted() {
    bulkSetActive(
      sorted.filter((c) => (c.isActive ?? true) && isDepleted(c)).map((c) => c.id),
      false
    );
  }
  function enableAvailable() {
    bulkSetActive(
      sorted.filter((c) => !(c.isActive ?? true) && !isDepleted(c)).map((c) => c.id),
      true
    );
  }
  function askDelete(conn) {
    confirmError = "";
    confirm = {
      title: "Hapus koneksi",
      message: `Hapus koneksi "${connLabel(conn)}" (${conn.provider})? Tindakan ini tidak bisa dibatalkan.`,
      label: "Hapus",
      run: async () => {
        await deleteProviderConnection(conn.id);
        notice = "Koneksi dihapus.";
        await refreshAll(true);
      },
    };
  }
  async function saveRename(conn) {
    const name = editName.trim();
    if (!name) return;
    busyId = conn.id;
    try {
      await updateProviderConnection(conn.id, { name });
      editId = "";
      notice = "Nama koneksi diperbarui.";
      await refreshAll(true);
    } catch (e) {
      error = e.message || "Gagal mengganti nama koneksi.";
    } finally {
      busyId = "";
    }
  }

  // ─── Batas reset Claude/Codex ──────────────────────────────────────
  function askReset(conn) {
    confirmError = "";
    confirm = {
      title: conn.provider === "claude" ? "Batas reset Claude?" : "Batas reset Codex?",
      message: `Pakai satu kredit reset untuk "${connLabel(conn)}"? Kredit yang terpakai tidak kembali.`,
      label: "Batas reset",
      run: async () => {
        if (conn.provider === "claude") {
          await req(
            `/api/usage/${encodeURIComponent(conn.id)}/claude-reset`,
            json("POST", { grantId: quotaData[conn.id]?.raw?.resetCredits?.nextGrantId })
          );
        } else {
          await req(`/api/usage/${encodeURIComponent(conn.id)}/codex-reset-credits`, {
            method: "POST",
          });
        }
        notice = "Limit direset.";
        await fetchQuota(conn, true);
        lastUpdated = new Date();
      },
    };
  }
  async function viewCredits(conn) {
    if (conn.provider === "claude") {
      creditsView = {
        connection: conn,
        loading: false,
        error: null,
        data: { kind: "claude", ...(quotaData[conn.id]?.raw?.resetCredits || {}) },
      };
      return;
    }
    creditsView = { connection: conn, loading: true, error: null, data: null };
    try {
      const result = await req(`/api/usage/${encodeURIComponent(conn.id)}/codex-reset-credits`);
      const credits = Array.isArray(result.credits) ? [...result.credits] : [];
      credits.sort((a, b) => {
        const at = a.expiresAt ? new Date(a.expiresAt).getTime() : Infinity;
        const bt = b.expiresAt ? new Date(b.expiresAt).getTime() : Infinity;
        return at - bt;
      });
      creditsView = { connection: conn, loading: false, error: null, data: { ...result, credits } };
    } catch (e) {
      creditsView = { connection: conn, loading: false, error: e.message, data: null };
    }
  }

  // ─── Visibilitas baris + auto-ping ─────────────────────────────────
  async function setQuotaHidden(conn, quota, hidden) {
    const key = getQuotaVisibilityKey(quota);
    if (!key) return;
    const previous = quotaVisibility;
    const providerVis = previous[conn.provider] || {};
    const set = new Set(providerVis.hidden || []);
    if (hidden) set.add(key);
    else set.delete(key);
    // Legacy: baris keluarga antigravity (gemini/claude) membersihkan
    // kunci per-model basi supaya tidak menyembunyikan baris ringkasan.
    if (conn.provider === "antigravity") {
      if (key === "gemini") {
        for (const k of set) {
          if (k.startsWith("gemini-") && !k.includes("image")) set.delete(k);
        }
      } else if (key === "claude") {
        for (const k of set) {
          if (k.startsWith("claude-")) set.delete(k);
        }
      }
    }
    const next = { ...previous, [conn.provider]: { ...providerVis, hidden: [...set] } };
    quotaVisibility = next;
    try {
      await patchSettings({ quotaVisibility: next });
    } catch (e) {
      quotaVisibility = previous;
      error = e.message || "Gagal menyimpan visibilitas kuota.";
    }
  }
  // Simpan mode auto-ping dari modal — padanan handleSaveAutoPing
  // legacy: optimistis, PATCH settings yang sama (connections +
  // schedules), rollback + error tampil bila gagal.
  async function saveAutoPing(conn, { reactive, schedule }) {
    const settingsKey = AUTO_PING_KEYS[conn.provider];
    if (!settingsKey) return;
    const previous = autoPingConfigs;
    const prevCfg = autoPingConfigs[conn.provider] || {};
    const nextCfg = {
      ...prevCfg,
      connections: { ...(prevCfg.connections || {}), [conn.id]: reactive },
      schedules: { ...(prevCfg.schedules || {}), [conn.id]: schedule },
    };
    autoPingConfigs = { ...autoPingConfigs, [conn.provider]: nextCfg };
    try {
      const s = await fetchSettings().catch(() => ({}));
      await patchSettings({
        [settingsKey]: {
          ...(s[settingsKey] || {}),
          connections: nextCfg.connections,
          schedules: nextCfg.schedules,
        },
      });
      notice = "Auto-ping disimpan.";
    } catch (e) {
      autoPingConfigs = previous;
      error = e.message || "Gagal menyimpan auto-ping.";
    }
  }
  function autoPingLabel(conn) {
    const state = autoPingState(autoPingConfigs[conn.provider], conn.id);
    return state.active ? `Auto-ping: ${state.modes.join(" + ")}` : "Auto-ping mati";
  }
  function autoPingTitle(conn) {
    const state = autoPingState(autoPingConfigs[conn.provider], conn.id);
    if (state.active)
      return `Auto-ping aktif: ${state.modes.join(" + ")}. Klik untuk mengatur.`;
    return conn.provider === "codex"
      ? "Mulai jendela Codex 5 jam berikutnya setelah reset atau terjadwal. Klik untuk mengatur."
      : "Mulai jendela baru saat kuota reset atau jadwal tetap. Klik untuk mengatur.";
  }

  async function runConfirm() {
    if (!confirm) return;
    confirmBusy = true;
    confirmError = "";
    try {
      await confirm.run();
      confirm = null;
    } catch (e) {
      confirmError = e.message || "Gagal menjalankan aksi.";
    } finally {
      confirmBusy = false;
    }
  }

  const FREE_STATUS = {
    active: { label: "Aktif", tone: "ok" },
    quarantine: { label: "Karantina", tone: "warn" },
    disabled: { label: "Nonaktif", tone: "" },
    dead: { label: "Mati", tone: "bad" },
  };
  function fmtFreeReset(resetAtMs) {
    if (!resetAtMs) return "—";
    const diffMin = Math.max(0, Math.round((resetAtMs - Date.now()) / 60000));
    if (diffMin < 60) return `${diffMin} mnt lagi`;
    if (diffMin < 60 * 24) return `${Math.floor(diffMin / 60)} jam ${diffMin % 60} mnt lagi`;
    return new Date(resetAtMs).toLocaleString("id-ID", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
    });
  }
</script>

<svelte:head><title>Kuota — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Kuota</h1>
    <p class="yr-lede">Sisa kuota per koneksi penyedia dan kuota pool gratis per kunci.</p>
  </div>
  <div class="yr-head-actions">
    {#if lastUpdated}
      <span class="yr-small">Terakhir diperbarui {lastUpdated.toLocaleTimeString("id-ID")}</span>
    {/if}
    <a class="yr-btn ghost yr-transition" href="/dashboard/quota">Dashboard lama</a>
  </div>
</header>

{#if notice}
  <div class="yr-notice ok" role="status"><Icon name="check_circle" size={16} /><p>{notice}</p></div>
{/if}
{#if error}
  <div class="yr-notice error" role="alert">
    <Icon name="error" size={16} /><p>{error}</p>
    {#if errorStatus === 401}<a class="yr-btn primary small yr-transition" href="/login">Masuk lagi</a>{/if}
  </div>
{/if}

<section class="yr-panel" aria-label="Filter kuota">
  <div class="filter-grid">
    <div class="yr-field">
      <label for="q-provider">Provider</label>
      <select id="q-provider" class="yr-select" bind:value={providerFilter} onchange={applyFilter}>
        <option value="all">Semua provider</option>
        {#each providerOptions as p (p)}<option value={p}>{p}</option>{/each}
      </select>
    </div>
    <div class="yr-field">
      <label for="q-account">Akun</label>
      <select id="q-account" class="yr-select" bind:value={accountFilter} onchange={applyFilter}>
        <option value="all">Semua akun</option>
        <option value="active">Aktif</option>
        <option value="inactive">Nonaktif</option>
      </select>
    </div>
    <div class="yr-field">
      <label for="q-sort">Urutan kuota</label>
      <select id="q-sort" class="yr-select" bind:value={sortMode}>
        <option value="default">Urutan bawaan</option>
        <option value="remaining-asc">% sisa: rendah ke tinggi</option>
        <option value="remaining-desc">% sisa: tinggi ke rendah</option>
      </select>
    </div>
    <div class="yr-field">
      <label for="q-pagesize">Per halaman</label>
      <select
        id="q-pagesize"
        class="yr-select"
        bind:value={pageSize}
        onchange={applyFilter}
      >
        {#each PAGE_SIZES as n (n)}<option value={n}>{n}</option>{/each}
      </select>
    </div>
  </div>
  <div class="toolbar">
    <button
      type="button"
      class="yr-btn ghost small yr-transition"
      class:active-btn={expiringFirst}
      aria-pressed={expiringFirst}
      title="Urutkan akun dari waktu reset kuota terdekat"
      onclick={() => (expiringFirst = !expiringFirst)}
    >
      Reset terdekat dulu
    </button>
    <button type="button" class="yr-btn ghost small yr-transition" disabled={bulkBusy} onclick={disableDepleted}>
      Nonaktifkan yang habis
    </button>
    <button type="button" class="yr-btn ghost small yr-transition" disabled={bulkBusy} onclick={enableAvailable}>
      Aktifkan yang tersedia
    </button>
    <span class="yr-spacer"></span>
    <button
      type="button"
      class="yr-btn ghost small yr-transition"
      aria-pressed={autoRefresh}
      title={autoRefresh ? "Matikan auto-refresh" : "Nyalakan auto-refresh"}
      onclick={toggleAutoRefresh}
    >
      Auto-refresh {autoRefresh ? `(${countdown} dtk)` : "mati"}
    </button>
    <button type="button" class="yr-btn ghost small yr-transition" disabled={refreshingAll} onclick={() => refreshAll(true)}>
      <Icon name="refresh" size={14} /> {refreshingAll ? "Memuat…" : "Refresh semua"}
    </button>
  </div>
</section>

{#if loading && !connections.length}
  <div class="yr-skeleton" aria-label="Memuat kuota">
    <div class="yr-skeleton-line wide"></div>
    <div class="yr-skeleton-line"></div>
    <div class="yr-skeleton-line narrow"></div>
  </div>
{:else if !totals.eligibleConnections}
  <div class="yr-empty">
    <p class="yr-empty-title">Belum ada provider terhubung</p>
    <p>Hubungkan provider dengan OAuth untuk melacak batas kuota dan pemakaian API.</p>
    <a class="yr-btn primary yr-transition" href="/v2/providers/">Ke Penyedia</a>
  </div>
{:else if !sorted.length}
  <div class="yr-empty">
    <p class="yr-empty-title">Tidak ada koneksi untuk filter ini</p>
    <p>Coba provider atau status akun lain.</p>
  </div>
{:else}
  {#each grouped as group (group.provider)}
    <section class="yr-panel" aria-label={`Kuota ${group.provider}`}>
      <div class="yr-panel-head">
        <span class="yr-chip"><Icon name="data_usage" size={16} /></span>
        <h2>{group.provider}</h2>
        <span class="yr-tag">{group.connections.length} koneksi</span>
        {#if group.connections.some((c) => isDepleted(c))}
          <span class="yr-tag bad"><span class="yr-dot"></span>Ada kuota hampir habis</span>
        {/if}
        <span class="yr-spacer"></span>
        <button
          type="button"
          class="yr-btn ghost small yr-transition"
          aria-expanded={!collapsed[group.provider]}
          onclick={() => (collapsed = { ...collapsed, [group.provider]: !collapsed[group.provider] })}
        >
          <Icon name="expand_more" size={15} /> {collapsed[group.provider] ? "Buka" : "Lipat"}
        </button>
      </div>

      {#if !collapsed[group.provider]}
        {#each group.connections as conn (conn.id)}
          <article class="conn" aria-label={`Koneksi ${connLabel(conn)}`}>
            <div class="conn-head">
              <div class="conn-main">
                <span class="conn-name">{connLabel(conn)}</span>
                {#if conn.email && conn.email !== connLabel(conn)}
                  <span class="yr-small">{conn.email}</span>
                {/if}
                {#if !(conn.isActive ?? true)}<span class="yr-tag warn">Nonaktif</span>{/if}
                {#if isDepleted(conn)}<span class="yr-tag bad">Kuota habis</span>{/if}
              </div>
              <div class="conn-actions">
                {#if AUTO_PING_KEYS[conn.provider] && conn.authType === "oauth"}
                  <button
                    type="button"
                    class="yr-btn ghost small yr-transition"
                    class:active-btn={autoPingState(autoPingConfigs[conn.provider], conn.id).active}
                    aria-label="Atur auto-ping"
                    title={autoPingTitle(conn)}
                    onclick={() => (scheduleConn = conn)}
                  >
                    <Icon name="bolt" size={14} /> {autoPingLabel(conn)}
                  </button>
                {/if}
                {#if (conn.provider === "claude" || conn.provider === "codex") && resetCreditCount(conn) > 0}
                  <button type="button" class="yr-btn ghost small yr-transition" onclick={() => viewCredits(conn)}>
                    Kredit reset ({resetCreditCount(conn)})
                  </button>
                  <button type="button" class="yr-btn ghost small yr-transition" onclick={() => askReset(conn)}>
                    Batas reset
                  </button>
                {/if}
                <button
                  type="button"
                  class="yr-btn ghost small yr-transition"
                  disabled={quotaLoading[conn.id]}
                  onclick={() => fetchQuota(conn, true)}
                >
                  <Icon name="refresh" size={14} /> Refresh
                </button>
                <button
                  type="button"
                  class="yr-btn ghost small yr-transition"
                  onclick={() => { editId = editId === conn.id ? "" : conn.id; editName = conn.name || ""; }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  class="yr-btn danger-ghost small yr-transition"
                  disabled={busyId === conn.id}
                  onclick={() => askDelete(conn)}
                >
                  <Icon name="delete" size={14} /> Hapus
                </button>
                <button
                  type="button"
                  class="yr-switch"
                  role="switch"
                  aria-checked={conn.isActive ?? true}
                  aria-label={`Koneksi ${connLabel(conn)} aktif`}
                  disabled={busyId === conn.id}
                  onclick={() => toggleActive(conn)}
                ></button>
              </div>
            </div>

            {#if editId === conn.id}
              <div class="inline-add">
                <input
                  class="yr-input"
                  type="text"
                  placeholder="Nama koneksi"
                  aria-label="Nama koneksi"
                  autocomplete="off"
                  bind:value={editName}
                  onkeydown={(e) => e.key === "Enter" && saveRename(conn)}
                />
                <button type="button" class="yr-btn primary small yr-transition" disabled={busyId === conn.id || !editName.trim()} onclick={() => saveRename(conn)}>
                  Simpan nama
                </button>
                <a class="yr-btn ghost small yr-transition" href="/dashboard/providers">Sunting lengkap di dasbor lama</a>
              </div>
            {/if}

            {#if quotaLoading[conn.id] && !quotaData[conn.id]}
              <p class="yr-muted">Memuat kuota…</p>
            {:else if quotaErrors[conn.id]}
              <p class="danger-text small-note">{quotaErrors[conn.id]}</p>
            {:else if visibleQuotas(conn).length}
              <ul class="quota-list">
                {#each visibleQuotas(conn) as q (q.modelKey || q.name)}
                  {@const pct = remainingPct(q)}
                  <li class="quota-row">
                    <div class="quota-top">
                      <span class="quota-name">{q.name}</span>
                      <span class="yr-small">
                        {#if q.unlimited === true}
                          {fmtNum(q.used)} terpakai · Unlimited
                        {:else if q.isCreditBalance === true}
                          Kredit: {(q.total || 0).toFixed(2)} {q.currency || ""}
                        {:else}
                          {fmtNum(q.used)} / {q.total > 0 ? fmtNum(q.total) : "∞"}{q.unit
                            ? ` ${q.unit}`
                            : ""} · sisa {pct}%
                        {/if}
                        {#if q.emptyMessage}
                          · {q.emptyMessage}
                        {:else if q.neverExpires}
                          · tidak kedaluwarsa
                        {:else if q.resetAt}
                          · {q.recurring === false ? "kedaluwarsa" : "reset"} {fmtReset(q.resetAt)}
                        {:else if q.detailUrl}
                          · <a href={q.detailUrl} target="_blank" rel="noopener noreferrer">lihat detail</a>
                        {/if}
                      </span>
                      <button
                        type="button"
                        class="yr-btn ghost small yr-transition hide-btn"
                        title="Sembunyikan baris kuota ini"
                        onclick={() => setQuotaHidden(conn, q, true)}
                      >
                        <Icon name="visibility_off" size={14} />
                      </button>
                    </div>
                    {#if q.unlimited !== true && q.isCreditBalance !== true}
                      <div class="bar" role="img" aria-label={`Sisa ${pct}%`}>
                        <div class="bar-fill {pctTone(pct)}" style="width:{pct}%"></div>
                      </div>
                    {/if}
                    {#if q.message}<p class="yr-small">{q.message}</p>{/if}
                  </li>
                {/each}
              </ul>
            {:else}
              <p class="yr-muted">Tidak ada data kuota untuk koneksi ini.</p>
            {/if}

            {#if hiddenQuotas(conn).length}
              <div class="hidden-rows">
                <span class="yr-small">Tersembunyi:</span>
                {#each hiddenQuotas(conn) as q (q.modelKey || q.name)}
                  <button type="button" class="yr-btn ghost small yr-transition" onclick={() => setQuotaHidden(conn, q, false)}>
                    <Icon name="visibility" size={14} /> {q.name}
                  </button>
                {/each}
              </div>
            {/if}
          </article>
        {/each}
      {/if}
    </section>
  {/each}

  {#if pagination.totalPages > 1}
    <div class="pager">
      <span class="yr-muted">
        Halaman {pagination.page} dari {pagination.totalPages} ({pagination.total} koneksi)
      </span>
      <div class="pager-btns">
        <button type="button" class="yr-btn ghost small yr-transition" disabled={page <= 1} onclick={() => gotoPage(1)}>« Awal</button>
        <button type="button" class="yr-btn ghost small yr-transition" disabled={page <= 1} onclick={() => gotoPage(page - 1)}>← Sebelumnya</button>
        <button type="button" class="yr-btn ghost small yr-transition" disabled={page >= pagination.totalPages} onclick={() => gotoPage(page + 1)}>Berikutnya →</button>
        <button type="button" class="yr-btn ghost small yr-transition" disabled={page >= pagination.totalPages} onclick={() => gotoPage(pagination.totalPages)}>Akhir »</button>
      </div>
    </div>
  {/if}
{/if}

<section class="yr-panel" aria-label="Pool gratis kuota per kunci">
  <div class="yr-panel-head">
    <span class="yr-chip"><Icon name="group" size={16} /></span>
    <h2>Free Pool — Kuota per Key</h2>
    <span class="yr-spacer"></span>
    <button type="button" class="yr-btn ghost small yr-transition" disabled={freeLoading} onclick={loadFreePool}>
      <Icon name="refresh" size={14} /> Muat ulang
    </button>
  </div>
  <p class="yr-panel-desc">Combo auto/free · kuota dihitung per akun provider, bukan per model.</p>
  {#if freeLoading}
    <p class="yr-muted" style="margin-top:12px">Memuat kuota…</p>
  {:else if freeError}
    <p class="danger-text" style="margin-top:12px">
      {freeError} <button type="button" class="link-btn" onclick={loadFreePool}>Coba lagi</button>
    </p>
  {:else if !freeVisible.length}
    <p class="yr-muted" style="margin-top:12px">
      Belum ada provider free-pool yang terhubung. Hubungkan salah satu provider gratis
      (mis. AI Horde) di menu Providers, lalu katalog akan terisi otomatis.
    </p>
  {:else}
    <p class="yr-muted" style="margin-top:12px">
      {freeVisible.length} model terhubung{freeExhausted.length
        ? ` · ${freeExhausted.length} kuota habis (otomatis dilewati routing)`
        : " · semua bisa di-route"}.
      Batas yang tidak diketahui tampil "—", bukan 0.
    </p>
    <div class="yr-table-wrap">
      <table class="yr-table free-table">
        <thead>
          <tr>
            <th>Model</th><th class="num">RPM</th><th class="num">RPD</th>
            <th class="num">TPM</th><th class="num">TPD</th><th>Reset</th><th>Status</th>
          </tr>
        </thead>
        <tbody>
          {#each freeVisible as r (`${r.provider}/${r.modelId}`)}
            {@const badge = FREE_STATUS[r.status] || FREE_STATUS.active}
            <tr>
              <td class="yr-break">
                <code>{r.provider}/{r.modelId}</code>
                {#if r.observedModelId && r.observedModelId !== r.modelId}
                  <div class="yr-small">teramati sebagai {r.observedModelId}</div>
                {/if}
              </td>
              <td class="num">{fmtNum(r.used?.rpm)} / {fmtNum(r.limits?.rpm)}</td>
              <td class="num">{fmtNum(r.used?.rpd)} / {fmtNum(r.limits?.rpd)}</td>
              <td class="num">{fmtNum(r.used?.tpm)} / {fmtNum(r.limits?.tpm)}</td>
              <td class="num">{fmtNum(r.used?.tpd)} / {fmtNum(r.limits?.tpd)}</td>
              <td class="nowrap">{r.exhausted ? fmtFreeReset(r.resetAtMs) : "—"}</td>
              <td>
                {#if r.exhausted}
                  <span class="yr-tag bad">Habis{r.exhaustedReason && r.exhaustedReason !== "cooldown" ? ` (${String(r.exhaustedReason).toUpperCase()})` : ""}</span>
                {:else}
                  <span class="yr-tag {badge.tone}">{badge.label}</span>
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</section>

{#if creditsView}
  <div
    class="backdrop"
    role="presentation"
    onclick={(e) => e.target === e.currentTarget && (creditsView = null)}
  >
    <div class="dialog" role="dialog" aria-modal="true" aria-label="Kredit reset">
      <div class="dialog-head">
        <h2>Kredit reset — {connLabel(creditsView.connection)}</h2>
        <button type="button" class="yr-btn ghost small yr-transition" aria-label="Tutup" onclick={() => (creditsView = null)}>
          <Icon name="close" size={15} />
        </button>
      </div>
      {#if creditsView.loading}
        <p class="yr-muted">Memuat…</p>
      {:else if creditsView.error}
        <p class="danger-text">{creditsView.error}</p>
      {:else if creditsView.data?.kind === "claude"}
        <dl class="yr-rows">
          <div class="yr-row"><dt>Kredit tersedia</dt><dd>{creditsView.data.availableCount ?? "—"}</dd></div>
          {#if creditsView.data.nextGrantId}
            <div class="yr-row"><dt>Grant berikutnya</dt><dd>{creditsView.data.nextGrantId}</dd></div>
          {/if}
        </dl>
        {#if creditsView.data.grants?.length}
          <ul class="yr-list">
            {#each creditsView.data.grants as g, i (g.id || i)}
              <li class="yr-list-row">
                <span class="yr-list-main">
                  Sisa {g.resetsLeft ?? "—"} reset
                  {#if g.endsAt}<span class="yr-small">· berakhir {new Date(g.endsAt).toLocaleString("id-ID")}</span>{/if}
                </span>
                <span class="yr-tag">{g.paused ? "jeda" : g.usableNow ? "bisa dipakai" : "belum bisa"}</span>
              </li>
            {/each}
          </ul>
        {/if}
      {:else if creditsView.data?.credits?.length}
        <ul class="yr-list">
          {#each creditsView.data.credits as c, i (c.id || i)}
            <li class="yr-list-row">
              <span class="yr-list-main">
                Kredit reset
                {#if c.expiresAt}<span class="yr-small">· kedaluwarsa {new Date(c.expiresAt).toLocaleString("id-ID")}</span>{/if}
              </span>
              <span class="yr-tag ok">tersedia</span>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="yr-muted">Tidak ada kredit reset tersedia.</p>
      {/if}
    </div>
  </div>
{/if}

{#if scheduleConn}
  <AutoPingScheduleModal
    connection={scheduleConn}
    reactive={autoPingConfigs[scheduleConn.provider]?.connections?.[scheduleConn.id] === true}
    schedule={autoPingConfigs[scheduleConn.provider]?.schedules?.[scheduleConn.id] || null}
    onSave={(result) => saveAutoPing(scheduleConn, result)}
    onClose={() => (scheduleConn = null)}
  />
{/if}

<ConfirmDialog
  open={!!confirm}
  title={confirm?.title || ""}
  message={confirm?.message || ""}
  confirmLabel={confirm?.label || "Ya, lanjutkan"}
  danger
  busy={confirmBusy}
  error={confirmError}
  onConfirm={runConfirm}
  onCancel={() => (confirm = null)}
/>

<style>
  .filter-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(170px, 100%), 1fr));
    gap: 12px;
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 14px;
  }
  .active-btn {
    outline: 2px solid var(--color-brand-500);
    outline-offset: -2px;
  }
  .conn {
    margin-top: 14px;
    padding: 14px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    min-width: 0;
  }
  .conn-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .conn-main {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .conn-name {
    font-weight: 650;
    overflow-wrap: anywhere;
  }
  .conn-actions {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
  }
  .inline-add {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 12px;
  }
  .inline-add .yr-input {
    flex: 1;
    min-width: min(200px, 100%);
  }
  .quota-list {
    list-style: none;
    margin: 12px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .quota-top {
    display: flex;
    align-items: center;
    gap: 9px;
    flex-wrap: wrap;
    font-size: 13px;
  }
  .quota-name {
    font-weight: 600;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .hide-btn {
    margin-left: auto;
    padding: 4px 8px;
    min-height: 28px;
  }
  .bar {
    height: 8px;
    margin-top: 5px;
    border-radius: var(--yr-radius-pill);
    background: var(--color-surface-3);
    overflow: hidden;
  }
  .bar-fill {
    height: 100%;
    border-radius: var(--yr-radius-pill);
    background: var(--color-success);
  }
  .bar-fill.warn {
    background: var(--color-warning);
  }
  .bar-fill.bad {
    background: var(--color-danger);
  }
  .hidden-rows {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
    margin-top: 12px;
  }
  .pager {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 16px;
  }
  .pager-btns {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .free-table {
    min-width: 680px;
  }
  .nowrap {
    white-space: nowrap;
  }
  .danger-text {
    color: var(--color-danger);
  }
  .small-note {
    font-size: 13px;
    margin: 10px 0 0;
  }
  .link-btn {
    color: var(--color-brand-600);
    text-decoration: underline;
    font: inherit;
  }
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: rgba(10, 10, 10, 0.45);
  }
  .dialog {
    width: 100%;
    max-width: 480px;
    max-height: 85vh;
    overflow-y: auto;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-elevated);
    padding: 20px;
  }
  .dialog-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .dialog-head h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    overflow-wrap: anywhere;
    min-width: 0;
  }
</style>
