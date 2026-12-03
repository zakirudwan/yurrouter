<script>
  // Endpoint v2: alamat API lokal, Cloudflare Tunnel, dan Tailscale —
  // API yang sama dengan EndpointPageClient legacy
  // (GET /api/tunnel/status, POST /api/tunnel/enable|disable,
  // /tailscale-check|enable|disable, PATCH /api/settings).
  // Instalasi Tailscale, polling reachable, dan ringkasan ubin legacy
  // tetap di dashboard lama. API key dikelola di /v2/api-keys/.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import { toast } from "../../lib/toast.js";
  import PageHeader from "../../lib/components/PageHeader.svelte";
  import Skeleton from "../../lib/components/Skeleton.svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import EmptyState from "../../lib/components/EmptyState.svelte";
  import ConfirmDialog from "../../lib/components/ConfirmDialog.svelte";
  import {
    checkTailscale,
    disableTailscale,
    disableTunnel,
    enableTailscale,
    enableTunnel,
    fetchSettings,
    fetchTunnelStatus,
    patchSettings,
  } from "../../lib/api.js";

  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let notice = $state("");
  let localUrl = $state("/v1");
  let copied = $state("");
  let settings = $state(null);
  let tunnel = $state(null);
  let tailscale = $state(null);
  let tsInstalled = $state(null);
  let busy = $state("");
  let confirmAction = $state(null); // { kind, title, message, label }

  const requireApiKey = $derived(settings?.requireApiKey === true);
  const requireLogin = $derived(settings?.requireLogin !== false);
  const hasPassword = $derived(settings?.hasPassword === true);
  const tunnelEnabled = $derived(tunnel?.settingsEnabled ?? tunnel?.enabled ?? false);
  const tunnelUrl = $derived(tunnel?.publicUrl || tunnel?.tunnelUrl || "");
  const tsEnabled = $derived(tailscale?.settingsEnabled ?? tailscale?.enabled ?? false);
  const tsUrl = $derived(tailscale?.tunnelUrl || "");
  const exposed = $derived(tunnelEnabled || tsEnabled);
  const loginUnsafe = $derived(!requireLogin || !hasPassword);

  async function load() {
    loading = true;
    error = "";
    try {
      localUrl = `${location.origin}/v1`;
      const [settingsData, status] = await Promise.all([fetchSettings(), fetchTunnelStatus()]);
      settings = settingsData;
      tunnel = status?.tunnel || null;
      tailscale = status?.tailscale || null;
      checkTailscale()
        .then((data) => (tsInstalled = data?.installed ?? null))
        .catch(() => (tsInstalled = null));
    } catch (e) {
      error = e.message || "Gagal memuat endpoint.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  async function copyUrl(id, value) {
    try {
      await navigator.clipboard.writeText(value);
      copied = id;
      toast("Alamat endpoint tersalin.");
      setTimeout(() => {
        if (copied === id) copied = "";
      }, 1800);
    } catch {
      notice = "Tidak bisa menyalin otomatis — salin manual dari kolom alamat.";
    }
  }

  async function setRequireApiKey(value) {
    busy = "requireApiKey";
    error = "";
    try {
      const data = await patchSettings({ requireApiKey: value });
      settings = { ...settings, ...data, requireApiKey: value };
      notice = value
        ? "API key sekarang wajib untuk memakai endpoint."
        : "Kewajiban API key dimatikan.";
    } catch (e) {
      error = e.message || "Gagal mengubah pengaturan.";
    } finally {
      busy = "";
    }
  }

  async function runAction(kind) {
    busy = kind;
    error = "";
    notice = "";
    try {
      if (kind === "tunnel-enable") {
        if (loginUnsafe) throw new Error("Amankan login dulu: wajib login harus menyala dan kata sandi bawaan harus diganti.");
        if (!requireApiKey) throw new Error("Nyalakan “Wajib API key” dulu sebelum mengaktifkan tunnel.");
        const data = await enableTunnel();
        if (!data?.tunnelUrl && !data?.publicUrl) throw new Error("Tunnel dibuat tapi alamatnya tidak dikembalikan server.");
        notice = "Tunnel aktif. Alamat publiknya tampil di bawah.";
      } else if (kind === "tunnel-disable") {
        await disableTunnel();
        notice = "Tunnel dimatikan.";
      } else if (kind === "ts-enable") {
        if (loginUnsafe) throw new Error("Amankan login dulu: wajib login harus menyala dan kata sandi bawaan harus diganti.");
        const data = await enableTailscale();
        if (data?.authUrl) {
          notice = "Tailscale menunggu otorisasi — selesaikan dari dashboard lama.";
        } else {
          notice = "Tailscale aktif.";
        }
      } else if (kind === "ts-disable") {
        await disableTailscale();
        notice = "Tailscale dimatikan.";
      } else if (kind === "require-apikey-off") {
        // Konfirmasi matikan kewajiban API key (dulu di halaman API
        // Keys) ikut pindah ke sini — saklarnya satu rumah di Endpoint.
        await setRequireApiKey(false);
        return;
      }
      const status = await fetchTunnelStatus();
      tunnel = status?.tunnel || null;
      tailscale = status?.tailscale || null;
    } catch (e) {
      error = e.message || "Aksi gagal.";
    } finally {
      busy = "";
      confirmAction = null;
    }
  }

  onMount(load);
</script>

<svelte:head><title>Endpoint &amp; Key — YurRouter</title></svelte:head>

<PageHeader
  title="Endpoint & Key"
  lede="Alamat API YurRouter untuk aplikasi lain — lokal, lewat tunnel, atau Tailscale. Kunci aksesnya dikelola terpisah."
  accent="endpoint"
  icon="api"
  eyebrow="Inti"
>
  {#snippet actions()}
    <a class="yr-btn primary yr-transition" href="/v2/api-keys/">
      <Icon name="vpn_key" size={15} /> Kelola API key
    </a>
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
  {/snippet}
</PageHeader>

{#if loading && !settings}
  <Skeleton label="Memuat endpoint" />
{:else if error && !settings}
  <EmptyState title={error}>
    {#if errorStatus === 401}
      <a class="yr-btn primary yr-transition" href="/login">Masuk lagi</a>
    {:else}
      <button type="button" class="yr-btn primary yr-transition" onclick={load}>Coba lagi</button>
    {/if}
  </EmptyState>
{:else}
  {#if error}
    <div class="yr-notice error" role="alert">
      <Icon name="warning" size={16} />
      <p>{error}</p>
    </div>
  {/if}
  {#if notice}
    <div class="yr-notice ok" role="status">
      <Icon name="check" size={16} />
      <p>{notice}</p>
    </div>
  {/if}
  {#if exposed && !requireApiKey}
    <div class="yr-notice warn" role="alert">
      <Icon name="warning" size={16} />
      <p>Endpoint terbuka ke publik tanpa API key — siapa pun yang tahu alamatnya bisa memakainya.</p>
    </div>
  {/if}
  {#if exposed && loginUnsafe}
    <div class="yr-notice warn" role="alert">
      <Icon name="warning" size={16} />
      <p>
        {!requireLogin
          ? "Wajib login mati — siapa pun bisa membuka dashboard lewat tunnel."
          : "Dashboard masih memakai kata sandi bawaan — ganti di Profil."}
      </p>
    </div>
  {/if}

  <section class="yr-panel" aria-label="Alamat API">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-endpoint-soft);color:var(--yr-menu-endpoint)">
        <Icon name="api" size={16} />
      </span>
      <h2>Alamat API</h2>
    </div>

    <div class="endpoint-rows">
      <div class="endpoint-row">
        <span class="endpoint-label">Lokal</span>
        <input class="yr-input mono" readonly value={localUrl} aria-label="Alamat API lokal" />
        <button type="button" class="yr-btn ghost small yr-transition" onclick={() => copyUrl("local", localUrl)}>
          <Icon name={copied === "local" ? "check" : "content_copy"} size={14} />
          {copied === "local" ? "Tersalin" : "Salin"}
        </button>
      </div>

      <div class="endpoint-row">
        <span class="endpoint-label">Tunnel</span>
        {#if tunnelEnabled && tunnelUrl}
          <input class="yr-input mono" readonly value={`${tunnelUrl}/v1`} aria-label="Alamat API tunnel" />
          <button type="button" class="yr-btn ghost small yr-transition" onclick={() => copyUrl("tunnel", `${tunnelUrl}/v1`)}>
            <Icon name={copied === "tunnel" ? "check" : "content_copy"} size={14} />
            {copied === "tunnel" ? "Tersalin" : "Salin"}
          </button>
          <button
            type="button"
            class="yr-btn danger-ghost small yr-transition"
            disabled={busy !== ""}
            onclick={() =>
              (confirmAction = {
                kind: "tunnel-disable",
                title: "Matikan tunnel?",
                message: "Alamat publik tunnel berhenti bekerja. Aplikasi yang memakainya harus pindah ke alamat lokal atau Tailscale.",
                label: "Matikan tunnel",
              })}
          >
            Matikan
          </button>
        {:else if tunnelEnabled}
          <p class="yr-muted endpoint-note">Tunnel menyala, alamatnya belum tersedia — muat ulang sebentar lagi.</p>
          <button
            type="button"
            class="yr-btn danger-ghost small yr-transition"
            disabled={busy !== ""}
            onclick={() =>
              (confirmAction = {
                kind: "tunnel-disable",
                title: "Matikan tunnel?",
                message: "Tunnel publik dimatikan.",
                label: "Matikan tunnel",
              })}
          >
            Matikan
          </button>
        {:else}
          <p class="yr-muted endpoint-note">Akses API dari jaringan mana pun lewat Cloudflare Tunnel.</p>
          <button
            type="button"
            class="yr-btn ghost small yr-transition"
            disabled={busy !== ""}
            onclick={() => runAction("tunnel-enable")}
          >
            {busy === "tunnel-enable" ? "Membuat tunnel…" : "Aktifkan"}
          </button>
        {/if}
      </div>

      <div class="endpoint-row">
        <span class="endpoint-label">Tailscale</span>
        {#if tsEnabled && tsUrl}
          <input class="yr-input mono" readonly value={`${tsUrl}/v1`} aria-label="Alamat API Tailscale" />
          <button type="button" class="yr-btn ghost small yr-transition" onclick={() => copyUrl("ts", `${tsUrl}/v1`)}>
            <Icon name={copied === "ts" ? "check" : "content_copy"} size={14} />
            {copied === "ts" ? "Tersalin" : "Salin"}
          </button>
          <button
            type="button"
            class="yr-btn danger-ghost small yr-transition"
            disabled={busy !== ""}
            onclick={() =>
              (confirmAction = {
                kind: "ts-disable",
                title: "Matikan Tailscale?",
                message: "Alamat Tailscale berhenti bekerja untuk perangkat di tailnet kamu.",
                label: "Matikan Tailscale",
              })}
          >
            Matikan
          </button>
        {:else if tsEnabled}
          <p class="yr-muted endpoint-note">Tailscale menyala, alamatnya belum tersedia.</p>
          <button
            type="button"
            class="yr-btn danger-ghost small yr-transition"
            disabled={busy !== ""}
            onclick={() =>
              (confirmAction = {
                kind: "ts-disable",
                title: "Matikan Tailscale?",
                message: "Tailscale dimatikan.",
                label: "Matikan Tailscale",
              })}
          >
            Matikan
          </button>
        {:else if tsInstalled === false}
          <p class="yr-muted endpoint-note">
            Tailscale belum terpasang di server ini — pemasangannya masih di dashboard lama.
          </p>
          <a class="yr-btn ghost small yr-transition" href="/dashboard/endpoint">Pasang dari dashboard lama</a>
        {:else}
          <p class="yr-muted endpoint-note">Akses API dari perangkat di tailnet kamu saja.</p>
          <button
            type="button"
            class="yr-btn ghost small yr-transition"
            disabled={busy !== ""}
            onclick={() => runAction("ts-enable")}
          >
            {busy === "ts-enable" ? "Menghubungkan…" : "Aktifkan"}
          </button>
        {/if}
      </div>
    </div>
  </section>

  <section class="yr-panel" aria-label="Keamanan endpoint">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-endpoint-soft);color:var(--yr-menu-endpoint)">
        <Icon name="lock" size={16} />
      </span>
      <h2>Keamanan endpoint</h2>
    </div>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Wajib API key</div>
        <div class="yr-toggle-desc">
          Request ke /v1 harus membawa API key YurRouter. Wajib menyala sebelum tunnel diaktifkan.
        </div>
      </div>
      <button
        type="button"
        class="yr-switch"
        role="switch"
        aria-checked={requireApiKey}
        aria-label="Wajib API key"
        disabled={busy !== ""}
        onclick={() =>
          requireApiKey
            ? (confirmAction = {
                kind: "require-apikey-off",
                title: "Matikan kewajiban API key",
                message:
                  "Permintaan tanpa API key akan diterima. Siapa pun yang bisa menjangkau alamat ini dapat memakai endpoint-nya.",
                label: "Matikan",
              })
            : setRequireApiKey(true)}
      ></button>
    </div>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Login dashboard</div>
        <div class="yr-toggle-desc">
          {requireLogin ? "Wajib login menyala." : "Wajib login mati."}
          {hasPassword ? " Kata sandi sudah diganti dari bawaan." : " Masih kata sandi bawaan."}
          Ubah di Profil (Settings).
        </div>
      </div>
      <a class="yr-btn ghost small yr-transition" href="/v2/profile/#keamanan-akun">Buka Profil</a>
    </div>
  </section>
{/if}

<ConfirmDialog
  open={!!confirmAction}
  title={confirmAction?.title || ""}
  message={confirmAction?.message || ""}
  confirmLabel={confirmAction?.label || "Ya, lanjutkan"}
  danger
  busy={busy !== ""}
  onConfirm={() => confirmAction && runAction(confirmAction.kind)}
  onCancel={() => (confirmAction = null)}
/>

<style>
  .endpoint-rows {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-top: 14px;
  }
  .endpoint-row {
    display: flex;
    align-items: center;
    gap: 9px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .endpoint-label {
    font-size: 12px;
    font-weight: 650;
    min-width: 76px;
    text-align: center;
    padding: 5px 8px;
    border-radius: 7px;
    background: var(--color-surface-2);
    color: var(--color-text-muted);
    flex-shrink: 0;
  }
  .endpoint-row .yr-input {
    flex: 1;
    min-width: min(220px, 100%);
    font-size: 13px;
  }
  .endpoint-note {
    flex: 1;
    min-width: min(220px, 100%);
    margin: 0;
  }
</style>
