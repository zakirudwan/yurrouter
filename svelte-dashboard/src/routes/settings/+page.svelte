<script>
  // Settings v2 (dasar): wajib login, wajib API key, strategi fallback
  // + combo, ganti kata sandi, proxy keluar, dan keluar — PATCH
  // /api/settings yang sama dengan profile/page.js legacy.
  // SSO/OIDC/SAML, TOTP, masking PII, webhook, backup, database, dan
  // matikan server tetap di dashboard lama (tautan di bawah).
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import ConfirmDialog from "../../lib/components/ConfirmDialog.svelte";
  import { fetchSettings, logout, patchSettings, testOutboundProxy } from "../../lib/api.js";

  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let notice = $state("");
  let settings = $state(null);
  let busy = $state("");

  let passwords = $state({ current: "", next: "", confirm: "" });
  let passError = $state("");
  let passNotice = $state("");

  let proxyForm = $state({ outboundProxyUrl: "", outboundNoProxy: "" });
  let proxyStatus = $state(null); // { ok, message }

  let confirmLogout = $state(false);

  async function load() {
    loading = true;
    error = "";
    try {
      settings = await fetchSettings();
      proxyForm = {
        outboundProxyUrl: settings?.outboundProxyUrl || "",
        outboundNoProxy: settings?.outboundNoProxy || "",
      };
    } catch (e) {
      error = e.message || "Gagal memuat pengaturan.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  async function patch(patchBody, label, successMessage) {
    busy = label;
    error = "";
    notice = "";
    try {
      const data = await patchSettings(patchBody);
      settings = { ...settings, ...data, ...patchBody };
      if (successMessage) notice = successMessage;
      return true;
    } catch (e) {
      error = e.message || "Gagal menyimpan pengaturan.";
      return false;
    } finally {
      busy = "";
    }
  }

  async function changePassword(event) {
    event.preventDefault();
    passError = "";
    passNotice = "";
    if (passwords.next !== passwords.confirm) {
      passError = "Kata sandi baru dan konfirmasinya tidak sama.";
      return;
    }
    busy = "password";
    try {
      await patchSettings({ currentPassword: passwords.current, newPassword: passwords.next });
      passwords = { current: "", next: "", confirm: "" };
      passNotice = "Kata sandi diperbarui.";
      settings = { ...settings, hasPassword: true };
    } catch (e) {
      passError = e.message || "Gagal mengganti kata sandi.";
    } finally {
      busy = "";
    }
  }

  async function saveProxy(event) {
    event.preventDefault();
    proxyStatus = null;
    const ok = await patch(
      { outboundProxyUrl: proxyForm.outboundProxyUrl, outboundNoProxy: proxyForm.outboundNoProxy },
      "proxy"
    );
    proxyStatus = ok
      ? { ok: true, message: "Proxy keluar diterapkan." }
      : { ok: false, message: error || "Gagal menyimpan proxy." };
    if (ok) error = "";
  }

  async function testProxy() {
    const proxyUrl = proxyForm.outboundProxyUrl.trim();
    if (!proxyUrl) {
      proxyStatus = { ok: false, message: "Isi alamat proxy dulu untuk mengujinya." };
      return;
    }
    busy = "proxy-test";
    proxyStatus = null;
    try {
      const data = await testOutboundProxy(proxyUrl);
      proxyStatus = data?.ok
        ? { ok: true, message: `Proxy OK (HTTP ${data.status}) dalam ${data.elapsedMs} ms.` }
        : { ok: false, message: data?.error || "Uji proxy gagal." };
    } catch (e) {
      proxyStatus = { ok: false, message: e.message || "Uji proxy gagal." };
    } finally {
      busy = "";
    }
  }

  async function doLogout() {
    busy = "logout";
    try {
      await logout();
      location.replace("/login");
    } catch (e) {
      error = e.message || "Gagal keluar.";
      busy = "";
      confirmLogout = false;
    }
  }

  onMount(load);
</script>

<svelte:head><title>Settings — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Settings</h1>
    <p class="yr-lede">Pengaturan dasar YurRouter. Yang lanjutan masih di dashboard lama.</p>
  </div>
  <div class="yr-head-actions">
    <a class="yr-btn ghost yr-transition" href="/dashboard/profile">Pengaturan lanjutan di dashboard lama</a>
  </div>
</header>

{#if loading && !settings}
  <div class="yr-skeleton" aria-label="Memuat pengaturan">
    <div class="yr-skeleton-line wide"></div>
    <div class="yr-skeleton-line"></div>
    <div class="yr-skeleton-line narrow"></div>
  </div>
{:else if error && !settings}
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
  {#if notice}
    <div class="yr-notice ok" role="status">
      <Icon name="check" size={16} />
      <p>{notice}</p>
    </div>
  {/if}

  <section class="yr-panel" aria-label="Keamanan">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="lock" size={16} />
      </span>
      <h2>Keamanan</h2>
    </div>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Wajib login</div>
        <div class="yr-toggle-desc">
          Dashboard hanya bisa dibuka setelah masuk. Matikan hanya bila server ini tidak
          terjangkau jaringan lain.
        </div>
      </div>
      <button
        type="button"
        class="yr-switch"
        role="switch"
        aria-checked={settings.requireLogin !== false}
        aria-label="Wajib login"
        disabled={busy !== ""}
        onclick={() => patch({ requireLogin: settings.requireLogin === false }, "requireLogin")}
      ></button>
    </div>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Wajib API key</div>
        <div class="yr-toggle-desc">Request ke /v1 harus membawa API key YurRouter.</div>
      </div>
      <button
        type="button"
        class="yr-switch"
        role="switch"
        aria-checked={settings.requireApiKey === true}
        aria-label="Wajib API key"
        disabled={busy !== ""}
        onclick={() => patch({ requireApiKey: settings.requireApiKey !== true }, "requireApiKey")}
      ></button>
    </div>
    {#if settings.hasPassword !== true}
      <p class="yr-panel-desc">
        Dashboard masih memakai kata sandi bawaan. Ganti di bawah sebelum membuka tunnel.
      </p>
    {/if}
    <form onsubmit={changePassword}>
      <div class="yr-form-grid">
        <div class="yr-field">
          <label for="pass-current">Kata sandi sekarang</label>
          <input id="pass-current" class="yr-input" type="password" autocomplete="current-password" bind:value={passwords.current} />
        </div>
        <div class="yr-field">
          <label for="pass-next">Kata sandi baru</label>
          <input id="pass-next" class="yr-input" type="password" autocomplete="new-password" bind:value={passwords.next} />
        </div>
        <div class="yr-field">
          <label for="pass-confirm">Ulangi kata sandi baru</label>
          <input id="pass-confirm" class="yr-input" type="password" autocomplete="new-password" bind:value={passwords.confirm} />
        </div>
      </div>
      {#if passError}<p class="form-note bad" role="alert">{passError}</p>{/if}
      {#if passNotice}<p class="form-note" role="status">{passNotice}</p>{/if}
      <div class="yr-form-actions">
        <button
          type="submit"
          class="yr-btn primary yr-transition"
          disabled={busy !== "" || !passwords.current || !passwords.next || !passwords.confirm}
        >
          {busy === "password" ? "Menyimpan…" : "Ganti kata sandi"}
        </button>
      </div>
    </form>
  </section>

  <section class="yr-panel" aria-label="Strategi routing akun">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="route" size={16} />
      </span>
      <h2>Strategi akun &amp; combo</h2>
    </div>
    <div class="yr-form-grid">
      <div class="yr-field">
        <label for="fallback-strategy">Strategi fallback akun</label>
        <select
          id="fallback-strategy"
          class="yr-select"
          value={settings.fallbackStrategy || "fill-first"}
          disabled={busy !== ""}
          onchange={(e) => patch({ fallbackStrategy: e.currentTarget.value }, "fallbackStrategy")}
        >
          <option value="fill-first">Isi dulu (urut prioritas)</option>
          <option value="round-robin">Round robin</option>
        </select>
        <span class="yr-hint">Cara memilih akun provider untuk request berikutnya.</span>
      </div>
      {#if settings.fallbackStrategy === "round-robin"}
        <div class="yr-field">
          <label for="sticky-limit">Panggilan per akun (sticky)</label>
          <input
            id="sticky-limit"
            class="yr-input"
            type="number"
            min="1"
            value={settings.stickyRoundRobinLimit || 3}
            disabled={busy !== ""}
            onchange={(e) => {
              const n = parseInt(e.currentTarget.value, 10);
              if (Number.isFinite(n) && n >= 1) patch({ stickyRoundRobinLimit: n }, "stickyRoundRobinLimit");
            }}
          />
        </div>
      {/if}
    </div>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Combo round robin</div>
        <div class="yr-toggle-desc">
          Anggota combo dipakai bergiliran, bukan selalu dari yang pertama.
        </div>
      </div>
      <button
        type="button"
        class="yr-switch"
        role="switch"
        aria-checked={settings.comboStrategy === "round-robin"}
        aria-label="Combo round robin"
        disabled={busy !== ""}
        onclick={() =>
          patch(
            { comboStrategy: settings.comboStrategy === "round-robin" ? "fallback" : "round-robin" },
            "comboStrategy"
          )}
      ></button>
    </div>
    {#if settings.comboStrategy === "round-robin"}
      <div class="yr-form-grid">
        <div class="yr-field">
          <label for="combo-sticky-limit">Panggilan per anggota combo (sticky)</label>
          <input
            id="combo-sticky-limit"
            class="yr-input"
            type="number"
            min="1"
            value={settings.comboStickyRoundRobinLimit || 3}
            disabled={busy !== ""}
            onchange={(e) => {
              const n = parseInt(e.currentTarget.value, 10);
              if (Number.isFinite(n) && n >= 1) patch({ comboStickyRoundRobinLimit: n }, "comboStickyRoundRobinLimit");
            }}
          />
        </div>
      </div>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Proxy keluar">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="lan" size={16} />
      </span>
      <h2>Proxy keluar</h2>
    </div>
    <p class="yr-panel-desc">Semua request keluar ke provider lewat proxy ini bila dinyalakan.</p>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Pakai proxy keluar</div>
        <div class="yr-toggle-desc">
          {settings.outboundProxyEnabled === true ? "Proxy sedang dipakai." : "Request keluar langsung tanpa proxy."}
        </div>
      </div>
      <button
        type="button"
        class="yr-switch"
        role="switch"
        aria-checked={settings.outboundProxyEnabled === true}
        aria-label="Pakai proxy keluar"
        disabled={busy !== ""}
        onclick={() => patch({ outboundProxyEnabled: settings.outboundProxyEnabled !== true }, "outboundProxyEnabled")}
      ></button>
    </div>
    <form onsubmit={saveProxy}>
      <div class="yr-form-grid">
        <div class="yr-field">
          <label for="proxy-url">Alamat proxy</label>
          <input
            id="proxy-url"
            class="yr-input mono"
            type="text"
            placeholder="http://127.0.0.1:8080"
            bind:value={proxyForm.outboundProxyUrl}
            autocomplete="off"
          />
        </div>
        <div class="yr-field">
          <label for="proxy-noproxy">Tanpa proxy untuk (no-proxy)</label>
          <input
            id="proxy-noproxy"
            class="yr-input mono"
            type="text"
            placeholder="localhost,127.0.0.1"
            bind:value={proxyForm.outboundNoProxy}
            autocomplete="off"
          />
        </div>
      </div>
      {#if proxyStatus}
        <p class="form-note" class:bad={!proxyStatus.ok} role="status">{proxyStatus.message}</p>
      {/if}
      <div class="yr-form-actions">
        <button type="submit" class="yr-btn primary yr-transition" disabled={busy !== ""}>
          {busy === "proxy" ? "Menyimpan…" : "Simpan proxy"}
        </button>
        <button type="button" class="yr-btn ghost yr-transition" disabled={busy !== ""} onclick={testProxy}>
          {busy === "proxy-test" ? "Menguji…" : "Uji proxy"}
        </button>
      </div>
    </form>
  </section>

  <section class="yr-panel" aria-label="Sesi">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="settings" size={16} />
      </span>
      <h2>Sesi</h2>
    </div>
    <p class="yr-panel-desc">
      SSO (OIDC/SAML), verifikasi dua langkah, masking PII, webhook, backup, dan database
      masih diatur dari dashboard lama.
    </p>
    <div class="yr-form-actions">
      <a class="yr-btn ghost yr-transition" href="/dashboard/profile">Buka pengaturan lanjutan</a>
      <button type="button" class="yr-btn danger-ghost yr-transition" disabled={busy !== ""} onclick={() => (confirmLogout = true)}>
        Keluar
      </button>
    </div>
  </section>
{/if}

<ConfirmDialog
  open={confirmLogout}
  title="Keluar dari dashboard?"
  message="Sesi ini berakhir dan kamu harus masuk lagi untuk membuka dashboard."
  confirmLabel="Keluar"
  danger
  busy={busy === "logout"}
  onConfirm={doLogout}
  onCancel={() => (confirmLogout = false)}
/>

<style>
  .form-note {
    margin: 12px 0 0;
    font-size: 13px;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }
  .form-note.bad {
    color: var(--color-danger);
  }
</style>
