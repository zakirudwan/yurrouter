// YurRouter Fase D (item 14) — API peringkat penyedia gratis.
// GET /api/yur/free-rankings?range=24h — daftar model gratis terurut
// berdasarkan skor (Wilson + latensi + probe + keaslian + kuota, lihat
// src/lib/yur/freeScore.js). range: 1h | 24h | 7d | 30d (default 24h).
// Auth: sama seperti route /api/yur/* lain — dijaga dashboardGuard
// (middleware), tidak ada cek auth di route ini.
//
// Catatan data preview: kebanyakan model akan berlabel "data belum cukup"
// (n < 20) — itu HASIL YANG BENAR dari rumus, bukan bug; API tetap 200
// dengan struktur lengkap + breakdown per komponen.

import { NextResponse } from "next/server";
import { getFreeRankings } from "@/lib/yur/freeRankings.js";
import { HEALTH_RANGES } from "@/lib/yur/healthCollector.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const range = HEALTH_RANGES[params.get("range")] ? params.get("range") : "24h";
    const data = await getFreeRankings({ range });
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat peringkat gratis" }, { status: 500 });
  }
}
