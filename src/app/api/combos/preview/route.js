// YurRouter Fase C (item 22) — pratinjau ekspansi combo sebelum disimpan.
// POST /api/combos/preview { name?, models: [...] } ->
//   { members, expansion, warnings, blocked }
// Dipakai modal combo (pratinjau kecocokan wildcard + jejak combo-ref)
// dan alat uji. Auth: sama seperti route /api/combos lain — dijaga
// dashboardGuard (middleware), tidak ada cek auth di route ini.

import { NextResponse } from "next/server";
import { getCombos } from "@/lib/localDb";
import { expandComboSteps, validateComboGraph } from "@/sse/services/comboSteps.js";

export const dynamic = "force-dynamic";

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
    return NextResponse.json({
      ...result,
      errors: errors.length ? errors : undefined,
    });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal mempratinjau combo" }, { status: 500 });
  }
}
