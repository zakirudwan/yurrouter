// YurRouter Fase F (item 31) — API Radar.
// GET /api/yur/radar — agregator read-only empat seksi (combos, intel,
// offers, setup) dari data lokal yang sudah ada. Tanpa tabel baru, tanpa
// fetch eksternal. Auth: dijaga dashboardGuard (middleware) seperti route
// /api/yur/* lain.

import { NextResponse } from "next/server";
import { getRadarData } from "@/lib/yur/radar.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await getRadarData();
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat radar" }, { status: 500 });
  }
}
