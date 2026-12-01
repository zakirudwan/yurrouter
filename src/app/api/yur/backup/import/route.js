// YurRouter Fase 6 — import backup terenkripsi (Fitur 7.4).
// POST { passphrase, file } (file = envelope JSON yang dibaca browser).
// Validasi ketat sebelum menulis apa pun; restore inti atomik.

import { NextResponse } from "next/server";
import { restoreBackup } from "@/lib/yur/backup.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { passphrase, file } = body;
    if (typeof passphrase !== "string" || !passphrase) {
      return NextResponse.json({ error: "Passphrase wajib diisi" }, { status: 400 });
    }
    if (!file || typeof file !== "object") {
      return NextResponse.json({ error: "Berkas backup tidak valid" }, { status: 400 });
    }
    const summary = await restoreBackup(file, passphrase);
    return NextResponse.json({ success: true, summary });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memulihkan backup" }, { status: 400 });
  }
}
