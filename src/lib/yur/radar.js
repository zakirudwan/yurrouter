// YurRouter Fase F (item 31) — Radar: katalog penemuan dari DATA LOKAL SAJA.
//
// Agregator read-only tipis di atas repo yang sudah ada — TIDAK ada tabel
// baru, TIDAK ada fetch eksternal, TIDAK ada cron/scheduler. Empat seksi:
//
//   combos  — combo yang ada (+ preset + status kesehatan per combo)
//   intel   — model gratis peringkat teratas, provider terhubung, model
//             yang baru lolos scan/liveness
//   offers  — entri freeCatalog yang routable + limit/budget-nya
//   setup   — checklist penyiapan (dihitung dari data koneksi yang ada)
//
// `buildRadarData` murni (tanpa I/O) supaya unit-testable; `getRadarData`
// mengompos repo yang sudah ada, tiap sumber dibungkus .catch() supaya satu
// sumber gagal tidak meruntuhkan tiga seksi lainnya (seksi itu kosong,
// bukan error).

import { getCombos } from "@/lib/db/index.js";
import { getProviderConnections } from "@/lib/db/index.js";
import { listFreeCatalogEntries } from "@/lib/db/index.js";
import { listScanResults } from "@/lib/db/index.js";
import { getHealthMatrix } from "./healthCollector.js";
import { getFreeRankings } from "./freeRankings.js";
import { getRoutingConfig } from "./routingConfig.js";
import { loadLadderEntries } from "./ladder.js";
import { buildPresetItems } from "@/lib/comboPresets";
import { getComboExpansion } from "@/sse/services/model.js";
import { canonicalProviderId } from "@/sse/services/comboSteps.js";
import { freeNoAuthLlmProviderIds } from "./freeNoAuth.js";

const TOP_FREE_LIMIT = 5;
const RECENT_SCAN_LIMIT = 5;
const OFFER_LIMIT = 12;

function asArray(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Ambil angka dari nilai limit/budget; string deskriptif (mis. "$0.25/week
 *  shared...") BUKAN angka -> null (diurutkan ke belakang, bukan ditebak). */
function numericOrNull(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && /^\d+(\.\d+)?$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Urutan offers (perbaikan M10 — sebelumnya urutan katalog apa adanya):
 * kapasitas terbesar dulu — anggaran token bulanan (numerik) desc, lalu
 * TPM desc, lalu context window desc; tanpa angka diurutkan ke belakang.
 * Tie-break deterministik provider/modelId. Kriteria ini dipilih karena
 * Radar menjawab "penawaran gratis mana yang paling longgar dipakai",
 * bukan "mana yang paling cepat" (itu tugas peringkat / halaman Free Pool).
 */
function compareOffers(a, b) {
  const budgetA = numericOrNull(a?.monthlyTokenBudget);
  const budgetB = numericOrNull(b?.monthlyTokenBudget);
  if (budgetA !== budgetB) return (budgetB ?? -1) - (budgetA ?? -1);
  const tpmA = numericOrNull(a?.tpmLimit);
  const tpmB = numericOrNull(b?.tpmLimit);
  if (tpmA !== tpmB) return (tpmB ?? -1) - (tpmA ?? -1);
  const ctxA = numericOrNull(a?.contextWindow);
  const ctxB = numericOrNull(b?.contextWindow);
  if (ctxA !== ctxB) return (ctxB ?? -1) - (ctxA ?? -1);
  return `${a?.provider || ""}/${a?.modelId || ""}`.localeCompare(`${b?.provider || ""}/${b?.modelId || ""}`);
}

function comboStatus(members) {
  const withData = (members || []).filter((m) => m.status && m.status !== "idle");
  if (!withData.length) return "idle";
  const errors = withData.filter((m) => m.status === "error");
  const bad = withData.filter((m) => m.status === "error" || m.status === "degraded");
  if (errors.length === withData.length) return "down";
  if (bad.length) return "degraded";
  return "healthy";
}

/** Status kesehatan per combo dari health matrix (24 jam), tanpa collector baru. */
async function comboHealthByName(combos, matrix) {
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
  const out = new Map();
  for (const combo of combos || []) {
    let members = [];
    try {
      const expansion = await getComboExpansion(combo.name, {});
      members = (expansion?.members || []).map((modelStr) => {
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
    out.set(combo.name, {
      status: comboStatus(members),
      members: members.length,
      requests24h,
      successes24h,
      successRate: requests24h > 0 ? successes24h / requests24h : null,
    });
  }
  return out;
}

/**
 * Bangun payload Radar dari potongan data lokal (semua opsional/null-tolerant).
 * @param {object} input
 */
export function buildRadarData(input = {}) {
  const combosRaw = Array.isArray(input.combos) ? input.combos : [];
  const presetsRaw = Array.isArray(input.presets) ? input.presets : [];
  const comboHealth = input.comboHealth instanceof Map ? input.comboHealth : new Map();
  const rankingsRaw = Array.isArray(input.rankings) ? input.rankings : [];
  const connectionsRaw = Array.isArray(input.connections) ? input.connections : [];
  const scanRaw = Array.isArray(input.scanResults) ? input.scanResults : [];
  const catalogRaw = Array.isArray(input.catalog) ? input.catalog : [];
  const ladderCount = Number.isFinite(input.ladderCount) ? input.ladderCount : 0;
  const routingConfig = input.routingConfig && typeof input.routingConfig === "object" ? input.routingConfig : null;

  // --- Combos ---
  const comboItems = combosRaw.map((c) => {
    const health = comboHealth.get(c?.name) || {};
    return {
      name: c?.name || "",
      kind: c?.kind || "llm",
      models: asArray(c?.models),
      status: health.status || "idle",
      members: health.members ?? asArray(c?.models).length,
      requests24h: health.requests24h ?? 0,
      successRate: health.successRate ?? null,
    };
  });
  const troubledCount = comboItems.filter((c) => c.status === "degraded" || c.status === "down").length;

  // --- Intel ---
  // Peringkat teratas apa adanya: yang cukup data dulu (sudah terurut dari
  // getFreeRankings), lalu yang "data belum cukup" tetap tampil dengan badge.
  // Diurutkan defensif di sini juga (ranked dulu, lalu skor desc) supaya
  // buildRadarData tidak bergantung pada urutan input. Entri yang belum
  // ranked membawa label eksplisit "data belum cukup" (perbaikan M10 —
  // sebelumnya model skor 50.0 prior tampil tanpa penanda bahwa skornya
  // belum berbasis data).
  const topFree = rankingsRaw
    .slice()
    .sort((x, y) => {
      const rx = x?.ranked === true;
      const ry = y?.ranked === true;
      if (rx !== ry) return rx ? -1 : 1;
      return (y?.score ?? -1) - (x?.score ?? -1)
        || `${x?.provider || ""}/${x?.model || ""}`.localeCompare(`${y?.provider || ""}/${y?.model || ""}`);
    })
    .slice(0, TOP_FREE_LIMIT)
    .map((e) => ({
      provider: e.provider,
      model: e.model,
      displayName: e.displayName || null,
      score: e.score ?? null,
      successRate: e.successRate ?? null,
      ranked: e.ranked ?? false,
      label: e.ranked ? null : "data belum cukup",
    }));
  const activeConnections = connectionsRaw.filter((c) => c && c.isActive !== false);
  // Provider free no-auth LLM (opencode, devin-cli, pollinations) ikut
  // terdaftar walau tanpa baris koneksi — mereka bisa di-routing lewat
  // koneksi virtual noauth. Input opsional supaya buildRadarData tetap
  // murni; getRadarData mengisinya dari registry + koneksi (deactivated
  // tersingkir di freeNoAuth.js).
  const noAuthProviders = Array.isArray(input.noAuthProviders) ? input.noAuthProviders : [];
  const connectedProviders = [...new Set([
    ...activeConnections.map((c) => c.provider).filter(Boolean),
    ...noAuthProviders.filter(Boolean),
  ])].sort();
  // Model yang baru lolos scan: dedup per provider/model, ambil yang terbaru.
  const seenScan = new Set();
  const recentlyScanned = [];
  for (const r of scanRaw) {
    if (!r?.provider || !r?.model) continue;
    const key = `${r.provider}/${r.model}`;
    if (seenScan.has(key)) continue;
    seenScan.add(key);
    recentlyScanned.push({
      provider: r.provider,
      model: r.model,
      verdict: r.verdict || null,
      kind: r.kind || null,
      scannedAt: r.createdAt || r.scannedAt || r.updatedAt || null,
    });
    if (recentlyScanned.length >= RECENT_SCAN_LIMIT) break;
  }

  // --- Offers ---
  const routable = catalogRaw.filter(
    (e) => e && e.status === "active" && (e.routable === 1 || e.routable === true)
  );
  const offers = routable.slice().sort(compareOffers).slice(0, OFFER_LIMIT).map((e) => ({
    provider: e.provider,
    modelId: e.modelId,
    displayName: e.displayName || null,
    rpmLimit: e.rpmLimit ?? null,
    rpdLimit: e.rpdLimit ?? null,
    tpmLimit: e.tpmLimit ?? null,
    tpdLimit: e.tpdLimit ?? null,
    monthlyTokenBudget: e.monthlyTokenBudget ?? null,
    contextWindow: e.contextWindow ?? null,
    power: e.power ?? null,
    sizeLabel: e.sizeLabel || null,
    source: e.source || null,
  }));

  // --- Setup (checklist dinamis dari data yang sudah ada) ---
  const hasProvider = connectedProviders.length > 0;
  const hasCombo = comboItems.length > 0;
  const hasRoutableOffer = routable.length > 0;
  const hasScan = scanRaw.length > 0;
  // Kill-switch strategi/varian: tangga terisi saja tidak berarti
  // auto-routing jalan seperti yang dikonfigurasi. Strategi smart yang
  // di-kill-switch (strategiesEnabled[smartStrategy] === false) jatuh ke
  // smart-ladder, dan preset non-default tidak jalan selama master flag
  // varian mati — checklist harus bilang belum beres, bukan "done".
  // Tanpa routingConfig (input lama/test) perilaku lama dipertahankan.
  const smartStrategy = routingConfig?.smartStrategy || "smart-ladder";
  const strategyKilled = routingConfig?.strategiesEnabled?.[smartStrategy] === false;
  const routingPreset = routingConfig?.routingPreset || "smart";
  const variantKilled = routingConfig != null
    && routingPreset !== "smart"
    && routingConfig.routingVariantsEnabled !== true;
  const routingBlockedReason = strategyKilled
    ? `strategi smart "${smartStrategy}" dimatikan kill-switch (jatuh ke smart-ladder)`
    : variantKilled
      ? `preset "${routingPreset}" tidak jalan — varian routing dimatikan`
      : null;
  const routingDone = ladderCount > 0 && !routingBlockedReason;
  const setupSteps = [
    {
      id: "provider",
      label: "Hubungkan provider",
      detail: hasProvider
        ? `${connectedProviders.length} provider siap di-routing (${connectedProviders.slice(0, 3).join(", ")}${connectedProviders.length > 3 ? ", …" : ""})`
        : "Belum ada provider yang terhubung",
      done: hasProvider,
      href: "/dashboard/providers",
    },
    {
      id: "combo",
      label: "Buat combo",
      detail: hasCombo ? `${comboItems.length} combo terdaftar` : "Belum ada combo — buat dari preset atau manual",
      done: hasCombo,
      href: "/dashboard/combos",
    },
    {
      id: "routing",
      label: "Aktifkan auto-routing",
      detail: ladderCount === 0
        ? "Tangga routing masih kosong — atur di halaman Routing"
        : routingBlockedReason
          ? `Tangga routing terisi (${ladderCount} entri), tapi ${routingBlockedReason}`
          : `Tangga routing terisi (${ladderCount} entri)`,
      done: routingDone,
      href: "/dashboard/routing",
    },
    {
      id: "scan",
      label: "Cek kesehatan model",
      detail: hasScan ? `${scanRaw.length} hasil scan tercatat` : "Belum ada hasil scan — jalankan scan liveness",
      done: hasScan,
      href: "/dashboard/scan",
    },
    {
      id: "free-pool",
      label: "Manfaatkan model gratis",
      detail: hasRoutableOffer ? `${routable.length} model gratis siap di-routing` : "Belum ada model gratis yang routable",
      done: hasRoutableOffer,
      href: "/dashboard/free-pool",
    },
  ];
  const setupDone = setupSteps.filter((s) => s.done).length;

  return {
    checkedAt: new Date().toISOString(),
    combos: {
      items: comboItems,
      total: comboItems.length,
      troubledCount,
      presets: presetsRaw.map((p) => ({
        name: p?.name || "",
        source: p?.source || "",
        models: asArray(p?.models),
        exists: p?.exists === true,
      })),
    },
    intel: {
      topFree,
      connectedProviders,
      connectedCount: connectedProviders.length,
      recentlyScanned,
      totalRankedFree: rankingsRaw.length,
    },
    offers: {
      items: offers,
      total: routable.length,
      catalogTotal: catalogRaw.length,
    },
    setup: {
      steps: setupSteps,
      doneCount: setupDone,
      totalCount: setupSteps.length,
    },
  };
}

/** Komposisi repo lokal → payload Radar. Satu sumber gagal = seksi kosong, bukan 500. */
export async function getRadarData() {
  const [combos, connections, catalog, scanResults, rankings, routingConfig, ladder, matrix] =
    await Promise.all([
      getCombos().catch(() => []),
      getProviderConnections().catch(() => []),
      listFreeCatalogEntries({}).catch(() => []),
      listScanResults({ limit: 50 }).catch(() => []),
      getFreeRankings({ range: "24h" }).catch(() => null),
      getRoutingConfig().catch(() => null),
      loadLadderEntries().catch(() => []),
      getHealthMatrix({ range: "24h" }).catch(() => null),
    ]);

  const existingNames = (combos || []).map((c) => c.name);
  const presets = [
    ...buildPresetItems("cursor", { existingNames }).map((p) => ({ ...p, source: "cursor" })),
    ...buildPresetItems("claude", { existingNames }).map((p) => ({ ...p, source: "claude" })),
  ];
  const comboHealth = await comboHealthByName(combos, matrix).catch(() => new Map());

  return buildRadarData({
    combos,
    presets,
    comboHealth,
    rankings: rankings?.rankings || [],
    connections,
    noAuthProviders: [...freeNoAuthLlmProviderIds({ allConnections: connections || [] })],
    scanResults,
    catalog,
    ladderCount: Array.isArray(ladder) ? ladder.length : 0,
    routingConfig,
  });
}
