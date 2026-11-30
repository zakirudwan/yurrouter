// Free-pool quota view (YurRouter Fase 4).
//
// GET /api/free-pool/quota — every catalog entry joined with its per-key
// quota state: limits (null = unknown, shown as "—", never 0), used
// counts, learned limits from 429s, exhausted flag + reset time.

import { NextResponse } from "next/server";
import { getFreePoolQuotaView } from "open-sse/services/freePool/service.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const rows = await getFreePoolQuotaView();
    return NextResponse.json({ rows, total: rows.length });
  } catch (error) {
    return NextResponse.json({ error: "Failed to load free-pool quota" }, { status: 500 });
  }
}
