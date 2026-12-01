// YurRouter Fase S (item 27a) — langkah 1 enrollment: buat secret baru.
// Wajib password saat ini (re-auth). Secret + QR dikembalikan ke UI tapi
// BELUM disimpan — penyimpanan terjadi di /enable setelah satu kode
// berhasil diverifikasi.
import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { verifyDashboardPassword } from "@/lib/auth/dashboardSession";
import { isMfaEnabled } from "@/lib/auth/mfaState";
import { generateTotpSecret, buildOtpAuthUri } from "@/lib/auth/totp";

export async function POST(request) {
  try {
    const { password } = await request.json().catch(() => ({}));
    if (!(await verifyDashboardPassword(password))) {
      return NextResponse.json({ error: "Invalid current password" }, { status: 401 });
    }
    if (await isMfaEnabled()) {
      return NextResponse.json({ error: "TOTP sudah aktif — nonaktifkan dulu sebelum enrollment ulang" }, { status: 409 });
    }
    const secret = generateTotpSecret();
    const otpauthUri = buildOtpAuthUri(secret);
    const qrDataUrl = await QRCode.toDataURL(otpauthUri, { errorCorrectionLevel: "M", margin: 1, width: 240 });
    return NextResponse.json({ secret, otpauthUri, qrDataUrl }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
