import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { setSettingsFlags } from "../../yur/featureFlags.js";
import { recordAuditEvent } from "../../yur/securityLog.js";
import {
  normalizeYurShieldSettings,
  hasYurShieldSettingsPatch,
  validateYurShieldSettingsPatch,
} from "../../yur/yurshield/settings.js";

const DEFAULT_MITM_ROUTER_BASE = "http://localhost:20129";
const DEFAULT_HEADROOM_URL = process.env.HEADROOM_URL || "http://localhost:8787";

// pxpipeTimeoutMs: satu-satunya normalisasi server (jalur simpan
// updateSettings + jalur baca mergeWithDefaults, jadi GET settings,
// status PXPIPE, chat handler, dan hasil import/backup lama semua
// melihat nilai yang sama). Di luar 1000–120000 ms di-clamp; nilai
// bukan angka berhingga / <= 0 jatuh ke default 15000 (pola
// headroomTimeoutMs di UI: invalid = default, bukan diam-diam lolos).
export const PXPIPE_TIMEOUT_MIN_MS = 1000;
export const PXPIPE_TIMEOUT_MAX_MS = 120000;
export const PXPIPE_TIMEOUT_DEFAULT_MS = 15000;

export function clampPxpipeTimeoutMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return PXPIPE_TIMEOUT_DEFAULT_MS;
  }
  const rounded = Math.round(value);
  if (rounded <= 0) return PXPIPE_TIMEOUT_DEFAULT_MS;
  return Math.min(PXPIPE_TIMEOUT_MAX_MS, Math.max(PXPIPE_TIMEOUT_MIN_MS, rounded));
}

const DEFAULT_SETTINGS = {
  cloudEnabled: false,
  tunnelEnabled: false,
  tunnelUrl: "",
  tunnelProvider: "cloudflare",
  tailscaleEnabled: false,
  tailscaleUrl: "",
  stickyRoundRobinLimit: 5,
  fallbackStrategy: "round-robin",
  providerStrategies: {},
  providerModelSync: {},
  quotaVisibility: {},
  comboStrategy: "fallback",
  comboStickyRoundRobinLimit: 1,
  comboStrategies: {},
  capacityAdapter: {
    vision: { enabled: true, roundRobin: false, models: [] },
    pdf: { enabled: false, roundRobin: false, models: [] },
    audioInput: { enabled: true, roundRobin: false, models: [] },
    videoInput: { enabled: false, roundRobin: false, models: [] },
  },
  requireLogin: true,
  requireApiKey: true,
  tunnelDashboardAccess: true,
  authMode: "password",
  ssoType: "oidc",
  oidcIssuerUrl: "",
  oidcClientId: "",
  oidcClientSecret: "",
  oidcScopes: "openid profile email",
  oidcLoginLabel: "Sign in with OIDC",
  samlEntryPoint: "",
  samlIssuer: "urn:yurrouter:sp",
  samlCert: "",
  samlLoginLabel: "Sign in with SAML SSO",
  samlAttributeEmail: "email",
  samlAttributeName: "name",
  enableObservability: false,
  observabilityMaxRecords: 1000,
  observabilityBatchSize: 20,
  observabilityFlushIntervalMs: 5000,
  observabilityMaxJsonSize: 5,
  outboundProxyEnabled: false,
  outboundProxyUrl: "",
  outboundNoProxy: "",
  mitmRouterBaseUrl: DEFAULT_MITM_ROUTER_BASE,
  dnsToolEnabled: {},
  rtkEnabled: true,
  headroomEnabled: false,
  headroomUrl: DEFAULT_HEADROOM_URL,
  headroomCompressUserMessages: false,
  headroomTimeoutMs: 3000,
  cavemanEnabled: false,
  cavemanLevel: "full",
  ponytailEnabled: false,
  ponytailLevel: "full",
  // User-authored system prompt, injected independently of the built-in savers.
  customPromptEnabled: false,
  customPrompt: "",
  // Fase S (item 18): masking PII di proxy — opt-in, default MATI.
  // piiMaskingCustomPatterns: daftar literal (nama/alamat, maks 20) —
  // BUKAN NER; tiap pola maks 500 karakter.
  piiMaskingEnabled: false,
  piiMaskingCustomPatterns: [],
  // YurShield (Batch 2): strict + fail-closed, default ON. Legacy
  // piiMaskingEnabled di atas tetap default MATI; saat YurShield aktif,
  // legacy tidak dijalankan (satu mesin masking).
  // yurshieldAllowRawOverride SELALU false (tidak bisa diaktifkan).
  yurshieldEnabled: true,
  yurshieldMode: "strict",
  yurshieldProviderTrust: {},
  yurshieldContextBudget: { trusted: 0, unknown: 24000, bansos: 8000 },
  yurshieldBypassCache: true,
  yurshieldCanaryInject: false,
  yurshieldMinimizeContext: "off",
  yurshieldAllowRawOverride: false,
  // Fase D (item 36): webhook notifikasi — opt-in, default MATI.
  // webhookEvents kosong = semua event (lihat WEBHOOK_EVENTS di
  // src/lib/yur/webhookBus.js). webhookSecret TIDAK PERNAH dikembalikan
  // oleh GET /api/settings (hanya flag webhookSecretConfigured).
  webhookEnabled: false,
  webhookUrl: "",
  webhookSecret: "",
  webhookEvents: [],
  // Fase B: aktivasi flag fitur dari Settings (toggle per fitur).
  // Kosong = semua flag OFF; env YUR_FEATURE_* tetap menang bila terpasang.
  featureFlags: {},
  // Fase B: target alert multi-target (telegram/discord/slack/generic/
  // pushover/dingtalk/serverchan) + scanner latar berkala. Keduanya hanya
  // jalan bila flag telegramAlerts menyala; token/secret tidak pernah keluar API.
  alertTargets: [],
  alertScannerEnabled: false,
  // REA allow: replace built-in security-policy paragraphs with REA guidance.
  reaAllowEnabled: false,
  // PXPIPE aktif secara default: fail-open, hanya body format Claude di atas
  // pxpipeMinChars yang diubah jadi gambar, dan paketnya dipasang otomatis
  // saat boot (pxpipeAutoInstall). Nilai false yang tersimpan eksplisit
  // (user mematikan toggle di Token Saver / halaman PXPIPE) tetap dihormati —
  // default ini hanya berlaku bila kunci belum pernah disimpan.
  pxpipeEnabled: true,
  pxpipeAutoInstall: true,
  pxpipeMinChars: 25000,
  pxpipeTimeoutMs: 15000,
  // Per-provider user header overrides applied at dispatch: { [providerId]: { headers: {..} } }
  providerOverrides: {},
  // Persona scoped per model/provider/combo (prioritas combo >
  // provider > model): preset buatan operator + binding per scope.
  // Kosong = tidak ada persona scoped; flag "persona" (Pengaturan >
  // Fitur) tetap gerbang utama, default mati.
  persona: { presets: [], bindings: { combo: {}, provider: {}, model: {} }, globalExcludes: [] },
};

async function readRaw() {
  const db = await getAdapter();
  const row = db.get(`SELECT data FROM settings WHERE id = 1`);
  return row ? parseJson(row.data, {}) : {};
}

// Merge raw settings with defaults; backward-compat for missing keys
export function mergeWithDefaults(raw) {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  for (const [key, defVal] of Object.entries(DEFAULT_SETTINGS)) {
    if (merged[key] === undefined) {
      if (
        key === "outboundProxyEnabled" &&
        typeof merged.outboundProxyUrl === "string" &&
        merged.outboundProxyUrl.trim()
      ) {
        merged[key] = true;
      } else {
        merged[key] = defVal;
      }
    }
  }
  merged.pxpipeTimeoutMs = clampPxpipeTimeoutMs(merged.pxpipeTimeoutMs);
  // YurShield selalu dinormalisasi saat dibaca (fail-closed, allowRawOverride
  // dipaksa false walau data lama/import berisi true).
  Object.assign(merged, normalizeYurShieldSettings(merged));
  if (merged.capacityAdapter && typeof merged.capacityAdapter === "object") {
    for (const capKey of Object.keys(merged.capacityAdapter)) {
      const entry = merged.capacityAdapter[capKey];
      if (Array.isArray(entry?.models)) {
        entry.models = entry.models.map((m) =>
          m === "oc/mimo-v2.5-free" ? "oc/mimo-v2.6-flash-free" : m
        );
      }
    }
  }
  return merged;
}

export async function getSettings() {
  const raw = await readRaw();
  const merged = mergeWithDefaults(raw);
  // Segarkan cache flag lapis-settings (featureFlags.js) supaya
  // isEnabled() server mengikuti toggle Settings tanpa restart.
  setSettingsFlags(merged.featureFlags);
  return merged;
}

// Atomic read-merge-write inside transaction (prevents losing concurrent updates)
export async function updateSettings(updates) {
  // Normalisasi sebelum tulis: PATCH /api/settings dan pemanggil
  // internal mana pun tidak bisa menyimpan pxpipeTimeoutMs di luar
  // 1000–120000 (invalid = default 15000, eksplisit).
  const normalizedUpdates = { ...(updates || {}) };
  if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "pxpipeTimeoutMs")) {
    normalizedUpdates.pxpipeTimeoutMs = clampPxpipeTimeoutMs(normalizedUpdates.pxpipeTimeoutMs);
  }
  if (hasYurShieldSettingsPatch(normalizedUpdates)) {
    const { value, error } = validateYurShieldSettingsPatch(normalizedUpdates);
    if (error) throw new Error(error);
    Object.assign(normalizedUpdates, value);
  }
  const db = await getAdapter();
  let next;
  db.transaction(function () {
    const row = db.get(`SELECT data FROM settings WHERE id = 1`);
    const current = row ? parseJson(row.data, {}) : {};
    next = { ...current, ...normalizedUpdates };
    db.run(
      `INSERT INTO settings(id, data) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
      [stringifyJson(next)],
    );
  });
  const merged = mergeWithDefaults(next);
  setSettingsFlags(merged.featureFlags);
  // Audit field names only — values may carry secrets (OIDC/SAML/tunnel).
  const auditFields = Object.keys(normalizedUpdates).filter((k) => k !== "providerModelSync");
  if (auditFields.length) recordAuditEvent({ type: "settings.updated", actor: "dashboard", detail: { fields: auditFields } });
  return merged;
}

export async function isCloudEnabled() {
  const settings = await getSettings();
  return settings.cloudEnabled === true;
}

export async function getCloudUrl() {
  const settings = await getSettings();
  return (
    settings.cloudUrl ||
    process.env.CLOUD_URL ||
    process.env.NEXT_PUBLIC_CLOUD_URL ||
    ""
  );
}

export async function exportSettings() {
  return await readRaw();
}
