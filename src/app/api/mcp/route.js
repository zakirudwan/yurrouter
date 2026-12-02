// YurRouter Fase 3 (kandidat 8) — MCP server 14 tools, POST /api/mcp.
// (Bridge plugin lama tetap di /api/mcp/[plugin]/... — tidak disentuh.)
//
// Gate berurutan: flag mcp14 mati -> 503; token env YUR_MCP_TOKEN kosong
// atau tidak cocok -> 401 fail-closed (tidak ada mode anonim).

import { NextResponse } from "next/server";
import { isEnabled } from "@/lib/yur/featureFlags.js";
import { getSettings } from "@/lib/db/index.js";
import { handleMcp14Rpc, mcp14Authorize, mcp14PresentedToken } from "@/lib/yur/mcp14.js";
import { recordSecurityEvent } from "@/lib/yur/securityLog.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function gate(request) {
  await getSettings().catch(() => null); // segarkan cache flag settings
  if (!isEnabled("mcp14")) {
    return NextResponse.json({ error: "MCP 14 tools nonaktif (flag mcp14)" }, { status: 503 });
  }
  if (!mcp14Authorize(process.env.YUR_MCP_TOKEN, mcp14PresentedToken(request.headers))) {
    recordSecurityEvent({ type: "mcp.auth_denied", severity: "warn", actor: "mcp" });
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  }
  return null;
}

export async function POST(request) {
  const blocked = await gate(request);
  if (blocked) return blocked;
  const body = await request.json().catch(() => null);
  if (!body) {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "invalid JSON" } },
      { status: 400 }
    );
  }
  const response = await handleMcp14Rpc(body);
  if (!response) return new Response(null, { status: 202 });
  return NextResponse.json(response);
}

export async function GET(request) {
  const blocked = await gate(request);
  if (blocked) return blocked;
  return NextResponse.json({ error: "POST JSON-RPC diperlukan" }, { status: 405 });
}
