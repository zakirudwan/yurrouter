// Helper murni halaman Usage v2 — bentuk data sama dengan
// UsageStats.js + OverviewCards.js (GET /api/usage/stats?period=...).

export const PERIODS = [
  { value: "today", label: "Hari ini" },
  { value: "24h", label: "24 jam" },
  { value: "7d", label: "7 hari" },
  { value: "30d", label: "30 hari" },
  { value: "60d", label: "60 hari" },
  { value: "all", label: "Semua" },
];

export function formatNumber(n) {
  return new Intl.NumberFormat("id-ID").format(n || 0);
}

export function formatCost(n) {
  return `$${(n || 0).toFixed(2)}`;
}

/** Empat angka ringkasan (kartu grid legacy: request, masuk, keluar, biaya). */
export function overview(stats) {
  const s = stats || {};
  return [
    { id: "requests", label: "Total request", icon: "bolt", value: formatNumber(s.totalRequests), sub: null },
    {
      id: "in",
      label: "Token masuk",
      icon: "arrow_downward",
      value: formatNumber(s.totalPromptTokens),
      sub: s.totalCachedTokens ? `termasuk ${formatNumber(s.totalCachedTokens)} cached` : null,
    },
    { id: "out", label: "Token keluar", icon: "arrow_upward", value: formatNumber(s.totalCompletionTokens), sub: null },
    {
      id: "cost",
      label: "Estimasi biaya upstream",
      icon: "payments",
      value: `~${formatCost(s.totalCost)}`,
      sub: "estimasi, bukan tagihan",
    },
  ];
}

/**
 * Baris teratas dari peta byModel/byProvider/byApiKey, urut request
 * terbanyak. `nameOf` mengambil nama tampil dari satu entri.
 */
export function topRows(map, nameOf, limit = 8) {
  return Object.entries(map || {})
    .map(([key, data]) => ({
      key,
      name: nameOf(data, key),
      requests: data?.requests || 0,
      promptTokens: data?.promptTokens || 0,
      completionTokens: data?.completionTokens || 0,
      cost: data?.cost || 0,
    }))
    .sort((a, b) => b.requests - a.requests || b.promptTokens + b.completionTokens - (a.promptTokens + a.completionTokens))
    .slice(0, limit);
}

export function modelName(data, key) {
  if (data?.rawModel) return data.provider ? `${data.rawModel} · ${data.provider}` : data.rawModel;
  return key;
}

export function providerName(data, key) {
  return data?.provider || key;
}

/** Bucket grafik -> tinggi batang persen (token), aman untuk data kosong. */
export function chartBars(buckets) {
  const list = Array.isArray(buckets) ? buckets : [];
  const max = Math.max(0, ...list.map((b) => b?.tokens || 0));
  return list.map((b) => ({
    label: b?.label || "",
    tokens: b?.tokens || 0,
    requests: b?.requests || 0,
    heightPct: max > 0 ? Math.max(2, Math.round(((b?.tokens || 0) / max) * 100)) : 0,
  }));
}

export function isEmptyUsage(stats) {
  return !stats || (stats.totalRequests || 0) === 0;
}
