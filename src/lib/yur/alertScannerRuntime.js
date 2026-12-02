// YurRouter Fase B — runtime scanner alert latar.
//
// alerts.js menyediakan logika murni (scanAlertConditions/runAlertScan);
// modul ini yang memasangnya ke data nyata + timer berkala. Scanner
// hanya jalan bila DUA gerbang menyala: flag telegramAlerts (Settings
// atau env) DAN settings.alertScannerEnabled (toggle di kartu Alert).
// ensureAlertScanner(settings) idempoten — dipanggil sesudah PATCH
// /api/settings dan dari GET/POST /api/yur/alerts supaya keadaan timer
// selalu mengikuti config terakhir tanpa restart. Tiap tick membaca
// settings segar, jadi target/flag yang berubah langsung berlaku;
// tick yang menemukan gerbang mati menghentikan timer sendiri.

import { getSettings, getApiKeys, listNotifications } from "@/lib/db/index.js";
import { isEnabled } from "./featureFlags.js";
import {
  ALERT_SCAN_INTERVAL_MS,
  alertTargetsFromSettings,
  runAlertScan,
} from "./alerts.js";

/** Snapshot scanner dari DB (kunci + lonjakan error dari notifikasi). */
export async function alertScanSnapshot() {
  const [keys, notifs] = await Promise.all([
    getApiKeys().catch(() => []),
    listNotifications({ status: "active", limit: 200 }).catch(() => []),
  ]);
  const byProvider = new Map();
  for (const n of notifs || []) {
    if (!/error|dead|quota|rate|auth/i.test(String(n.kind || ""))) continue;
    const provider = n.provider || "unknown";
    byProvider.set(provider, (byProvider.get(provider) || 0) + 1);
  }
  return {
    keys: keys || [],
    errorRates: [...byProvider.entries()].map(([provider, errors]) => ({ provider, errors, total: errors })),
    update: null, // self-update YurRouter mati; tidak ada sumber versi eksternal
  };
}

let timer = null;

export function isAlertScannerRunning() {
  return timer !== null;
}

export function stopAlertScannerRuntime() {
  if (timer) clearInterval(timer);
  timer = null;
}

async function tick() {
  try {
    const settings = await getSettings().catch(() => null);
    if (!settings || settings.alertScannerEnabled !== true || !isEnabled("telegramAlerts")) {
      stopAlertScannerRuntime();
      return;
    }
    await runAlertScan({
      loadSnapshot: alertScanSnapshot,
      targets: alertTargetsFromSettings(settings),
    });
  } catch { /* scanner tidak boleh mengganggu proses utama */ }
}

/**
 * Samakan timer dengan config: nyala -> mulai (bila belum), mati ->
 * berhenti. Mengembalikan keadaan jalan sesudahnya.
 */
export function ensureAlertScanner(settings) {
  const shouldRun = settings?.alertScannerEnabled === true && isEnabled("telegramAlerts");
  if (!shouldRun) {
    stopAlertScannerRuntime();
    return false;
  }
  if (!timer) {
    timer = setInterval(tick, ALERT_SCAN_INTERVAL_MS);
    timer.unref?.();
  }
  return true;
}
