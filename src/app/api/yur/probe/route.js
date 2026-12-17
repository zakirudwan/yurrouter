// Relay Probe: uji integritas relay. Auth dashboard via dashboardGuard
// (deny-by-default /api/*).
// Jalur utama: { connectionId, model } — base URL + key diambil dari
// connection tersimpan di server, tidak pernah dikirim ke browser/log.
// Jalur manual (lanjutan): { baseUrl, apiKey, model } untuk relay yang
// belum tersimpan; kunci hanya dipakai selama probe, tidak disimpan.
import { NextResponse } from "next/server";
import { runRelayProbe } from "@/lib/yur/relayProbe.js";
import { resolveProbeTarget } from "@/lib/yur/probeTarget.js";
import { getProviderConnectionById } from "@/lib/db/repos/connectionsRepo.js";
import { PROVIDERS } from "open-sse/providers/index.js";
import { isLocalRequest } from "@/dashboardGuard";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    let target = { baseUrl: body.baseUrl, apiKey: body.apiKey, model: body.model };
    if (body.connectionId) {
      const connection = await getProviderConnectionById(String(body.connectionId));
      target = resolveProbeTarget({
        connection,
        registryEntry: connection ? PROVIDERS[connection.provider] : null,
        model: body.model,
      });
      if (target.error) return NextResponse.json({ error: target.error }, { status: 400 });
    }
    const result = await runRelayProbe({
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      model: target.model,
      mode: body.mode === "full" ? "full" : "light",
      optional: { tool: !!body.optionalTool, errorShape: !!body.optionalErrorShape },
      localCaller: isLocalRequest(request),
    });
    return NextResponse.json({ result });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Probe gagal" }, { status: 400 });
  }
}
