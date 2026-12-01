// YurRouter Fase 7 — API log keputusan routing ("kenapa model ini dipilih").
// GET ?mode=live|shadow&limit=100 : daftar keputusan terbaru.
// GET ?id=123 : satu keputusan lengkap (skor, tingkat, alasan, eskalasi).

import { NextResponse } from "next/server";
import { listRoutingDecisions, getRoutingDecision, countRoutingDecisions } from "@/lib/db/index.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (id) {
      const row = await getRoutingDecision(Number(id));
      if (!row) return NextResponse.json({ error: "keputusan tidak ditemukan" }, { status: 404 });
      return NextResponse.json({ decision: row });
    }
    const mode = searchParams.get("mode") || null;
    const limit = Math.max(1, Math.min(500, Number(searchParams.get("limit")) || 100));
    const [decisions, total, liveCount, shadowCount] = await Promise.all([
      listRoutingDecisions({ mode, limit }),
      countRoutingDecisions({}),
      countRoutingDecisions({ mode: "live" }),
      countRoutingDecisions({ mode: "shadow" }),
    ]);
    return NextResponse.json({ decisions, total, liveCount, shadowCount });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat log routing" }, { status: 500 });
  }
}
