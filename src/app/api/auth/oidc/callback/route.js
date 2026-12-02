import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  exchangeOidcCode,
  fetchOidcDiscovery,
  getOidcRuntimeConfig,
  getPublicOrigin,
  pickOidcDisplayName,
  pickOidcEmail,
  validateOidcDiscovery,
  verifyOidcIdToken,
} from "@/lib/auth/oidc";
import { setDashboardAuthCookie, createMfaPendingToken } from "@/lib/auth/dashboardSession";
import { setMfaPendingCookie } from "@/lib/auth/mfaSession";
import { isMfaEnabled } from "@/lib/auth/mfaState";
import { checkLock, recordFail, recordSuccess, getClientIp } from "@/lib/auth/loginLimiter";

function clearOidcCookies(cookieStore) {
  cookieStore.delete("oidc_state");
  cookieStore.delete("oidc_nonce");
  cookieStore.delete("oidc_code_verifier");
}

export async function GET(request) {
  const url = new URL(request.url);
  const ip = getClientIp(request);
  // Samakan dengan ACS SAML: rate limiter per IP (checkLock/recordFail).
  // Tanpa ini callback OIDC bisa dihajar tanpa batas (banjir callback /
  // brute-force state).
  const lock = checkLock(ip);
  if (lock.locked) {
    return NextResponse.redirect(new URL(`/login?error=${encodeURIComponent(`Too many failed attempts. Try again in ${lock.retryAfter}s.`)}`, getPublicOrigin(request)));
  }

  const error = url.searchParams.get("error");
  if (error) {
    return NextResponse.redirect(new URL(`/login?error=${encodeURIComponent(error)}`, getPublicOrigin(request)));
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) {
    recordFail(ip);
    return NextResponse.redirect(new URL("/login?error=oidc_missing_code", getPublicOrigin(request)));
  }

  const cookieStore = await cookies();
  const storedState = cookieStore.get("oidc_state")?.value;
  const storedNonce = cookieStore.get("oidc_nonce")?.value;
  const codeVerifier = cookieStore.get("oidc_code_verifier")?.value;

  if (!storedState || !storedNonce || !codeVerifier || storedState !== state) {
    recordFail(ip);
    clearOidcCookies(cookieStore);
    return NextResponse.redirect(new URL("/login?error=oidc_invalid_state", getPublicOrigin(request)));
  }

  try {
    const config = await getOidcRuntimeConfig();
    if (!config) {
      recordFail(ip);
      clearOidcCookies(cookieStore);
      return NextResponse.redirect(new URL("/login?error=oidc_not_configured", getPublicOrigin(request)));
    }

    const discovery = await fetchOidcDiscovery(config.issuerUrl);
    // H2/L13: discovery tidak lengkap (atau issuer-nya beda — sudah
    // ditolak di fetchOidcDiscovery) tidak boleh lanjut ke token exchange.
    const missingEndpoints = validateOidcDiscovery(discovery);
    if (missingEndpoints) {
      throw new Error(`OIDC discovery tidak lengkap: ${missingEndpoints.join(", ")} tidak ada`);
    }
    const discoveredIssuer = discovery.issuer || config.issuerUrl;
    const redirectUri = `${getPublicOrigin(request)}/api/auth/oidc/callback`;
    const tokenData = await exchangeOidcCode({
      tokenEndpoint: discovery.token_endpoint,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      code,
      redirectUri,
      codeVerifier,
    });

    if (!tokenData.id_token) {
      throw new Error("OIDC provider did not return an id_token");
    }

    const payload = await verifyOidcIdToken({
      idToken: tokenData.id_token,
      issuer: discoveredIssuer,
      audience: config.clientId,
      jwksUri: discovery.jwks_uri,
      nonce: storedNonce,
    });

    clearOidcCookies(cookieStore);

    const oidcClaims = {
      oidc: true,
      oidcSub: payload.sub || null,
      oidcEmail: pickOidcEmail(payload) || null,
      oidcName: pickOidcDisplayName(payload),
    };

    // Token IdP terverifikasi — percobaan berhasil (cermin recordSuccess
    // ACS SAML setelah validateSamlResponse).
    recordSuccess(ip);

    // Item 27b: TOTP aktif → JANGAN terbitkan sesi penuh dulu. Terbitkan
    // token pending (identitas OIDC ikut di dalam token, ditandatangani
    // server) lalu arahkan ke halaman login untuk langkah TOTP — sama
    // seperti login password. Sesi penuh (dengan klaim OIDC + totpVerified)
    // diterbitkan POST /api/auth/mfa/verify.
    if (await isMfaEnabled()) {
      const pendingToken = await createMfaPendingToken(oidcClaims);
      setMfaPendingCookie(cookieStore, request, pendingToken);
      return NextResponse.redirect(new URL("/login?mfaRequired=1", getPublicOrigin(request)));
    }

    await setDashboardAuthCookie(cookieStore, request, oidcClaims);

    return NextResponse.redirect(new URL("/dashboard", getPublicOrigin(request)));
  } catch (error) {
    recordFail(ip);
    clearOidcCookies(cookieStore);
    return NextResponse.redirect(new URL(`/login?error=${encodeURIComponent(error.message || "oidc_callback_failed")}`, getPublicOrigin(request)));
  }
}
