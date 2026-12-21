import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { setDashboardAuthCookie, createMfaPendingToken } from "@/lib/auth/dashboardSession";
import { setMfaPendingCookie } from "@/lib/auth/mfaSession";
import { isMfaEnabled } from "@/lib/auth/mfaState";
import { ssoPasswordLoginDisabledBy } from "@/lib/auth/ssoPasswordLogin.js";
import { checkLock, recordFail, recordSuccess, getClientIp } from "@/lib/auth/loginLimiter";
import { isLocalRequest } from "@/dashboardGuard";
import { recordSecurityEvent } from "@/lib/yur/securityLog.js";
import { isDefaultInitialPassword, isInsecureDefaultPassword } from "@/lib/auth/insecureDefaultPassword.js";

const RESET_HINT = "Forgot password? Reset to default via YurRouter CLI → Settings → Reset Password to Default.";
const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

function isTunnelRequest(request, settings) {
  const host = (request.headers.get("host") || "").split(":")[0].toLowerCase();
  const tunnelHost = settings.tunnelUrl ? new URL(settings.tunnelUrl).hostname.toLowerCase() : "";
  const tailscaleHost = settings.tailscaleUrl ? new URL(settings.tailscaleUrl).hostname.toLowerCase() : "";
  return (tunnelHost && host === tunnelHost) || (tailscaleHost && host === tailscaleHost);
}

export async function POST(request) {
  try {
    const ip = getClientIp(request);
    const lock = checkLock(ip);
    if (lock.locked) {
      return NextResponse.json(
        { error: `Too many failed attempts. Try again in ${lock.retryAfter}s. ${RESET_HINT}`, retryAfter: lock.retryAfter, resetHint: RESET_HINT },
        { status: 429, headers: { "Retry-After": String(lock.retryAfter) } }
      );
    }

    const body = await request.json().catch(() => ({}));
    const password = body?.password;
    // Body bukan JSON / password bukan string → 400, bukan 500:
    // bcrypt.compare(undefined) melempar dan catch-all lama membocorkan
    // pesan error internal.
    if (typeof password !== "string") {
      return NextResponse.json({ error: "Password wajib diisi" }, { status: 400 });
    }
    const settings = await getSettings();

    // Block login via tunnel/tailscale if dashboard access is disabled
    if (isTunnelRequest(request, settings) && settings.tunnelDashboardAccess !== true) {
      return NextResponse.json({ error: "Dashboard access via tunnel is disabled" }, { status: 403 });
    }

    // Default password is '123456' if not set
    const storedHash = settings.password;

    const ssoDisabledBy = ssoPasswordLoginDisabledBy(settings);
    if (ssoDisabledBy === "saml") {
      return NextResponse.json({ error: "Password login is disabled. Use SAML SSO sign in." }, { status: 403 });
    }
    if (ssoDisabledBy === "oidc") {
      return NextResponse.json({ error: "Password login is disabled. Use OIDC sign in." }, { status: 403 });
    }

    let isValid = false;
    if (storedHash) {
      isValid = await bcrypt.compare(password, storedHash);
    } else {
      // Use env var or default
      const initialPassword = process.env.INITIAL_PASSWORD || "123456";
      isValid = password === initialPassword;
    }

    if (isValid) {
      recordSuccess(ip);

      // Default password still in use on a remote client → force a password
      // change before the dashboard is exposed remotely (keeps local UX intact).
      // Placeholder INITIAL_PASSWORD (123456/CHANGEME/change-me, trim +
      // case-insensitive) dan whitespace sama tidak amannya dengan tidak
      // diset: publik/tertebak. Hash tersimpan TIDAK lagi menang bila
      // password yang terbukti valid itu sendiri placeholder (9router-go
      // refuse default-password takeover): operator yang menyimpan
      // "123456" sebagai password dashboard tetap tidak membuka remote.
      // Lokal tetap boleh; password kuat remote tetap 200.
      const mustChangePassword =
        ((!storedHash && isDefaultInitialPassword(process.env.INITIAL_PASSWORD))
          || isInsecureDefaultPassword(password))
        && !isLocalRequest(request);

      if (mustChangePassword) {
        // Do NOT issue a session token: a fresh install's default password is
        // public knowledge ("123456"), so handing out a valid JWT would let any
        // remote attacker authenticate and (e.g.) PATCH /api/settings to disable
        // authentication entirely (CVE-2026-56679 class). Require the password
        // to be changed first.
        //
        // NOTE: this intentionally leaves no remote self-service password-change
        // path — the change-password flow (PATCH /api/settings) requires a JWT,
        // which we deliberately withhold. A remote fresh-install user must either
        // change the password from the local machine or set INITIAL_PASSWORD
        // before first launch. This is a deliberate security trade-off, not an
        // oversight: issuing any credential before the default password is
        // rotated re-opens the exact attack chain this branch closes.
        return NextResponse.json(
          { success: false, error: "Default password must be changed before remote access. Change it from the local machine (or set INITIAL_PASSWORD).", mustChangePassword },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }

      const cookieStore = await cookies();
      // Fase S (item 27a): TOTP aktif → jangan terbitkan sesi penuh dulu.
      // Cookie pending 5 menit + sinyal mfaRequired; langkah kedua di
      // POST /api/auth/mfa/verify. Counter brute-force password sengaja
      // tidak direset — login belum selesai.
      if (await isMfaEnabled()) {
        const pendingToken = await createMfaPendingToken();
        setMfaPendingCookie(cookieStore, request, pendingToken);
        return NextResponse.json({ success: false, mfaRequired: true }, { headers: NO_STORE_HEADERS });
      }
      await setDashboardAuthCookie(cookieStore, request);
      recordSecurityEvent({ type: "auth.login_success", actor: "dashboard", ip });
      return NextResponse.json({ success: true, mustChangePassword: false }, { headers: NO_STORE_HEADERS });
    }

    const { remainingBeforeLock } = recordFail(ip);
    recordSecurityEvent({ type: "auth.login_failed", severity: "warn", actor: "dashboard", ip });
    const postLock = checkLock(ip);
    if (postLock.locked) {
      return NextResponse.json(
        { error: `Too many failed attempts. Try again in ${postLock.retryAfter}s. ${RESET_HINT}`, retryAfter: postLock.retryAfter, resetHint: RESET_HINT },
        { status: 429, headers: { "Retry-After": String(postLock.retryAfter) } }
      );
    }
    return NextResponse.json(
      { error: `Invalid password. ${remainingBeforeLock} attempt(s) left before lockout.`, remainingBeforeLock },
      { status: 401 }
    );
  } catch (error) {
    // Jangan kembalikan pesan error internal mentah (bocor ke klien).
    console.error("[API] Login failed:", error);
    return NextResponse.json({ error: "Login gagal" }, { status: 500 });
  }
}
