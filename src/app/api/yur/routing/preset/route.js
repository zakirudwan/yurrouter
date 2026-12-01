// YurRouter Fase C (item 25) — terapkan preset auto-routing.
// POST { preset: "smart"|"lkgp"|"coding"|"fast"|"cheap"|"offline" } ->
//   { config, preset }. Preset menulis routing:config YANG SAMA
// (lihat routingPresets.js) — bukan sistem config kedua. Master flag
// routingVariantsEnabled harus menyala dulu (diaktifkan dari halaman
// Routing); bila mati, endpoint menolak (400) supaya preset tidak bisa
// dipakai diam-diam.

import { NextResponse } from "next/server";
import { getRoutingConfig, saveRoutingConfig } from "@/lib/yur/routingConfig.js";
import { applyPresetPatch, ROUTING_PRESET_NAMES } from "@/lib/yur/routingPresets.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const preset = body?.preset;
    if (!ROUTING_PRESET_NAMES.includes(preset)) {
      return NextResponse.json({ error: `preset tidak dikenal: ${preset}` }, { status: 400 });
    }
    const current = await getRoutingConfig();
    if (!current.routingVariantsEnabled) {
      return NextResponse.json({ error: "varian auto-routing masih mati — nyalakan dulu di halaman Routing" }, { status: 400 });
    }
    const patch = applyPresetPatch(current, preset);
    if (!patch) return NextResponse.json({ error: `preset tidak dikenal: ${preset}` }, { status: 400 });
    const config = await saveRoutingConfig(patch);
    return NextResponse.json({ config, preset });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menerapkan preset" }, { status: 500 });
  }
}
