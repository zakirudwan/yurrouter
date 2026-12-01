// YurRouter Fase 9 — status keamanan + migrasi enkripsi (butuh login
// dashboard: proxy.js melindungi semua /api/* kecuali /v1/*).
// GET  -> ringkasan: enkripsi koneksi, password default, master secret,
//         rate limit + hit 429 terakhir, status instalasi Tailscale.
// POST -> { action: "migrate" } menjalankan migrasi enkripsi koneksi
//         plaintext (idempotent; tidak pernah menghapus rahasia yang gagal).

import { NextResponse } from "next/server";
import { getConnectionEncryptionStatus, migrateConnectionSecrets } from "@/lib/db/index.js";
import { getRateLimitDefaults } from "@/lib/yur/rateLimit.js";
import { listRateLimitHits } from "@/lib/db/repos/yurRepo.js";
import { masterSecretExists } from "@/lib/yur/connCrypto.js";
import { getSettings } from "@/lib/localDb";
import { TAILSCALE_LINUX_MANUAL_STEPS } from "@/lib/tunnel";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [encryption, defaults, hits, settings] = await Promise.all([
      getConnectionEncryptionStatus(),
      getRateLimitDefaults(),
      listRateLimitHits(10),
      getSettings(),
    ]);
    return NextResponse.json({
      encryption,
      // Tanpa hash tersimpan = password default "123456" masih aktif.
      defaultPasswordInUse: !settings?.password,
      masterSecret: masterSecretExists(),
      rateLimit: { defaults, recentHits: hits },
      tailscale: {
        linuxAutoInstall: "disabled-manual-only",
        reason: "install.sh Tailscale tidak punya checksum resmi; instalasi otomatis Linux dihapus, ganti instruksi manual.",
        linuxManualSteps: TAILSCALE_LINUX_MANUAL_STEPS,
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal membaca status keamanan" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    if (body?.action !== "migrate") {
      return NextResponse.json({ error: "action tidak dikenal (pakai: migrate)" }, { status: 400 });
    }
    const result = await migrateConnectionSecrets();
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Migrasi gagal" }, { status: 500 });
  }
}
