// YurRouter Fase 3 (kandidat 13) — API Security Log + Audit Log.
// GET ?kind=security|audit&severity=&limit= ; DELETE: kosongkan.
// Auth sesi dashboard penuh; flag securityLog mati -> 503.

import { NextResponse } from "next/server";
import { authorizeTrafficInspector } from "@/lib/yur/trafficInspector";
import { isEnabled } from "@/lib/yur/featureFlags.js";
import { getSettings } from "@/lib/db/index.js";
import {
  listSecurityEvents, securityLogSummary, clearSecurityEvents, recordAuditEvent,
} from "@/lib/yur/securityLog.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function gate(request) {
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) return NextResponse.json({ error: auth.error }, { status: auth.status });
  await getSettings().catch(() => null); // segarkan cache flag settings
  if (!isEnabled("securityLog")) {
    return NextResponse.json({ error: "Log keamanan nonaktif (flag securityLog)" }, { status: 503 });
  }
  return null;
}

export async function GET(request) {
  const blocked = await gate(request);
  if (blocked) return blocked;
  const params = new URL(request.url).searchParams;
  const kind = ["security", "audit"].includes(params.get("kind")) ? params.get("kind") : null;
  const severity = ["info", "warn", "critical"].includes(params.get("severity")) ? params.get("severity") : null;
  const limit = Math.min(Math.max(1, parseInt(params.get("limit"), 10) || 100), 500);
  return NextResponse.json({
    events: listSecurityEvents({ kind, severity, limit }),
    summary: securityLogSummary(),
  });
}

export async function DELETE(request) {
  const blocked = await gate(request);
  if (blocked) return blocked;
  const cleared = clearSecurityEvents();
  recordAuditEvent({ type: "security_log.cleared", actor: "dashboard", detail: { cleared } });
  return NextResponse.json({ ok: true, cleared });
}
