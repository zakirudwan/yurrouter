// Relay Probe: uji integritas relay eksternal. Auth dashboard via
// dashboardGuard (deny-by-default /api/*). Kunci API hanya dipakai selama
// probe, tidak disimpan/dilog/dikembalikan.
import { NextResponse } from "next/server";
import { runRelayProbe } from "@/lib/yur/relayProbe.js";
import { isLocalRequest } from "@/dashboardGuard";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const result = await runRelayProbe({
      baseUrl: body.baseUrl,
      apiKey: body.apiKey,
      model: body.model,
      mode: body.mode === "full" ? "full" : "light",
      optional: { tool: !!body.optionalTool, errorShape: !!body.optionalErrorShape },
      localCaller: isLocalRequest(request),
    });
    return NextResponse.json({ result });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Probe gagal" }, { status: 400 });
  }
}
