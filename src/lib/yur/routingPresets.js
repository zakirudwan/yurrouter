// YurRouter Fase C (item 25) — preset auto-routing.
//
// PRESET di atas routing:config yang sama (item 6) — BUKAN sistem
// config kedua dan BUKAN duplikasi logika smart ladder. Satu preset =
// satu bundel nilai config (ambang, keyword, judge, smartStrategy,
// budget, offlineOnly, + sub-flag intent/subscription). Menerapkan
// preset = PUT nilai-nilai itu ke routing:config + mencatat
// routingPreset yang aktif. Pemilik tetap bisa mengubah tiap nilai
// manual sesudahnya (preset hanya titik awal).
//
// ─── Arti tiap preset ─────────────────────────────────────────────────
//   smart  seimbang (default): ambang bawaan, tangga smart-ladder,
//          judge aktif, intent classifier aktif.
//   lkgp   history-first (OmniRoute: "routing based on historical
//          success rates and performance"): smartStrategy headroom
//          (successRate + p95 dari health matrix), judge aktif,
//          subscription-first aktif (akun langganan yang terbukti).
//   coding tugas kode: ambang diturunkan (lebih mudah naik tingkat),
//          keyword kode ditambahkan ke heavyKeywords (gabung, bukan
//          ganti), capability minimum 7, judge aktif.
//   fast   kecepatan: ambang dinaikkan (bertahan di ringan), headroom,
//          judge MATI (tanpa panggilan ekstra).
//   cheap  hemat: cost-optimized, ambang dinaikkan, judge MATI,
//          budget per request dipangkas ke $0,10.
//   offline hanya model lokal/node: offlineOnly=true, judge MATI.
//          Bila tidak ada provider lokal yang terhubung, auto/smart
//          mengembalikan 503 "tidak ada model lokal" (tanpa fail-open
//          ke cloud — itu gunanya offline).
//
// Preset hanya bisa dipakai bila routingVariantsEnabled (default mati).

export const ROUTING_PRESETS = {
  smart: {
    label: "Smart — seimbang",
    description: "Ambang bawaan, tangga smart-ladder, judge aktif. Titik awal yang aman.",
    patch: {
      lightMax: 40, heavyMin: 70, smartStrategy: "smart-ladder",
      judgeEnabled: true, capabilityMinLevel: 5,
      intentClassifierEnabled: true, subscriptionFirstEnabled: false,
      offlineOnly: false, perRequestBudgetMicroUsd: 500_000,
    },
  },
  lkgp: {
    label: "LKGP — riwayat & performa",
    description: "Pilih model dari rekam jejak (successRate + p95 latensi), judge aktif, langganan didahulukan.",
    patch: {
      lightMax: 40, heavyMin: 70, smartStrategy: "headroom",
      judgeEnabled: true, capabilityMinLevel: 5,
      intentClassifierEnabled: true, subscriptionFirstEnabled: true,
      offlineOnly: false, perRequestBudgetMicroUsd: 500_000,
    },
  },
  coding: {
    label: "Coding — tugas kode",
    description: "Ambang diturunkan, keyword kode ditambahkan, capability minimum 7, judge aktif.",
    patch: {
      lightMax: 30, heavyMin: 60, smartStrategy: "smart-ladder",
      judgeEnabled: true, capabilityMinLevel: 7,
      intentClassifierEnabled: true, subscriptionFirstEnabled: false,
      offlineOnly: false, perRequestBudgetMicroUsd: 500_000,
      heavyKeywordsAdd: ["```", "function", "debug", "refactor", "stack trace", "tulis kode", "buatkan fungsi", "perbaiki bug"],
    },
  },
  fast: {
    label: "Fast — kecepatan",
    description: "Bertahan di tingkat ringan, p95 latensi terendah dulu, tanpa panggilan judge.",
    patch: {
      lightMax: 70, heavyMin: 90, smartStrategy: "headroom",
      judgeEnabled: false, capabilityMinLevel: 5,
      intentClassifierEnabled: false, subscriptionFirstEnabled: false,
      offlineOnly: false, perRequestBudgetMicroUsd: 500_000,
    },
  },
  cheap: {
    label: "Cheap — hemat",
    description: "Model termurah dulu, ambang dinaikkan, budget per request $0,10.",
    patch: {
      lightMax: 60, heavyMin: 85, smartStrategy: "cost-optimized",
      judgeEnabled: false, capabilityMinLevel: 5,
      intentClassifierEnabled: false, subscriptionFirstEnabled: false,
      offlineOnly: false, perRequestBudgetMicroUsd: 100_000,
    },
  },
  offline: {
    label: "Offline — hanya model lokal",
    description: "Hanya model lokal/node. Tanpa provider lokal yang terhubung, auto/smart mengembalikan 503.",
    patch: {
      lightMax: 40, heavyMin: 70, smartStrategy: "smart-ladder",
      judgeEnabled: false, capabilityMinLevel: 5,
      intentClassifierEnabled: false, subscriptionFirstEnabled: false,
      offlineOnly: true, perRequestBudgetMicroUsd: 500_000,
    },
  },
};

export const ROUTING_PRESET_NAMES = Object.keys(ROUTING_PRESETS);

/**
 * Terapkan preset ke config saat ini → patch yang bisa disimpan via
 * saveRoutingConfig. heavyKeywordsAdd digabung (union, tanpa duplikat)
 * dengan heavyKeywords yang sudah ada; kunci heavyKeywordsAdd sendiri
 * tidak disimpan.
 */
export function applyPresetPatch(config, presetName) {
  const preset = ROUTING_PRESETS[presetName];
  if (!preset) return null;
  const { heavyKeywordsAdd, ...rest } = preset.patch;
  const patch = { ...rest, routingPreset: presetName };
  if (heavyKeywordsAdd?.length) {
    const existing = Array.isArray(config?.heavyKeywords) ? config.heavyKeywords : [];
    const seen = new Set(existing.map((k) => String(k).toLowerCase()));
    const merged = [...existing];
    for (const kw of heavyKeywordsAdd) {
      if (!seen.has(String(kw).toLowerCase())) { merged.push(kw); seen.add(String(kw).toLowerCase()); }
    }
    patch.heavyKeywords = merged;
  }
  return patch;
}
