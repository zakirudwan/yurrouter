// Kanal invalidasi Rust→Node untuk create provider-nodes
// (docs/rust-nodes-pools-mutation-spec.md). BUKAN API
// dashboard: hanya sidecar Rust sesudah COMMIT, dengan token
// per-proses dari launcher. Import recordAuditEvent sengaja
// specifier yang sama persis seperti nodesRepo supaya ring
// buffer audit instance-nya sama.
import { NextResponse } from "next/server";
import { recordAuditEvent } from "@/lib/yur/securityLog.js";
import {
  NODE_INVALIDATE_MAX_BODY_BYTES,
  handleNodeInvalidate,
} from "@/lib/yur/nodeInvalidate.js";
import { COMBO_INVALIDATE_TOKEN_HEADER } from "@/lib/yur/comboInvalidate.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > NODE_INVALIDATE_MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }
  const bodyText = await request.text().catch(() => "");
  const { status, body } = handleNodeInvalidate(
    { token: request.headers.get(COMBO_INVALIDATE_TOKEN_HEADER), bodyText },
    { recordAuditEvent }
  );
  return NextResponse.json(body, { status });
}
