// YurRouter Fase S (item 27a) — cookie "menunggu MFA" + cek sesi penuh.
//
// Alur login dengan TOTP aktif:
//   password benar → cookie pending (JWT 5 menit, TANPA klaim sesi) +
//   { mfaRequired: true } → POST /api/auth/mfa/verify → cookie pending
//   ditukar dengan auth_token penuh (klaim totpVerified).
//
// Token pending TIDAK membawa klaim `authenticated`, dan
// verifyDashboardAuthToken mensyaratkan klaim itu — jadi token pending
// tidak pernah lolos sebagai sesi dashboard, di mana pun.
// Cek sesi penuh (isFullDashboardSession): token OIDC/SAML lolos apa
// adanya (MFA menjadi urusan IdP — di luar cakupan 27a); token password
// wajib membawa totpVerified bila TOTP aktif; bila TOTP mati, token lama
// (tanpa klaim) tetap lolos. Pembacaan state MFA hanya terjadi untuk token
// tanpa klaim — token pasca-TOTP tidak menambah baca DB.

import { getDashboardAuthSession, shouldUseSecureCookie } from "@/lib/auth/dashboardSession";
import { isMfaEnabled } from "@/lib/auth/mfaState";

export const MFA_PENDING_COOKIE = "yur_mfa_pending";
export const MFA_PENDING_MAX_AGE_SEC = 5 * 60;

export async function isFullDashboardSession(token) {
  const payload = await getDashboardAuthSession(token);
  if (!payload || payload.authenticated !== true) return false;
  // Login IdP (OIDC/SAML): MFA urusan IdP, bukan 27a.
  if (payload.oidc || payload.saml) return true;
  if (payload.totpVerified === true) return true;
  // Token password tanpa klaim: lolos hanya bila TOTP sedang mati.
  return !(await isMfaEnabled());
}

export function setMfaPendingCookie(cookieStore, request, token) {
  cookieStore.set(MFA_PENDING_COOKIE, token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(request),
    sameSite: "strict",
    path: "/api/auth/mfa",
    maxAge: MFA_PENDING_MAX_AGE_SEC,
  });
}

export function clearMfaPendingCookie(cookieStore) {
  // Hapus dengan path yang sama seperti saat set — delete() tanpa path
  // tidak menghapus cookie ber-path /api/auth/mfa.
  cookieStore.set(MFA_PENDING_COOKIE, "", {
    httpOnly: true,
    sameSite: "strict",
    path: "/api/auth/mfa",
    maxAge: 0,
  });
}
