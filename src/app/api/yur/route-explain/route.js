// YurRouter Fase 0 (item 23, kerangka) — API route explain.
// GET /api/yur/route-explain?id=<decisionId> — penjelasan satu keputusan
// routing (rekonstruksi post-hoc dari yurRoutingLog + health 24h model
// terpilih). decisionId = nilai header x-yurrouter-decision-id pada
// respons proxy. Auth: sama seperti route /api/yur/* lain — dijaga
// dashboardGuard (middleware), tidak ada cek auth di route ini.

import { NextResponse } from "next/server";
import { getRouteExplanation } from "@/lib/yur/routeExplain.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const id = params.get("id");
    if (!id || Number.isNaN(Number(id))) {
      return NextResponse.json({ error: "Parameter id (decisionId) wajib" }, { status: 400 });
    }
    const explanation = await getRouteExplanation(id);
    if (!explanation) {
      return NextResponse.json({ error: "Keputusan routing tidak ditemukan" }, { status: 404 });
    }
    return NextResponse.json(explanation);
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat penjelasan routing" }, { status: 500 });
  }
}
