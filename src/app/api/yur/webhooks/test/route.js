// YurRouter Fase D (item 36) — endpoint uji webhook.
// POST: kirim satu event `webhook.test` ke URL webhook yang tersimpan
// (atau `url` di body, bila user mengetes sebelum menyimpan) dengan SATU
// percobaan sinkron — hasilnya dilaporkan apa adanya (status/error).
// SSRF guard jalan di deliverWebhookOnce: URL privat ditolak di sini
// sebelum ada koneksi keluar. Secret TIDAK PERNAH ditulis ke log.
// GET: config webhook yang aman ditampilkan (tanpa secret).

import { NextResponse } from "next/server";
import { getSettings } from "@/lib/db/index.js";
import { buildWebhookEvent, getWebhookConfig, WEBHOOK_EVENTS, WEBHOOK_EVENT_LABELS } from "@/lib/yur/webhookBus.js";
import { deliverWebhookOnce } from "@/lib/yur/webhookDispatch.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const config = await getWebhookConfig();
    return NextResponse.json({ ...config, allEvents: WEBHOOK_EVENTS, eventLabels: WEBHOOK_EVENT_LABELS });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat config webhook" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const settings = await getSettings();
    const url = String(body.url || settings.webhookUrl || "").trim();
    if (!url) {
      return NextResponse.json({ ok: false, error: "URL webhook belum diisi — simpan dulu di Settings" }, { status: 400 });
    }
    const payload = buildWebhookEvent({
      event: "webhook.test",
      kind: "test",
      title: "Uji webhook YurRouter",
      message: "Ini event uji dari YurRouter. Bila Anda menerima ini, webhook sudah terpasang benar.",
      status: "active",
      dedupKey: `webhook-test|${Date.now()}`,
    });
    const res = await deliverWebhookOnce(url, payload, { secret: settings.webhookSecret || "" });
    if (res.ok) {
      return NextResponse.json({ ok: true, status: res.status, event: payload.event });
    }
    return NextResponse.json({ ok: false, status: res.status ?? null, error: res.error || "Gagal mengirim webhook" }, { status: 502 });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e?.message || "Gagal mengirim webhook" }, { status: 500 });
  }
}
