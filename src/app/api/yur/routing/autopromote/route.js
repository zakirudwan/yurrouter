// YurRouter Fase C (item 21) — API auto-promote pemenang combo.
// GET: status flag + parameter hysteresis + promosi aktif (boost yang
//   kedaluwarsa tidak ditampilkan).
// POST {combo?}: jalankan evaluasi sekarang untuk satu combo (atau semua).
//   Mengabaikan throttle pemicu jalur panas, tapi tetap menghormati
//   hysteresis (margin + cooldown) di autoPromote.js.

import { NextResponse } from "next/server";
import { getRoutingConfig } from "@/lib/yur/routingConfig.js";
import { evaluateAutoPromote, pruneExpiredAutoOverrides } from "@/lib/yur/autoPromote.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const cfg = await getRoutingConfig();
    const ttlMs = cfg.autoPromoteTtlMs ?? 24 * 3600_000;
    const promotions = pruneExpiredAutoOverrides(cfg.powerOverridesAuto || {}, ttlMs);
    return NextResponse.json({
      enabled: !!cfg.autoPromoteEnabled,
      minWins: cfg.autoPromoteMinWins ?? 3,
      minRequests: cfg.autoPromoteMinRequests ?? 5,
      minSuccessRate: cfg.autoPromoteMinSuccessRate ?? 0.9,
      cooldownMs: cfg.autoPromoteCooldownMs ?? 3600_000,
      ttlMs,
      promotions,
    });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat status auto-promote" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const combo = typeof body?.combo === "string" && body.combo ? body.combo : null;
    const out = await evaluateAutoPromote({ comboName: combo });
    return NextResponse.json(out);
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menjalankan auto-promote" }, { status: 500 });
  }
}
