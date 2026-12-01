// YurRouter Fase D (item 35) — Traffic Inspector: satu baris detail.
//
// GET /api/yur/traffic/[id]
// - usage-<n>   → baris usageHistory + keputusan routing KANDIDAT (heuristik:
//   model sama + waktu dekat ±2 menit, lihat matchRoutingForRequest).
// - details-<id> → satu requestDetails, payload diredaksi {redacted:true}.
// - routing-<n> → satu keputusan routing lengkap.
//
// Auth: gate inspector sendiri — 401 tanpa sesi, 403 bila sesi belum MFA
// padahal MFA aktif (lihat src/lib/yur/trafficInspector.js).

import { NextResponse } from "next/server";
import { getUsageHistoryById, getRequestDetailById, getRoutingDecision, listRoutingDecisions } from "@/lib/db/index.js";
import {
  authorizeTrafficInspector,
  matchRoutingForRequest,
  parseTrafficId,
  redactRequestDetail,
  toTrafficRequest,
  toTrafficRouting,
} from "@/lib/yur/trafficInspector";

export const dynamic = "force-dynamic";

export async function GET(request, { params }) {
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  try {
    const { id } = await params;
    const parsed = parseTrafficId(id);
    if (!parsed) {
      return NextResponse.json({ error: "Format id tidak dikenal (usage-<n> | details-<id> | routing-<n>)" }, { status: 400 });
    }

    if (parsed.kind === "routing") {
      const row = await getRoutingDecision(Number(parsed.raw));
      if (!row) return NextResponse.json({ error: "keputusan tidak ditemukan" }, { status: 404 });
      return NextResponse.json({ routing: toTrafficRouting(row) });
    }

    if (parsed.kind === "details") {
      const row = await getRequestDetailById(parsed.raw);
      if (!row) return NextResponse.json({ error: "detail tidak ditemukan" }, { status: 404 });
      // Redaksi dipertahankan: payload tidak pernah keluar mentah.
      return NextResponse.json({ detail: redactRequestDetail(row) });
    }

    // usage-<n>: satu baris usageHistory by id (tanpa batas halaman).
    const numericId = Number(parsed.raw);
    if (!Number.isInteger(numericId)) {
      return NextResponse.json({ error: "id usage harus angka" }, { status: 400 });
    }
    const row = await getUsageHistoryById(numericId);
    if (!row) return NextResponse.json({ error: "request tidak ditemukan" }, { status: 404 });
    const trafficRow = toTrafficRequest(row);
    const decisions = await listRoutingDecisions({ limit: 100 });
    const routingCandidates = matchRoutingForRequest(row, decisions);
    return NextResponse.json({ request: trafficRow, routingCandidates });
  } catch (e) {
    console.error("[API] Failed to get traffic detail:", e);
    return NextResponse.json({ error: "Failed to fetch traffic detail" }, { status: 500 });
  }
}
