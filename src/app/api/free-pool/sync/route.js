// Free-pool sync controls (YurRouter Fase 4).
//
// GET  /api/free-pool/sync — feed status (seed/snapshot/live state + counts)
// POST /api/free-pool/sync — run one now: { "type": "snapshot" | "live" | "seed" }
//        snapshot = signed FreeLLMAPI monthly snapshot (verified Ed25519)
//        live     = per-provider /v1/models refresh (quarantines new ids)
//        seed     = re-run first-boot ensure (seed if empty + combo)

import { NextResponse } from "next/server";
import {
  ensureFreePool, refreshFreePoolSnapshot, refreshFreePoolLive, getFreePoolStatus,
} from "open-sse/services/freePool/service.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(await getFreePoolStatus());
  } catch (error) {
    return NextResponse.json({ error: "Failed to load free-pool status" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const type = body?.type || "live";
    if (type === "snapshot") {
      const result = await refreshFreePoolSnapshot();
      return NextResponse.json(result, { status: result.ok ? 200 : 502 });
    }
    if (type === "live") {
      return NextResponse.json(await refreshFreePoolLive());
    }
    if (type === "seed") {
      return NextResponse.json(await ensureFreePool());
    }
    return NextResponse.json({ error: "type must be snapshot, live, or seed" }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: "Free-pool sync failed" }, { status: 500 });
  }
}
