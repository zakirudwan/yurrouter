// YurRouter Fase 8 — API auto-tune ambang routing (Routing Fase 3).
// GET: analisis log keputusan + usulan penyesuaian (tidak mengubah apa pun).
// POST {apply:true}: terapkan SATU usulan teratas (bila mode "apply" di
// config, atau apply eksplisit dari dashboard). Langkah maks 5 poin,
// butuh N sampel minimum, tercatat di riwayat auto-tune.

import { NextResponse } from "next/server";
import { getAutoTuneAnalysis, applyAutoTune, getAutoTuneHistory } from "@/lib/yur/autoTune.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [analysis, history] = await Promise.all([getAutoTuneAnalysis(), getAutoTuneHistory()]);
    return NextResponse.json({ ...analysis, history });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menganalisis log routing" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    if (body.apply !== true) {
      return NextResponse.json({ error: "Kirim {apply:true} untuk menerapkan usulan auto-tune." }, { status: 400 });
    }
    const out = await applyAutoTune({ force: true });
    return NextResponse.json(out);
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menerapkan auto-tune" }, { status: 500 });
  }
}
