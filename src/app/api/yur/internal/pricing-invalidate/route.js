// Kanal invalidasi Rust→Node untuk mutasi pricing
// (docs/rust-pricing-spec.md). BUKAN API dashboard: hanya
// sidecar Rust sesudah COMMIT, dengan token per-proses dari
// launcher. Import invalidatePricingCache sengaja file yang
// sama persis seperti pricingRepo yang di-re-export localDb
// untuk route pricing dan diimpor langsung ladder/savings,
// supaya cache getPricing 5 detik instance-nya sama.
import { NextResponse } from "next/server";
import { invalidatePricingCache } from "@/lib/db/repos/pricingRepo.js";
import {
  PRICING_INVALIDATE_MAX_BODY_BYTES,
  handlePricingInvalidate,
} from "@/lib/yur/pricingInvalidate.js";
import { COMBO_INVALIDATE_TOKEN_HEADER } from "@/lib/yur/comboInvalidate.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > PRICING_INVALIDATE_MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }
  const bodyText = await request.text().catch(() => "");
  const { status, body } = handlePricingInvalidate(
    { token: request.headers.get(COMBO_INVALIDATE_TOKEN_HEADER), bodyText },
    { invalidatePricingCache }
  );
  return NextResponse.json(body, { status });
}
