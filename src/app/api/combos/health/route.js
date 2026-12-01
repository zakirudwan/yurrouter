// YurRouter Fase C (item 9) — kesehatan combo ala KeiRouter.
// GET /api/combos/health -> agregasi SATU panggilan (tanpa N+1 dari klien):
//   { today: { requests, tokens, cost }, activeKeys, totalCombos,
//     troubledCount, combos: [{ name, status, members[], requests24h,
//     successes24h, successRate, worstMember }] }
//
// Sumber data (tanpa collector kedua):
// - Kesehatan per anggota: health matrix 24 jam (item 19). Anggota
//   TANPA baris di matrix = idle (ditangani eksplisit, bukan error).
// - Request/token/biaya hari ini: getUsageStats("today") yang sudah ada
//   (usageDaily/usageHistory).
// - Key aktif / combo terdaftar: hitung dari tabel apiKeys + combos.
//
// Status combo:
//   idle     — tidak ada anggota yang punya data sama sekali.
//   down     — semua anggota berdata berstatus error.
//   degraded — ada anggota error/degraded, tapi ada juga yang sehat.
//   healthy  — ada anggota sehat dan tidak ada yang error/degraded.
// "Bermasalah" (kartu peringatan pink) = degraded atau down.

import { NextResponse } from "next/server";
import { getHealthMatrix } from "@/lib/yur/healthCollector.js";
import { getUsageStats } from "@/lib/usageDb";
import { getCombos } from "@/lib/db/index.js";
import { getApiKeys } from "@/lib/db/index.js";
import { getComboExpansion } from "@/sse/services/model.js";
import { canonicalProviderId } from "@/sse/services/comboSteps.js";

export const dynamic = "force-dynamic";

function comboStatus(members) {
  const withData = members.filter((m) => m.status !== "idle");
  if (!withData.length) return "idle";
  const errors = withData.filter((m) => m.status === "error");
  const bad = withData.filter((m) => m.status === "error" || m.status === "degraded");
  if (errors.length === withData.length) return "down";
  if (bad.length) return "degraded";
  return "healthy";
}

export async function GET() {
  try {
    const [matrix, today, combos, keys] = await Promise.all([
      getHealthMatrix({ range: "24h" }),
      getUsageStats("today").catch(() => null),
      getCombos().catch(() => []),
      getApiKeys().catch(() => []),
    ]);
    const healthByKey = new Map();
    for (const p of matrix?.providers || []) {
      for (const m of p.models || []) {
        healthByKey.set(`${m.provider}/${m.model}`, {
          status: m.status || "idle",
          requests: m.requests ?? 0,
          successes: m.successes ?? 0,
          successRate: typeof m.successRate === "number" ? m.successRate : null,
        });
      }
    }
    const llmCombos = (combos || []).filter((c) => !c.kind || c.kind === "llm");
    const out = [];
    for (const combo of llmCombos) {
      let members = [];
      try {
        const expansion = await getComboExpansion(combo.name, {});
        members = (expansion?.members || []).map((modelStr) => {
          // Kunci matrix memakai provider KANONIK ("antigravity/..."),
          // sementara anggota combo bisa memakai alias ("ag/...").
          const [provider, ...rest] = String(modelStr).split("/");
          const canonical = `${canonicalProviderId(provider)}/${rest.join("/")}`;
          const h = healthByKey.get(canonical) || healthByKey.get(modelStr);
          return {
            model: modelStr,
            status: h?.status || "idle",
            requests: h?.requests ?? 0,
            successes: h?.successes ?? 0,
            successRate: h?.successRate ?? null,
          };
        });
      } catch {
        members = [];
      }
      const requests24h = members.reduce((n, m) => n + (m.requests || 0), 0);
      const successes24h = members.reduce((n, m) => n + (m.successes || 0), 0);
      const worst = members.find((m) => m.status === "error")
        || members.find((m) => m.status === "degraded")
        || null;
      out.push({
        name: combo.name,
        status: comboStatus(members),
        members,
        requests24h,
        successes24h,
        successRate: requests24h > 0 ? successes24h / requests24h : null,
        worstMember: worst?.model || null,
      });
    }
    const troubledCount = out.filter((c) => c.status === "degraded" || c.status === "down").length;
    return NextResponse.json({
      today: {
        requests: today?.totalRequests ?? 0,
        tokens: (today?.totalPromptTokens ?? 0) + (today?.totalCompletionTokens ?? 0),
        cost: today?.totalCost ?? 0,
      },
      activeKeys: (keys || []).filter((k) => k.isActive !== false).length,
      totalCombos: llmCombos.length,
      troubledCount,
      combos: out,
    });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat kesehatan combo" }, { status: 500 });
  }
}
