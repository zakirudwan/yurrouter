// YurRouter Fase S (item 27a) — nonaktifkan TOTP.
// Wajib password saat ini + satu kode TOTP (klaim counter) ATAU satu kode
// pemulihan. Jalur darurat: bila env YUR_DISABLE_MFA=true DAN request dari
// loopback (host itu sendiri), kode boleh dikosongkan — tetap butuh sesi
// penuh + password. Prosedur: set env, restart, buka Settings dari
// localhost → nonaktifkan → unset env, restart, enroll ulang.
import { NextResponse } from "next/server";
import { verifyDashboardPassword, revokeAllDashboardSessions, setDashboardAuthCookie } from "@/lib/auth/dashboardSession";
import { cookies } from "next/headers";
async function finishDisable(request, extra = {}) {
  await revokeAllDashboardSessions();
  await setDashboardAuthCookie(await cookies(), request, {});
  return NextResponse.json({ success: true, enabled: false, ...extra });
}
import {
  claimTotpCounter,
  clearMfaState,
  consumeBackupCode,
  getMfaState,
} from "@/lib/auth/mfaState";
import { decryptMfaSecret } from "@/lib/auth/mfaCrypto";
import { findMatchingBackupCodeHash } from "@/lib/auth/backupCodes";
import { verifyTotpCode, normalizeTotpCode } from "@/lib/auth/totp";
import { isLocalRequest } from "@/dashboardGuard";

function isRecoveryBypassActive(request) {
  return process.env.YUR_DISABLE_MFA === "true" && isLocalRequest(request);
}

export async function POST(request) {
  try {
    const { password, code } = await request.json().catch(() => ({}));
    if (!(await verifyDashboardPassword(password))) {
      return NextResponse.json({ error: "Invalid current password" }, { status: 401 });
    }
    const state = await getMfaState();
    if (!state?.enabled) {
      return NextResponse.json({ success: true, enabled: false });
    }

    // Jalur darurat (env + loopback saja) — tanpa kode.
    if (!code && isRecoveryBypassActive(request)) {
      await clearMfaState();
      return finishDisable(request, { via: "recovery_switch" });
    }

    const secret = decryptMfaSecret(state.secretEnc);
    if (secret) {
      const counter = verifyTotpCode(secret, code);
      if (counter !== null && (await claimTotpCounter(counter))) {
        await clearMfaState();
        return finishDisable(request);
      }
    }
    if (!/^\d{6}$/.test(normalizeTotpCode(code))) {
      const remaining = await consumeBackupCode(code, findMatchingBackupCodeHash);
      if (remaining >= 0) {
        await clearMfaState();
        return finishDisable(request);
      }
    }
    return NextResponse.json({ error: "Kode salah atau kedaluwarsa" }, { status: 401 });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
