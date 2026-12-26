// YurShield — GET /api/yurshield/audit (dashboard-auth, read-only).
//
// Mengembalikan audit metadata-only dari ring buffer (atau file JSONL bila
// ring kosong, mis. setelah restart). Tidak pernah berisi prompt/body/secret.
// Tidak ada handler mutasi (POST/PATCH/DELETE → 405).

import { NextResponse } from "next/server";
import { authorizeTrafficInspector } from "@/lib/yur/trafficInspector";
import { listYurShieldAudit } from "@/lib/yur/yurshield/audit.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

function parseIntParam(raw, def) {
  if (raw === null || raw === undefined || raw === "") return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.floor(n);
}

export async function GET(request) {
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  let url;
  try {
    url = new URL(request.url || "/api/yurshield/audit", "http://localhost");
  } catch {
    url = new URL("http://localhost/api/yurshield/audit");
  }
  const sp = url.searchParams;
  const limit = parseIntParam(sp.get("limit"), 100);
  const offset = parseIntParam(sp.get("offset"), 0);

  const result = listYurShieldAudit({
    limit,
    offset,
    decision: sp.get("decision") || undefined,
    providerId: sp.get("providerId") || undefined,
    reasonCode: sp.get("reasonCode") || undefined,
    trust: sp.get("trust") || undefined,
  });

  return NextResponse.json(
    {
      entries: result.entries,
      total: result.total,
      limit: result.limit,
      offset: result.offset,
      readOnly: true,
    },
    { headers: NO_STORE_HEADERS }
  );
}
