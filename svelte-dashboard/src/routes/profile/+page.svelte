<script>
  // Profile v2 — padanan inti profile/page.js legacy + kartunya
  // (YurSecurityCard, YurTotpCard, YurBackupCard, YurFeatureFlagsCard):
  // keamanan akun, masking PII, webhook, feature flag, status keamanan,
  // TOTP, backup terenkripsi, observability, keluar/matikan server.
  // API sama persis: GET/PATCH /api/settings, POST /api/yur/webhooks/test,
  // GET/POST /api/yur/security, /api/auth/mfa/*, /api/yur/backup/*,
  // POST /api/auth/logout, POST /api/version/shutdown,
  // POST /api/version/restart.
  // SSO OIDC/SAML, target alert multi-target + scanner, dan
  // ekspor/impor database plaintext ada di ProfileSsoAlertDb (port
  // legacy); bahasa (cookie locale + POST /api/locale, sistem yang
  // sama dengan LanguageSwitcher legacy) ada di halaman ini.
  // Pengaturan dasar (strategi akun/combo + proxy keluar, dulu halaman
  // /v2/settings/ terpisah) digabung ke halaman ini — sidebar Settings
  // memang menunjuk ke Profil, jadi tidak ada dua rumah. Wajib API key
  // rumahnya Endpoint & Key; di sini hanya tautan. /v2/settings/
  // sekarang redirect ke sini (kompatibilitas bookmark).
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import ConfirmDialog from "../../lib/components/ConfirmDialog.svelte";
  import ProfileSsoAlertDb from "../../lib/components/ProfileSsoAlertDb.svelte";
  import PersonaSettingsPanel from "../../lib/components/PersonaSettingsPanel.svelte";
  import { fetchSettings, fetchVersion, logout, patchSettings, testOutboundProxy } from "../../lib/api.js";
  import { fmtNum, fmtTime } from "../../lib/format.js";
  import {
    FEATURE_FLAGS,
    FEATURE_FLAG_META,
    flagEnvSuffix,
  } from "../../../../src/lib/yur/featureFlags.js";

  const WEBHOOK_EVENT_OPTIONS = [
    { value: "model.dead", label: "Model mati (404)" },
    { value: "model.quota_exhausted", label: "Kuota habis" },
    { value: "model.rate_limited", label: "Kena rate limit" },
    { value: "model.auth_failed", label: "Auth gagal" },
    { value: "model.error", label: "Error model" },
    { value: "model.recovered", label: "Model pulih" },
    { value: "model.masking", label: "Masking terdeteksi (sampling)" },
    { value: "combo.troubled", label: "Combo bermasalah" },
    { value: "webhook.test", label: "Uji webhook" },
  ];

  let loading = $state(true);
  let loaded = $state(false);
  let error = $state("");
  let errorStatus = $state(0);
  let notice = $state("");
  let settings = $state(null);
  let version = $state(null);
  let busy = $state("");
  let isRemoteHost = $state(false);

  let passwords = $state({ current: "", next: "", confirm: "" });
  let passStatus = $state(null); // { ok, message }
  let piiPatterns = $state("");
  let webhookForm = $state({ url: "", secret: "" });
  let proxyForm = $state({ outboundProxyUrl: "", outboundNoProxy: "" });
  let proxyStatus = $state(null); // { ok, message }
  let webhookStatus = $state(null);

  let security = $state(null);
  let securityError = $state("");
  let securityMessage = $state(null);

  let mfa = $state(null);
  let mfaError = $state("");
  let mfaMessage = $state(null);
  let mfaStep = $state("idle"); // idle | setup | codes
  let mfaPassword = $state("");
  let mfaCode = $state("");
  let mfaSetup = $state(null); // { secret, qrDataUrl }
  let backupCodes = $state(null);

  let backupPassphrase = $state("");
  let backupIncludeSecrets = $state(true);
  let backupOauthOnly = $state(false);
  let backupStatus = $state(null);
  let importSummary = $state(null);
  let importInput = $state(null);

  let confirmLogout = $state(false);
  let confirmShutdown = $state(false);
  let shuttingDown = $state(false);
  let confirmRestart = $state(false);
  let restarting = $state(false);

  // ─── Bahasa (port LanguageSwitcher + i18n/config legacy) ───────────
  // Sistem yang sama: cookie "locale" (en/id), POST /api/locale
  // menyimpan cookie 1 tahun; dashboard lama membaca cookie itu dan
  // menerjemahkan teksnya (runtime i18n + literals/id.json). Teks
  // dashboard v2 sendiri tetap Bahasa Indonesia (belum ada runtime
  // i18n di v2) — pilihan ini mengatur bahasa dashboard lama.
  const LOCALES = ["en", "id"];
  const LOCALE_COOKIE = "locale";
  const LOCALE_INFO = {
    en: { name: "English", flag: "🇺🇸" },
    id: { name: "Indonesia", flag: "🇮🇩" },
  };
  function normalizeLocale(value) {
    return value === "id" ? "id" : "en";
  }
  function getLocaleFromCookie() {
    if (typeof document === "undefined") return "en";
    const cookie = document.cookie
      .split(";")
      .find((c) => c.trim().startsWith(`${LOCALE_COOKIE}=`));
    const value = cookie ? decodeURIComponent(cookie.split("=")[1]) : "en";
    return normalizeLocale(value);
  }
  let locale = $state("en");
  let langOpen = $state(false);
  let langPending = $state(false);
  let langMessage = $state(null);

  async function handleSetLocale(nextLocale) {
    if (nextLocale === locale || langPending) return;
    langPending = true;
    langMessage = null;
    try {
      const res = await fetch("/api/locale", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locale: nextLocale }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || "Failed to set locale");
      }
      locale = nextLocale;
      langOpen = false;
    } catch (e) {
      langMessage = { ok: false, message: e.message || "Failed to set locale" };
    } finally {
      langPending = false;
    }
  }

  const flagOnCount = $derived(
    FEATURE_FLAGS.filter((n) => settings?.featureFlagsEffective?.[n]).length
  );

  async function requestJson(path, options = {}) {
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

  function jsonOptions(method, body) {
    return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  }

  function applySettings(data) {
    settings = { ...settings, ...data };
    piiPatterns = (settings.piiMaskingCustomPatterns || []).join("\n");
    webhookForm = { url: settings.webhookUrl || "", secret: "" };
    proxyForm = {
      outboundProxyUrl: settings.outboundProxyUrl || "",
      outboundNoProxy: settings.outboundNoProxy || "",
    };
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

  async function load() {
    loading = true;
    error = "";
    securityError = "";
    mfaError = "";
    isRemoteHost = !["localhost", "127.0.0.1", "::1"].includes(location.hostname);
    locale = getLocaleFromCookie();
    const [s, v, sec, m] = await Promise.allSettled([
      fetchSettings(),
      fetchVersion(),
      requestJson("/api/yur/security"),
      requestJson("/api/auth/mfa/status"),
    ]);
    if (s.status === "fulfilled") {
      settings = s.value;
      applySettings(s.value);
      loaded = true;
    } else {
      error = s.reason?.message || "Gagal memuat profil.";
      errorStatus = s.reason?.status || 0;
    }
    if (v.status === "fulfilled") version = v.value;
    if (sec.status === "fulfilled") security = sec.value;
    else securityError = sec.reason?.message || "Gagal memuat status keamanan.";
    if (m.status === "fulfilled") mfa = m.value;
    else mfaError = m.reason?.message || "Gagal memuat status TOTP.";
    loading = false;
  }

  async function patch(body, label, successMessage) {
    busy = label;
    error = "";
    notice = "";
    try {
      const data = await patchSettings(body);
      settings = { ...settings, ...data, ...body };
      if (successMessage) notice = successMessage;
      return true;
    } catch (e) {
      error = e.message || "Gagal menyimpan pengaturan.";
      errorStatus = e.status || 0;
      return false;
    } finally {
      busy = "";
    }
  }

  async function changePassword(event) {
    event.preventDefault();
    passStatus = null;
    if (passwords.next !== passwords.confirm) {
      passStatus = { ok: false, message: "Kata sandi baru dan konfirmasinya tidak sama." };
      return;
    }
    busy = "password";
    try {
      await patchSettings({ currentPassword: passwords.current, newPassword: passwords.next });
      passwords = { current: "", next: "", confirm: "" };
      settings = { ...settings, hasPassword: true };
      passStatus = { ok: true, message: "Kata sandi diperbarui." };
    } catch (e) {
      passStatus = { ok: false, message: e.message || "Gagal mengganti kata sandi." };
    } finally {
      busy = "";
    }
  }

  async function savePiiPatterns() {
    const lines = piiPatterns.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 20);
    if (await patch({ piiMaskingCustomPatterns: lines }, "pii-patterns", "Pola kustom masking tersimpan.")) {
      piiPatterns = lines.join("\n");
    }
  }

  function isWebhookEventOn(ev) {
    const sel = settings?.webhookEvents;
    if (!Array.isArray(sel) || sel.length === 0) return true; // kosong = semua
    return sel.includes(ev);
  }

  async function toggleWebhookEvent(ev) {
    const all = WEBHOOK_EVENT_OPTIONS.map((o) => o.value);
    const current =
      Array.isArray(settings.webhookEvents) && settings.webhookEvents.length > 0
        ? settings.webhookEvents
        : all;
    let next = current.includes(ev) ? current.filter((e) => e !== ev) : [...current, ev];
    if (next.length === all.length) next = []; // semua = kosong
    await patch({ webhookEvents: next }, `webhook-event-${ev}`);
  }

  async function saveWebhook() {
    webhookStatus = null;
    const payload = { webhookUrl: webhookForm.url.trim() };
    if (webhookForm.secret) payload.webhookSecret = webhookForm.secret; // kosong = secret lama
    busy = "webhook-save";
    try {
      const data = await patchSettings(payload);
      settings = { ...settings, ...data };
      webhookForm = { url: settings.webhookUrl || payload.webhookUrl, secret: "" };
      webhookStatus = { ok: true, message: "Config webhook tersimpan." };
    } catch (e) {
      webhookStatus = { ok: false, message: e.message || "Gagal menyimpan config webhook." };
    } finally {
      busy = "";
    }
  }

  async function testWebhook() {
    busy = "webhook-test";
    webhookStatus = null;
    try {
      const data = await requestJson("/api/yur/webhooks/test", { method: "POST" });
      webhookStatus = data?.ok
        ? { ok: true, message: `Terkirim (HTTP ${data.status}). Cek receiver Anda.` }
        : { ok: false, message: data?.error || "Gagal mengirim webhook uji." };
    } catch (e) {
      webhookStatus = { ok: false, message: e.message || "Gagal mengirim webhook uji." };
    } finally {
      busy = "";
    }
  }

  async function toggleFlag(name, value) {
    const next = { ...(settings.featureFlags || {}), [name]: value };
    busy = `flag-${name}`;
    error = "";
    notice = "";
    // Optimistis seperti legacy; gagal -> muat ulang dari server.
    settings = {
      ...settings,
      featureFlags: next,
      featureFlagsEffective: { ...(settings.featureFlagsEffective || {}), [name]: value },
    };
    try {
      const data = await patchSettings({ featureFlags: next });
      settings = { ...settings, ...data };
      notice = `${FEATURE_FLAG_META[name]?.label || name} ${value ? "dinyalakan" : "dimatikan"}.`;
    } catch (e) {
      error = e.message || "Gagal menyimpan feature flag.";
      await load();
    } finally {
      busy = "";
    }
  }

  async function migrateEncryption() {
    busy = "migrate";
    securityMessage = null;
    try {
      const data = await requestJson("/api/yur/security", jsonOptions("POST", { action: "migrate" }));
      const r = data.result || {};
      securityMessage = {
        ok: true,
        message: `Migrasi selesai: ${r.migrated ?? 0} koneksi dienkripsi, ${r.alreadyEncrypted ?? 0} sudah terenkripsi, ${r.errors ?? 0} gagal.`,
      };
      security = await requestJson("/api/yur/security");
    } catch (e) {
      securityMessage = { ok: false, message: e.message || "Migrasi gagal." };
    } finally {
      busy = "";
    }
  }

  async function mfaStartSetup() {
    busy = "mfa";
    mfaMessage = null;
    try {
      mfaSetup = await requestJson("/api/auth/mfa/setup", jsonOptions("POST", { password: mfaPassword }));
      mfaStep = "setup";
    } catch (e) {
      mfaMessage = { ok: false, message: e.message || "Setup gagal." };
    } finally {
      busy = "";
    }
  }

  async function mfaConfirmEnable() {
    busy = "mfa";
    mfaMessage = null;
    try {
      const data = await requestJson(
        "/api/auth/mfa/enable",
        jsonOptions("POST", { password: mfaPassword, secret: mfaSetup?.secret, code: mfaCode })
      );
      backupCodes = data.backupCodes || [];
      mfaStep = "codes";
      mfaPassword = "";
      mfaCode = "";
      mfaSetup = null;
      mfa = await requestJson("/api/auth/mfa/status").catch(() => mfa);
    } catch (e) {
      mfaMessage = { ok: false, message: e.message || "Aktivasi gagal." };
    } finally {
      busy = "";
    }
  }

  async function mfaDisable() {
    busy = "mfa";
    mfaMessage = null;
    try {
      await requestJson(
        "/api/auth/mfa/disable",
        jsonOptions("POST", { password: mfaPassword, code: mfaCode })
      );
      mfaMessage = { ok: true, message: "TOTP dinonaktifkan." };
      mfaPassword = "";
      mfaCode = "";
      mfa = await requestJson("/api/auth/mfa/status").catch(() => mfa);
    } catch (e) {
      mfaMessage = { ok: false, message: e.message || "Nonaktifkan gagal." };
    } finally {
      busy = "";
    }
  }

  async function downloadBackup() {
    if (backupPassphrase.length < 8) {
      backupStatus = { ok: false, message: "Passphrase minimal 8 karakter — ini yang membuka backup nanti." };
      return;
    }
    busy = "backup";
    backupStatus = null;
    importSummary = null;
    try {
      const res = await fetch("/api/yur/backup/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          passphrase: backupPassphrase,
          includeSecrets: backupIncludeSecrets,
          scope: backupOauthOnly ? "oauth" : "full",
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || "Gagal membuat backup.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      anchor.href = url;
      anchor.download = backupOauthOnly
        ? `yurrouter-backup-oauth-${stamp}.json`
        : `yurrouter-backup-${stamp}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      backupStatus = {
        ok: true,
        message: backupOauthOnly
          ? "Backup OAuth terenkripsi terunduh (hanya akun OAuth — impornya digabung, data lain tidak diubah). Simpan passphrase-nya — tanpa itu berkas tidak bisa dibuka."
          : `Backup terenkripsi terunduh (${backupIncludeSecrets ? "konfigurasi + rahasia" : "konfigurasi saja"}). Simpan passphrase-nya — tanpa itu berkas tidak bisa dibuka.`,
      };
    } catch (e) {
      backupStatus = { ok: false, message: e.message || "Gagal membuat backup." };
    } finally {
      busy = "";
    }
  }

  async function importBackup(event) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (backupPassphrase.length < 8) {
      backupStatus = { ok: false, message: "Isi passphrase backup dulu (minimal 8 karakter)." };
      return;
    }
    busy = "backup";
    backupStatus = null;
    importSummary = null;
    try {
      const envelope = JSON.parse(await file.text());
      const data = await requestJson(
        "/api/yur/backup/import",
        jsonOptions("POST", { passphrase: backupPassphrase, file: envelope })
      );
      importSummary = data.summary || null;
      backupStatus = {
        ok: true,
        message: "Backup berhasil dipulihkan. Muat ulang halaman bila tampilan belum berubah.",
      };
      await load();
    } catch (e) {
      backupStatus = { ok: false, message: e.message || "Berkas backup tidak valid." };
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

  async function doShutdown() {
    shuttingDown = true;
    try {
      await fetch("/api/version/shutdown", { method: "POST" });
    } catch {
      // Server mati di tengah request — memang begitu, abaikan.
    }
    shuttingDown = false;
    confirmShutdown = false;
    notice = "Perintah matikan server terkirim. Dashboard akan berhenti merespons.";
  }

  async function doRestart() {
    confirmRestart = false;
    restarting = true;
    error = "";
    notice = "Server sedang restart… halaman dimuat ulang otomatis begitu server menjawab lagi.";
    try {
      const res = await fetch("/api/version/restart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.message || "Restart ditolak server.");
      }
    } catch (e) {
      // Fetch gagal tanpa pesan server = server sudah mati di tengah
      // request (restart jalan); penolakan server membawa message.
      if (e?.message && e.message !== "Failed to fetch") {
        restarting = false;
        notice = "";
        error = e.message;
        return;
      }
    }
    // Tunggu proses lama mati, lalu poll health maks ~90 dtk.
    await new Promise((r) => setTimeout(r, 2500));
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        if (res.ok) {
          location.reload();
          return;
        }
      } catch {
        // server masih mati, lanjut poll
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    restarting = false;
    notice = "";
    error =
      "Server belum menjawab setelah 90 detik. Bila YurRouter dijalankan tanpa supervisor, jalankan lagi dari terminal, lalu muat ulang halaman ini.";
  }

  onMount(load);
</script>

<svelte:head><title>Profil — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Profil</h1>
    <p class="yr-lede">
      Keamanan akun, pengaturan dasar (strategi akun/combo, proxy keluar), dan pengaturan
      lanjutan YurRouter, termasuk SSO, target alert, ekspor/impor database, dan bahasa.
    </p>
  </div>
  <div class="yr-head-actions">
    <a class="yr-btn ghost yr-transition" href="/dashboard/profile">Dashboard lama</a>
  </div>
</header>

{#if loading && !loaded}
  <div class="yr-skeleton" aria-label="Memuat profil">
    <div class="yr-skeleton-line wide"></div>
    <div class="yr-skeleton-line"></div>
    <div class="yr-skeleton-line narrow"></div>
  </div>
{:else if error && !loaded}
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

  <section class="yr-panel" aria-label="Ringkasan profil">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="settings" size={16} />
      </span>
      <h2>Ringkasan</h2>
      {#if version?.version}<span class="yr-tag info">YurRouter {version.version}</span>{/if}
    </div>
    <dl class="yr-rows">
      <div class="yr-row">
        <dt>Mode</dt>
        <dd>{isRemoteHost ? "Host jarak jauh" : "Lokal (mesin ini)"}</dd>
      </div>
      <div class="yr-row">
        <dt>Mode auth</dt>
        <dd>{settings.authMode || "password"}</dd>
      </div>
      <div class="yr-row">
        <dt>Wajib login</dt>
        <dd>{settings.requireLogin !== false ? "Ya" : "Tidak"}</dd>
      </div>
      <div class="yr-row">
        <dt>Kata sandi khusus</dt>
        <dd>{settings.hasPassword ? "Sudah diatur" : "Masih bawaan"}</dd>
      </div>
      <div class="yr-row">
        <dt>TOTP</dt>
        <dd>{mfa ? (mfa.enabled ? "Aktif" : "Nonaktif") : "—"}</dd>
      </div>
      <div class="yr-row">
        <dt>Feature flag nyala</dt>
        <dd>{flagOnCount}/{FEATURE_FLAGS.length}</dd>
      </div>
    </dl>
    {#if security?.defaultPasswordInUse}
      <div class="yr-notice warn" role="alert" style="margin:14px 0 0">
        <Icon name="warning" size={16} />
        <p>
          Kata sandi dashboard masih bawaan. Ganti di bawah — akses jarak jauh ditolak selama
          kata sandi masih bawaan.
        </p>
      </div>
    {/if}
  </section>

  <section class="yr-panel" id="keamanan-akun" aria-label="Keamanan akun">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="lock" size={16} />
      </span>
      <h2>Keamanan akun</h2>
    </div>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Wajib login</div>
        <div class="yr-toggle-desc">
          Dashboard hanya bisa dibuka setelah masuk. Matikan hanya bila server ini tidak
          terjangkau jaringan lain — bila mati, dashboard bisa dibuka tanpa masuk.
        </div>
      </div>
      <button
        type="button" class="yr-switch" role="switch"
        aria-checked={settings.requireLogin !== false} aria-label="Wajib login"
        disabled={busy !== ""}
        onclick={() => patch({ requireLogin: settings.requireLogin === false }, "requireLogin")}
      ></button>
    </div>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Masking PII</div>
        <div class="yr-toggle-desc">
          Bila nyala, email, telepon, NIK, nomor kartu, dan NPWP di pesan diganti placeholder
          sebelum sampai ke model; jawaban dikembalikan ke nilai asli. Log tetap berisi placeholder.
        </div>
      </div>
      <button
        type="button" class="yr-switch" role="switch"
        aria-checked={settings.piiMaskingEnabled === true} aria-label="Masking PII"
        disabled={busy !== ""}
        onclick={() => patch({ piiMaskingEnabled: settings.piiMaskingEnabled !== true }, "piiMasking")}
      ></button>
    </div>
    {#if settings.piiMaskingEnabled === true}
      <div class="yr-field" style="margin-top:12px">
        <label for="pii-patterns">Pola kustom (nama/alamat — satu per baris, maks 20)</label>
        <textarea
          id="pii-patterns" class="yr-textarea" rows="3"
          placeholder={"Budi Santoso\nJl. Merdeka No. 12"}
          bind:value={piiPatterns}
        ></textarea>
        <span class="yr-hint">Pola dicocokkan literal (bukan regex/NER) — nama/alamat tahap 1.</span>
      </div>
      <div class="yr-form-actions">
        <button
          type="button" class="yr-btn ghost yr-transition" disabled={busy !== ""}
          onclick={savePiiPatterns}
        >
          {busy === "pii-patterns" ? "Menyimpan…" : "Simpan pola kustom"}
        </button>
      </div>
    {/if}
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Wajib API key</div>
        <div class="yr-toggle-desc">
          {settings.requireApiKey === true ? "Wajib API key menyala." : "Wajib API key mati."}
          Request ke /v1 harus membawa API key YurRouter — saklarnya di Endpoint &amp; Key,
          satu tempat saja.
        </div>
      </div>
      <a class="yr-btn ghost small yr-transition" href="/v2/endpoint/">Buka Endpoint &amp; Key</a>
    </div>
    {#if settings.requireLogin !== false}
      <form onsubmit={changePassword}>
        <div class="yr-form-grid">
          {#if settings.hasPassword}
            <div class="yr-field">
              <label for="pass-current">Kata sandi sekarang</label>
              <input
                id="pass-current" class="yr-input" type="password"
                autocomplete="current-password" required bind:value={passwords.current}
              />
            </div>
          {/if}
          <div class="yr-field">
            <label for="pass-next">Kata sandi baru</label>
            <input
              id="pass-next" class="yr-input" type="password"
              autocomplete="new-password" required bind:value={passwords.next}
            />
          </div>
          <div class="yr-field">
            <label for="pass-confirm">Ulangi kata sandi baru</label>
            <input
              id="pass-confirm" class="yr-input" type="password"
              autocomplete="new-password" required bind:value={passwords.confirm}
            />
          </div>
        </div>
        {#if passStatus}
          <p class="form-note" class:bad={!passStatus.ok} role="status">{passStatus.message}</p>
        {/if}
        <div class="yr-form-actions">
          <button type="submit" class="yr-btn primary yr-transition" disabled={busy !== ""}>
            {busy === "password"
              ? "Menyimpan…"
              : settings.hasPassword
                ? "Perbarui kata sandi"
                : "Atur kata sandi"}
          </button>
        </div>
      </form>
    {/if}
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

  <section class="yr-panel" aria-label="Webhook">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="notifications" size={16} />
      </span>
      <h2>Webhook</h2>
    </div>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Kirim notifikasi ke URL</div>
        <div class="yr-toggle-desc">
          Saat model mati, kuota habis, kena rate limit, auth gagal, pulih, masking terdeteksi,
          atau combo bermasalah — YurRouter POST JSON ke URL Anda (HMAC-SHA256, maks 3x percobaan).
          Pengiriman tidak pernah memblokir request.
        </div>
      </div>
      <button
        type="button" class="yr-switch" role="switch"
        aria-checked={settings.webhookEnabled === true} aria-label="Kirim notifikasi webhook"
        disabled={busy !== ""}
        onclick={() => patch({ webhookEnabled: settings.webhookEnabled !== true }, "webhookEnabled")}
      ></button>
    </div>
    {#if settings.webhookEnabled === true}
      <div class="yr-form-grid">
        <div class="yr-field">
          <label for="webhook-url">URL webhook (http/https)</label>
          <input
            id="webhook-url" class="yr-input" type="url"
            placeholder="https://example.com/yurrouter-hook" bind:value={webhookForm.url}
          />
          <span class="yr-hint">
            URL ke IP privat/loopback (127.0.0.1, 192.168.x, 169.254.x, …) ditolak — perlindungan SSRF.
          </span>
        </div>
        <div class="yr-field">
          <label for="webhook-secret">
            Secret HMAC (opsional — kosongkan untuk memakai yang lama{settings.webhookSecretConfigured
              ? " — sudah tersimpan"
              : ""})
          </label>
          <input
            id="webhook-secret" class="yr-input" type="password"
            placeholder="secret acak, min. 16 karakter" autocomplete="off"
            bind:value={webhookForm.secret}
          />
          <span class="yr-hint">
            Bila diisi, tiap POST ditandatangani header X-YurRouter-Signature (HMAC-SHA256 atas
            timestamp + body) + X-YurRouter-Timestamp.
          </span>
        </div>
      </div>
      <div class="yr-field" style="margin-top:14px">
        <span class="yr-label">Event yang dikirim (semua dicentang = semua event)</span>
        <div class="event-chips">
          {#each WEBHOOK_EVENT_OPTIONS as opt (opt.value)}
            <button
              type="button" class="event-chip yr-transition"
              class:on={isWebhookEventOn(opt.value)}
              aria-pressed={isWebhookEventOn(opt.value)}
              disabled={busy !== ""}
              onclick={() => toggleWebhookEvent(opt.value)}
            >
              {opt.label}
            </button>
          {/each}
        </div>
      </div>
      {#if webhookStatus}
        <p class="form-note" class:bad={!webhookStatus.ok} role="status">{webhookStatus.message}</p>
      {/if}
      <div class="yr-form-actions">
        <button
          type="button" class="yr-btn primary yr-transition" disabled={busy !== ""}
          onclick={saveWebhook}
        >
          {busy === "webhook-save" ? "Menyimpan…" : "Simpan webhook"}
        </button>
        <button
          type="button" class="yr-btn ghost yr-transition" disabled={busy !== ""}
          onclick={testWebhook}
        >
          {busy === "webhook-test" ? "Mengirim…" : "Kirim uji"}
        </button>
      </div>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Fitur feature flag">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="bolt" size={16} />
      </span>
      <h2>Fitur (feature flag)</h2>
      <span class="yr-tag">{flagOnCount}/{FEATURE_FLAGS.length} nyala</span>
    </div>
    <p class="yr-panel-desc">
      Semua fitur besar default mati. Nyalakan di sini — berlaku tanpa restart. Flag bertanda
      <strong>env</strong> dikunci variabel lingkungan server (<code>YUR_FEATURE_*</code>) dan
      tidak bisa diubah dari sini. Sebagian fitur juga butuh opt-in per combo di halaman Routing.
    </p>
    {#each FEATURE_FLAGS as name (name)}
      {@const meta = FEATURE_FLAG_META[name] || { label: name, desc: "" }}
      {@const envLocked = settings.featureFlagEnv || {}}
      {@const locked = Object.prototype.hasOwnProperty.call(envLocked, name)}
      {@const on = locked ? envLocked[name] : Boolean(settings.featureFlagsEffective?.[name])}
      <div class="yr-toggle-row">
        <div class="yr-toggle-text">
          <div class="yr-toggle-title">
            {meta.label}
            {#if locked}
              <span class="yr-tag warn">env: {envLocked[name] ? "nyala" : "mati"}</span>
            {/if}
          </div>
          <div class="yr-toggle-desc">{meta.desc}</div>
          <div class="yr-small"><code>{name}</code> · <code>YUR_FEATURE_{flagEnvSuffix(name)}</code></div>
        </div>
        <button
          type="button" class="yr-switch" role="switch"
          aria-checked={on} aria-label={meta.label}
          disabled={locked || busy !== ""}
          onclick={() => toggleFlag(name, !on)}
        ></button>
      </div>
    {/each}
  </section>

  <!-- Persona scoped per model/provider/combo (flag di panel Fitur) -->
  <PersonaSettingsPanel />

  <section class="yr-panel" aria-label="Keamanan sistem">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="shield_lock" size={16} />
      </span>
      <h2>Keamanan sistem</h2>
    </div>
    <p class="yr-panel-desc">Enkripsi kredensial, kata sandi, dan rate limit /v1.</p>
    {#if securityError}
      <p class="form-note bad" role="alert">{securityError}</p>
    {:else if security}
      {@const enc = security.encryption}
      {@const hits = security.rateLimit?.recentHits || []}
      <div class="sub-box">
        <p class="sub-title">Enkripsi kredensial provider</p>
        <p class="yr-muted">
          {#if enc}
            {enc.total} koneksi: <strong>{enc.encrypted} terenkripsi</strong>{#if enc.plaintext > 0},
              <strong class="warn-text">{enc.plaintext} masih plaintext</strong>{/if}{#if enc.none > 0},
              {enc.none} tanpa rahasia{/if}{#if enc.error > 0},
              <strong class="bad-text">{enc.error} gagal dibuka</strong>{/if}
          {:else}
            —
          {/if}
        </p>
        <p class="yr-small">
          Tiap koneksi dienkripsi dengan kunci sendiri (scrypt + HKDF dari master secret di data
          dir, AES-256-GCM). Dump database saja tidak bisa membuka kredensial.
        </p>
        {#if enc && enc.plaintext > 0}
          <div class="yr-form-actions">
            <button
              type="button" class="yr-btn primary yr-transition" disabled={busy !== ""}
              onclick={migrateEncryption}
            >
              {busy === "migrate" ? "Memigrasikan…" : `Migrasikan ${enc.plaintext} koneksi sekarang`}
            </button>
          </div>
        {/if}
        {#if enc && enc.error > 0}
          <p class="form-note bad">
            Ada koneksi yang tidak bisa dibuka — master secret di data dir mungkin hilang/berbeda.
            Kredensial koneksi itu harus diisi ulang.
          </p>
        {/if}
      </div>
      <div class="sub-box">
        <p class="sub-title">Rate limit /v1 (per API key)</p>
        <p class="yr-muted">
          Default: {security.rateLimit?.defaults?.rpm ?? "—"} request/menit,
          {fmtNum(security.rateLimit?.defaults?.tpm ?? 0)} token/menit (estimasi){security
            .rateLimit?.defaults?.enabled === false
            ? " — saat ini NONAKTIF"
            : ""}. Pelanggaran dijawab 429 + header Retry-After; dashboard/login tidak kena limit.
        </p>
        {#if hits.length > 0}
          <ul class="yr-list">
            {#each hits.slice(0, 5) as h (h.id)}
              <li class="yr-list-row">
                <span class="yr-list-main yr-small">
                  {fmtTime(h.createdAt)} — {h.apiKeyName || "key"}: {h.kind} ({h.endpoint}),
                  batas {h.limitValue}, tunggu {h.retryAfterSec} dtk
                </span>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="yr-small">Belum ada request yang kena limit.</p>
        {/if}
      </div>
      <div class="sub-box">
        <p class="sub-title">Tailscale (Linux)</p>
        <p class="yr-small">
          Instalasi otomatis lewat install.sh dinonaktifkan — script itu tidak punya checksum
          resmi. Instal manual di terminal, lalu tekan Install lagi di halaman Endpoint.
        </p>
      </div>
    {/if}
    {#if securityMessage}
      <p class="form-note" class:bad={!securityMessage.ok} role="status">{securityMessage.message}</p>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Autentikasi dua faktor TOTP">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="vpn_key" size={16} />
      </span>
      <h2>Autentikasi Dua Faktor (TOTP)</h2>
      {#if mfa}<span class="yr-tag" class:ok={mfa.enabled}>{mfa.enabled ? "Aktif" : "Nonaktif"}</span>{/if}
    </div>
    <p class="yr-panel-desc">Kode 6 digit dari aplikasi authenticator, setelah kata sandi.</p>
    {#if mfaError}
      <p class="form-note bad" role="alert">{mfaError}</p>
    {:else if mfa}
      <p class="yr-panel-desc">
        {#if mfa.enabled}
          Kode pemulihan tersisa: <strong>{mfa.backupCodesRemaining}</strong> dari 10.
          {#if mfa.enabledAt}Diaktifkan {new Date(mfa.enabledAt).toLocaleDateString("id-ID")}.{/if}
        {:else}
          Login kata sandi saja. Aktifkan TOTP supaya akun dashboard tidak bisa dibobol hanya
          dengan kata sandi.
        {/if}
      </p>
      {#if mfaMessage}
        <p class="form-note" class:bad={!mfaMessage.ok} role="status">{mfaMessage.message}</p>
      {/if}

      {#if mfaStep === "codes" && backupCodes}
        <p class="form-note warn-note">
          Simpan 10 kode pemulihan ini di tempat aman — masing-masing hanya bisa dipakai sekali,
          dan tidak akan ditampilkan lagi.
        </p>
        <div class="codes-grid">
          {#each backupCodes as c (c)}
            <code class="code-cell">{c}</code>
          {/each}
        </div>
        <div class="yr-form-actions">
          <button
            type="button" class="yr-btn primary yr-transition"
            onclick={() => {
              backupCodes = null;
              mfaStep = "idle";
              mfaMessage = { ok: true, message: "TOTP aktif. Pastikan kode pemulihan sudah tersimpan." };
            }}
          >
            Saya sudah menyimpan kodenya
          </button>
        </div>
      {:else if !mfa.enabled && mfaStep === "idle"}
        <div class="yr-form-grid">
          <div class="yr-field">
            <label for="mfa-password">Kata sandi saat ini</label>
            <input
              id="mfa-password" class="yr-input" type="password"
              placeholder="Kata sandi dashboard" autocomplete="current-password"
              bind:value={mfaPassword}
            />
            <span class="yr-hint">
              Butuh aplikasi authenticator (Google Authenticator, Authy, 1Password, dsb.).
            </span>
          </div>
        </div>
        <div class="yr-form-actions">
          <button
            type="button" class="yr-btn primary yr-transition"
            disabled={busy !== "" || !mfaPassword} onclick={mfaStartSetup}
          >
            {busy === "mfa" ? "Memproses…" : "Aktifkan TOTP"}
          </button>
        </div>
      {:else if !mfa.enabled && mfaStep === "setup" && mfaSetup}
        <p class="yr-panel-desc">
          Pindai QR ini di aplikasi authenticator, lalu masukkan kode 6 digit yang muncul.
        </p>
        {#if mfaSetup.qrDataUrl}
          <img class="qr" src={mfaSetup.qrDataUrl} alt="QR enrollment TOTP" />
        {/if}
        <div class="yr-field" style="margin-top:12px">
          <span class="yr-label">Tidak bisa memindai? Masukkan kunci ini manual:</span>
          <code class="secret-box">{mfaSetup.secret}</code>
        </div>
        <div class="yr-form-grid">
          <div class="yr-field">
            <label for="mfa-code">Kode 6 digit dari aplikasi</label>
            <input
              id="mfa-code" class="yr-input" type="text" inputmode="numeric"
              autocomplete="one-time-code" placeholder="123456" maxlength="11"
              bind:value={mfaCode}
            />
          </div>
        </div>
        <div class="yr-form-actions">
          <button
            type="button" class="yr-btn primary yr-transition"
            disabled={busy !== "" || !mfaCode} onclick={mfaConfirmEnable}
          >
            {busy === "mfa" ? "Memverifikasi…" : "Verifikasi & aktifkan"}
          </button>
          <button
            type="button" class="yr-btn ghost yr-transition" disabled={busy !== ""}
            onclick={() => { mfaStep = "idle"; mfaSetup = null; mfaCode = ""; mfaMessage = null; }}
          >
            Batal
          </button>
        </div>
      {:else if mfa.enabled}
        <div class="yr-form-grid">
          <div class="yr-field">
            <label for="mfa-disable-password">Kata sandi saat ini</label>
            <input
              id="mfa-disable-password" class="yr-input" type="password"
              placeholder="Kata sandi dashboard" autocomplete="current-password"
              bind:value={mfaPassword}
            />
          </div>
          <div class="yr-field">
            <label for="mfa-disable-code">Kode TOTP / pemulihan</label>
            <input
              id="mfa-disable-code" class="yr-input" type="text" inputmode="numeric"
              autocomplete="one-time-code" placeholder="123456 atau XXXXX-XXXXX" maxlength="11"
              bind:value={mfaCode}
            />
          </div>
        </div>
        <div class="yr-form-actions">
          <button
            type="button" class="yr-btn danger-ghost yr-transition"
            disabled={busy !== "" || !mfaPassword} onclick={mfaDisable}
          >
            {busy === "mfa" ? "Memproses…" : "Nonaktifkan TOTP"}
          </button>
        </div>
        <p class="yr-small">
          Kehilangan authenticator dan kode pemulihan? Di server: set
          <code>YUR_DISABLE_MFA=true</code>, restart, lalu nonaktifkan dari localhost tanpa kode —
          kemudian unset dan restart lagi.
        </p>
      {/if}
    {/if}
  </section>

  <section class="yr-panel" aria-label="Backup terenkripsi">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="download" size={16} />
      </span>
      <h2>Backup Terenkripsi</h2>
    </div>
    <p class="yr-panel-desc">
      Satu berkas untuk pindah VPS / pulih dari kerusakan. Berisi provider, API key, combo, label
      power/capability, aturan routing, dan katalog self-host. Dienkripsi AES-256-GCM (kunci dari
      passphrase via scrypt) — rahasia tidak pernah keluar sebagai teks polos.
    </p>
    <div class="yr-form-grid">
      <div class="yr-field">
        <label for="backup-passphrase">Passphrase backup</label>
        <input
          id="backup-passphrase" class="yr-input" type="password"
          placeholder="Minimal 8 karakter — simpan baik-baik" autocomplete="off"
          bind:value={backupPassphrase}
        />
        <span class="yr-hint">
          Passphrase ini TIDAK disimpan di server. Lupa passphrase = backup tidak bisa dibuka.
        </span>
      </div>
    </div>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Sertakan rahasia (API key / token)</div>
        <div class="yr-toggle-desc">
          Matikan untuk "konfigurasi saja" — key yang tersimpan akan terhapus saat restore dan
          wajib diisi ulang.
        </div>
      </div>
      <button
        type="button" class="yr-switch" role="switch"
        aria-checked={backupIncludeSecrets} aria-label="Sertakan rahasia"
        disabled={busy !== ""}
        onclick={() => (backupIncludeSecrets = !backupIncludeSecrets)}
      ></button>
    </div>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Hanya akun OAuth</div>
        <div class="yr-toggle-desc">
          Ekspor hanya akun OAuth (login Google/dll) — buat pindah perangkat tanpa login ulang
          satu-satu. API key, combo, dan pengaturan tidak ikut; impornya digabung, bukan menimpa.
        </div>
      </div>
      <button
        type="button" class="yr-switch" role="switch"
        aria-checked={backupOauthOnly} aria-label="Hanya akun OAuth"
        disabled={busy !== ""}
        onclick={() => (backupOauthOnly = !backupOauthOnly)}
      ></button>
    </div>
    <div class="yr-form-actions">
      <button
        type="button" class="yr-btn primary yr-transition" disabled={busy !== ""}
        onclick={downloadBackup}
      >
        <Icon name="download" size={15} />
        {busy === "backup" ? "Memproses…" : "Unduh Backup Terenkripsi"}
      </button>
      <button
        type="button" class="yr-btn ghost yr-transition" disabled={busy !== ""}
        onclick={() => importInput?.click()}
      >
        <Icon name="upload_file" size={15} /> Import Backup Terenkripsi
      </button>
      <input
        bind:this={importInput} type="file" accept="application/json,.json"
        style="display:none" onchange={importBackup}
      />
    </div>
    {#if backupStatus}
      <p class="form-note" class:bad={!backupStatus.ok} role="status">{backupStatus.message}</p>
    {/if}
    {#if importSummary}
      <div class="sub-box">
        {#if importSummary.scope === "oauth"}
          <p class="yr-muted">
            Digabungkan {importSummary.providerConnections} akun OAuth dari backup
            {importSummary.createdAt ? fmtTime(importSummary.createdAt) : ""}
            ({importSummary.includeSecrets ? "dengan token" : "tanpa token"}). Data lain tidak diubah.
          </p>
        {:else}
          <p class="yr-muted">
            Dipulihkan dari backup {importSummary.createdAt ? fmtTime(importSummary.createdAt) : ""}
            ({importSummary.includeSecrets ? "dengan rahasia" : "konfigurasi saja"}):
            {importSummary.providerConnections} provider, {importSummary.apiKeys} API key,
            {importSummary.combos} combo, {importSummary.freeCatalog} entri katalog.
          </p>
        {/if}
        {#if importSummary.oauthNote}<p class="yr-small">{importSummary.oauthNote}</p>{/if}
        {#if importSummary.secretsWarning}
          <p class="form-note warn-note">{importSummary.secretsWarning}</p>
        {/if}
      </div>
    {/if}
    <p class="yr-small" style="margin-top:12px">
      Catatan: refresh token OAuth di backup bisa sudah tidak valid saat dipulihkan — bila login
      OAuth gagal setelah restore, sambungkan ulang akunnya dari menu Providers.
    </p>
  </section>

  <ProfileSsoAlertDb {settings} onSettings={(data) => (settings = data)} />

  <section class="yr-panel" aria-label="Bahasa">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="translate" size={16} />
      </span>
      <h2>Language</h2>
    </div>
    <button
      type="button" class="lang-row yr-transition" data-i18n-skip="true"
      onclick={() => { langMessage = null; langOpen = true; }}
    >
      <span class="yr-muted">Display language</span>
      <span class="lang-current">
        <span class="yr-small">{LOCALE_INFO[locale]?.name || locale}</span>
        <span class="lang-flag">{LOCALE_INFO[locale]?.flag || "🌐"}</span>
      </span>
    </button>
    <p class="yr-small" style="margin-top:10px">
      Pilihan disimpan di cookie <code>locale</code> yang sama dengan dashboard lama
      (English/Indonesia) dan mengatur bahasa dashboard lama. Teks dashboard v2 tetap
      Bahasa Indonesia.
    </p>
  </section>

  <section class="yr-panel" aria-label="Sesi dan server">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="assessment" size={16} />
      </span>
      <h2>Sesi &amp; server</h2>
    </div>
    <div class="yr-toggle-row">
      <div class="yr-toggle-text">
        <div class="yr-toggle-title">Observability</div>
        <div class="yr-toggle-desc">Catat metrik/telemetri pemakaian untuk halaman observability.</div>
      </div>
      <button
        type="button" class="yr-switch" role="switch"
        aria-checked={settings.enableObservability === true} aria-label="Observability"
        disabled={busy !== ""}
        onclick={() =>
          patch(
            { enableObservability: settings.enableObservability !== true },
            "observability"
          )}
      ></button>
    </div>
    <div class="yr-form-actions">
      <a class="yr-btn ghost yr-transition" href="/dashboard/profile">Buka pengaturan lanjutan</a>
      <button
        type="button" class="yr-btn ghost yr-transition" disabled={busy !== "" || restarting}
        onclick={() => (confirmRestart = true)}
      >
        {restarting ? "Restarting…" : "Restart server"}
      </button>
      <button
        type="button" class="yr-btn danger-ghost yr-transition" disabled={busy !== ""}
        onclick={() => (confirmShutdown = true)}
      >
        Matikan server
      </button>
      <button
        type="button" class="yr-btn danger-ghost yr-transition" disabled={busy !== ""}
        onclick={() => (confirmLogout = true)}
      >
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

<ConfirmDialog
  open={confirmRestart}
  title="Restart server YurRouter?"
  message="Koneksi yang sedang berjalan terputus dan dashboard tidak merespons sesaat sampai server hidup lagi."
  confirmLabel="Restart server"
  danger
  busy={restarting}
  onConfirm={doRestart}
  onCancel={() => (confirmRestart = false)}
/>

<ConfirmDialog
  open={confirmShutdown}
  title="Matikan server YurRouter?"
  message="Server berhenti dan dashboard tidak bisa dibuka sampai server dijalankan lagi dari terminal."
  confirmLabel="Matikan server"
  danger
  busy={shuttingDown}
  onConfirm={doShutdown}
  onCancel={() => (confirmShutdown = false)}
/>

{#if langOpen}
  <div
    class="lang-backdrop" role="presentation" data-i18n-skip="true"
    onclick={(e) => { if (e.target === e.currentTarget && !langPending) langOpen = false; }}
  >
    <div class="lang-modal" role="dialog" aria-modal="true" aria-labelledby="lang-title">
      <div class="lang-modal-head">
        <h2 id="lang-title">Select Language</h2>
        <button
          type="button" class="yr-btn ghost small yr-transition" aria-label="Close"
          disabled={langPending} onclick={() => (langOpen = false)}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      <div class="lang-grid">
        {#each LOCALES as item (item)}
          {@const info = LOCALE_INFO[item] || { name: item, flag: "🌐" }}
          <button
            type="button" class="lang-option yr-transition" class:on={locale === item}
            title={info.name} disabled={langPending}
            onclick={() => handleSetLocale(item)}
          >
            <span class="lang-flag big">{info.flag}</span>
            <span>{info.name}</span>
            {#if locale === item}<Icon name="check" size={14} />{/if}
          </button>
        {/each}
      </div>
      {#if langMessage}
        <p class="form-note" class:bad={!langMessage.ok} role="status">{langMessage.message}</p>
      {/if}
    </div>
  </div>
{/if}

<style>
  .lang-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
    padding: 12px 14px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    color: var(--color-text-main);
    text-align: left;
  }
  .lang-current {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .lang-flag {
    font-size: 22px;
    line-height: 1;
  }
  .lang-flag.big {
    font-size: 26px;
  }
  .lang-backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 18px;
    background: rgba(0, 0, 0, 0.45);
  }
  .lang-modal {
    width: min(560px, 100%);
    max-height: 80vh;
    overflow-y: auto;
    padding: 18px;
    border-radius: var(--yr-radius-lg, 16px);
    background: var(--color-surface);
    color: var(--color-text-main);
    box-shadow: 0 18px 50px rgba(0, 0, 0, 0.28);
  }
  .lang-modal-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
  }
  .lang-modal-head h2 {
    margin: 0;
    font-size: 17px;
  }
  .lang-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(110px, 100%), 1fr));
    gap: 8px;
  }
  .lang-option {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    gap: 5px;
    padding: 12px 8px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    color: var(--color-text-main);
    font-size: 12.5px;
    font-weight: 550;
  }
  .lang-option.on {
    border-color: var(--color-brand-500);
    background: var(--yr-menu-settings-soft);
  }
  .lang-option:disabled {
    opacity: 0.65;
  }
  code {
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .form-note {
    margin: 12px 0 0;
    font-size: 13px;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }
  .form-note.bad {
    color: var(--color-danger);
  }
  .warn-note {
    color: #b45309;
    font-weight: 600;
  }
  :global(.dark) .warn-note {
    color: #fbbf24;
  }
  .warn-text {
    color: #b45309;
  }
  .bad-text {
    color: var(--color-danger);
  }
  :global(.dark) .warn-text {
    color: #fbbf24;
  }
  .event-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .event-chip {
    padding: 7px 12px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-pill);
    background: var(--color-bg);
    color: var(--color-text-muted);
    font-size: 12.5px;
    font-weight: 550;
    min-height: 34px;
  }
  .event-chip.on {
    border-color: var(--color-brand-500);
    background: var(--yr-menu-settings-soft);
    color: var(--color-text-main);
  }
  .event-chip:disabled {
    opacity: 0.6;
  }
  .sub-box {
    margin-top: 14px;
    padding: 12px 14px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    min-width: 0;
  }
  .sub-title {
    margin: 0 0 5px;
    font-weight: 650;
    font-size: 13.5px;
  }
  .sub-box p {
    margin: 4px 0 0;
  }
  .qr {
    display: block;
    width: 192px;
    max-width: 100%;
    height: auto;
    margin-top: 12px;
    padding: 8px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: #fff;
  }
  .secret-box {
    display: block;
    padding: 9px 12px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    user-select: all;
  }
  .codes-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(140px, 100%), 1fr));
    gap: 8px;
    margin-top: 12px;
  }
  .code-cell {
    padding: 7px 10px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    text-align: center;
    font-size: 13px;
    user-select: all;
  }
</style>
