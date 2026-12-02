import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getSettings } from "@/lib/localDb";
import {
  getSamlBaseUrl,
  isSamlConfigured,
  pickSamlDisplayName,
  pickSamlEmail,
  validateSamlResponse,
} from "@/lib/auth/saml.js";
import { setDashboardAuthCookie, createMfaPendingToken } from "@/lib/auth/dashboardSession";
import { setMfaPendingCookie } from "@/lib/auth/mfaSession";
import { isMfaEnabled } from "@/lib/auth/mfaState";
import { checkLock, recordFail, recordSuccess, getClientIp } from "@/lib/auth/loginLimiter";

export async function POST(request) {
  const settings = await getSettings();
  const origin = getSamlBaseUrl(request, settings);
  const ip = getClientIp(request);

  const lock = checkLock(ip);
  if (lock.locked) {
    return NextResponse.redirect(
      new URL(
        `/login?error=${encodeURIComponent(`Too many failed attempts. Try again in ${lock.retryAfter}s.`)}`,
        origin
      )
    );
  }

  const cookieStore = await cookies();
  const storedRequestId = cookieStore.get("saml_state")?.value || "";

  // Always clear saml_state cookie after attempt
  cookieStore.delete("saml_state");

  try {
    const formData = await request.formData();
    const SAMLResponse = formData.get("SAMLResponse");

    if (!SAMLResponse) {
      recordFail(ip);
      return NextResponse.redirect(new URL("/login?error=saml_missing_response", origin));
    }

    if (!isSamlConfigured(settings)) {
      recordFail(ip);
      return NextResponse.redirect(new URL("/login?error=saml_not_configured", origin));
    }

    const profile = await validateSamlResponse(request, { SAMLResponse }, storedRequestId, settings);

    const samlEmail = pickSamlEmail(profile, settings) || null;
    const samlName = pickSamlDisplayName(profile, settings) || "SAML user";

    recordSuccess(ip);

    const samlClaims = {
      saml: true,
      samlEmail,
      samlName,
    };

    // Perbaikan SAML (cermin item 27b untuk OIDC): TOTP aktif → JANGAN
    // terbitkan sesi penuh dulu. Terbitkan token pending (identitas SAML
    // ikut di dalam token, ditandatangani server) lalu arahkan ke halaman
    // login untuk langkah TOTP — sama seperti login password/OIDC. Sesi
    // penuh (dengan klaim SAML + totpVerified) diterbitkan POST
    // /api/auth/mfa/verify.
    if (await isMfaEnabled()) {
      const pendingToken = await createMfaPendingToken(samlClaims);
      setMfaPendingCookie(cookieStore, request, pendingToken);
      return NextResponse.redirect(new URL("/login?mfaRequired=1&mfaVia=saml", origin));
    }

    await setDashboardAuthCookie(cookieStore, request, samlClaims);

    return NextResponse.redirect(new URL("/dashboard", origin));
  } catch (error) {
    recordFail(ip);
    return NextResponse.redirect(
      new URL(`/login?error=${encodeURIComponent(error.message || "saml_acs_failed")}`, origin)
    );
  }
}
