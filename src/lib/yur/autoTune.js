// YurRouter Fase 8 — Auto-tune ambang dari log keputusan (Routing Fase 3).
//
// Membaca yurRoutingLog (mode live): rasio eskalasi + kegagalan per tingkat,
// lalu mengusulkan penyesuaian ambang lightMax/heavyMin. Aturan pengaman
// (supaya ambang tidak berubah liar — sesuai tugas):
//   - Butuh N sampel minimum (default 50 keputusan live, 20 per tingkat).
//   - Langkah maks 5 poin per penerapan, dan hanya SATU aturan per penerapan
//     (yang penyimpangannya terbesar).
//   - Ambang tidak boleh saling bersilangan: lightMax ≤ heavyMin − 15,
//     lightMax ≥ 20, heavyMin ≤ 90.
//   - Default mode "suggest": hanya mengusulkan; penerapan butuh mode
//     "apply" di config ATAU apply eksplisit dari dashboard. Setiap
//     penerapan tercatat di kv `autotune:history` (20 terakhir) + alasan.

import { listRoutingDecisions, yurKv } from "@/lib/db/index.js";
import { getRoutingConfig, saveRoutingConfig } from "./routingConfig.js";

export const AUTOTUNE_HISTORY_KEY = "autotune:history";
export const AUTOTUNE_HISTORY_KEEP = 20;

const ESCALATION_HIGH = 0.3; // >30% request di tingkat itu naik → ambang terlalu rendah
const ESCALATION_LOW = 0.05; // <5% naik → ambang bisa dinaikkan (hemat biaya)

/**
 * Analisis murni dari baris log (tanpa DB) — diekspor untuk tes.
 * @param {Array} rows — keputusan live ({score, tier, escalations, outcome}).
 * @returns {{samples, perTier, proposals}}
 */
export function analyzeDecisions(rows, config = {}) {
  const minSamples = Number(config.autoTuneMinSamples ?? 50);
  const perTierMin = 20;
  const step = Number(config.autoTuneMaxStep ?? 5);
  const lightMax = Number(config.lightMax ?? 40);
  const heavyMin = Number(config.heavyMin ?? 70);
  const stats = {
    light: { n: 0, escalated: 0, failed: 0 },
    medium: { n: 0, escalated: 0, failed: 0 },
    heavy: { n: 0, escalated: 0, failed: 0 },
  };
  for (const r of rows || []) {
    const tier = r.tier;
    if (!stats[tier]) continue;
    stats[tier].n++;
    const esc = Array.isArray(r.escalations) ? r.escalations : [];
    if (esc.length > 0) stats[tier].escalated++;
    if (r.outcome === "all_failed" || r.outcome === "no_candidate") stats[tier].failed++;
  }
  const perTier = {};
  for (const [tier, s] of Object.entries(stats)) {
    perTier[tier] = {
      ...s,
      escalationRate: s.n ? Math.round((s.escalated / s.n) * 1000) / 1000 : null,
      failureRate: s.n ? Math.round((s.failed / s.n) * 1000) / 1000 : null,
    };
  }
  const samples = rows?.length ?? 0;
  const proposals = [];
  if (samples < minSamples) {
    return { samples, perTier, proposals, note: `Sampel belum cukup (${samples}/${minSamples} keputusan live) — auto-tune tidak mengusulkan apa pun.` };
  }
  // Aturan 1: terlalu banyak request ringan yang naik → turunkan lightMax
  // (lebih banyak tugas langsung masuk menengah).
  if (perTier.light.n >= perTierMin && perTier.light.escalationRate > ESCALATION_HIGH) {
    proposals.push({
      field: "lightMax",
      from: lightMax,
      to: Math.max(20, lightMax - step),
      reason: `${Math.round(perTier.light.escalationRate * 100)}% request ringan naik tingkat (ambang ${ESCALATION_HIGH * 100}%) — skor aturan meremehkan tugas.`,
      severity: perTier.light.escalationRate - ESCALATION_HIGH,
    });
  } else if (perTier.light.n >= perTierMin && perTier.light.escalationRate !== null && perTier.light.escalationRate < ESCALATION_LOW && perTier.light.failureRate < 0.1) {
    proposals.push({
      field: "lightMax",
      from: lightMax,
      to: Math.min(heavyMin - 15, lightMax + step),
      reason: `Hanya ${Math.round(perTier.light.escalationRate * 100)}% request ringan naik tingkat dan gagal <10% — ambang ringan bisa dinaikkan (lebih hemat).`,
      severity: ESCALATION_LOW - perTier.light.escalationRate,
    });
  }
  // Aturan 2: terlalu banyak request menengah yang naik ke berat → turunkan heavyMin.
  if (perTier.medium.n >= perTierMin && perTier.medium.escalationRate > ESCALATION_HIGH) {
    proposals.push({
      field: "heavyMin",
      from: heavyMin,
      to: Math.max(lightMax + 15, heavyMin - step),
      reason: `${Math.round(perTier.medium.escalationRate * 100)}% request menengah naik ke berat — skor aturan meremehkan tugas menengah.`,
      severity: perTier.medium.escalationRate - ESCALATION_HIGH,
    });
  } else if (perTier.medium.n >= perTierMin && perTier.medium.escalationRate !== null && perTier.medium.escalationRate < ESCALATION_LOW && perTier.medium.failureRate < 0.1) {
    proposals.push({
      field: "heavyMin",
      from: heavyMin,
      to: Math.min(90, heavyMin + step),
      reason: `Hanya ${Math.round(perTier.medium.escalationRate * 100)}% request menengah naik ke berat dan gagal <10% — ambang berat bisa dinaikkan (lebih hemat).`,
      severity: ESCALATION_LOW - perTier.medium.escalationRate,
    });
  }
  // Hanya satu aturan per penerapan: yang penyimpangannya terbesar.
  proposals.sort((a, b) => b.severity - a.severity);
  return { samples, perTier, proposals, note: proposals.length ? "Ada usulan penyesuaian (maks 1 diterapkan per run)." : "Tidak ada usulan — rasio eskalasi dalam batas wajar." };
}

/** Ambil keputusan live N hari terakhir lalu analisis. */
export async function getAutoTuneAnalysis({ days = 30 } = {}) {
  const cfg = await getRoutingConfig();
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const rows = await listRoutingDecisions({ mode: "live", limit: 5000, since }).catch(() => []);
  const analysis = analyzeDecisions(rows, cfg);
  return { ...analysis, days, mode: cfg.autoTuneMode || "suggest", current: { lightMax: cfg.lightMax, heavyMin: cfg.heavyMin } };
}

/**
 * Terapkan SATU usulan teratas (bila mode mengizinkan / apply eksplisit).
 * @returns {{applied: boolean, change?: object, note: string}}
 */
export async function applyAutoTune({ force = false } = {}) {
  const cfg = await getRoutingConfig();
  const analysis = await getAutoTuneAnalysis();
  const top = analysis.proposals[0];
  if (!top) return { applied: false, note: analysis.note };
  if (cfg.autoTuneMode !== "apply" && !force) {
    return { applied: false, note: `Mode auto-tune = "suggest" — usulan ${top.field} ${top.from} → ${top.to} belum diterapkan. Terapkan manual dari dashboard.` };
  }
  if (top.to === top.from) return { applied: false, note: "Usulan tidak mengubah ambang (sudah di batas)." };
  const next = await saveRoutingConfig({ [top.field]: top.to });
  const change = { field: top.field, from: top.from, to: top.to, reason: top.reason, at: new Date().toISOString(), samples: analysis.samples };
  try {
    const history = (await yurKv.get(AUTOTUNE_HISTORY_KEY, [])) || [];
    history.unshift(change);
    await yurKv.set(AUTOTUNE_HISTORY_KEY, history.slice(0, AUTOTUNE_HISTORY_KEEP));
  } catch { /* riwayat gagal = non-fatal */ }
  return { applied: true, change, note: `Ambang ${top.field} diubah ${top.from} → ${top.to}.`, config: { lightMax: next.lightMax, heavyMin: next.heavyMin } };
}

export async function getAutoTuneHistory() {
  try {
    return (await yurKv.get(AUTOTUNE_HISTORY_KEY, [])) || [];
  } catch {
    return [];
  }
}
