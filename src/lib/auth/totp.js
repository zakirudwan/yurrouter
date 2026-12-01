// YurRouter Fase S (item 27a) — TOTP (RFC 6238, SHA1, 6 digit, 30 detik).
//
// Pembungkus murni di atas `otpauth` (terinstal, v9): generate secret,
// bangun URI enrollment, verifikasi kode dengan toleransi ±1 langkah.
// Anti-replay TIDAK di sini — klaim counter ada di mfaState.js supaya
// atomik dengan penyimpanan.

import * as OTPAuth from "otpauth";

export const TOTP_ALGORITHM = "SHA1";
export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
// Toleransi ±1 langkah (jendela total 90 detik) — standar otpauth window.
export const TOTP_WINDOW = 1;
export const TOTP_ISSUER = "YurRouter";
export const TOTP_ACCOUNT = "admin";

/** Secret baru: 20 byte acak (160 bit, rekomendasi RFC 4226 §4), base32 tanpa padding. */
export function generateTotpSecret() {
  return new OTPAuth.Secret({ size: 20 }).base32;
}

function buildTotp(secretBase32) {
  return new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    label: TOTP_ACCOUNT,
    algorithm: TOTP_ALGORITHM,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

/** URI `otpauth://...` untuk QR enrollment + kunci manual. */
export function buildOtpAuthUri(secretBase32) {
  return buildTotp(secretBase32).toString();
}

/** Normalisasi kode yang diketik user: buang spasi/tanda hubung. */
export function normalizeTotpCode(code) {
  return String(code || "").replace(/[\s-]/g, "");
}

/**
 * Verifikasi kode. Mengembalikan nomor counter langkah waktu yang cocok,
 * atau null bila tidak cocok. Counter = floor(unix/30) + delta — dipakai
 * anti-replay di mfaState.claimTotpCounter().
 */
export function verifyTotpCode(secretBase32, code) {
  const token = normalizeTotpCode(code);
  if (!/^\d{6}$/.test(token)) return null;
  let delta;
  try {
    delta = buildTotp(secretBase32).validate({ token, window: TOTP_WINDOW });
  } catch {
    return null;
  }
  if (delta === null || delta === undefined) return null;
  return Math.floor(Date.now() / 1000 / TOTP_PERIOD_SECONDS) + delta;
}

/** Apakah counter ini sudah pernah dipakai (replay)? Murni, untuk tes. */
export function isCounterReplay(lastCounter, counter) {
  if (lastCounter === null || lastCounter === undefined) return false;
  return counter <= lastCounter;
}
