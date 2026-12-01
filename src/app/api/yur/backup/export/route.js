// YurRouter Fase 6 — ekspor backup terenkripsi (Fitur 7.4).
// POST { passphrase, includeSecrets, scope } -> unduh satu berkas .json terenkripsi.
// Passphrase minimal 8 karakter; tidak pernah disimpan / ditulis ke log.
// scope "oauth" (item 12): hanya akun OAuth — impornya merge, bukan wipe.

import { NextResponse } from "next/server";
import { createBackup } from "@/lib/yur/backup.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { passphrase, includeSecrets, scope } = body;
    if (typeof passphrase !== "string" || passphrase.length < 8) {
      return NextResponse.json({ error: "Passphrase minimal 8 karakter" }, { status: 400 });
    }
    if (scope !== undefined && scope !== "full" && scope !== "oauth") {
      return NextResponse.json({ error: "Scope tidak dikenal (full/oauth)" }, { status: 400 });
    }
    const oauthOnly = scope === "oauth";
    const envelope = await createBackup({ passphrase, includeSecrets: includeSecrets !== false, scope: oauthOnly ? "oauth" : "full" });
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    return new NextResponse(JSON.stringify(envelope, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="yurrouter-backup-${oauthOnly ? "oauth-" : ""}${stamp}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal membuat backup" }, { status: 500 });
  }
}
