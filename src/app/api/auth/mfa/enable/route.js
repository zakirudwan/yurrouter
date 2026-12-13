// YurRouter Fase S (item 27a) — langkah 2 enrollment: verifikasi satu kode,
// lalu simpan secret terenkripsi + 10 kode pemulihan (hash saja).
// Kode enrollment TIDAK di-claim sebagai counter, supaya login segera
// setelah enroll dengan kode yang sama tidak ditolak (pola OmniRoute).
// Syarat: requireLogin harus aktif — TOTP tanpa login tidak ada artinya.
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getSettings } from "@/lib/localDb";
import { verifyDashboardPassword, setDashboardAuthCookie, revokeAllDashboardSessions } from "@/lib/auth/dashboardSession";
import { isMfaEnabled, saveMfaState } from "@/lib/auth/mfaState";
import { encryptMfaSecret } from "@/lib/auth/mfaCrypto";
import { generateBackupCodes } from "@/lib/auth/backupCodes";
import { verifyTotpCode } from "@/lib/auth/totp";

export async function POST(request) {
  try {
    const { password, secret, code } = await request.json().catch(() => ({}));
    const settings = await getSettings();
    if (settings?.requireLogin === false) {
      return NextResponse.json({ error: "Aktifkan 'Require login' dulu — TOTP tidak ada artinya bila login dimatikan" }, { status: 400 });
    }
    if (!(await verifyDashboardPassword(password))) {
      return NextResponse.json({ error: "Invalid current password" }, { status: 401 });
    }
    if (await isMfaEnabled()) {
      return NextResponse.json({ error: "TOTP sudah aktif" }, { status: 409 });
    }
    if (typeof secret !== "string" || !secret) {
      return NextResponse.json({ error: "Secret enrollment tidak ada — mulai dari langkah setup" }, { status: 400 });
    }
    const counter = verifyTotpCode(secret, code);
    if (counter === null) {
      return NextResponse.json({ error: "Kode salah atau kedaluwarsa — coba kode terbaru dari aplikasi authenticator" }, { status: 401 });
    }
    const { codes, hashes } = await generateBackupCodes();
    await saveMfaState({
      enabled: true,
      secretEnc: encryptMfaSecret(secret),
      backupCodeHashes: hashes,
      lastTotpCounter: null,
      enabledAt: new Date().toISOString(),
    });
    // Sesi yang sedang enroll BARU SAJA membuktikan kepemilikan TOTP
    // (kode di atas valid), jadi upgrade cookie-nya ke sesi penuh
    // totpVerified — kalau tidak, user langsung ditendang ke /login
    // tepat setelah mengaktifkan.
    await revokeAllDashboardSessions();
    const cookieStore = await cookies();
    await setDashboardAuthCookie(cookieStore, request, { totpVerified: true });
    // Plaintext kode pemulihan HANYA ditampilkan sekali di sini.
    return NextResponse.json({ success: true, backupCodes: codes, backupCodesRemaining: codes.length }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
