// YurRouter Fase D (item 29) — jalankan satu eval manual.
// POST body: { provider, model } atau { model: "provider/model" }
//   (mengikuti pola scan) + opsional maxQuestions.
// Eval HANYA manual: tidak ada pemicu otomatis. Bila eval dimatikan
// (evalEnabled=false) atau estimasi token melebihi evalBudgetTokens,
// menolak dengan pesan jelas (403 / 400) sebelum satu probe pun jalan.

import { NextResponse } from "next/server";
import { runEval } from "@/lib/yur/evals.js";
import { authorizeTrafficInspector } from "@/lib/yur/trafficInspector";

export const dynamic = "force-dynamic";

export async function POST(request) {
  // H3: gate sesi penuh (MFA-aware) DI ROUTE — jangan hanya mengandalkan
  // middleware, yang mengizinkan lewat bila requireLogin=false. Eval
  // memicu pemakaian provider berbayar, jadi tidak boleh anonim.
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  try {
    const body = await request.json().catch(() => ({}));
    let { provider, model } = body;
    if (!provider && typeof model === "string" && model.includes("/")) {
      const i = model.indexOf("/");
      provider = model.slice(0, i);
      model = model.slice(i + 1);
    }
    if (!provider || !model) {
      return NextResponse.json({ error: "provider dan model wajib diisi" }, { status: 400 });
    }
    const result = await runEval({ provider, model, maxQuestions: body.maxQuestions });
    return NextResponse.json({ result });
  } catch (e) {
    const status = e?.code === "eval-disabled" ? 403 : 400;
    return NextResponse.json({ error: e?.message || "Gagal menjalankan eval", code: e?.code || undefined }, { status });
  }
}
