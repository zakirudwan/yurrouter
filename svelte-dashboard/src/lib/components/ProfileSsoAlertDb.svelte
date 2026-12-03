<script>
  // SSO (SAML/OIDC) + alert multi-target + ekspor/impor DB plaintext
  // untuk Profile v2. Diport dari legacy
  // src/app/(dashboard)/dashboard/profile/page.js (panel SSO + modal
  // kata sandi ekspor/impor DB) dan YurAlertTargetsCard.js (target
  // alert + scanner); payload, validasi, dan pesan mengikuti legacy.
  //
  // Secret: /api/settings tidak pernah mengembalikan oidcClientSecret,
  // botToken, atau secret target (hanya flag *Configured) — form di
  // sini selalu mulai kosong untuk field itu dan hanya mengirim nilai
  // bila user mengetik baru, persis legacy. Sertifikat SAML adalah
  // sertifikat publik IdP dan ditampilkan seperti legacy.
  import { onMount } from "svelte";
  import Icon from "./Icon.svelte";

  let { settings, onSettings } = $props();

  const ALERT_TYPES = [
    { id: "telegram", label: "Telegram" },
    { id: "discord", label: "Discord" },
    { id: "slack", label: "Slack" },
    { id: "generic", label: "Webhook generik" },
  ];
  const ALERT_EVENTS = [
    "model.dead", "model.quota_exhausted", "model.rate_limited",
    "model.auth_failed", "model.error", "model.recovered",
    "model.masking", "combo.troubled", "key.expired",
    "request.failed", "update.available",
  ];

  const origin = typeof location !== "undefined" ? location.origin : "";
  const oidcRedirectUri = `${origin}/api/auth/oidc/callback`;
  const samlAcsUrl = `${origin}/api/auth/saml/acs`;
  const samlMetadataUrl = `${origin}/api/auth/saml/metadata`;

  // --- SSO state (hidrasi sekali dari settings awal, seperti legacy) ---
  let ssoExpanded = $state(["sso", "saml", "oidc", "both"].includes(settings.authMode));
  let ssoTab = $state(settings.ssoType || "saml");
  let authMode = $state(settings.authMode || "password");
  let oidc = $state({
    oidcIssuerUrl: settings.oidcIssuerUrl || "",
    oidcClientId: settings.oidcClientId || "",
    oidcScopes: settings.oidcScopes || "openid profile email",
    oidcLoginLabel: settings.oidcLoginLabel || "Masuk dengan OIDC",
  });
  let oidcClientSecret = $state("");
  let saml = $state({
    samlEntryPoint: settings.samlEntryPoint || "",
    samlIssuer: settings.samlIssuer || "urn:yurrouter:sp",
    samlCert: settings.samlCert || "",
    samlLoginLabel: settings.samlLoginLabel || "Masuk dengan SAML SSO",
    samlAttributeEmail: settings.samlAttributeEmail || "email",
    samlAttributeName: settings.samlAttributeName || "name",
  });
  let ssoBusy = $state(false);
  let ssoMessage = $state(null); // { ok, text }
  let samlGuideOpen = $state(false);
  let copied = $state(false);

  const ssoSubtitle = $derived(
    authMode === "sso" || authMode === "saml" || authMode === "oidc"
      ? "SSO aktif"
      : authMode === "both"
        ? "Password + SSO aktif"
        : "Opsional — Okta, Entra ID, Keycloak, OIDC"
  );

  // --- Alert state ---
  let targets = $state(settings.alertTargets || []);
  let scannerEnabled = $state(!!settings.alertScannerEnabled);
  let scannerRunning = $state(false);
  let alertLoading = $state(false);
  let alertMessage = $state(null);
  let findings = $state([]);
  let editingIndex = $state(null); // null | -1 (baru) | indeks
  let alertForm = $state(null);
  const alertsFlagOn = $derived(
    settings.featureFlagsEffective?.telegramAlerts !== false
  );

  // --- Ekspor/impor DB plaintext (legacy dbAuth + pendingImportRef) ---
  let dbModalOpen = $state(false);
  let dbMode = $state(""); // "export" | "import"
  let dbPassword = $state("");
  let dbBusy = $state(false);
  let dbMessage = $state(null);
  let dbImportInput = $state(null);
  let pendingImportFile = $state.raw(null); // File — jangan di-proxy

  async function req(path, init = {}) {
    const res = await fetch(path, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers || {}) },
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.message || `Permintaan gagal (${res.status})`);
    return data;
  }

  function applySettings(data) {
    if (data && typeof data === "object") onSettings?.(data);
    return data;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      setTimeout(() => (copied = false), 2000);
    } catch {
      /* abaikan */
    }
  }

  // --- SSO: simpan/uji (legacy handleSaveOidc/handleTestOidc/dst.) ---
  async function saveOidc() {
    const issuer = oidc.oidcIssuerUrl.trim();
    const clientId = oidc.oidcClientId.trim();
    const scopes = oidc.oidcScopes.trim();
    const label = oidc.oidcLoginLabel.trim();
    const secret = oidcClientSecret.trim();
    if (authMode !== "password" && (!issuer || !clientId || !secret) && !settings.oidcConfigured) {
      ssoMessage = { ok: false, text: "Issuer URL, client ID, and client secret are required to enable OIDC." };
      return;
    }
    ssoBusy = true;
    ssoMessage = null;
    try {
      const payload = {
        authMode,
        ssoType: "oidc",
        oidcIssuerUrl: issuer,
        oidcClientId: clientId,
        oidcScopes: scopes || "openid profile email",
        oidcLoginLabel: label || "Masuk dengan OIDC",
      };
      if (secret) payload.oidcClientSecret = secret;
      const data = applySettings(await req("/api/settings", { method: "PATCH", body: JSON.stringify(payload) }));
      oidc = {
        oidcIssuerUrl: data.oidcIssuerUrl ?? issuer,
        oidcClientId: data.oidcClientId ?? clientId,
        oidcScopes: data.oidcScopes ?? payload.oidcScopes,
        oidcLoginLabel: data.oidcLoginLabel ?? payload.oidcLoginLabel,
      };
      oidcClientSecret = "";
      ssoMessage = {
        ok: true,
        text:
          authMode === "password"
            ? "Pengaturan OIDC tersimpan. Login kata sandi tetap aktif."
            : authMode === "both"
              ? "Pengaturan OIDC tersimpan. Login kata sandi dan OIDC diaktifkan."
              : "Pengaturan OIDC tersimpan. Login OIDC diaktifkan.",
      };
    } catch (e) {
      ssoMessage = { ok: false, text: e.message || "Gagal menyimpan pengaturan OIDC" };
    } finally {
      ssoBusy = false;
    }
  }

  async function testOidc() {
    const issuer = oidc.oidcIssuerUrl.trim();
    const clientId = oidc.oidcClientId.trim();
    const scopes = oidc.oidcScopes.trim();
    const secret = oidcClientSecret.trim();
    if (!issuer || !clientId) {
      ssoMessage = { ok: false, text: "URL Issuer dan ID klien wajib diisi untuk menguji OIDC." };
      return;
    }
    ssoBusy = true;
    ssoMessage = null;
    try {
      // Legacy: simpan dulu (tanpa ssoType) agar secret tersimpan yang
      // dipakai uji, lalu POST test.
      const payload = {
        authMode,
        oidcIssuerUrl: issuer,
        oidcClientId: clientId,
        oidcScopes: scopes || "openid profile email",
        oidcLoginLabel: oidc.oidcLoginLabel.trim() || "Masuk dengan OIDC",
      };
      if (secret) payload.oidcClientSecret = secret;
      const saved = applySettings(await req("/api/settings", { method: "PATCH", body: JSON.stringify(payload) }));
      oidcClientSecret = "";
      const data = await req("/api/auth/oidc/test", {
        method: "POST",
        body: JSON.stringify({
          issuerUrl: saved.oidcIssuerUrl || issuer,
          clientId: saved.oidcClientId || clientId,
          scopes: saved.oidcScopes || scopes || "openid profile email",
        }),
      });
      ssoMessage = {
        ok: true,
        text: data.secretTested
          ? "Koneksi OIDC OK — discovery berhasil dan rahasia klien valid."
          : "Koneksi OIDC OK — discovery berhasil. Rahasia klien tidak diuji (belum ada yang tersimpan).",
      };
    } catch (e) {
      ssoMessage = { ok: false, text: e.message || "Uji OIDC gagal" };
    } finally {
      ssoBusy = false;
    }
  }

  async function saveSaml(targetAuthMode = authMode) {
    ssoBusy = true;
    ssoMessage = null;
    try {
      const payload = {
        authMode: targetAuthMode,
        ssoType: "saml",
        samlEntryPoint: saml.samlEntryPoint.trim(),
        samlIssuer: saml.samlIssuer.trim() || "urn:yurrouter:sp",
        samlCert: saml.samlCert.trim(),
        samlLoginLabel: saml.samlLoginLabel.trim() || "Masuk dengan SAML SSO",
        samlAttributeEmail: saml.samlAttributeEmail.trim() || "email",
        samlAttributeName: saml.samlAttributeName.trim() || "name",
      };
      const data = applySettings(await req("/api/settings", { method: "PATCH", body: JSON.stringify(payload) }));
      saml = {
        samlEntryPoint: data.samlEntryPoint ?? payload.samlEntryPoint,
        samlIssuer: data.samlIssuer ?? payload.samlIssuer,
        samlCert: data.samlCert ?? payload.samlCert,
        samlLoginLabel: data.samlLoginLabel ?? payload.samlLoginLabel,
        samlAttributeEmail: data.samlAttributeEmail ?? payload.samlAttributeEmail,
        samlAttributeName: data.samlAttributeName ?? payload.samlAttributeName,
      };
      ssoMessage = {
        ok: true,
        text:
          targetAuthMode === "password"
            ? "Pengaturan SAML tersimpan. Login kata sandi tetap aktif."
            : targetAuthMode === "both"
              ? "Pengaturan SAML tersimpan. Login kata sandi dan SAML diaktifkan."
              : "Pengaturan SAML tersimpan. Login SAML diaktifkan.",
      };
    } catch (e) {
      ssoMessage = { ok: false, text: e.message || "Gagal menyimpan pengaturan SAML" };
    } finally {
      ssoBusy = false;
    }
  }

  async function testSaml() {
    ssoBusy = true;
    ssoMessage = null;
    try {
      const data = await req("/api/auth/saml/test", {
        method: "POST",
        body: JSON.stringify({
          samlEntryPoint: saml.samlEntryPoint.trim(),
          samlIssuer: saml.samlIssuer.trim(),
          samlCert: saml.samlCert.trim(),
        }),
      });
      ssoMessage = { ok: true, text: data.message || "SAML settings look valid" };
    } catch (e) {
      ssoMessage = { ok: false, text: e.message || "Uji SAML gagal" };
    } finally {
      ssoBusy = false;
    }
  }

  async function importSamlMetadata(event) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const doc = new DOMParser().parseFromString(text, "text/xml");
      if (doc.querySelector("parsererror")) throw new Error("File is not valid XML");
      const entityId = doc.documentElement?.getAttribute("entityID") || "";
      const ssoNodes = doc.querySelectorAll("SingleSignOnService, *|SingleSignOnService");
      let ssoUrl = "";
      for (const node of ssoNodes) {
        const loc = node.getAttribute("Location") || "";
        if (loc && !ssoUrl) ssoUrl = loc;
        if ((node.getAttribute("Binding") || "").includes("HTTP-Redirect")) {
          ssoUrl = loc || ssoUrl;
          break;
        }
      }
      const cert = doc.querySelector("X509Certificate")?.textContent?.trim() || "";
      saml = {
        ...saml,
        samlEntryPoint: ssoUrl || saml.samlEntryPoint,
        samlIssuer: saml.samlIssuer || "urn:yurrouter:sp",
        samlCert: cert || saml.samlCert,
      };
      ssoMessage = {
        ok: true,
        text: `Metadata imported${ssoUrl ? ` — SSO URL found` : " — no SSO URL found"}${entityId ? ` (EntityID: ${entityId})` : ""}, cert ${cert ? "found" : "not found"}.`,
      };
    } catch (e) {
      ssoMessage = { ok: false, text: e.message || "Failed to import metadata" };
    }
  }

  async function importSamlCert(event) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    try {
      saml = { ...saml, samlCert: (await file.text()).trim() };
      ssoMessage = { ok: true, text: "Sertifikat dimuat." };
    } catch (e) {
      ssoMessage = { ok: false, text: e.message || "Gagal membaca sertifikat" };
    }
  }

  // --- Alert multi-target (legacy YurAlertTargetsCard) ---
  async function loadAlertState() {
    const [settingsData, alertsData] = await Promise.allSettled([
      req("/api/settings"),
      req("/api/yur/alerts"),
    ]);
    if (settingsData.status === "fulfilled") {
      applySettings(settingsData.value);
      targets = settingsData.value.alertTargets || [];
      scannerEnabled = !!settingsData.value.alertScannerEnabled;
    }
    if (alertsData.status === "fulfilled") scannerRunning = !!alertsData.value.scannerRunning;
  }

  async function saveTargets(next) {
    alertLoading = true;
    alertMessage = null;
    try {
      const data = applySettings(
        await req("/api/settings", { method: "PATCH", body: JSON.stringify({ alertTargets: next }) })
      );
      targets = data.alertTargets || [];
      if (targets.length < next.length) {
        alertMessage = { ok: false, text: "Sebagian target ditolak server (periksa URL/token)." };
      }
      return data;
    } catch (e) {
      alertMessage = { ok: false, text: e.message || "Gagal menyimpan target alert" };
      return null;
    } finally {
      alertLoading = false;
    }
  }

  function openAlertForm(index) {
    if (index === -1) {
      alertForm = { type: "telegram", url: "", chatId: "", botToken: "", secret: "", events: [], enabled: true };
    } else {
      const t = targets[index];
      alertForm = {
        type: t.type || "generic",
        url: t.url || "",
        chatId: t.chatId || "",
        botToken: "",
        secret: "",
        events: Array.isArray(t.events) ? [...t.events] : [],
        enabled: t.enabled !== false,
      };
    }
    editingIndex = index;
  }

  function closeAlertForm() {
    editingIndex = null;
    alertForm = null;
  }

  function toggleAlertEvent(event) {
    const current = alertForm.events.length === 0 ? [...ALERT_EVENTS] : [...alertForm.events];
    const next = current.includes(event)
      ? current.filter((e) => e !== event)
      : [...current, event];
    alertForm = { ...alertForm, events: next.length === ALERT_EVENTS.length ? [] : next };
  }

  async function submitAlertForm() {
    const existing = editingIndex >= 0 ? targets[editingIndex] : null;
    const entry = { type: alertForm.type, enabled: alertForm.enabled, events: alertForm.events };
    if (alertForm.type === "telegram") {
      entry.chatId = alertForm.chatId.trim();
      if (alertForm.botToken.trim()) entry.botToken = alertForm.botToken.trim();
      else if (existing?.botTokenConfigured) entry.botTokenConfigured = true;
      if (!entry.chatId || (!entry.botToken && !entry.botTokenConfigured)) {
        alertMessage = { ok: false, text: "Telegram butuh bot token dan chat ID." };
        return;
      }
    } else {
      entry.url = alertForm.url.trim();
      let valid = false;
      try {
        valid = ["http:", "https:"].includes(new URL(entry.url).protocol);
      } catch {
        valid = false;
      }
      if (!valid) {
        alertMessage = { ok: false, text: "URL webhook harus http/https yang valid." };
        return;
      }
    }
    if (alertForm.secret.trim()) entry.secret = alertForm.secret.trim();
    else if (existing?.secretConfigured) entry.secretConfigured = true;
    const next = editingIndex === -1
      ? [...targets, entry]
      : targets.map((t, i) => (i === editingIndex ? entry : t));
    const saved = await saveTargets(next);
    if (saved) closeAlertForm();
  }

  async function testAlerts() {
    alertLoading = true;
    alertMessage = null;
    try {
      const data = await req("/api/yur/alerts", { method: "POST", body: JSON.stringify({ action: "test" }) });
      const ok = (data.results || []).filter((r) => r.ok).length;
      alertMessage = {
        ok: ok > 0,
        text: data.results?.length
          ? `Tes terkirim ke ${ok}/${data.results.length} target.`
          : "Tidak ada target aktif yang cocok.",
      };
    } catch (e) {
      alertMessage = { ok: false, text: e.message || "Uji alert gagal" };
    } finally {
      alertLoading = false;
    }
  }

  async function scanAlerts() {
    alertLoading = true;
    alertMessage = null;
    try {
      const data = await req("/api/yur/alerts", { method: "POST", body: JSON.stringify({ action: "scan" }) });
      findings = data.findings || [];
      alertMessage = {
        ok: true,
        text: findings.length ? `${findings.length} temuan.` : "Tidak ada temuan.",
      };
    } catch (e) {
      alertMessage = { ok: false, text: e.message || "Scan gagal" };
    } finally {
      alertLoading = false;
    }
  }

  async function toggleScanner(value) {
    alertLoading = true;
    alertMessage = null;
    try {
      applySettings(
        await req("/api/settings", { method: "PATCH", body: JSON.stringify({ alertScannerEnabled: value }) })
      );
      scannerEnabled = value;
      alertMessage = {
        ok: true,
        text: value
          ? "Scanner latar aktif — cek tiap 5 menit selama flag nyala."
          : "Scanner latar mati.",
      };
      await loadAlertState();
    } catch (e) {
      alertMessage = { ok: false, text: e.message || "Gagal mengubah scanner" };
    } finally {
      alertLoading = false;
    }
  }

  // --- Ekspor/impor DB plaintext (legacy handleExportDatabase /
  // handleImportDatabase / runImportDatabase / handleDbAuthConfirm) ---
  async function exportDatabase(password) {
    dbBusy = true;
    dbMessage = null;
    try {
      const res = await fetch("/api/settings/database", {
        headers: { "x-9r-password": password },
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Gagal mengekspor basis data");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `yurrouter-backup-${new Date().toISOString().replace(/[.:]/g, "-")}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      dbMessage = { ok: true, text: "Cadangan basis data terunduh" };
    } catch (e) {
      dbMessage = { ok: false, text: e.message || "Gagal mengekspor basis data" };
    } finally {
      dbBusy = false;
    }
  }

  function handleImportDatabase(event) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    pendingImportFile = file;
    dbMessage = null;
    dbPassword = "";
    dbMode = "import";
    dbModalOpen = true;
  }

  async function runImportDatabase(password) {
    const file = pendingImportFile;
    if (!file) return;
    dbBusy = true;
    dbMessage = null;
    try {
      const raw = await file.text();
      const payload = JSON.parse(raw);
      const res = await fetch("/api/settings/database", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, password }),
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to import database");
      // Legacy reloadSettings() setelah impor sukses.
      const settingsRes = await fetch("/api/settings", { cache: "no-store" }).catch(() => null);
      if (settingsRes?.ok) applySettings(await settingsRes.json().catch(() => null));
      dbMessage = { ok: true, text: "Basis data berhasil diimpor" };
    } catch (e) {
      dbMessage = { ok: false, text: e.message || "Berkas cadangan tidak valid" };
    } finally {
      pendingImportFile = null;
      dbBusy = false;
    }
  }

  // Confirm password modal, then run export or import (legacy).
  async function confirmDbAuth() {
    const mode = dbMode;
    const password = dbPassword;
    dbModalOpen = false;
    dbMode = "";
    dbPassword = "";
    if (mode === "export") await exportDatabase(password);
    else if (mode === "import") await runImportDatabase(password);
  }

  function cancelDbAuth() {
    dbModalOpen = false;
    dbMode = "";
    dbPassword = "";
    pendingImportFile = null;
  }

  onMount(() => {
    req("/api/yur/alerts")
      .then((d) => (scannerRunning = !!d.scannerRunning))
      .catch(() => {});
  });
</script>

<section class="yr-panel" aria-label="Single Sign-On">
  <button
    type="button" class="collapse-head" aria-expanded={ssoExpanded}
    onclick={() => (ssoExpanded = !ssoExpanded)}
  >
    <Icon name="lock" size={18} />
    <span class="collapse-title">Single Sign-On (SSO)</span>
    <span class="yr-spacer"></span>
    <span class="yr-small">{ssoSubtitle}</span>
    <span class="chev" class:open={ssoExpanded}><Icon name="expand_more" size={18} /></span>
  </button>

  {#if ssoExpanded}
    <div class="tab-row" role="tablist" aria-label="Protokol SSO">
      <button type="button" role="tab" aria-selected={ssoTab === "saml"} class="tab-btn yr-transition" class:on={ssoTab === "saml"} onclick={() => (ssoTab = "saml")}>
        SAML 2.0
      </button>
      <button type="button" role="tab" aria-selected={ssoTab === "oidc"} class="tab-btn yr-transition" class:on={ssoTab === "oidc"} onclick={() => (ssoTab = "oidc")}>
        OIDC
      </button>
    </div>

    <div class="yr-field">
      <span class="yr-label">Auth Mode</span>
      <div class="tab-row" role="radiogroup" aria-label="Auth Mode">
        <button type="button" role="radio" aria-checked={authMode === "password"} class="tab-btn yr-transition" class:on={authMode === "password"} onclick={() => (authMode = "password")}>
          Password only
        </button>
        <button
          type="button" role="radio"
          aria-checked={["sso", "saml", "oidc"].includes(authMode)}
          class="tab-btn yr-transition" class:on={["sso", "saml", "oidc"].includes(authMode)}
          onclick={() => (authMode = "sso")}
        >
          {ssoTab === "oidc" ? "OIDC" : "SAML"}/OIDC only
        </button>
        <button type="button" role="radio" aria-checked={authMode === "both"} class="tab-btn yr-transition" class:on={authMode === "both"} onclick={() => (authMode = "both")}>
          Both
        </button>
      </div>
      {#if ["sso", "saml", "oidc"].includes(authMode)}
        <div class="yr-notice warn" role="alert">
          <Icon name="warning" size={16} />
          <p>SSO-only aktif: login password dinonaktifkan sampai mode ini diganti.</p>
        </div>
      {:else if authMode === "both"}
        <div class="yr-notice warn" role="alert">
          <Icon name="info" size={16} />
          <p>Password dan SSO sama-sama bisa dipakai login.</p>
        </div>
      {/if}
    </div>

    {#if ssoTab === "oidc"}
      <div class="yr-form-grid">
        <div class="yr-field">
          <label for="sso-oidc-issuer">URL Issuer</label>
          <input id="sso-oidc-issuer" class="yr-input" type="text" placeholder="https://auth.example.com/application/o/yurrouter/" bind:value={oidc.oidcIssuerUrl} />
        </div>
        <div class="yr-field">
          <label for="sso-oidc-client">Client ID</label>
          <input id="sso-oidc-client" class="yr-input" type="text" placeholder="yurrouter-dashboard" bind:value={oidc.oidcClientId} />
        </div>
        <div class="yr-field">
          <label for="sso-oidc-secret">Rahasia Klien</label>
          <input
            id="sso-oidc-secret" class="yr-input" type="password" autocomplete="new-password"
            placeholder="Kosongkan untuk mempertahankan rahasia yang ada" bind:value={oidcClientSecret}
          />
          <span class="yr-hint">Write-only — secret tersimpan tidak pernah ditampilkan lagi.</span>
        </div>
        <div class="yr-field">
          <label for="sso-oidc-scopes">Scope</label>
          <input id="sso-oidc-scopes" class="yr-input" type="text" bind:value={oidc.oidcScopes} />
        </div>
        <div class="yr-field">
          <label for="sso-oidc-label">Label Tombol Login</label>
          <input id="sso-oidc-label" class="yr-input" type="text" bind:value={oidc.oidcLoginLabel} />
        </div>
        <div class="yr-field">
          <span class="yr-label">URI Pengalihan</span>
          <span class="mono-box"><code>{oidcRedirectUri}</code></span>
        </div>
      </div>
      <div class="yr-form-actions">
        <button type="button" class="yr-btn primary yr-transition" disabled={ssoBusy} onclick={saveOidc}>
          {ssoBusy ? "Menyimpan…" : "Simpan pengaturan OIDC"}
        </button>
        <button type="button" class="yr-btn ghost yr-transition" disabled={ssoBusy} onclick={testOidc}>
          Test connection
        </button>
      </div>
    {:else}
      <div class="sub-box">
        <button type="button" class="collapse-head small" aria-expanded={samlGuideOpen} onclick={() => (samlGuideOpen = !samlGuideOpen)}>
          <span class="collapse-title">Panduan setup SAML</span>
          <span class="yr-spacer"></span>
          <span class="chev" class:open={samlGuideOpen}><Icon name="expand_more" size={16} /></span>
        </button>
        {#if samlGuideOpen}
          <div class="guide">
            <p><strong>Nilai SP yang wajib diisi di IdP:</strong></p>
            <ul>
              <li>ACS URL: <code>{samlAcsUrl}</code></li>
              <li>ID Entitas SP / Audiens: <code>{saml.samlIssuer || "urn:yurrouter:sp"}</code></li>
              <li>NameID Format: EmailAddress (atau Unspecified)</li>
            </ul>
            <p><strong>AWS IAM Identity Center:</strong> tambah aplikasi SAML kustom, isi ACS URL + Audience di atas, unduh metadata IdP lalu impor di bawah.</p>
            <p><strong>Microsoft Entra ID:</strong> Enterprise app → SAML → Basic SAML Configuration: Identifier = SP Entity ID, Reply URL = ACS URL; unduh Federation Metadata XML lalu impor.</p>
            <p><strong>Okta / Auth0:</strong> buat aplikasi SAML, isi ACS URL + Audience, lalu impor metadata atau salin SSO URL + sertifikat X.509.</p>
            <p><strong>Keycloak / Authentik:</strong> buat client/provider SAML dengan ACS URL di atas, ekspor metadata IdP lalu impor.</p>
            <div class="inline-row">
              <span class="yr-small">ACS Callback URL</span>
              <code class="break">{samlAcsUrl}</code>
              <button type="button" class="yr-btn ghost small yr-transition" onclick={() => copyText(samlAcsUrl)}>
                <Icon name={copied ? "check" : "content_copy"} size={13} /> Copy
              </button>
            </div>
            <div class="inline-row">
              <span class="yr-small">SP XML Metadata</span>
              <code class="break">{samlMetadataUrl}</code>
              <a class="yr-btn ghost small yr-transition" href={samlMetadataUrl} download="yurrouter-sp-metadata.xml">
                <Icon name="download" size={13} /> Download XML
              </a>
            </div>
          </div>
        {/if}
      </div>

      <div class="yr-form-grid">
        <div class="yr-field">
          <label for="sso-saml-entry">URL Layanan Single Sign-On</label>
          <input id="sso-saml-entry" class="yr-input" type="text" placeholder="https://idp.example.com/saml/sso" bind:value={saml.samlEntryPoint} />
        </div>
        <div class="yr-field">
          <label for="sso-saml-issuer">ID Entitas SP / Audiens</label>
          <input id="sso-saml-issuer" class="yr-input" type="text" bind:value={saml.samlIssuer} />
        </div>
        <div class="yr-field">
          <label for="sso-saml-label">Label Tombol Login</label>
          <input id="sso-saml-label" class="yr-input" type="text" bind:value={saml.samlLoginLabel} />
        </div>
        <div class="yr-field">
          <label for="sso-saml-email">Atribut Klaim Email</label>
          <input id="sso-saml-email" class="yr-input" type="text" bind:value={saml.samlAttributeEmail} />
        </div>
        <div class="yr-field">
          <label for="sso-saml-name">Klaim Nama Tampilan</label>
          <input id="sso-saml-name" class="yr-input" type="text" bind:value={saml.samlAttributeName} />
        </div>
      </div>
      <div class="yr-field">
        <label for="sso-saml-cert">Sertifikat X.509 IdP</label>
        <textarea id="sso-saml-cert" class="yr-textarea mono" rows="5" placeholder="-----BEGIN CERTIFICATE-----" bind:value={saml.samlCert}></textarea>
      </div>
      <div class="inline-row">
        <label class="yr-btn ghost yr-transition file-btn">
          <Icon name="upload_file" size={14} /> Impor metadata IdP (.xml)
          <input type="file" accept=".xml,application/xml,text/xml" class="sr-only" onchange={importSamlMetadata} />
        </label>
        <label class="yr-btn ghost yr-transition file-btn">
          <Icon name="upload_file" size={14} /> Upload sertifikat
          <input type="file" accept=".crt,.pem,.cer,text/plain" class="sr-only" onchange={importSamlCert} />
        </label>
      </div>
      <div class="yr-form-actions">
        <button type="button" class="yr-btn primary yr-transition" disabled={ssoBusy} onclick={() => saveSaml()}>
          {ssoBusy ? "Menyimpan…" : "Simpan pengaturan SAML"}
        </button>
        <button type="button" class="yr-btn ghost yr-transition" disabled={ssoBusy} onclick={testSaml}>
          Uji pengaturan SAML
        </button>
      </div>
    {/if}

    {#if ssoMessage}
      <p class="form-note" class:bad={!ssoMessage.ok} role="status">{ssoMessage.text}</p>
    {/if}
  {/if}
</section>

<section class="yr-panel" aria-label="Target alert">
  <div class="yr-panel-head">
    <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
      <Icon name="notifications" size={16} />
    </span>
    <h2>Target alert</h2>
    <span class="yr-tag {alertsFlagOn ? 'ok' : 'warn'}">
      {alertsFlagOn ? "Pengiriman aktif" : "Flag mati"}
    </span>
  </div>
  <p class="yr-small">
    Alert dikirim ke semua target aktif (Telegram, Discord, Slack, generic webhook).
    Event kosong berarti semua event.
  </p>
  {#if !alertsFlagOn}
    <div class="yr-notice warn" role="alert">
      <Icon name="warning" size={16} />
      <p>
        Flag telegramAlerts mati — target tetap bisa diatur, tapi pengiriman dan scanner
        belum jalan sampai flag dinyalakan.
      </p>
    </div>
  {/if}

  {#if targets.length === 0}
    <p class="yr-small">Belum ada target alert.</p>
  {:else}
    <ul class="yr-list">
      {#each targets as t, i (i)}
        <li class="yr-list-row">
          <span class="yr-list-main">
            <strong>
              {t.type === "telegram" ? `Telegram · chat ${t.chatId || "—"}` : `${t.type} · ${t.url || "—"}`}
            </strong>
            <span class="yr-small">
              {t.events?.length ? `${t.events.length} event` : "semua event"}
              {#if t.botTokenConfigured} · token tersimpan{/if}
              {#if t.secretConfigured} · secret tersimpan{/if}
            </span>
          </span>
          <label class="switch-row" title={t.enabled === false ? "Nonaktif" : "Aktif"}>
            <input
              type="checkbox" checked={t.enabled !== false} disabled={alertLoading}
              aria-label="Target {i + 1} aktif"
              onchange={(e) => saveTargets(targets.map((x, j) => (j === i ? { ...x, enabled: e.currentTarget.checked } : x)))}
            />
          </label>
          <button type="button" class="yr-btn ghost small yr-transition" disabled={alertLoading} onclick={() => openAlertForm(i)}>
            <Icon name="edit" size={13} /> Edit
          </button>
          <button
            type="button" class="yr-btn ghost small yr-transition" disabled={alertLoading}
            onclick={() => saveTargets(targets.filter((_, j) => j !== i))}
          >
            <Icon name="delete" size={13} /> Hapus
          </button>
        </li>
      {/each}
    </ul>
  {/if}

  {#if alertForm}
    <div class="sub-box">
      <p class="sub-title">{editingIndex === -1 ? "Tambah target" : "Edit target"}</p>
      <div class="yr-form-grid">
        <div class="yr-field">
          <label for="alert-type">Jenis</label>
          <select id="alert-type" class="yr-select" bind:value={alertForm.type}>
            {#each ALERT_TYPES as t (t.id)}<option value={t.id}>{t.label}</option>{/each}
          </select>
        </div>
        {#if alertForm.type === "telegram"}
          <div class="yr-field">
            <label for="alert-token">Bot token</label>
            <input
              id="alert-token" class="yr-input" type="password" autocomplete="new-password"
              placeholder={editingIndex >= 0 && targets[editingIndex]?.botTokenConfigured
                ? "Sudah tersimpan — kosongkan untuk memakai yang lama"
                : "123456:ABC-…"}
              bind:value={alertForm.botToken}
            />
          </div>
          <div class="yr-field">
            <label for="alert-chat">Chat ID</label>
            <input id="alert-chat" class="yr-input" type="text" bind:value={alertForm.chatId} />
          </div>
        {:else}
          <div class="yr-field">
            <label for="alert-url">URL webhook</label>
            <input id="alert-url" class="yr-input" type="text" placeholder="https://…" bind:value={alertForm.url} />
          </div>
        {/if}
        <div class="yr-field">
          <label for="alert-secret">Secret HMAC (opsional)</label>
          <input
            id="alert-secret" class="yr-input" type="password" autocomplete="new-password"
            placeholder={editingIndex >= 0 && targets[editingIndex]?.secretConfigured
              ? "Sudah tersimpan — kosongkan untuk memakai yang lama"
              : "Opsional"}
            bind:value={alertForm.secret}
          />
        </div>
      </div>
      <div class="yr-field">
        <span class="yr-label">Event{alertForm.events.length === 0 ? " (semua)" : ` (${alertForm.events.length})`}</span>
        <div class="chip-row">
          {#each ALERT_EVENTS as event (event)}
            {@const on = alertForm.events.length === 0 || alertForm.events.includes(event)}
            <button type="button" class="event-chip yr-transition" class:on aria-pressed={on} onclick={() => toggleAlertEvent(event)}>
              {event}
            </button>
          {/each}
        </div>
      </div>
      <label class="check-row">
        <input type="checkbox" bind:checked={alertForm.enabled} />
        <span>Target aktif</span>
      </label>
      <div class="yr-form-actions">
        <button type="button" class="yr-btn primary yr-transition" disabled={alertLoading} onclick={submitAlertForm}>
          Simpan target
        </button>
        <button type="button" class="yr-btn ghost yr-transition" onclick={closeAlertForm}>Batal</button>
      </div>
    </div>
  {:else}
    <div class="yr-form-actions">
      <button type="button" class="yr-btn ghost yr-transition" disabled={alertLoading} onclick={() => openAlertForm(-1)}>
        <Icon name="add" size={14} /> Tambah target
      </button>
      <button
        type="button" class="yr-btn ghost yr-transition"
        disabled={alertLoading || !alertsFlagOn || targets.length === 0} onclick={testAlerts}
      >
        Uji alert
      </button>
      <button
        type="button" class="yr-btn ghost yr-transition"
        disabled={alertLoading || !alertsFlagOn} onclick={scanAlerts}
      >
        Scan sekarang
      </button>
    </div>
  {/if}

  {#if findings.length > 0}
    <ul class="yr-list">
      {#each findings as f, i (i)}
        <li class="yr-list-row"><span class="yr-list-main">{f.title}</span></li>
      {/each}
    </ul>
  {/if}

  <label class="check-row">
    <input
      type="checkbox" checked={scannerEnabled} disabled={alertLoading}
      onchange={(e) => toggleScanner(e.currentTarget.checked)}
    />
    <span>
      Scanner latar (API key kedaluwarsa + lonjakan error, cek tiap 5 menit)
      <span class="yr-hint">
        Status: {scannerRunning ? "sedang berjalan" : "tidak berjalan"}.
      </span>
    </span>
  </label>

  {#if alertMessage}
    <p class="form-note" class:bad={!alertMessage.ok} role="status">{alertMessage.text}</p>
  {/if}
</section>

<section class="yr-panel" aria-label="Database">
  <div class="yr-panel-head">
    <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
      <Icon name="download" size={16} />
    </span>
    <h2>Database</h2>
  </div>
  <p class="yr-small">
    Lokasi database: <code>~/.yurrouter/db/data.sqlite</code>. Backup JSON plaintext
    (tidak terenkripsi — perlakukan seperti kredensial; untuk berkas terenkripsi pakai
    Backup Terenkripsi di atas). Ekspor dan impor meminta kata sandi saat ini; impor
    menimpa database dengan isi berkas backup.
  </p>
  <div class="yr-form-actions">
    <button
      type="button" class="yr-btn primary yr-transition" disabled={dbBusy}
      onclick={() => { dbPassword = ""; dbMode = "export"; dbModalOpen = true; }}
    >
      <Icon name="download" size={14} /> {dbBusy ? "Memproses…" : "Download Backup"}
    </button>
    <button
      type="button" class="yr-btn ghost yr-transition" disabled={dbBusy}
      onclick={() => dbImportInput?.click()}
    >
      <Icon name="upload_file" size={14} /> Import Backup
    </button>
    <input
      bind:this={dbImportInput} type="file" accept="application/json,.json"
      class="sr-only" onchange={handleImportDatabase}
    />
  </div>
  {#if dbMessage}
    <p class="form-note" class:bad={!dbMessage.ok} role="status">{dbMessage.text}</p>
  {/if}
</section>

{#if dbModalOpen}
  <div class="yr-modal-backdrop" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) cancelDbAuth(); }}>
    <div class="yr-modal" role="dialog" aria-modal="true" aria-labelledby="db-auth-title">
      <h2 id="db-auth-title">Konfirmasi kata sandi</h2>
      <p>
        Masukkan kata sandi saat ini untuk {dbMode === "export" ? "mengekspor" : "mengimpor"}
        database.{#if dbMode === "import" && pendingImportFile}
          Berkas: <code>{pendingImportFile.name}</code> — isinya menimpa database sekarang.{/if}
      </p>
      <div class="yr-field">
        <label for="db-auth-password">Kata sandi</label>
        <input
          id="db-auth-password" class="yr-input" type="password" autocomplete="current-password"
          placeholder="Kata sandi saat ini"
          bind:value={dbPassword}
          onkeydown={(e) => { if (e.key === "Enter" && dbPassword) confirmDbAuth(); }}
        />
      </div>
      <div class="yr-modal-actions">
        <button
          type="button" class="yr-btn ghost yr-transition" disabled={dbBusy}
          onclick={cancelDbAuth}
        >
          Batal
        </button>
        <button type="button" class="yr-btn primary yr-transition" disabled={!dbPassword || dbBusy} onclick={confirmDbAuth}>
          {dbMode === "export" ? "Download Backup" : "Import Backup"}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .collapse-head {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    text-align: left;
    color: var(--color-text-main);
    min-width: 0;
    flex-wrap: wrap;
  }
  .collapse-head.small {
    font-size: 13.5px;
  }
  .collapse-title {
    font-weight: 650;
    font-size: 15px;
  }
  .collapse-head.small .collapse-title {
    font-size: 13.5px;
  }
  .chev {
    display: inline-flex;
    transition: transform 0.18s ease;
    flex-shrink: 0;
  }
  .chev.open {
    transform: rotate(180deg);
  }
  .tab-row {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
    margin: 14px 0 4px;
  }
  .tab-btn {
    padding: 7px 13px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-pill);
    background: var(--color-bg);
    color: var(--color-text-muted);
    font-size: 13px;
  }
  .tab-btn.on {
    border-color: var(--color-brand-500);
    color: var(--color-text-main);
    font-weight: 650;
  }
  .mono-box {
    display: block;
    padding: 9px 12px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    overflow-wrap: anywhere;
  }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
  }
  .sub-box {
    margin-top: 14px;
    padding: 13px 15px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    min-width: 0;
  }
  .sub-title {
    margin: 0 0 10px;
    font-weight: 650;
    font-size: 13.5px;
  }
  .guide {
    font-size: 13px;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }
  .guide ul {
    padding-left: 18px;
  }
  .inline-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 10px;
    min-width: 0;
  }
  .break {
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .file-btn {
    cursor: pointer;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    overflow: hidden;
  }
  .chip-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .event-chip {
    padding: 5px 10px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-pill);
    background: var(--color-surface);
    color: var(--color-text-muted);
    font-size: 11.5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .event-chip.on {
    border-color: var(--color-brand-500);
    color: var(--color-text-main);
    font-weight: 600;
  }
  .check-row {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    margin-top: 14px;
    font-size: 13.5px;
    cursor: pointer;
  }
  .check-row input {
    margin-top: 2px;
    flex-shrink: 0;
  }
  .check-row .yr-hint {
    display: block;
  }
  .switch-row {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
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
  code {
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .yr-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 18px;
    background: rgba(0, 0, 0, 0.45);
  }
  .yr-modal {
    width: min(420px, 100%);
    padding: 20px;
    border-radius: var(--yr-radius-lg, 16px);
    background: var(--color-surface);
    color: var(--color-text-main);
    box-shadow: 0 18px 50px rgba(0, 0, 0, 0.28);
  }
  .yr-modal h2 {
    margin: 0 0 8px;
    font-size: 17px;
  }
  .yr-modal p {
    margin: 0 0 14px;
    font-size: 13.5px;
    color: var(--color-text-muted);
  }
  .yr-modal-actions {
    display: flex;
    justify-content: flex-end;
    gap: 9px;
    margin-top: 16px;
    flex-wrap: wrap;
  }
</style>
