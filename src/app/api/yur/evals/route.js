// YurRouter Fase D (item 29) — API Evals.
// GET: daftar hasil eval (yurScanResults kind='eval') + config eval.
//   Query: ?provider= &model= &limit=
// Hasil dibaca dari store yang sama dengan scan (satu store, satu reader).

import { NextResponse } from "next/server";
import { listEvalResults } from "@/lib/db/index.js";
import { getEvalConfig } from "@/lib/yur/evals.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const provider = searchParams.get("provider") || undefined;
    const model = searchParams.get("model") || undefined;
    const limit = Math.max(1, Math.min(200, Number(searchParams.get("limit")) || 50));
    const [results, config] = await Promise.all([
      listEvalResults({ provider, model, limit }),
      getEvalConfig(),
    ]);
    return NextResponse.json({ results, config });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat eval" }, { status: 500 });
  }
}
