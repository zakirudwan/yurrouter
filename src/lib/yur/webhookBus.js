// YurRouter Fase D (item 36) — SATU event bus untuk semua event YurRouter.
//
// Semua deteksi yang sudah ada mengalir lewat `emitYurEvent()`:
//  - modelHealth.notify() ......... model.<kind> (dead/quota/rate/auth/error)
//  - modelHealth.recordModelSuccess (pulih) ... model.recovered
//  - sampling.runSamplingProbe (palsu) ....... model.masking
//  - chat.js combo (semua anggota tidak sehat)  combo.troubled
//  - endpoint test ............................ webhook.test
//
// Bus ini hanya MENGANTREKAN ke webhookDispatch (fire-and-forget) —
// kegagalan baca settings / antrean tidak pernah menggagalkan request
// pengguna. Notifikasi in-app (DB) tetap jalan seperti biasa; webhook
// adalah saluran kedua, bukan pengganti.

import { getSettings } from "@/lib/db/index.js";
import { enqueueWebhookDelivery } from "./webhookDispatch.js";
import { alertTargetsFromSettings, dispatchAlerts } from "./alerts.js";

/** Semua event yang bisa dikirim webhook. */
export const WEBHOOK_EVENTS = [
  "model.dead",
  "model.quota_exhausted",
  "model.rate_limited",
  "model.auth_failed",
  "model.error",
  "model.recovered",
  "model.masking",
  "combo.troubled",
  "webhook.test",
];

/** Label event untuk UI pilihan event. */
export const WEBHOOK_EVENT_LABELS = {
  "model.dead": "Model mati (404)",
  "model.quota_exhausted": "Kuota habis",
  "model.rate_limited": "Kena rate limit",
  "model.auth_failed": "Auth gagal",
  "model.error": "Error model",
  "model.recovered": "Model pulih",
  "model.masking": "Masking terdeteksi (sampling)",
  "combo.troubled": "Combo bermasalah (semua anggota tidak sehat)",
  "webhook.test": "Uji webhook",
};

/**
 * Bentuk payload event (kontrak publik — jangan ubah field tanpa
 * memperbarui test + UI). `event` = nama event, `kind` = jenis notifikasi
 * asal (untuk model.* sama dengan suffix event; combo -> combo_troubled).
 */
export function buildWebhookEvent({ event, kind, provider = null, model = null, title = "", message = "", status = "active", dedupKey = null } = {}) {
  return {
    event,
    kind: kind || String(event || "").replace(".", "_"),
    provider: provider ?? null,
    model: model ?? null,
    title,
    message,
    status,
    dedupKey: dedupKey ?? null,
    timestamp: new Date().toISOString(),
  };
}

/** Apakah event ini termasuk dalam daftar yang dipilih user (kosong = semua). */
export function isEventSubscribed(event, webhookEvents) {
  if (!Array.isArray(webhookEvents) || webhookEvents.length === 0) return true;
  return webhookEvents.includes(event);
}

/**
 * Emit satu event YurRouter ke webhook (bila diaktifkan).
 * Fire-and-forget + fail-open: tidak pernah melempar.
 * @param {object} eventInput — argumen buildWebhookEvent.
 * @param {{ settings?: object }} opts — settings bisa di-inject (test / pemanggil yang sudah punya).
 * @returns {Promise<{sent: boolean, reason?: string}>}
 */
export async function emitYurEvent(eventInput, opts = {}) {
  try {
    const payload = buildWebhookEvent(eventInput);
    const settings = opts.settings ?? (await getSettings().catch(() => null));
    if (!settings) return { sent: false, reason: "disabled" };
    // Fase 3: alert multi-target (flag telegramAlerts) jalan independen
    // dari webhook generik lama. Target legacy TIDAK diikutkan di sini
    // supaya tidak dobel kirim — jalur lama di bawah yang mengurusnya.
    const alertTargets = alertTargetsFromSettings({ ...settings, webhookEnabled: false });
    if (alertTargets.length) {
      dispatchAlerts(payload, alertTargets).catch(() => {});
    }
    if (settings.webhookEnabled !== true) {
      return alertTargets.length
        ? { sent: true, reason: "alerts-only" }
        : { sent: false, reason: "disabled" };
    }
    const url = String(settings.webhookUrl || "").trim();
    if (!url) return { sent: false, reason: "no-url" };
    if (!isEventSubscribed(payload.event, settings.webhookEvents)) return { sent: false, reason: "unsubscribed" };
    const res = enqueueWebhookDelivery(url, payload, { secret: settings.webhookSecret || "" });
    return { sent: res.queued, reason: res.queued ? undefined : "queue-full" };
  } catch {
    return { sent: false, reason: "error" };
  }
}

/** Baca config webhook dari settings (dipakai endpoint test + UI). */
export async function getWebhookConfig() {
  const settings = await getSettings();
  return {
    enabled: settings.webhookEnabled === true,
    url: String(settings.webhookUrl || ""),
    secretConfigured: Boolean(settings.webhookSecret),
    events: Array.isArray(settings.webhookEvents) && settings.webhookEvents.length > 0
      ? settings.webhookEvents
      : [...WEBHOOK_EVENTS],
  };
}
