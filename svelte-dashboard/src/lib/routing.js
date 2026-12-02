// Helper murni halaman Routing v2 (ringkasan baca) — bentuk data sama
// dengan halaman Routing legacy: /api/yur/routing/{config,ladder,decisions}.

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
    { label: "Budget per request", value: fmtUsd(config.perRequestBudgetMicroUsd) },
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
