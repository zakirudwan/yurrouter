// Kanal invalidasi Rust→Node untuk mutasi combos
// (docs/rust-combo-invalidation-spec.md). BUKAN API dashboard:
// hanya sidecar Rust sesudah COMMIT, dengan token per-proses
// dari launcher. Import di bawah sengaja specifier yang sama
// persis seperti route combos/[id] + combosRepo supaya instance
// modul (cache wildcard, rotation, ring audit) yang sama.
import { NextResponse } from "next/server";
import { resetComboRotation } from "open-sse/services/combo.js";
import { invalidateWildcardCache } from "@/sse/services/comboSteps.js";
import { recordAuditEvent } from "@/lib/yur/securityLog.js";
import {
  COMBO_INVALIDATE_MAX_BODY_BYTES,
  COMBO_INVALIDATE_TOKEN_HEADER,
  handleComboInvalidate,
} from "@/lib/yur/comboInvalidate.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > COMBO_INVALIDATE_MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }
  const bodyText = await request.text().catch(() => "");
  const { status, body } = handleComboInvalidate(
    { token: request.headers.get(COMBO_INVALIDATE_TOKEN_HEADER), bodyText },
    { recordAuditEvent, resetComboRotation, invalidateWildcardCache }
  );
  return NextResponse.json(body, { status });
}
