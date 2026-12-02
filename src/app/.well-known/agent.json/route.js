// YurRouter Fase 3 (kandidat 9) — Agent Card A2A.
// Hanya disajikan saat flag a2a nyala; mati -> 503 (permukaan tidak ada).

import { NextResponse } from "next/server";
import { isEnabled } from "@/lib/yur/featureFlags.js";
import { getSettings } from "@/lib/db/index.js";
import { buildAgentCard } from "@/lib/yur/a2a.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  await getSettings().catch(() => null); // segarkan cache flag settings
  if (!isEnabled("a2a")) {
    return NextResponse.json({ error: "A2A nonaktif (flag a2a)" }, { status: 503 });
  }
  const proto = request.headers.get("x-forwarded-proto") || new URL(request.url).protocol.replace(":", "");
  const host = request.headers.get("host") || new URL(request.url).host;
  return NextResponse.json(buildAgentCard(`${proto}://${host}`), {
    headers: { "Cache-Control": "public, max-age=3600" },
  });
}
