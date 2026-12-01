// YurRouter Fase 6 — API Penghematan + rupiah (Fitur 7.1).
// GET ?period=7d|30d|all — angka dari ledger biaya; rupiah memakai kurs
// terbaru yang diketahui (dengan tanggalnya).
// POST — atur model default baseline + budget cap Compare.

import { NextResponse } from "next/server";
import { computeSavings, getSavingsSettings, setSavingsSettings } from "@/lib/yur/savings.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const period = searchParams.get("period") || "30d";
    const summary = await computeSavings(period);
    const settings = await getSavingsSettings();
    return NextResponse.json({ ...summary, settings });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menghitung penghematan" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const settings = await setSavingsSettings({
      defaultModel: body.defaultModel,
      compareBudgetMicroUsd: body.compareBudgetMicroUsd,
    });
    return NextResponse.json({ settings });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menyimpan pengaturan" }, { status: 500 });
  }
}
