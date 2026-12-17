// Kanal invalidasi Rust→Node untuk create providerConnections
// apikey (docs/rust-providers-mutation-spec.md). BUKAN API
// dashboard: hanya sidecar Rust sesudah COMMIT, dengan
// token per-proses dari launcher. Import
// recordAuditEvent sengaja specifier yang sama persis
// seperti connectionsRepo supaya ring buffer audit
// instance-nya sama. Payload tidak membawa apiKey/envelope.
import { NextResponse } from "next/server";
import { recordAuditEvent } from "@/lib/yur/securityLog.js";
import {
  CONNECTION_INVALIDATE_MAX_BODY_BYTES,
  handleConnectionInvalidate,
} from "@/lib/yur/connectionInvalidate.js";
import { COMBO_INVALIDATE_TOKEN_HEADER } from "@/lib/yur/comboInvalidate.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > CONNECTION_INVALIDATE_MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }
  const bodyText = await request.text().catch(() => "");
  const { status, body } = handleConnectionInvalidate(
    { token: request.headers.get(COMBO_INVALIDATE_TOKEN_HEADER), bodyText },
    { recordAuditEvent }
  );
  return NextResponse.json(body, { status });
}
