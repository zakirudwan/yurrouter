// YurRouter Fase 3 (kandidat 2) — alert multi-target.
// GET: target terkonfigurasi (token/secret diredaksi) + keadaan flag.
// POST {action:"test"}: kirim test.ping ke semua target (tanpa dedupe).
// POST {action:"scan"}: satu putaran scanner (kunci kedaluwarsa, lonjakan
// error dari notifikasi aktif, update — self-update YurRouter mati, jadi
// sumber update kosong sampai ada sumber versi eksternal).
// Konfigurasi target disimpan di settings.alertTargets (array
// {type,url|botToken+chatId,enabled,events}) lewat PATCH /api/settings.
// Auth: sesi dashboard penuh (authorizeTrafficInspector), flag mati -> 503
// untuk POST; GET tetap menjawab supaya UI bisa menampilkan keadaan.

import { NextResponse } from "next/server";
import { getSettings, getApiKeys, listNotifications } from "@/lib/db/index.js";
import { authorizeTrafficInspector } from "@/lib/yur/trafficInspector";
import { isEnabled } from "@/lib/yur/featureFlags.js";
import {
  alertTargetsFromSettings, redactAlertTarget, dispatchAlerts,
  runAlertScan, createAlertDeduper, ALERT_TARGET_TYPES,
} from "@/lib/yur/alerts.js";
import { recordAuditEvent } from "@/lib/yur/securityLog.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function snapshot() {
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
    update: null,
  };
}

export async function GET(request) {
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const settings = await getSettings();
  return NextResponse.json({
    enabled: isEnabled("telegramAlerts"),
    targetTypes: ALERT_TARGET_TYPES,
    targets: alertTargetsFromSettings(settings).map(redactAlertTarget).filter(Boolean),
  });
}

export async function POST(request) {
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!isEnabled("telegramAlerts")) {
    return NextResponse.json({ error: "Alert multi-target nonaktif (flag telegramAlerts)" }, { status: 503 });
  }
  const body = await request.json().catch(() => ({}));
  const settings = await getSettings();
  const targets = alertTargetsFromSettings(settings);
  if (body.action === "test") {
    const res = await dispatchAlerts(
      { type: "test.ping", title: "Uji alert YurRouter", body: "Bila Anda menerima ini, target alert sudah terpasang benar.", severity: "info" },
      targets,
      { deduper: createAlertDeduper(0) }
    );
    recordAuditEvent({ type: "alerts.test", actor: "dashboard", detail: { sent: res.sent } });
    return NextResponse.json({ ok: res.sent > 0, ...res });
  }
  if (body.action === "scan") {
    const res = await runAlertScan({ loadSnapshot: snapshot, targets });
    return NextResponse.json({ ok: true, findings: res.findings, dispatched: res.dispatched });
  }
  return NextResponse.json({ error: "action harus test atau scan" }, { status: 400 });
}
