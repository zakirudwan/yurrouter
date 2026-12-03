// Helper murni halaman Routing v2 — bentuk data sama dengan halaman
// Routing legacy: /api/yur/routing/{config,ladder,decisions}.
// Edit dasar (ambang, shadow, budget, judge, strategi) disimpan lewat
// PUT /api/yur/routing/config yang sama; preset/label/job tetap legacy.

const TIER_LABELS = { light: "Ringan", medium: "Menengah", heavy: "Berat" };

export function tierLabel(tier) {
  return TIER_LABELS[tier] || tier || "—";
}

function fmtUsd(micro) {
  if (micro === null || micro === undefined) return "—";
  return `$${(micro / 1_000_000).toFixed(2)}`;
}

/** Baris ringkasan konfigurasi aktif (subset yang ditampilkan legacy di kepala halaman). */
export function configRows(config) {
  if (!config) return [];
  const rows = [
    { label: "Preset", value: config.routingPreset || "smart" },
    { label: "Ambang ringan", value: `skor < ${config.lightMax ?? "—"}` },
    { label: "Ambang berat", value: `skor ≥ ${config.heavyMin ?? "—"}` },
    { label: "Shadow mode", value: config.shadowMode ? "Nyala" : "Mati" },
    { label: "Anggaran per permintaan", value: fmtUsd(config.perRequestBudgetMicroUsd) },
    { label: "Budget bulanan", value: fmtUsd(config.monthlyBudgetMicroUsd) },
    { label: "Judge", value: config.judgeEnabled === false ? "Mati" : "Nyala" },
    { label: "Strategi smart", value: config.smartStrategy || "smart-ladder" },
  ];
  if (config.offlineOnly) rows.push({ label: "Mode offline", value: "Nyala — hanya model lokal" });
  if (config.chaosEnabled) rows.push({ label: "Chaos mode", value: "Nyala" });
  return rows;
}

/** Hitungan model per tingkat dari tangga. */
export function ladderCounts(ladder) {
  const counts = { total: 0, light: 0, medium: 0, heavy: 0 };
  for (const entry of ladder || []) {
    counts.total += 1;
    if (entry?.tier in counts) counts[entry.tier] += 1;
  }
  return counts;
}

/** Tangga urut power naik lalu nama — urutan baca yang stabil. */
export function sortedLadder(ladder) {
  return [...(ladder || [])].sort(
    (a, b) => (a.power ?? 99) - (b.power ?? 99) || String(a.modelStr).localeCompare(String(b.modelStr))
  );
}

export function ladderPrice(entry) {
  if (!entry?.priceKnown) return "—";
  return `$${entry.costIn ?? "?"}/$${entry.costOut ?? "?"}`;
}

export function formatDecisionDate(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Satu baris ringkas keputusan routing, sama isi dengan summary legacy. */
export function decisionSummary(d) {
  const parts = [
    `#${d.id}`,
    formatDecisionDate(d.createdAt),
    `skor ${d.score ?? "—"}`,
    tierLabel(d.tier),
    d.chosenModel || "—",
  ];
  if (d.strategy) parts.push(`strategi ${d.strategy}`);
  if (d.mode === "shadow" && d.actualModel) {
    parts.push(`jalan: ${d.actualModel}${d.shadowDiffers ? " — berbeda" : " — sama"}`);
  }
  if (d.mode === "combo" && d.actualModel) parts.push(`menang: ${d.actualModel}`);
  if (d.outcome) parts.push(d.outcome);
  return parts.join(" · ");
}

export const SMART_STRATEGIES = [
  { value: "smart-ladder", label: "Smart ladder — termurah dulu (bawaan)" },
  { value: "cost-optimized", label: "Cost-optimized — paling murah (harga tak diketahui terakhir)" },
  { value: "least-used", label: "Least-used — paling jarang dipakai 24 jam" },
  { value: "headroom", label: "Headroom — p95 latensi terendah" },
];

/** Nilai awal formulir edit dasar dari konfigurasi server. */
export function routingFormFromConfig(config) {
  const c = config || {};
  return {
    lightMax: c.lightMax ?? 40,
    heavyMin: c.heavyMin ?? 70,
    shadowMode: !!c.shadowMode,
    judgeEnabled: c.judgeEnabled !== false,
    smartStrategy: c.smartStrategy || "smart-ladder",
    perRequestBudgetUsd: ((c.perRequestBudgetMicroUsd ?? 0) / 1_000_000).toFixed(2),
    monthlyBudgetUsd: ((c.monthlyBudgetMicroUsd ?? 0) / 1_000_000).toFixed(2),
    heavyKeywords: (c.heavyKeywords || []).join(", "),
    lightKeywords: (c.lightKeywords || []).join(", "),
  };
}

function parseKeywords(text) {
  return String(text || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Patch PUT dari formulir edit dasar. Validasi meniru server
 * (0 <= lightMax < heavyMin <= 100, budget > 0) supaya kesalahan
 * ketahuan sebelum request; server tetap penentu akhir.
 * @returns {{ok:true, patch:object}|{ok:false, error:string}}
 */
export function routingPatchFromForm(form) {
  const lightMax = Number(form?.lightMax);
  const heavyMin = Number(form?.heavyMin);
  if (!Number.isFinite(lightMax) || !Number.isFinite(heavyMin) || !(lightMax >= 0 && lightMax < heavyMin && heavyMin <= 100)) {
    return { ok: false, error: "Ambang tidak valid: butuh 0 ≤ ambang ringan < ambang berat ≤ 100." };
  }
  const perRequest = Number(form?.perRequestBudgetUsd);
  const monthly = Number(form?.monthlyBudgetUsd);
  if (!Number.isFinite(perRequest) || perRequest <= 0) {
    return { ok: false, error: "Anggaran per permintaan harus lebih dari 0 USD." };
  }
  if (!Number.isFinite(monthly) || monthly <= 0) {
    return { ok: false, error: "Budget bulanan harus lebih dari 0 USD." };
  }
  if (!SMART_STRATEGIES.some((s) => s.value === form?.smartStrategy)) {
    return { ok: false, error: "Strategi smart tidak dikenal." };
  }
  return {
    ok: true,
    patch: {
      lightMax,
      heavyMin,
      shadowMode: !!form.shadowMode,
      judgeEnabled: !!form.judgeEnabled,
      smartStrategy: form.smartStrategy,
      perRequestBudgetMicroUsd: Math.round(perRequest * 1_000_000),
      monthlyBudgetMicroUsd: Math.round(monthly * 1_000_000),
      heavyKeywords: parseKeywords(form.heavyKeywords),
      lightKeywords: parseKeywords(form.lightKeywords),
    },
  };
}
