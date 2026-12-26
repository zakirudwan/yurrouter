import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import { applyOutboundProxyEnv, validateOutboundProxySettings, getOutboundProxyError } from "@/lib/network/outboundProxy";
import { resetComboRotation } from "open-sse/services/combo.js";
import { validateOidcSettingsPatch } from "@/lib/auth/oidc";
import { normalizeComboStrategies, normalizeFairshare, normalizePersonaSettings } from "@/lib/yur/pipelineSettings";
import { normalizeFeatureFlags, flagEnvOverrides, allFlags } from "@/lib/yur/featureFlags";
import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { revokeAllDashboardSessions, setDashboardAuthCookie } from "@/lib/auth/dashboardSession";
import { isLocalRequest } from "@/dashboardGuard";
import { SETTINGS_PROTECTED_KEYS, redactSettingsForResponse } from "@/lib/settingsSecrets";
import { isInsecureDefaultPassword } from "@/lib/auth/insecureDefaultPassword.js";
import {
  hasYurShieldSettingsPatch,
  validateYurShieldSettingsPatch,
} from "@/lib/yur/yurshield/settings.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const SETTINGS_RESPONSE_HEADERS = {
  "Cache-Control": "no-store"
};

// Secrets must never be mass-assigned from request body (CWE-915):
// satu konstanta bersama GET/PATCH/PROTECTED di settingsSecrets.js.


// Fase B: UI aktivasi flag butuh tahu flag mana terkunci env (toggle
// settings tidak berpengaruh) + keadaan efektif tiap flag.
function decorateFeatureFlags(safeSettings) {
  safeSettings.featureFlags = normalizeFeatureFlags(safeSettings.featureFlags);
  safeSettings.featureFlagEnv = flagEnvOverrides();
  safeSettings.featureFlagsEffective = allFlags({ storage: null });
  return safeSettings;
}

export async function GET() {
  try {
    const settings = await getSettings();
    const { safe: safeSettings, hasPassword } = redactSettingsForResponse(settings);
    // Init outbound gagal (legacy socks) fail-closed: terlihat di sini.
    safeSettings.outboundProxyError = getOutboundProxyError();

    const enableRequestLogs = process.env.ENABLE_REQUEST_LOGS === "true";
    const enableTranslator = process.env.ENABLE_TRANSLATOR === "true";
    
    return NextResponse.json({
      ...decorateFeatureFlags(safeSettings),
      enableRequestLogs,
      enableTranslator,
      hasPassword
    }, { headers: SETTINGS_RESPONSE_HEADERS });
  } catch (error) {
    console.log("Error getting settings:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function PATCH(request) {
  try {
    const body = await request.json();

    // Strip protected secrets before any internal handling sets them
    for (const key of SETTINGS_PROTECTED_KEYS) delete body[key];
    // PXPIPE spawn/install hanya lokal: remote tidak boleh menyalakan
    // pxpipeEnabled/pxpipeAutoInstall lewat settings (bypass local-only).
    if (Object.keys(body).some((k) => k.startsWith("pxpipe")) && !isLocalRequest(request)) {
      return NextResponse.json({ error: "Pengaturan PXPIPE hanya dari lokal" }, { status: 403 });
    }

    // If updating password, hash it
    if (body.newPassword) {
      // Placeholder publik tidak boleh jadi password tersimpan baru
      // (jalur takeover yang ditutup login remote): tolak sebelum hash.
      if (isInsecureDefaultPassword(body.newPassword)) {
        return NextResponse.json(
          { error: "Password tidak boleh password default (123456/CHANGEME/change-me). Pilih password lain." },
          { status: 400 },
        );
      }
      const settings = await getSettings();
      const currentHash = settings.password;

      // Verify current password if it exists
      if (currentHash) {
        if (!body.currentPassword) {
          return NextResponse.json({ error: "Current password required" }, { status: 400 });
        }
        const isValid = await bcrypt.compare(body.currentPassword, currentHash);
        if (!isValid) {
          return NextResponse.json({ error: "Invalid current password" }, { status: 401 });
        }
      } else {
        // First time setting password, no current password needed
        // Allow empty currentPassword or default "123456"
        if (body.currentPassword && body.currentPassword !== "123456") {
           return NextResponse.json({ error: "Invalid current password" }, { status: 401 });
        }
      }

      const salt = await bcrypt.genSalt(10);
      body.password = await bcrypt.hash(body.newPassword, salt);
      delete body.newPassword;
      delete body.currentPassword;
    }

    if (Object.prototype.hasOwnProperty.call(body, "oidcClientSecret")) {
      if (!body.oidcClientSecret || !String(body.oidcClientSecret).trim()) {
        delete body.oidcClientSecret;
      }
    }

    // Item 27b: validasi config OIDC sebelum disimpan — URL issuer yang
    // salah format dan aktivasi mode OIDC saja dengan config belum lengkap
    // ditolak dengan pesan yang jelas, bukan diam-diam tersimpan lalu gagal
    // misterius saat login (guard client-side di halaman profil bisa
    // dilewati lewat API langsung).
    {
      const storedSettings = await getSettings();
      const oidcError = validateOidcSettingsPatch(body, storedSettings);
      if (oidcError) {
        return NextResponse.json({ error: oidcError }, { status: 400 });
      }
    }

    // YurShield (Batch 2): validasi ketat sebelum disimpan.
    // yurshieldAllowRawOverride:true DITOLAK 400 — override selalu memakai
    // data bermask; peta trust dan context budget divalidasi di sini.
    if (hasYurShieldSettingsPatch(body)) {
      const { value, error } = validateYurShieldSettingsPatch(body);
      if (error) return NextResponse.json({ error }, { status: 400 });
      Object.assign(body, value);
    }

    // Fase D (item 36): validasi config webhook sebelum disimpan.
    // URL harus http(s) — SSRF guard penuh (resolve + cek IP) jalan saat
    // pengiriman/test, bukan di sini, supaya perubahan DNS tetap ketahuan.
    if (Object.prototype.hasOwnProperty.call(body, "webhookUrl")) {
      const url = String(body.webhookUrl || "").trim();
      if (url) {
        let parsed;
        try { parsed = new URL(url); } catch { parsed = null; }
        if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
          return NextResponse.json({ error: "webhookUrl harus http:// atau https://" }, { status: 400 });
        }
      }
      body.webhookUrl = url;
    }
    if (Object.prototype.hasOwnProperty.call(body, "webhookEvents")) {
      const { WEBHOOK_EVENTS } = await import("@/lib/yur/webhookBus.js");
      body.webhookEvents = Array.isArray(body.webhookEvents)
        ? [...new Set(body.webhookEvents.filter((e) => WEBHOOK_EVENTS.includes(e)))]
        : [];
    }
    if (Object.prototype.hasOwnProperty.call(body, "alertTargets")) {
      // UI mengirim bentuk redaksi (tanpa token/secret); merge menjaga
      // nilai tersimpan untuk target yang tidak diganti kredensialnya.
      const { mergeAlertTargets } = await import("@/lib/yur/alerts.js");
      const stored = await getSettings();
      body.alertTargets = mergeAlertTargets(body.alertTargets, stored.alertTargets);
    }
    // Fase B: aktivasi flag dari Settings — whitelist flag dikenal +
    // boolean saja. Env tetap menang bila terpasang (featureFlags.js).
    if (Object.prototype.hasOwnProperty.call(body, "featureFlags")) {
      body.featureFlags = normalizeFeatureFlags(body.featureFlags);
      // Flag terkunci env read-only: jangan simpan nilai settings-nya,
      // supaya tidak "hidup lagi" diam-diam saat env dicabut.
      for (const locked of Object.keys(flagEnvOverrides())) delete body.featureFlags[locked];
    }
    if (Object.prototype.hasOwnProperty.call(body, "alertScannerEnabled")) {
      body.alertScannerEnabled = body.alertScannerEnabled === true;
    }
    if (Object.prototype.hasOwnProperty.call(body, "webhookSecret")) {
      body.webhookSecret = String(body.webhookSecret || "");
    }

    if (Object.prototype.hasOwnProperty.call(body, "providerStrategies")) {
      const strategies = body.providerStrategies;
      if (!strategies || typeof strategies !== "object" || Array.isArray(strategies)) {
        return NextResponse.json({ error: "providerStrategies must be an object" }, { status: 400 });
      }
      for (const override of Object.values(strategies)) {
        if (!override || typeof override !== "object" || Array.isArray(override)) continue;
        if (override.retryDelayMs !== undefined) {
          const raw = Number(override.retryDelayMs);
          if (!Number.isFinite(raw) || raw < 1000 || raw > 3600000) {
            delete override.retryDelayMs;
          } else {
            override.retryDelayMs = Math.round(raw);
          }
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, "providerModelSync")) {
      const sync = body.providerModelSync;
      if (!sync || typeof sync !== "object" || Array.isArray(sync)) {
        return NextResponse.json({ error: "providerModelSync must be an object" }, { status: 400 });
      }
      for (const config of Object.values(sync)) {
        if (!config || typeof config !== "object" || Array.isArray(config)) continue;
        for (const key of ["autoFetch", "autoSync", "autoHideFailed"]) {
          if (config[key] !== undefined) config[key] = config[key] === true;
        }
      }
    }

    // Pipeline per combo + fairshare: normalisasi whitelist sebelum
    // disimpan (schema guardrails rusak ditolak di sini, bukan diam-diam
    // gagal saat request). Flag env tetap gerbang utama, default OFF —
    // menyimpan config ini tidak menyalakan fitur apa pun.
    if (Object.prototype.hasOwnProperty.call(body, "comboStrategies")) {
      const { value, error } = normalizeComboStrategies(body.comboStrategies);
      if (error) return NextResponse.json({ error }, { status: 400 });
      body.comboStrategies = value;
    }
    if (Object.prototype.hasOwnProperty.call(body, "fairshare")) {
      const { value, error } = normalizeFairshare(body.fairshare);
      if (error) return NextResponse.json({ error }, { status: 400 });
      body.fairshare = value;
    }
    // Persona scoped per model/provider/combo: normalisasi whitelist
    // yang sama (preset/binding rusak dibuang, bentuk salah ditolak).
    // Menyimpan config tidak menyalakan apa pun — flag persona di
    // Pengaturan > Fitur tetap gerbangnya.
    if (Object.prototype.hasOwnProperty.call(body, "persona")) {
      const { value, error } = normalizePersonaSettings(body.persona);
      if (error) return NextResponse.json({ error }, { status: 400 });
      body.persona = value;
    }

    // Outbound proxy: validasi skema konfigurasi EFEKTIF (patch di
    // atas tersimpan) SEBELUM disimpan — socks5h/socks4 legacy yang
    // di-enable atau URL tak didukung saat enabled ditolak 400,
    // bukan tersimpan lalu throw saat apply/restart berikutnya.
    if (
      Object.prototype.hasOwnProperty.call(body, "outboundProxyEnabled") ||
      Object.prototype.hasOwnProperty.call(body, "outboundProxyUrl") ||
      Object.prototype.hasOwnProperty.call(body, "outboundNoProxy")
    ) {
      const stored = await getSettings();
      const outboundError = validateOutboundProxySettings({
        outboundProxyEnabled: Object.prototype.hasOwnProperty.call(body, "outboundProxyEnabled")
          ? body.outboundProxyEnabled : stored.outboundProxyEnabled,
        outboundProxyUrl: Object.prototype.hasOwnProperty.call(body, "outboundProxyUrl")
          ? body.outboundProxyUrl : stored.outboundProxyUrl,
      });
      if (outboundError) {
        return NextResponse.json({ error: outboundError }, { status: 400 });
      }
    }

    const passwordRotated = !!body.password;
    const settings = await updateSettings(body);
    if (passwordRotated) {
      // 9RouterX #257: rotasi password mencabut semua sesi lama; sesi ini diterbitkan ulang.
      await revokeAllDashboardSessions();
      await setDashboardAuthCookie(await cookies(), request, {});
    }

    // Fase B: timer scanner alert mengikuti config terbaru (flag
    // telegramAlerts + alertScannerEnabled) tanpa restart.
    if (
      Object.prototype.hasOwnProperty.call(body, "alertScannerEnabled") ||
      Object.prototype.hasOwnProperty.call(body, "featureFlags") ||
      Object.prototype.hasOwnProperty.call(body, "alertTargets")
    ) {
      import("@/lib/yur/alertScannerRuntime.js")
        .then(({ ensureAlertScanner }) => ensureAlertScanner(settings))
        .catch((error) => console.warn("[AlertScanner] settings update failed:", error.message));
    }

    // Apply outbound proxy settings immediately (no restart required)
    if (
      Object.prototype.hasOwnProperty.call(body, "outboundProxyEnabled") ||
      Object.prototype.hasOwnProperty.call(body, "outboundProxyUrl") ||
      Object.prototype.hasOwnProperty.call(body, "outboundNoProxy")
    ) {
      applyOutboundProxyEnv(settings);
    }

    // Invalidate combo rotation state when strategy settings change
    if (
      Object.prototype.hasOwnProperty.call(body, "comboStrategy") ||
      Object.prototype.hasOwnProperty.call(body, "comboStickyRoundRobinLimit") ||
      Object.prototype.hasOwnProperty.call(body, "comboStrategies")
    ) {
      resetComboRotation();
    }

    if (
      Object.prototype.hasOwnProperty.call(body, "claudeAutoPing") ||
      Object.prototype.hasOwnProperty.call(body, "codexAutoPing")
    ) {
      // Keep the scheduler absent when no account opted in; load its provider graph only on demand.
      import("@/shared/services/quotaAutoPing")
        .then(({ configureQuotaAutoPing }) => {
          configureQuotaAutoPing(settings);
        })
        .catch((error) => console.warn("[AutoPing] settings update failed:", error.message));
    }

    const { safe: safeSettings } = redactSettingsForResponse(settings);
    safeSettings.outboundProxyError = getOutboundProxyError();
    return NextResponse.json(decorateFeatureFlags(safeSettings), { headers: SETTINGS_RESPONSE_HEADERS });
  } catch (error) {
    console.log("Error updating settings:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
