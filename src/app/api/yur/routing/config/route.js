// YurRouter Fase 7 — API konfigurasi Smart + Colorful Routing.
// GET: konfigurasi saat ini (ambang, keyword, shadow mode, budget, resep).
// PUT: patch konfigurasi (merge per kunci; array diganti utuh).

import { NextResponse } from "next/server";
import { getRoutingConfig, saveRoutingConfig } from "@/lib/yur/routingConfig.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ config: await getRoutingConfig() });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat konfigurasi routing" }, { status: 500 });
  }
}

export async function PUT(request) {
  try {
    const patch = await request.json().catch(() => ({}));
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      return NextResponse.json({ error: "body harus objek konfigurasi" }, { status: 400 });
    }
    // Validasi ringan: ambang harus angka 0-100 dan lightMax < heavyMin.
    if (patch.lightMax !== undefined || patch.heavyMin !== undefined) {
      const current = await getRoutingConfig();
      const lightMax = patch.lightMax ?? current.lightMax;
      const heavyMin = patch.heavyMin ?? current.heavyMin;
      if (!(lightMax >= 0 && lightMax < heavyMin && heavyMin <= 100)) {
        return NextResponse.json({ error: "ambang tidak valid: butuh 0 <= lightMax < heavyMin <= 100" }, { status: 400 });
      }
    }
    if (patch.perRequestBudgetMicroUsd !== undefined && !(patch.perRequestBudgetMicroUsd > 0)) {
      return NextResponse.json({ error: "perRequestBudgetMicroUsd harus > 0" }, { status: 400 });
    }
    if (patch.monthlyBudgetMicroUsd !== undefined && !(patch.monthlyBudgetMicroUsd > 0)) {
      return NextResponse.json({ error: "monthlyBudgetMicroUsd harus > 0" }, { status: 400 });
    }
    // Fase F (item 32): validasi master switch chaos mode.
    if (patch.chaosEnabled !== undefined && typeof patch.chaosEnabled !== "boolean") {
      return NextResponse.json({ error: "chaosEnabled harus boolean" }, { status: 400 });
    }
    // Fase F (item 34): validasi flag + mode kompresi konteks.
    if (patch.contextCompressionEnabled !== undefined && typeof patch.contextCompressionEnabled !== "boolean") {
      return NextResponse.json({ error: "contextCompressionEnabled harus boolean" }, { status: 400 });
    }
    if (patch.contextCompressionMode !== undefined && !["lite", "dedup", "trim"].includes(patch.contextCompressionMode)) {
      return NextResponse.json({ error: "contextCompressionMode harus lite/dedup/trim" }, { status: 400 });
    }
    const config = await saveRoutingConfig(patch);
    return NextResponse.json({ config });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menyimpan konfigurasi routing" }, { status: 500 });
  }
}
