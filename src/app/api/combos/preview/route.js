// YurRouter Fase C (item 22) — pratinjau ekspansi combo sebelum disimpan.
// POST /api/combos/preview { name?, models: [...], strategy? } ->
//   { members, expansion, warnings, blocked, strategyPick? }
// Dipakai modal combo (pratinjau kecocokan wildcard + jejak combo-ref)
// dan alat uji. Auth: sama seperti route /api/combos lain — dijaga
// dashboardGuard (middleware), tidak ada cek auth di route ini.
// Fase C (item 24): bila `strategy` diisi strategi baru dari registry,
// kembalikan juga strategyPick {strategy, ordered, reasons, alternatives}
// (urutan yang akan dicoba + alasannya) — dipakai pratinjau strategi di
// modal combo dan verifikasi tanpa membakar traffic live.

import { NextResponse } from "next/server";
import { getCombos } from "@/lib/localDb";
import { expandComboSteps, validateComboGraph } from "@/sse/services/comboSteps.js";
import { pickRoutingStrategy, isNewRoutingStrategy } from "@/lib/yur/strategies.js";

export const dynamic = "force-dynamic";

// Exempt allowlist/disabled (Batch C3, terdokumentasi): pratinjau
// ekspansi combo saja, tidak memilih kredensial dan tidak mengirim
// request upstream; penegakan terjadi saat combo benar-benar jalan.
export async function POST(request) {
  try {
    const body = await request.json();
    const models = Array.isArray(body?.models) ? body.models : [];
    const name = typeof body?.name === "string" ? body.name : null;
    const allCombos = await getCombos();
    // Validasi graf (siklus/ref tak dikenal) — laporkan sebagai error,
    // tapi tetap kembalikan ekspansi parsial bila ada.
    const { errors } = name
      ? validateComboGraph({ name, models, allCombos })
      : { errors: [] };
    const result = await expandComboSteps(models, { combos: allCombos, ownerName: name });
    let strategyPick = undefined;
    const strategy = typeof body?.strategy === "string" ? body.strategy : null;
    if (strategy && isNewRoutingStrategy(strategy) && (result.members || []).length) {
      try {
        strategyPick = await pickRoutingStrategy(strategy, result.members, { source: "combo" });
      } catch (e) {
        strategyPick = { strategy, ordered: result.members, reasons: [`pratinjau strategi gagal: ${e?.message || e}`], alternatives: [] };
      }
    }
    return NextResponse.json({
      ...result,
      strategyPick,
      errors: errors.length ? errors : undefined,
    });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal mempratinjau combo" }, { status: 500 });
  }
}
