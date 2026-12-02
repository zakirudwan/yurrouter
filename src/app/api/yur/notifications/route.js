// YurRouter Fase 6 — API Notifikasi (Fitur 7.2).
// GET: daftar + jumlah belum dibaca (dipakai lencana header).
// POST: dismiss satu / dismiss semua / create (Fase A: ringkasan uji
// semua model disimpan di server supaya persisten lintas origin dan
// perangkat, bukan cuma localStorage tab yang menjalankan uji).

import { NextResponse } from "next/server";
import {
  listNotifications, countActiveNotifications, dismissNotification, dismissAllNotifications,
  createNotification,
} from "@/lib/db/index.js";

// Kind yang boleh dibuat dari klien dashboard. Kind internal server
// (masking, recovered, combo_troubled, ...) sengaja TIDAK diterima di
// sini supaya klien tidak bisa memalsukan notifikasi kesehatan model.
const CLIENT_KINDS = new Set(["success", "error", "warning", "info"]);
const TITLE_MAX = 200;
const MESSAGE_MAX = 1000;
const PROVIDER_MAX = 128;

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
    if (body.action === "create") {
      const kind = typeof body.kind === "string" ? body.kind : "info";
      const title = typeof body.title === "string" ? body.title.trim().slice(0, TITLE_MAX) : "";
      const message = typeof body.message === "string" ? body.message.trim().slice(0, MESSAGE_MAX) : "";
      // provider = id provider asal notifikasi; panel memakainya untuk
      // tautan ke halaman provider (tidak ada kolom href di skema).
      const provider = typeof body.provider === "string" && body.provider.trim()
        ? body.provider.trim().slice(0, PROVIDER_MAX)
        : null;
      if (!CLIENT_KINDS.has(kind)) {
        return NextResponse.json({ error: "kind tidak dikenal" }, { status: 400 });
      }
      if (!title || !message) {
        return NextResponse.json({ error: "title dan message wajib diisi" }, { status: 400 });
      }
      // dedupKey tidak diterima dari klien: kunci dedup milik notifikasi
      // internal server, menerima dari klien bisa mengganggu dedup itu.
      const notification = await createNotification({ kind, provider, model: null, title, message, dedupKey: null });
      return NextResponse.json({ success: true, notification }, { status: 201 });
    }
    return NextResponse.json({ error: "action tidak dikenal" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal mengubah notifikasi" }, { status: 500 });
  }
}
