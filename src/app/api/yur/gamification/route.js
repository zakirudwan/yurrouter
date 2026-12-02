// YurRouter Fase F (item 33) — API Gamifikasi.
// GET /api/yur/gamification — read-only: badge, poin, dan leaderboard
// dari data lokal. Badge yang baru didapat dicatat ke yurKv saat route
// dipanggil (idempotent). Auth: dijaga dashboardGuard (middleware)
// seperti route /api/yur/* lain.

import { NextResponse } from "next/server";
import { getGamificationData } from "@/lib/yur/gamification.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await getGamificationData();
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat gamifikasi" }, { status: 500 });
  }
}
