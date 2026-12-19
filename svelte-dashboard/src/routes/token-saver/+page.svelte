<script>
  // Token Saver v2 — API yang sama dengan TokenSaverClient legacy:
  // GET/PATCH /api/settings, /api/headroom/status|extras|start|stop|restart.
  // Pengelolaan PXPIPE di v2 ada di /v2/pxpipe/ (toggle pipeline +
  // auto-install + aksi install/start/stop), halaman ini hanya menaut ke sana.
  // Level Caveman wenyan tampil juga di v2, tidak di-reset paksa.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import Skeleton from "../../lib/components/Skeleton.svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import ConfirmDialog from "../../lib/components/ConfirmDialog.svelte";
  import {
    CAVEMAN_LEVELS,
    PONYTAIL_LEVELS,
  } from "../../../../src/app/(dashboard)/dashboard/endpoint/endpointConstants.js";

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

  const cavemanLevels = CAVEMAN_LEVELS;

  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let notice = $state("");

  let rtkEnabled = $state(true);
  let headroomEnabled = $state(false);
  let headroomCompressUserMessages = $state(false);
  let headroomUrl = $state("http://localhost:8787");
  let headroomTimeoutMs = $state(3000);
  let headroomStatus = $state({ installed: false, running: false, python: null, loading: true });
  let showHeadroomManage = $state(false);
  let headroomBusy = $state(false);
  let headroomError = $state("");
  let headroomExtras = $state({
    version: null,
    extras: { code: false, ml: false },
    available: ["code", "ml"],
  });
  let pendingExtras = $state([]);
  let extrasBusy = $state(false);
  let extrasError = $state("");
  let removingExtra = $state(null);
  let installLog = $state("");
  let extrasConfirm = $state(null);
  let codeAware = $state(false);
  let kompress = $state(true);
  let restartingProxy = $state(false);
  let copied = $state(false);

  let cavemanEnabled = $state(false);
  let cavemanLevel = $state("full");
  let ponytailEnabled = $state(false);
  let ponytailLevel = $state("full");
  let customPromptEnabled = $state(false);
  let customPrompt = $state("");
  let savedCustomPrompt = $state("");
  let reaAllowEnabled = $state(false);

  let logTimer = null;

  const headroomRunning = $derived(!!headroomStatus.running);
  const headroomLocalUrl = $derived(headroomStatus.localUrl !== false);
  const headroomCircuitBreaker = $derived(headroomStatus.circuitBreaker || null);
  // Jujur: enabled di setting != proxy jalan; breaker terbuka
  // ditampilkan apa adanya.
  const headroomStatusLabel = $derived(
    headroomStatus.loading
      ? "Memeriksa…"
      : headroomCircuitBreaker?.state === "OPEN"
        ? "Circuit breaker terbuka"
        : headroomRunning
          ? "Berjalan"
          : headroomEnabled
            ? "Aktif, proxy berhenti"
            : headroomLocalUrl && !headroomStatus.installed
              ? "Belum terpasang"
              : headroomLocalUrl
                ? "Berhenti"
                : "Eksternal"
  );
  const headroomManaged = $derived(headroomLocalUrl && !!headroomStatus.managedPid);

  // PATCH pengaturan; gagal → kembalikan nilai lama + tampilkan error
  // (legacy fire-and-forget, v2 memberi umpan balik).
  async function patchSetting(patch, revert) {
    error = "";
    try {
      await req("/api/settings", json("PATCH", patch));
      return true;
    } catch (e) {
      revert?.();
      error = e.message || "Gagal menyimpan pengaturan.";
      return false;
    }
  }

  function toggleRtk() {
    const next = !rtkEnabled;
    rtkEnabled = next;
    patchSetting({ rtkEnabled: next }, () => (rtkEnabled = !next));
  }
  // Saklar nyata: server start/stop proxy + simpan setting dengan
  // rollback. Gagal = saklar kembali + error tampil.
  async function toggleHeadroom() {
    const next = !headroomEnabled;
    const url = headroomUrl.trim() || "http://localhost:8787";
    headroomUrl = url;
    headroomEnabled = next;
    headroomBusy = true;
    error = "";
    try {
      const data = await req("/api/headroom/toggle", json("POST", { enabled: next, url }));
      headroomEnabled = data.enabled === true;
      await refreshHeadroomStatus();
    } catch (e) {
      headroomEnabled = !next;
      error = e.message || "Toggle Headroom gagal.";
      await refreshHeadroomStatus();
    } finally {
      headroomBusy = false;
    }
  }
  function toggleCompressUser() {
    const next = !headroomCompressUserMessages;
    headroomCompressUserMessages = next;
    patchSetting({ headroomCompressUserMessages: next }, () => (headroomCompressUserMessages = !next));
  }
  async function installHeadroom() {
    extrasBusy = true; extrasError = ""; startLogPolling();
    try {
      await req("/api/headroom/extras", json("POST", { extras: [] }));
      notice = "Headroom terpasang. Klik Start.";
      await refreshHeadroomStatus();
    } catch (e) { extrasError = e.message || "Instalasi Headroom gagal."; }
    finally { stopLogPolling(); extrasBusy = false; }
  }
  async function saveHeadroomUrl() {
    const next = headroomUrl.trim() || "http://localhost:8787";
    headroomUrl = next;
    if (await patchSetting({ headroomUrl: next })) refreshHeadroomStatus();
  }
  function saveHeadroomTimeout() {
    const raw = Math.round(Number(headroomTimeoutMs));
    const next = Number.isFinite(raw) && raw > 0 ? raw : 3000;
    headroomTimeoutMs = next;
    patchSetting({ headroomTimeoutMs: next });
  }
  function toggleCaveman() {
    const next = !cavemanEnabled;
    cavemanEnabled = next;
    patchSetting({ cavemanEnabled: next }, () => (cavemanEnabled = !next));
  }
  function setCavemanLevel(level) {
    const prev = cavemanLevel;
    cavemanLevel = level;
    patchSetting({ cavemanLevel: level }, () => (cavemanLevel = prev));
  }
  function togglePonytail() {
    const next = !ponytailEnabled;
    ponytailEnabled = next;
    patchSetting({ ponytailEnabled: next }, () => (ponytailEnabled = !next));
  }
  function setPonytailLevel(level) {
    const prev = ponytailLevel;
    ponytailLevel = level;
    patchSetting({ ponytailLevel: level }, () => (ponytailLevel = prev));
  }
  function toggleCustomPrompt() {
    const next = !customPromptEnabled;
    customPromptEnabled = next;
    patchSetting({ customPromptEnabled: next }, () => (customPromptEnabled = !next));
  }
  async function saveCustomPrompt() {
    if (customPrompt === savedCustomPrompt) return;
    if (await patchSetting({ customPrompt })) {
      savedCustomPrompt = customPrompt;
      notice = "Prompt kustom tersimpan.";
    }
  }
  function toggleRea() {
    const next = !reaAllowEnabled;
    reaAllowEnabled = next;
    patchSetting({ reaAllowEnabled: next }, () => (reaAllowEnabled = !next));
  }

  async function refreshHeadroomStatus() {
    headroomStatus = { ...headroomStatus, loading: true };
    try {
      const data = await req("/api/headroom/status");
      headroomStatus = { ...data, loading: false };
      if (!data?.installed) {
        headroomExtras = { version: null, extras: { code: false, ml: false }, available: ["code", "ml"] };
        pendingExtras = [];
        return;
      }
      try {
        const ed = await req("/api/headroom/extras");
        headroomExtras = {
          version: ed.version ?? null,
          extras: ed.extras || { code: false, ml: false },
          available: ed.available || ["code", "ml"],
        };
      } catch {
        headroomExtras = { version: null, extras: { code: false, ml: false }, available: ["code", "ml"] };
      }
      pendingExtras = [];
    } catch {
      headroomStatus = { installed: false, running: false, python: null, loading: false };
      headroomExtras = { version: null, extras: { code: false, ml: false }, available: ["code", "ml"] };
      pendingExtras = [];
    }
  }

  async function headroomStart() {
    headroomError = "";
    headroomBusy = true;
    try {
      await req("/api/headroom/start", { method: "POST" });
      await refreshHeadroomStatus();
    } catch (e) {
      headroomError = e.message || "Gagal memulai Headroom.";
    } finally {
      headroomBusy = false;
    }
  }
  async function headroomStop() {
    headroomError = "";
    headroomBusy = true;
    try {
      await req("/api/headroom/stop", { method: "POST" });
      await refreshHeadroomStatus();
    } catch (e) {
      headroomError = e.message || "Gagal menghentikan Headroom.";
    } finally {
      headroomBusy = false;
    }
  }

  function startLogPolling() {
    installLog = "";
    stopLogPolling();
    const tick = async () => {
      try {
        const d = await req("/api/headroom/extras?log=1");
        if (typeof d.log === "string") installLog = d.log;
      } catch {
        /* abaikan error polling sesaat */
      }
    };
    tick();
    logTimer = setInterval(tick, 1500);
  }
  function stopLogPolling() {
    if (logTimer) {
      clearInterval(logTimer);
      logTimer = null;
    }
  }

  async function installExtras() {
    if (pendingExtras.length === 0) return;
    extrasBusy = true;
    extrasError = "";
    startLogPolling();
    try {
      const data = await req("/api/headroom/extras", json("POST", { extras: pendingExtras }));
      headroomExtras = {
        ...headroomExtras,
        version: data.version ?? headroomExtras.version,
        extras: data.extras || headroomExtras.extras,
      };
      pendingExtras = [];
      notice = "Extra Headroom terpasang.";
    } catch (e) {
      extrasError = e.message || "Instalasi extra gagal.";
    } finally {
      stopLogPolling();
      extrasBusy = false;
    }
  }
  async function removeExtra(extra) {
    removingExtra = extra;
    extrasError = "";
    startLogPolling();
    try {
      const data = await req("/api/headroom/extras", json("DELETE", { extras: [extra] }));
      headroomExtras = {
        ...headroomExtras,
        version: data.version ?? headroomExtras.version,
        extras: data.extras || headroomExtras.extras,
      };
      notice = `Extra [${extra}] dihapus.`;
    } catch (e) {
      extrasError = e.message || "Penghapusan extra gagal.";
    } finally {
      stopLogPolling();
      removingExtra = null;
    }
  }
  function askInstallExtras() {
    if (pendingExtras.length === 0) return;
    if (pendingExtras.includes("ml")) {
      extrasConfirm = {
        title: "Pasang [ml]?",
        message: "[ml] mengunduh ~1 GB (torch + huggingface-hub). Lanjutkan?",
        confirmLabel: "Pasang",
        danger: false,
        run: installExtras,
      };
      return;
    }
    installExtras();
  }
  function askRemoveExtra(extra) {
    extrasConfirm = {
      title: `Hapus [${extra}]?`,
      message: `Hapus [${extra}] beserta paket-paketnya?`,
      confirmLabel: "Hapus",
      danger: true,
      run: () => removeExtra(extra),
    };
  }
  function togglePendingExtra(extra) {
    pendingExtras = pendingExtras.includes(extra)
      ? pendingExtras.filter((e) => e !== extra)
      : [...pendingExtras, extra];
  }

  // Aktif/nonaktifkan extra terpasang; proxy direstart supaya flag
  // --code-aware / --disable-kompress berlaku (sama seperti legacy).
  async function toggleExtraActive(extra) {
    extrasError = "";
    const next = extra === "code" ? !codeAware : !kompress;
    if (extra === "code") codeAware = next;
    else kompress = next;
    const key = extra === "code" ? "headroomCodeAware" : "headroomKompress";
    const ok = await patchSetting({ [key]: next }, () => {
      if (extra === "code") codeAware = !next;
      else kompress = !next;
    });
    if (!ok || !headroomRunning) return;
    restartingProxy = true;
    try {
      await req("/api/headroom/restart", { method: "POST" });
      await refreshHeadroomStatus();
    } catch (e) {
      extrasError = e.message || "Restart proxy gagal.";
    } finally {
      restartingProxy = false;
    }
  }

  async function copyPip() {
    try {
      await navigator.clipboard.writeText('pip install "headroom-ai[proxy]"');
      copied = true;
      setTimeout(() => (copied = false), 2000);
    } catch {
      headroomError = "Tidak bisa menyalin otomatis — salin perintahnya manual.";
    }
  }

  async function load() {
    loading = true;
    error = "";
    try {
      const data = await req("/api/settings");
      rtkEnabled = data.rtkEnabled !== false;
      headroomEnabled = !!data.headroomEnabled;
      headroomCompressUserMessages = !!data.headroomCompressUserMessages;
      headroomUrl = data.headroomUrl || "http://localhost:8787";
      if (typeof data.headroomTimeoutMs === "number") headroomTimeoutMs = data.headroomTimeoutMs;
      codeAware = data.headroomCodeAware === true;
      kompress = data.headroomKompress !== false;
      cavemanEnabled = !!data.cavemanEnabled;
      cavemanLevel = data.cavemanLevel || "full";
      ponytailEnabled = !!data.ponytailEnabled;
      ponytailLevel = data.ponytailLevel || "full";
      customPromptEnabled = !!data.customPromptEnabled;
      customPrompt = data.customPrompt || "";
      savedCustomPrompt = customPrompt;
      reaAllowEnabled = !!data.reaAllowEnabled;
      refreshHeadroomStatus();
    } catch (e) {
      error = e.message || "Gagal memuat Token Saver.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    load();
    return stopLogPolling;
  });
</script>

<svelte:head><title>Token Saver — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Token Saver</h1>
    <p class="yr-lede">
      Kompresi output tool, konteks, dan jawaban model supaya token yang terpakai lebih sedikit.
      Perubahan langsung tersimpan.
    </p>
  </div>
  <div class="yr-head-actions">
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
  </div>
</header>

{#if loading}
  <Skeleton label="Memuat Token Saver" />
{:else if errorStatus === 401}
  <div class="yr-empty">
    <p class="yr-empty-title">{error}</p>
    <a class="yr-btn primary yr-transition" href="/login">Masuk lagi</a>
  </div>
{:else}
  {#if error}
    <div class="yr-notice error" role="alert">
      <Icon name="warning" size={16} />
      <p>{error}</p>
    </div>
  {/if}
  {#if notice}
    <div class="yr-notice ok" role="status">
      <Icon name="check_circle" size={16} />
      <p>{notice}</p>
    </div>
  {/if}

  <section class="yr-panel" aria-label="Token Saver">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-tokensaver-soft);color:var(--yr-menu-tokensaver)">
        <Icon name="savings" size={16} />
      </span>
      <h2>Penghemat token</h2>
    </div>

    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">
          Kompresi output tool
          <a class="ext" href="https://github.com/rtk-ai/rtk" target="_blank" rel="noreferrer">(RTK)</a>
        </div>
        <div class="yr-toggle-desc">
          git/grep/ls/tree/logs → token input 60–90% lebih sedikit. Ini saklar RTK global
          (semua request); RTK per combo — gaya jawaban + batas baris hasil tool untuk combo
          tertentu — diatur di
          <a class="ext" href="/dashboard/routing">Routing &gt; Pipeline per combo</a>
          (dashboard lama), bukan saklar kedua untuk hal yang sama.
        </div>
      </div>
      <button type="button" class="yr-switch" role="switch" aria-checked={rtkEnabled} aria-label="Kompresi output tool (RTK)" onclick={toggleRtk}></button>
    </div>

    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">
          Kompresi konteks
          <a class="ext" href="https://github.com/chopratejas/headroom" target="_blank" rel="noreferrer">(Headroom)</a>
          <span class="yr-tag {headroomRunning ? 'ok' : 'warn'}">{headroomStatusLabel}</span>
          <button type="button" class="link-btn" onclick={() => (showHeadroomManage = !showHeadroomManage)}>
            {headroomRunning ? "Kelola" : "Siapkan"}
          </button>
        </div>
        <div class="yr-toggle-desc">
          Kompresi prompt lewat /v1/compress sebelum di-routing ke model.
          Menyalakan saklar memulai proxy lokal; mematikan menghentikannya.
          {#if headroomCircuitBreaker?.state === "OPEN"}
            Circuit breaker Headroom terbuka sesudah {headroomCircuitBreaker.failureCount} kegagalan
            beruntun — kompresi dilewati sementara{headroomCircuitBreaker.retryAfterMs
              ? `, coba lagi dalam ${Math.ceil(headroomCircuitBreaker.retryAfterMs / 1000)} detik`
              : ""}.
          {/if}
        </div>
      </div>
      <button type="button" class="yr-switch" role="switch" aria-checked={headroomEnabled} aria-label="Kompresi konteks (Headroom)" disabled={headroomBusy} onclick={toggleHeadroom}></button>
    </div>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Kompres juga pesan user</div>
        <div class="yr-toggle-desc">Headroom ikut mengompres pesan user, bukan hanya konteks/tool.</div>
      </div>
      <button type="button" class="yr-switch" role="switch" aria-checked={headroomCompressUserMessages} aria-label="Kompres juga pesan user" onclick={toggleCompressUser}></button>
    </div>

    {#if showHeadroomManage}
      <div class="subpanel">
        <dl class="yr-rows" style="margin-top:0">
          <div class="yr-row">
            <dt>Status</dt>
            <dd>{headroomStatusLabel}</dd>
          </div>
        </dl>
        {#if headroomRunning}
          <a class="yr-btn ghost yr-transition manage-link" href="/api/headroom/proxy/dashboard" target="_blank" rel="noreferrer">
            Buka dashboard Headroom <Icon name="open_in_new" size={14} />
          </a>
        {/if}
        <div class="yr-form-grid">
          <div class="yr-field">
            <label for="headroom-url">URL proxy</label>
            <input id="headroom-url" class="yr-input mono" bind:value={headroomUrl} onblur={saveHeadroomUrl} placeholder="http://localhost:8787" />
            <span class="yr-hint">Proxy lokal untuk Start/Stop, atau sidecar Docker eksternal seperti http://headroom:8787.</span>
          </div>
          <div class="yr-field">
            <label for="headroom-timeout">Timeout (ms)</label>
            <input id="headroom-timeout" class="yr-input mono" type="number" min="1" inputmode="numeric" bind:value={headroomTimeoutMs} onblur={saveHeadroomTimeout} placeholder="3000" />
            <span class="yr-hint">Timeout request dalam milidetik. Bawaan 3000 ms.</span>
          </div>
        </div>

        {#if headroomManaged}
          <div class="yr-form-actions">
            <button type="button" class="yr-btn ghost yr-transition" disabled={headroomBusy} onclick={headroomStop}>
              {headroomBusy ? "Menghentikan…" : "Stop Headroom"}
            </button>
          </div>
        {:else if headroomRunning}
          <p class="yr-panel-desc">Proxy Headroom terjangkau. Token saver bisa diaktifkan.</p>
        {:else if headroomStatus.canStart}
          <div class="yr-form-actions">
            <button type="button" class="yr-btn primary yr-transition" disabled={headroomBusy} onclick={headroomStart}>
              {headroomBusy ? "Memulai…" : "Start Headroom"}
            </button>
          </div>
        {:else if !headroomLocalUrl}
          <p class="yr-panel-desc">Jalankan Headroom terpisah di URL yang dikonfigurasi, lalu periksa lagi.</p>
        {:else if !headroomStatus.python}
          <p class="yr-panel-desc">
            Mode lokal terkelola butuh Python ≥ 3.10. Pasang Python dulu, atau pakai URL proxy eksternal.
          </p>
        {:else}
          <div class="yr-field" style="margin-top:14px">
            <span class="yr-label">Belum terpasang:</span>
            <div class="yr-form-actions"><button type="button" class="yr-btn primary yr-transition" disabled={extrasBusy} onclick={installHeadroom}>{extrasBusy ? "Memasang…" : "Install Headroom"}</button></div>
            <span class="yr-hint">Atau manual:</span>
            <div class="copy-row">
              <pre class="cmd">pip install "headroom-ai[proxy]"</pre>
              <button type="button" class="yr-btn ghost small yr-transition" onclick={copyPip}>
                <Icon name="content_copy" size={14} /> {copied ? "Tersalin" : "Salin"}
              </button>
            </div>
          </div>
        {/if}
        {#if headroomError}
          <p class="inline-error" role="alert">{headroomError}</p>
        {/if}
        {#if extrasError && !headroomStatus.installed}
          <p class="inline-error" role="alert">{extrasError}</p>
        {/if}
        {#if (extrasBusy || extrasError) && installLog && !headroomStatus.installed}
          <pre class="log">{installLog}</pre>
        {/if}
        <div class="yr-form-actions">
          <button type="button" class="yr-btn ghost yr-transition" onclick={refreshHeadroomStatus}>
            <Icon name="refresh" size={15} /> Periksa lagi
          </button>
          <button type="button" class="yr-btn ghost yr-transition" onclick={() => (showHeadroomManage = false)}>
            Tutup
          </button>
        </div>
      </div>
    {/if}

    {#if headroomStatus.installed}
      <div class="subpanel">
        <p class="yr-small" style="margin:0">
          Extra kompresi{headroomExtras.version ? ` · v${headroomExtras.version}` : ""}:
        </p>
        <ul class="yr-list">
          {#each headroomExtras.available as extra (extra)}
            {@const installed = !!headroomExtras.extras[extra]}
            {@const active = extra === "code" ? codeAware : kompress}
            <li class="yr-list-row">
              <span class="yr-list-main">
                <strong>[{extra}]</strong>
                <span class="yr-small extra-desc">
                  {extra === "code"
                    ? "Kompresi AST tree-sitter untuk respons kode"
                    : "Model Kompress-v2 HF untuk prosa/trace agentic (~+1 GB)"}
                </span>
              </span>
              {#if installed}
                <button
                  type="button"
                  class="yr-switch"
                  role="switch"
                  aria-checked={active}
                  aria-label="Aktifkan extra {extra}"
                  disabled={restartingProxy}
                  onclick={() => toggleExtraActive(extra)}
                ></button>
                <button
                  type="button"
                  class="yr-btn danger-ghost small yr-transition"
                  disabled={removingExtra === extra}
                  onclick={() => askRemoveExtra(extra)}
                >
                  {removingExtra === extra ? "Menghapus…" : "Hapus"}
                </button>
              {:else}
                <label class="pending">
                  <input
                    type="checkbox"
                    checked={pendingExtras.includes(extra)}
                    onchange={() => togglePendingExtra(extra)}
                  />
                  belum terpasang
                </label>
              {/if}
            </li>
          {/each}
        </ul>
        {#if pendingExtras.length > 0}
          <div class="yr-form-actions">
            <button type="button" class="yr-btn primary yr-transition" disabled={extrasBusy} onclick={askInstallExtras}>
              {extrasBusy ? "Memasang…" : `Pasang [proxy,${pendingExtras.join(",")}]`}
            </button>
          </div>
        {/if}
        {#if extrasError}
          <p class="inline-error" role="alert">{extrasError}</p>
        {/if}
        {#if restartingProxy}
          <p class="yr-panel-desc">Merestart proxy…</p>
        {/if}
        {#if (extrasBusy || removingExtra) && installLog}
          <pre class="log">{installLog}</pre>
        {/if}
        <p class="yr-panel-desc">
          Memasang menambah paketnya; pakai switch untuk mengaktifkan (proxy direstart). Instalasi
          bawaan hanya <code>[proxy]</code> (SmartCrusher untuk JSON). <code>[code]</code>
          mengaktifkan kompresi AST (Python/JS/TS/Go/Rust/Java/C/C++/Perl). <code>[ml]</code>
          mengaktifkan model Kompress-v2 HF untuk prosa/trace agentic tapi menambah ~1 GB
          (torch + huggingface-hub).
        </p>
      </div>
    {/if}

    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">
          Kompresi output LLM
          <a class="ext" href="https://github.com/JuliusBrussee/caveman" target="_blank" rel="noreferrer">(Caveman)</a>
        </div>
        <div class="yr-toggle-desc">System prompt gaya ringkas → token output ~65% lebih sedikit (sampai 87%).</div>
        {#if cavemanEnabled}
          <div class="yr-modes levels" role="group" aria-label="Level Caveman">
            {#each cavemanLevels as lvl (lvl.id)}
              <button
                type="button"
                class="yr-mode-btn yr-transition"
                class:active={cavemanLevel === lvl.id}
                title={lvl.desc}
                onclick={() => setCavemanLevel(lvl.id)}
              >
                {lvl.label}
              </button>
            {/each}
          </div>
          <p class="level-desc">{CAVEMAN_LEVELS.find((lvl) => lvl.id === cavemanLevel)?.desc || ""}</p>
        {/if}
      </div>
      <button type="button" class="yr-switch" role="switch" aria-checked={cavemanEnabled} aria-label="Kompresi output LLM (Caveman)" onclick={toggleCaveman}></button>
    </div>

    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">
          Lazy senior dev
          <a class="ext" href="https://github.com/DietrichGebert/ponytail" target="_blank" rel="noreferrer">(Ponytail)</a>
        </div>
        <div class="yr-toggle-desc">
          Arahkan model ke kode seminimal mungkin: YAGNI, pakai ulang stdlib, hapus daripada menambah.
        </div>
        {#if ponytailEnabled}
          <div class="yr-modes levels" role="group" aria-label="Level Ponytail">
            {#each PONYTAIL_LEVELS as lvl (lvl.id)}
              <button
                type="button"
                class="yr-mode-btn yr-transition"
                class:active={ponytailLevel === lvl.id}
                title={lvl.desc}
                onclick={() => setPonytailLevel(lvl.id)}
              >
                {lvl.label}
              </button>
            {/each}
          </div>
          <p class="level-desc">{PONYTAIL_LEVELS.find((lvl) => lvl.id === ponytailLevel)?.desc || ""}</p>
        {/if}
      </div>
      <button type="button" class="yr-switch" role="switch" aria-checked={ponytailEnabled} aria-label="Lazy senior dev (Ponytail)" onclick={togglePonytail}></button>
    </div>

    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">System prompt kustom</div>
        <div class="yr-toggle-desc">
          Menambahkan instruksi sendiri ke setiap request, terpisah dari penghemat di atas.
        </div>
      </div>
      <button type="button" class="yr-switch" role="switch" aria-checked={customPromptEnabled} aria-label="System prompt kustom" onclick={toggleCustomPrompt}></button>
    </div>
    {#if customPromptEnabled}
      <div class="yr-field" style="margin-top:12px">
        <label for="custom-prompt">Prompt kustom</label>
        <textarea
          id="custom-prompt"
          class="yr-textarea"
          rows="4"
          placeholder="Mis. Utamakan mengedit file yang ada daripada membuat file baru."
          bind:value={customPrompt}
          onblur={saveCustomPrompt}
        ></textarea>
        <span class="yr-hint">
          Berlaku untuk semua provider dan model, dikirim apa adanya ke upstream; prompt kosong
          tidak menyuntikkan apa pun.
        </span>
      </div>
      <div class="yr-form-actions">
        <button
          type="button"
          class="yr-btn primary yr-transition"
          disabled={customPrompt === savedCustomPrompt}
          onclick={saveCustomPrompt}
        >
          Simpan prompt
        </button>
      </div>
    {/if}

    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">
          REA allow
          <a class="ext" href="https://github.com/morluto/rea" target="_blank" rel="noreferrer">morluto/rea</a>
        </div>
        <div class="yr-toggle-desc">
          Mengganti paragraf kebijakan keamanan bawaan dengan panduan reverse-engineering REA dan
          menyuntikkannya ke request yang tidak membawanya.
        </div>
      </div>
      <button type="button" class="yr-switch" role="switch" aria-checked={reaAllowEnabled} aria-label="REA allow" onclick={toggleRea}></button>
    </div>
  </section>

  <section class="yr-panel" aria-label="PXPIPE">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-utilitas-soft);color:var(--yr-menu-utilitas)">
        <Icon name="bolt" size={16} />
      </span>
      <h2>Kompresi prompt sebagai gambar (PXPIPE)</h2>
      <span class="yr-tag warn">eksperimental</span>
      <span class="yr-spacer"></span>
      <a class="yr-btn ghost small yr-transition" href="/v2/pxpipe/">Buka dashboard PXPIPE</a>
    </div>
    <p class="yr-panel-desc">
      Mengubah konteks teks besar menjadi gambar teroptimasi sebelum dikirim ke LLM. Aktif secara
      default dan terpasang otomatis saat boot; status, penghematan, dan pengelolaannya ada di
      halaman PXPIPE.
    </p>
  </section>
{/if}

<ConfirmDialog
  open={!!extrasConfirm}
  title={extrasConfirm?.title || ""}
  message={extrasConfirm?.message || ""}
  confirmLabel={extrasConfirm?.confirmLabel || "Ya, lanjutkan"}
  danger={!!extrasConfirm?.danger}
  onConfirm={() => {
    const run = extrasConfirm?.run;
    extrasConfirm = null;
    run?.();
  }}
  onCancel={() => (extrasConfirm = null)}
/>

<style>
  .ext {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--color-brand-600);
    text-decoration: underline;
  }
  :global(.dark) .ext {
    color: #93b4fd;
  }
  .link-btn {
    font-size: 12.5px;
    font-weight: 550;
    color: var(--color-brand-600);
    text-decoration: underline;
    padding: 2px 4px;
  }
  :global(.dark) .link-btn {
    color: #93b4fd;
  }
  .subpanel {
    margin: 4px 0 8px;
    padding: 14px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    min-width: 0;
  }
  .manage-link {
    margin-top: 12px;
  }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 13px;
  }
  .copy-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .cmd {
    flex: 1;
    min-width: min(220px, 100%);
    margin: 0;
    padding: 9px 12px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
    font-size: 12.5px;
    overflow-x: auto;
    white-space: nowrap;
  }
  .inline-error {
    margin: 10px 0 0;
    font-size: 13px;
    color: var(--color-danger);
    overflow-wrap: anywhere;
  }
  .extra-desc {
    display: block;
  }
  .pending {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    color: var(--color-text-muted);
    cursor: pointer;
    min-height: 34px;
  }
  .pending input {
    width: 16px;
    height: 16px;
  }
  .log {
    margin: 12px 0 0;
    padding: 10px 12px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
    font-size: 11px;
    line-height: 1.45;
    overflow: auto;
    max-height: 160px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .levels {
    margin-top: 10px;
  }
  .level-desc {
    margin: 6px 0 0;
    font-size: 12.5px;
    color: var(--color-brand-600);
  }
  :global(.dark) .level-desc {
    color: #93b4fd;
  }
</style>
