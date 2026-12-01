// YurRouter Fase D (item 29) — jalankan satu eval manual.
// POST body: { provider, model } atau { model: "provider/model" }
//   (mengikuti pola scan) + opsional maxQuestions.
// Eval HANYA manual: tidak ada pemicu otomatis. Bila eval dimatikan
// (evalEnabled=false) atau estimasi token melebihi evalBudgetTokens,
// menolak dengan pesan jelas (403 / 400) sebelum satu probe pun jalan.

import { NextResponse } from "next/server";
import { runEval } from "@/lib/yur/evals.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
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
