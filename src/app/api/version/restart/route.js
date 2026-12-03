import { NextResponse } from "next/server";
import { scheduleRestart } from "@/lib/yur/restartServer";

// Restart server YurRouter dari dashboard (tombol Restart di Profil).
//
// Keamanan:
// - Auth di dashboardGuard: /api/version/restart masuk ALWAYS_PROTECTED
//   (sesi dashboard penuh incl. klaim TOTP, atau CLI token) walau
//   requireLogin=false; di mode publik (YUR_PUBLIC_MODE) jalur ini 404.
// - Hanya POST + Content-Type application/json + body {"confirm":true}:
//   request CSRF sederhana (form/img) tidak bisa menyetel content-type
//   JSON tanpa preflight, dan confirm eksplisit mencegah POST kosong
//   tidak sengaja. Pemanggil CLI token pun wajib mengirim body itu.
// - Mode development ditolak: restart di sana membunuh `next dev`
//   (HMR sudah menangani perubahan kode; tidak ada supervisor).
//
// Mekanisme exit-75 + helper respawn: lihat src/lib/yur/restartServer.js.
export async function POST(request) {
  if (process.env.NODE_ENV === "development") {
    return NextResponse.json(
      { success: false, message: "Restart tidak tersedia di mode development." },
      { status: 403 }
    );
  }

  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return NextResponse.json(
      { success: false, message: "Content-Type harus application/json." },
      { status: 415 }
    );
  }

  let body = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  if (body?.confirm !== true) {
    return NextResponse.json(
      { success: false, message: 'Body harus {"confirm":true}.' },
      { status: 400 }
    );
  }

  const result = scheduleRestart();
  if (!result.ok) {
    return NextResponse.json(
      { success: false, message: "Restart sudah dijadwalkan." },
      { status: 409 }
    );
  }

  console.warn(
    `[Restart] Restart diminta dari dashboard; proses keluar kode ${result.exitCode} ` +
      `dalam ${result.exitDelayMs}ms (helper respawn: ${result.helperSpawned ? "ya" : "tidak"}).`
  );

  return NextResponse.json(
    {
      success: true,
      message: "Server restart. Dashboard akan tidak merespons sesaat.",
      exitCode: result.exitCode,
      helperSpawned: result.helperSpawned,
    },
    { status: 202 }
  );
}
