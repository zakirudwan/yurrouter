// YurRouter Fase D (item 35) — Traffic Inspector: daftar request terbaru.
//
// GET /api/yur/traffic?page=&pageSize=&provider=&model=&connectionId=&status=
//   &startDate=&endDate=
// → { requests: [...], routing: [...], pagination: { page, pageSize, totalItems, totalPages } }
//
// Dua lapis terpisah (tidak ada join key — lihat src/lib/yur/trafficInspector.js):
// - requests: usageHistory terbaru dulu (getUsageHistoryPage). Tidak ada isi
//   request/response di lapis ini; field request/response selalu {redacted:true}.
// - routing: keputusan routing terbaru (listRoutingDecisions), difilter
//   seperlunya di JS bila filter model/provider diminta (tabel routing tidak
//   punya kolom provider; filter model dicocokkan ke chosenModel/actualModel).
//
// Auth: gate inspector sendiri (authorizeTrafficInspector) — 401 tanpa sesi,
// 403 bila sesi belum MFA padahal MFA aktif. Sengaja TIDAK mengandalkan
// dashboardGuard saja: guard mengizinkan lewat bila requireLogin === false.

import { NextResponse } from "next/server";
import { getUsageHistoryPage, listRoutingDecisions } from "@/lib/db/index.js";
import {
  authorizeTrafficInspector,
  parseTrafficParams,
  toTrafficRequest,
  toTrafficRouting,
} from "@/lib/yur/trafficInspector";

export const dynamic = "force-dynamic";

const ROUTING_FETCH_LIMIT = 100;

export async function GET(request) {
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  try {
    const { searchParams } = new URL(request.url);
    const parsed = parseTrafficParams(searchParams);
    if (parsed.error) {
      return NextResponse.json({ error: parsed.error }, { status: parsed.status });
    }
    const { filters } = parsed;
    const { rows, total, page, pageSize } = await getUsageHistoryPage(filters);

    // Routing: ambil terbaru, lalu saring di JS bila ada filter model/provider.
    // (yurRoutingLog tidak punya kolom provider; model = chosen/actual,
    // provider = prefix "provider/" dari chosen/actual.)
    let decisions = await listRoutingDecisions({
      limit: ROUTING_FETCH_LIMIT,
      since: filters.startDate ? new Date(filters.startDate).toISOString() : null,
      until: filters.endDate ? new Date(filters.endDate).toISOString() : null,
    });
    if (filters.provider) {
      const prefix = `${filters.provider}/`;
      decisions = decisions.filter((d) => d.chosenModel?.startsWith(prefix) || d.actualModel?.startsWith(prefix));
    }
    if (filters.model) {
      decisions = decisions.filter((d) => d.chosenModel === filters.model || d.actualModel === filters.model);
    }
    if (filters.status) {
      decisions = decisions.filter((d) => d.outcome === filters.status);
    }

    return NextResponse.json({
      requests: rows.map(toTrafficRequest),
      routing: decisions.map(toTrafficRouting),
      pagination: {
        page,
        pageSize,
        totalItems: total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
    });
  } catch (e) {
    console.error("[API] Failed to get traffic inspector list:", e);
    return NextResponse.json({ error: "Failed to fetch traffic" }, { status: 500 });
  }
}
