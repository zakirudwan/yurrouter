// Kanal invalidasi Rust→Node untuk create apiKeys
// (docs/rust-keys-mutation-spec.md). BUKAN API
// dashboard: hanya sidecar Rust sesudah COMMIT, dengan
// token per-proses dari launcher. Import
// recordAuditEvent sengaja specifier yang sama persis
// seperti apiKeysRepo supaya ring buffer audit
// instance-nya sama. Payload tidak membawa key/hash.
import { NextResponse } from "next/server";
import { recordAuditEvent } from "@/lib/yur/securityLog.js";
import {
  KEY_INVALIDATE_MAX_BODY_BYTES,
  handleKeyInvalidate,
} from "@/lib/yur/keyInvalidate.js";
import { COMBO_INVALIDATE_TOKEN_HEADER } from "@/lib/yur/comboInvalidate.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > KEY_INVALIDATE_MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }
  const bodyText = await request.text().catch(() => "");
  const { status, body } = handleKeyInvalidate(
    { token: request.headers.get(COMBO_INVALIDATE_TOKEN_HEADER), bodyText },
    { recordAuditEvent }
  );
  return NextResponse.json(body, { status });
}
