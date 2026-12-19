// YurRouter Fase 6 — API Scan (Fitur 4): liveness + masking + onboarding.
// GET: hasil scan terakhir, status kesehatan, dan daftar karantina.
// POST action: liveness | light | full | masking (ringan + otomatis komplek
// bila curiga) | onboarding | release-quarantine (manual pemilik).
//
// Fase 8 — tambahan:
// GET: + jadwal scan berkala, profil latensi, status sampling, sidik jari
// referensi, status masking.
// POST action: cross-provider | latency | save-reference | compare-reference
// | schedule-run (yang jatuh tempo) | schedule-run-now | schedule-seed
// | schedule-toggle.

import { NextResponse } from "next/server";
import { listScanResults, listFreeCatalogEntries, listScanSchedules, listLatencyProfiles, listReferenceFingerprints, listMaskingStatus } from "@/lib/db/index.js";
import { listAnnotatedModelHealth } from "@/lib/yur/modelHealth.js";
import { runLiveness, runMaskingScan, runOnboardingScan, releaseQuarantineManual } from "@/lib/yur/scan.js";
import { getSamplingStats } from "@/lib/yur/sampling.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [results, healthAnnotated, quarantine, schedules, latency, references, masking, sampling] = await Promise.all([
      listScanResults({ limit: 50 }),
      // Fix B: health teranotasi stale/orphan + prune yatim konservatif,
      // bukan baris mentah yang merah aktif selamanya.
      listAnnotatedModelHealth(),
      listFreeCatalogEntries({ status: "quarantine" }),
      listScanSchedules().catch(() => []),
      listLatencyProfiles().catch(() => []),
      listReferenceFingerprints().catch(() => []),
      listMaskingStatus().catch(() => []),
      getSamplingStats().catch(() => ({ enabled: true, rate: 0.01, total: 0, byVerdict: {}, days: 30 })),
    ]);
    return NextResponse.json({ results, health: healthAnnotated.rows, healthPruned: healthAnnotated.pruned, quarantine, schedules, latency, references, masking, sampling });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat scan" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { action, provider, model, claimedModel, reason } = body;

    // Aksi tanpa target model (jadwal).
    if (action === "schedule-run") {
      const { runDueScans } = await import("@/lib/yur/scanSchedule.js");
      const out = await runDueScans({ limit: Math.max(1, Math.min(20, Math.floor(Number(body.limit)) || 5)) });
      return NextResponse.json(out);
    }
    if (action === "schedule-seed") {
      const { seedSchedulesForActiveModels } = await import("@/lib/yur/scanSchedule.js");
      const created = await seedSchedulesForActiveModels({ limit: Number(body.limit) || 100 });
      return NextResponse.json({ created });
    }
    if (action === "schedule-run-now") {
      if (!provider || !model) return NextResponse.json({ error: "provider dan model wajib diisi" }, { status: 400 });
      const { runOneScheduledScan } = await import("@/lib/yur/scanSchedule.js");
      const kind = body.kind === "full" ? "full" : "light";
      const out = await runOneScheduledScan({ provider, model, claimedModel, kind, intervalDays: kind === "full" ? 30 : 7 });
      return NextResponse.json(out);
    }
    if (action === "schedule-toggle") {
      if (!provider || !model) return NextResponse.json({ error: "provider dan model wajib diisi" }, { status: 400 });
      const { upsertScanSchedule } = await import("@/lib/db/index.js");
      const kind = body.kind === "full" ? "full" : "light";
      const row = await upsertScanSchedule({
        provider, model, kind, claimedModel,
        intervalDays: kind === "full" ? 30 : 7,
        nextRunAt: body.nextRunAt || new Date().toISOString(),
        enabled: body.enabled === false ? 0 : 1,
      });
      return NextResponse.json({ schedule: row });
    }

    if (!provider || !model) {
      return NextResponse.json({ error: "provider dan model wajib diisi" }, { status: 400 });
    }
    if (action === "liveness") {
      // Item 3: connectionId (akun terpilih) diteruskan sebagai pin akun.
      const result = await runLiveness({ provider, model, preferredConnectionId: typeof body.connectionId === "string" && body.connectionId ? body.connectionId : null });
      return NextResponse.json({ result });
    }
    if (action === "light" || action === "full" || action === "masking") {
      if (action === "light") {
        const { runLightScan } = await import("@/lib/yur/scan.js");
        const result = await runLightScan({ provider, model, claimedModel, preferredConnectionId: typeof body.connectionId === "string" && body.connectionId ? body.connectionId : null });
        return NextResponse.json({ result });
      }
      if (action === "full") {
        const { runFullScan } = await import("@/lib/yur/scan.js");
        const result = await runFullScan({ provider, model, claimedModel, preferredConnectionId: typeof body.connectionId === "string" && body.connectionId ? body.connectionId : null });
        return NextResponse.json({ result });
      }
      const out = await runMaskingScan({ provider, model, claimedModel, preferredConnectionId: typeof body.connectionId === "string" && body.connectionId ? body.connectionId : null });
      return NextResponse.json(out);
    }
    if (action === "onboarding") {
      const out = await runOnboardingScan({ provider, model, claimedModel, preferredConnectionId: typeof body.connectionId === "string" && body.connectionId ? body.connectionId : null });
      return NextResponse.json(out);
    }
    if (action === "release-quarantine") {
      const out = await releaseQuarantineManual({ provider, model, reason });
      return NextResponse.json(out);
    }
    // ── Fase 8 ──
    if (action === "cross-provider") {
      const { compareCrossProvider } = await import("@/lib/yur/crossProvider.js");
      const ref = String(body.referenceModel || "");
      const i = ref.indexOf("/");
      if (i <= 0) return NextResponse.json({ error: "referenceModel wajib diisi sebagai \"provider/model\"" }, { status: 400 });
      const out = await compareCrossProvider({
        provider, model, claimedModel,
        referenceProvider: ref.slice(0, i), referenceModel: ref.slice(i + 1),
      });
      return NextResponse.json(out);
    }
    if (action === "latency") {
      const { latencyTestForScan } = await import("@/lib/yur/latency.js");
      const test = await latencyTestForScan({ provider, model, modelStr: `${provider}/${model}` });
      return NextResponse.json({ test });
    }
    if (action === "save-reference") {
      const { getLatestScanResult } = await import("@/lib/db/index.js");
      const { saveReferenceFromScan } = await import("@/lib/yur/reference.js");
      const latest = await getLatestScanResult(provider, model, "masking-full");
      const out = await saveReferenceFromScan({ provider, model, scanResult: latest });
      return NextResponse.json(out);
    }
    if (action === "compare-reference") {
      const { compareToReference } = await import("@/lib/yur/reference.js");
      const out = await compareToReference({ provider, model, claimedModel });
      return NextResponse.json(out);
    }
    return NextResponse.json({ error: `action tidak dikenal: ${action}` }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menjalankan scan" }, { status: e?.status || 500 });
  }
}
