// YurShield — POST /api/yurshield/overrides (dashboard-auth).
//
// Membuat token override sekali pakai (128-bit, TTL 5 menit). Token hanya
// dikembalikan di respons ini; store hanya menyimpan hash-nya. Klien
// mengirim token lewat header `x-yurrouter-yurshield-override`.
// Override TIDAK pernah mengizinkan data mentah: hanya menurunkan blok
// credential menjadi masked-continue. `yurshieldAllowRawOverride` tetap false.

import { NextResponse } from "next/server";
import { authorizeTrafficInspector } from "@/lib/yur/trafficInspector";
import {
  createYurShieldOverride,
  countActiveYurShieldOverrides,
  YURSHIELD_OVERRIDE_HEADER,
  YURSHIELD_OVERRIDE_TTL_MS,
} from "@/lib/yur/yurshield/overrides.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

function validateOptionalString(value, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return "invalid";
  if (value.length > max) return "too_long";
  return null;
}

export async function GET(request) {
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  return NextResponse.json(
    {
      activeCount: countActiveYurShieldOverrides(),
      singleUse: true,
      ttlMs: YURSHIELD_OVERRIDE_TTL_MS,
      header: YURSHIELD_OVERRIDE_HEADER,
      allowRawOverride: false,
    },
    { headers: NO_STORE_HEADERS }
  );
}

export async function POST(request) {
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  let body = {};
  try {
    if (typeof request.text === "function") {
      const raw = await request.text();
      if (raw && raw.trim()) body = JSON.parse(raw);
    } else if (typeof request.json === "function") {
      body = await request.json();
    }
  } catch {
    return NextResponse.json({ error: "Body JSON tidak valid" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Body harus object JSON" }, { status: 400 });
  }

  const checks = [
    ["reason", validateOptionalString(body.reason, 500)],
    ["providerId", validateOptionalString(body.providerId, 160)],
    ["model", validateOptionalString(body.model, 200)],
  ];
  for (const [field, error] of checks) {
    if (error) {
      return NextResponse.json(
        { error: `${field} tidak valid (harus string maksimum sesuai batas)` },
        { status: 400 }
      );
    }
  }

  const created = createYurShieldOverride({
    reason: body.reason,
    providerId: body.providerId,
    model: body.model,
  });
  return NextResponse.json(created, { status: 201, headers: NO_STORE_HEADERS });
}
