// YurRouter Fase 6 — API Scan (Fitur 4): liveness + masking + onboarding.
// GET: hasil scan terakhir, status kesehatan, dan daftar karantina.
// POST action: liveness | light | full | masking (ringan + otomatis komplek
// bila curiga) | onboarding | release-quarantine (manual pemilik).

import { NextResponse } from "next/server";
import { listScanResults, listModelHealth, listFreeCatalogEntries } from "@/lib/db/index.js";
import { runLiveness, runMaskingScan, runOnboardingScan, releaseQuarantineManual } from "@/lib/yur/scan.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [results, health, quarantine] = await Promise.all([
      listScanResults({ limit: 50 }),
      listModelHealth(),
      listFreeCatalogEntries({ status: "quarantine" }),
    ]);
    return NextResponse.json({ results, health, quarantine });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat scan" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { action, provider, model, claimedModel, reason } = body;
    if (!provider || !model) {
      return NextResponse.json({ error: "provider dan model wajib diisi" }, { status: 400 });
    }
    if (action === "liveness") {
      const result = await runLiveness({ provider, model });
      return NextResponse.json({ result });
    }
    if (action === "light" || action === "full" || action === "masking") {
      if (action === "light") {
        const { runLightScan } = await import("@/lib/yur/scan.js");
        const result = await runLightScan({ provider, model, claimedModel });
        return NextResponse.json({ result });
      }
      if (action === "full") {
        const { runFullScan } = await import("@/lib/yur/scan.js");
        const result = await runFullScan({ provider, model, claimedModel });
        return NextResponse.json({ result });
      }
      const out = await runMaskingScan({ provider, model, claimedModel });
      return NextResponse.json(out);
    }
    if (action === "onboarding") {
      const out = await runOnboardingScan({ provider, model, claimedModel });
      return NextResponse.json(out);
    }
    if (action === "release-quarantine") {
      const out = await releaseQuarantineManual({ provider, model, reason });
      return NextResponse.json(out);
    }
    return NextResponse.json({ error: `action tidak dikenal: ${action}` }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menjalankan scan" }, { status: 500 });
  }
}
