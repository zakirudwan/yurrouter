// YurRouter Fase S (item 27a) — status TOTP.
// Dijaga guard proxy (butuh sesi penuh). TIDAK PERNAH mengembalikan secret.
import { NextResponse } from "next/server";
import { getMfaState } from "@/lib/auth/mfaState";

export async function GET() {
  try {
    const state = await getMfaState();
    return NextResponse.json({
      enabled: !!state?.enabled,
      backupCodesRemaining: Array.isArray(state?.backupCodeHashes) ? state.backupCodeHashes.length : 0,
      enabledAt: state?.enabledAt || null,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
