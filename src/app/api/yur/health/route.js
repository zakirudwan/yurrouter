// YurRouter Fase 0 (item 19) — API health matrix.
// GET /api/yur/health?range=24h — matrix per provider (default).
// GET /api/yur/health?provider=<id>&model=<id>&range=24h — statistik satu model.
// range: 1h | 24h | 7d | 30d (default 24h).
// Auth: sama seperti route /api/yur/* lain — dijaga dashboardGuard
// (middleware), tidak ada cek auth di route ini.

import { NextResponse } from "next/server";
import { getHealthMatrix, getHealthStats, HEALTH_RANGES } from "@/lib/yur/healthCollector.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const range = HEALTH_RANGES[params.get("range")] ? params.get("range") : "24h";
    const provider = params.get("provider") || null;
    const model = params.get("model") || null;
    if (provider && model) {
      const stats = await getHealthStats({ provider, model, range });
      return NextResponse.json({ ...stats });
    }
    const matrix = await getHealthMatrix({ range });
    return NextResponse.json(matrix);
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat health matrix" }, { status: 500 });
  }
}
