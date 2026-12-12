import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { clearDashboardAuthCookie, revokeDashboardSession } from "@/lib/auth/dashboardSession";

export async function POST() {
  const cookieStore = await cookies();
  await revokeDashboardSession(cookieStore.get("auth_token")?.value);
  clearDashboardAuthCookie(cookieStore);
  cookieStore.delete("oidc_state");
  cookieStore.delete("oidc_nonce");
  cookieStore.delete("oidc_code_verifier");
  return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
}
