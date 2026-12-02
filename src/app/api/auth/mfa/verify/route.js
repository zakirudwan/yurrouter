// YurRouter Fase S (item 27a) — langkah kedua login: tukar cookie pending
// dengan sesi penuh. Dijaga cookie pending JWT 5 menit (bukan sesi penuh),
// jadi route ini masuk PUBLIC_API_PATHS di dashboardGuard.
// Urutan cek: cookie pending → limiter sendiri (terpisah dari limiter
// password) → kode TOTP (klaim counter anti-replay) → kode pemulihan.
// Cookie pending dipertahankan bila kode salah (masih dalam 5 menit),
// dihapus bila berhasil.
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  setDashboardAuthCookie,
  verifyMfaPendingToken,
  getMfaPendingTokenPayload,
} from "@/lib/auth/dashboardSession";
import {
  MFA_PENDING_COOKIE,
  clearMfaPendingCookie,
} from "@/lib/auth/mfaSession";
import {
  claimTotpCounter,
  consumeBackupCode,
  getMfaState,
} from "@/lib/auth/mfaState";
import { decryptMfaSecret } from "@/lib/auth/mfaCrypto";
import { findMatchingBackupCodeHash } from "@/lib/auth/backupCodes";
import { verifyTotpCode, normalizeTotpCode } from "@/lib/auth/totp";
import { createLoginLimiter, getClientIp } from "@/lib/auth/loginLimiter";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };
const mfaLimiter = createLoginLimiter();

// Item 27b + perbaikan SAML: klaim identitas dari token pending (login
// OIDC/SAML yang menunggu TOTP) diteruskan ke sesi penuh — tanpa ini sesi
// pasca-MFA kehilangan jejak bahwa login berasal dari OIDC/SAML
// (nama/email/sub). Token pending ditandatangani server, jadi klaimnya
// tepercaya.
async function buildFullSessionClaims(pendingToken) {
  const pending = await getMfaPendingTokenPayload(pendingToken);
  if (!pending?.oidc && !pending?.saml) return { totpVerified: true };
  const claims = { totpVerified: true };
  if (pending.oidc) {
    claims.oidc = true;
    if (pending.oidcSub) claims.oidcSub = pending.oidcSub;
    if (pending.oidcEmail) claims.oidcEmail = pending.oidcEmail;
    if (pending.oidcName) claims.oidcName = pending.oidcName;
  }
  if (pending.saml) {
    claims.saml = true;
    if (pending.samlEmail) claims.samlEmail = pending.samlEmail;
    if (pending.samlName) claims.samlName = pending.samlName;
  }
  return claims;
}

export async function POST(request) {
  try {
    const cookieStore = await cookies();
    const pending = cookieStore.get(MFA_PENDING_COOKIE)?.value;
    if (!(await verifyMfaPendingToken(pending))) {
      return NextResponse.json(
        { error: "Sesi MFA kedaluwarsa — login ulang" },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const ip = getClientIp(request);
    const lock = mfaLimiter.checkLock(ip);
    if (lock.locked) {
      return NextResponse.json(
        { error: `Terlalu banyak percobaan. Coba lagi dalam ${lock.retryAfter} detik.`, retryAfter: lock.retryAfter },
        { status: 429, headers: { "Retry-After": String(lock.retryAfter), ...NO_STORE_HEADERS } }
      );
    }

    const { code } = await request.json().catch(() => ({}));
    const state = await getMfaState();
    if (!state?.enabled) {
      return NextResponse.json({ error: "TOTP tidak aktif" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    // 1) Kode TOTP (6 digit).
    const secret = decryptMfaSecret(state.secretEnc);
    if (secret) {
      const counter = verifyTotpCode(secret, code);
      if (counter !== null) {
        if (await claimTotpCounter(counter)) {
          mfaLimiter.recordSuccess(ip);
          clearMfaPendingCookie(cookieStore);
          await setDashboardAuthCookie(cookieStore, request, await buildFullSessionClaims(pending));
          return NextResponse.json({ success: true }, { headers: NO_STORE_HEADERS });
        }
        // Kode benar tapi counter sudah dipakai (replay).
        mfaLimiter.recordFail(ip);
        return NextResponse.json({ error: "Kode sudah dipakai — tunggu kode berikutnya" }, { status: 401, headers: NO_STORE_HEADERS });
      }
    }

    // 2) Kode pemulihan (XXXXX-XXXXX) — bila bukan 6 digit.
    if (!/^\d{6}$/.test(normalizeTotpCode(code))) {
      const remaining = await consumeBackupCode(code, findMatchingBackupCodeHash);
      if (remaining >= 0) {
        mfaLimiter.recordSuccess(ip);
        clearMfaPendingCookie(cookieStore);
        await setDashboardAuthCookie(cookieStore, request, await buildFullSessionClaims(pending));
        return NextResponse.json({ success: true, backupCodesRemaining: remaining }, { headers: NO_STORE_HEADERS });
      }
    }

    mfaLimiter.recordFail(ip);
    return NextResponse.json({ error: "Kode salah atau kedaluwarsa" }, { status: 401, headers: NO_STORE_HEADERS });
  } catch (error) {
    // Jangan kembalikan pesan error internal mentah (bocor ke klien).
    console.error("[API] MFA verify failed:", error);
    return NextResponse.json({ error: "Verifikasi MFA gagal" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
