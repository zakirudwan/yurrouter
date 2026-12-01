// YurRouter Fase 6 — API Notifikasi (Fitur 7.2).
// GET: daftar + jumlah belum dibaca (dipakai lencana header).
// POST: dismiss satu / dismiss semua.

import { NextResponse } from "next/server";
import {
  listNotifications, countActiveNotifications, dismissNotification, dismissAllNotifications,
} from "@/lib/db/index.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [notifications, unreadCount] = await Promise.all([
      listNotifications({ limit: 100 }),
      countActiveNotifications(),
    ]);
    return NextResponse.json({ notifications, unreadCount });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat notifikasi" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    if (body.action === "dismiss-all") {
      await dismissAllNotifications();
      return NextResponse.json({ success: true });
    }
    if (body.action === "dismiss" && body.id) {
      await dismissNotification(Number(body.id));
      return NextResponse.json({ success: true });
    }
    return NextResponse.json({ error: "action tidak dikenal" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal mengubah notifikasi" }, { status: 500 });
  }
}
