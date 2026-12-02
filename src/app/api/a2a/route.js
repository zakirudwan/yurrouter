// YurRouter Fase 3 (kandidat 9) — A2A read-only, POST /api/a2a.
// Gate: flag a2a mati -> 503; tanpa token terkonfigurasi (YUR_A2A_TOKEN)
// -> 401 fail-closed; token salah -> 401. Lihat a2aGate di lib/yur/a2a.js.

import { NextResponse } from "next/server";
import { isEnabled } from "@/lib/yur/featureFlags.js";
import { getSettings } from "@/lib/db/index.js";
import { a2aGate, a2aPresentedToken, handleA2aRpc, A2A_RPC_ERRORS } from "@/lib/yur/a2a.js";
import { recordSecurityEvent } from "@/lib/yur/securityLog.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request) {
  await getSettings().catch(() => null); // segarkan cache flag settings
  const gate = a2aGate({
    enabled: isEnabled("a2a"),
    configuredToken: process.env.YUR_A2A_TOKEN,
    presentedToken: a2aPresentedToken(request.headers),
  });
  if (gate.status !== 200) {
    if (gate.status === 401) {
      recordSecurityEvent({ type: "a2a.auth_denied", severity: "warn", actor: "a2a" });
    }
    const body =
      gate.status === 503
        ? { jsonrpc: "2.0", id: null, error: { code: A2A_RPC_ERRORS.disabled, message: gate.error } }
        : { error: gate.error };
    return NextResponse.json(body, {
      status: gate.status,
      headers: gate.status === 401 ? { "WWW-Authenticate": "Bearer" } : {},
    });
  }
  const body = await request.json().catch(() => null);
  if (!body) {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: A2A_RPC_ERRORS.parse, message: "invalid JSON" } },
      { status: 400 }
    );
  }
  const response = await handleA2aRpc(body);
  // message/stream -> SSE: satu event per tahap, lalu tutup.
  if (body.method === "message/stream" && response.result?.events) {
    const lines = response.result.events
      .map((ev) => `data: ${JSON.stringify({ jsonrpc: "2.0", id: response.id, result: ev })}\n\n`)
      .join("");
    return new Response(lines, {
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
    });
  }
  return NextResponse.json(response);
}
