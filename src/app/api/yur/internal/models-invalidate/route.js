// Kanal invalidasi Rust→Node untuk PUT /api/models
// (docs/rust-models-list-spec.md). BUKAN API dashboard:
// hanya sidecar Rust sesudah COMMIT, dengan token
// per-proses dari launcher. Import clearModelsListCache
// sengaja file yang sama persis seperti route models,
// supaya cache daftar 30 detik instance-nya sama.
import { NextResponse } from "next/server";
import { clearModelsListCache } from "@/lib/yur/modelsListCache.js";
import {
  MODELS_INVALIDATE_MAX_BODY_BYTES,
  handleModelsInvalidate,
} from "@/lib/yur/modelsInvalidate.js";
import { COMBO_INVALIDATE_TOKEN_HEADER } from "@/lib/yur/comboInvalidate.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MODELS_INVALIDATE_MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }
  const bodyText = await request.text().catch(() => "");
  const { status, body } = handleModelsInvalidate(
    { token: request.headers.get(COMBO_INVALIDATE_TOKEN_HEADER), bodyText },
    { clearModelsListCache }
  );
  return NextResponse.json(body, { status });
}
