// YurRouter Fase F (item 33) — Gamifikasi, VERSI PALING SEDERHANA.
//
// Badge + poin + leaderboard dari DATA LOKAL SAJA. Tidak ada tabel baru
// (badge yang didapat disimpan di KV store `yurKv`, tanpa migrasi skema),
// tidak ada cron/scheduler (evaluasi jalan saat halaman/API dibuka),
// Level/XP memakai engine asli OmniRoute (gamificationXp.js, MIT);
// tidak ada misi, streak, atau fitur antar-pengguna.
//
// Dashboard ini satu pengguna, jadi "leaderboard"-nya BUKAN peringkat
// antar-pengguna: peringkat KOMBO dan MODEL berdasarkan aktivitas lokal
// (request di yurRoutingLog / usageHistory).
//
// Rumus poin (bulat, tanpa tingkat):
//   +1  per request ter-routing (mode live)
//   +10 per combo dibuat
//   +5  per provider terhubung (aktif, dihitung per provider unik)
//   +20 bila badge "Semua Sehat" didapat (sekali, dari status saat ini)
//
// Badge "Hemat Token" TIDAK dipakai: kompresi konteks (item 34) tidak
// menyimpan total token yang dihemat di tempat yang mudah dibaca, jadi
// badge itu diganti "Tiga Provider" yang murni dari data koneksi.
//
// `buildGamificationData` murni (tanpa I/O) supaya unit-testable;
// `getGamificationData` mengompos repo yang sudah ada, tiap sumber
// dibungkus .catch() supaya satu sumber gagal tidak meruntuhkan respons
// (bagian itu kosong/nol, bukan error).

import {
  getCombos,
  getProviderConnections,
  listFreeCatalogEntries,
  getLatestLivenessVerdicts,
  countSmartRoutingDecisions,
  countRoutingDecisionsByModel,
  countRoutingDecisions,
  getUsageStats,
  yurKv,
} from "@/lib/db/index.js";
import {
  calculateLevel,
  getLevelTitle,
  getLevelTier,
  xpToNextLevel,
} from "./gamificationXp.js";

export const POINTS_PER_ROUTED_REQUEST = 1;
export const POINTS_PER_COMBO = 10;
export const POINTS_PER_PROVIDER = 5;
export const POINTS_FULL_SCAN_BONUS = 20;

export const TOP_LIMIT = 5;
// Batas lama pemotongan di JS — TIDAK LAGI dipakai getGamificationData
// (agregat kini dihitung di DB: getLatestLivenessVerdicts /
// countSmartRoutingDecisions / countRoutingDecisionsByModel). Dipertahankan
// sebagai ekspor supaya impor lama tidak pecah.
export const ROUTING_LOG_SCAN_LIMIT = 5000;
export const SCAN_HISTORY_LIMIT = 200;
export const FREE_EXPLORER_MIN_MODELS = 3;
export const MULTI_PROVIDER_MIN = 3;
export const SMART_ROUTE_MIN = 10;
export const REQUEST_MILESTONE = 100;

// Verdict scan liveness yang berarti "lolos" (lihat scan.js:
// liveness menyimpan "hidup" bila probe berhasil, selain itu jenis error).
export const LIVENESS_PASS_VERDICTS = ["hidup"];

// Kunci KV (scope "yur") untuk badge yang sudah didapat:
// { [badgeId]: tanggalDidapatISO }.
export const GAMIFICATION_BADGES_KV_KEY = "gamificationBadges";

export const BADGE_DEFS = [
  {
    id: "provider-pertama",
    nama: "Provider Pertama",
    deskripsi: "Menghubungkan provider pertama.",
    syarat: "≥1 provider terhubung",
  },
  {
    id: "combo-pertama",
    nama: "Combo Pertama",
    deskripsi: "Membuat combo pertama.",
    syarat: "≥1 combo dibuat",
  },
  {
    id: "tiga-provider",
    nama: "Tiga Provider",
    deskripsi: "Menghubungkan tiga provider berbeda.",
    syarat: "≥3 provider terhubung",
  },
  {
    id: "penjelajah-gratis",
    nama: "Penjelajah Gratis",
    deskripsi: "Memakai tiga model gratis berbeda dari katalog free pool.",
    syarat: "≥3 model gratis berbeda dipakai",
  },
  {
    id: "request-100",
    nama: "100 Request",
    deskripsi: "Me-routing 100 request lewat router.",
    syarat: "≥100 request ter-routing (mode live)",
  },
  {
    id: "rute-cerdas",
    nama: "Rute Cerdas",
    deskripsi: "Sepuluh request lewat smart/auto-routing.",
    syarat: "≥10 request smart-routing",
  },
  {
    id: "semua-sehat",
    nama: "Semua Sehat",
    deskripsi: "Scan liveness terakhir tiap provider yang discan semuanya lolos.",
    syarat: "scan liveness terakhir semua provider lolos (verdict “hidup”)",
  },
];

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

/**
 * Evaluasi tiap badge dari statistik aktivitas lokal (murni).
 * @param {object} stats
 * @param {number} stats.providerCount
 * @param {number} stats.comboCount
 * @param {number} stats.freeModelsUsed
 * @param {number} stats.routedRequests
 * @param {number} stats.smartRequests
 * @param {number} stats.scannedProviders - provider yang punya scan liveness
 * @param {number} stats.healthyProviders - provider yang scan liveness terakhirnya lolos
 * @returns {Array<{id:string,nama:string,deskripsi:string,syarat:string,didapat:boolean}>}
 */
export function evaluateBadges(stats = {}) {
  const s = stats && typeof stats === "object" ? stats : {};
  const providerCount = toInt(s.providerCount);
  const comboCount = toInt(s.comboCount);
  const freeModelsUsed = toInt(s.freeModelsUsed);
  const routedRequests = toInt(s.routedRequests);
  const smartRequests = toInt(s.smartRequests);
  const scannedProviders = toInt(s.scannedProviders);
  const healthyProviders = toInt(s.healthyProviders);

  const earned = {
    "provider-pertama": providerCount >= 1,
    "combo-pertama": comboCount >= 1,
    "tiga-provider": providerCount >= MULTI_PROVIDER_MIN,
    "penjelajah-gratis": freeModelsUsed >= FREE_EXPLORER_MIN_MODELS,
    "request-100": routedRequests >= REQUEST_MILESTONE,
    "rute-cerdas": smartRequests >= SMART_ROUTE_MIN,
    // Perlu minimal satu provider yang discan — tanpa scan, belum ada
    // bukti "semua sehat", jadi badge tidak didapat.
    "semua-sehat": scannedProviders >= 1 && healthyProviders === scannedProviders,
  };

  return BADGE_DEFS.map((d) => ({
    id: d.id,
    nama: d.nama,
    deskripsi: d.deskripsi,
    syarat: d.syarat,
    didapat: earned[d.id] === true,
  }));
}

/**
 * Hitung total poin dari statistik aktivitas lokal (murni).
 * Rumus: +1/request ter-routing, +10/combo, +5/provider,
 * +20 bila badge "Semua Sehat" didapat.
 */
export function calculatePoints(stats = {}) {
  const s = stats && typeof stats === "object" ? stats : {};
  const routedRequests = toInt(s.routedRequests);
  const comboCount = toInt(s.comboCount);
  const providerCount = toInt(s.providerCount);
  const scannedProviders = toInt(s.scannedProviders);
  const healthyProviders = toInt(s.healthyProviders);
  const allHealthy = scannedProviders >= 1 && healthyProviders === scannedProviders;
  return (
    routedRequests * POINTS_PER_ROUTED_REQUEST +
    comboCount * POINTS_PER_COMBO +
    providerCount * POINTS_PER_PROVIDER +
    (allHealthy ? POINTS_FULL_SCAN_BONUS : 0)
  );
}

/**
 * Peringkat combo dari log routing (murni).
 * Satu baris log dihitung untuk combo bila chosenModel-nya sama dengan
 * nama combo (baris chaos memakai nama combo) ATAU sama dengan salah
 * satu model anggota combo ("provider/model"). Hanya combo dengan
 * ≥1 request yang masuk peringkat, top 5, urut request terbanyak
 * (seri: nama combo A–Z supaya deterministik).
 */
export function buildComboLeaderboard(combos, decisions) {
  const counts = new Map();
  const rows = asArray(decisions);
  for (const combo of asArray(combos)) {
    const name = combo?.name;
    if (!name) continue;
    const members = new Set(asArray(combo.models).map((m) => String(m)));
    let n = 0;
    for (const d of rows) {
      const chosen = d?.chosenModel;
      if (!chosen) continue;
      if (chosen === name || members.has(String(chosen))) n += 1;
    }
    if (n > 0) counts.set(name, n);
  }
  return [...counts.entries()]
    .map(([name, requests]) => ({ name, requests }))
    .sort((a, b) => b.requests - a.requests || a.name.localeCompare(b.name))
    .slice(0, TOP_LIMIT);
}

/**
 * Peringkat combo dari agregat COUNT per model di DB (murni).
 * Sama dengan buildComboLeaderboard, tapi inputnya [{chosenModel, requests}]
 * hasil countRoutingDecisionsByModel — tidak butuh ribuan baris log di JS.
 * Satu baris agregat dihitung untuk combo bila chosenModel-nya sama dengan
 * nama combo ATAU sama dengan salah satu model anggota combo.
 */
export function buildComboLeaderboardFromCounts(combos, modelCounts) {
  const counts = new Map();
  for (const m of asArray(modelCounts)) {
    const model = m?.chosenModel || m?.model;
    const n = toInt(m?.requests);
    if (!model || n <= 0) continue;
    counts.set(String(model), (counts.get(String(model)) || 0) + n);
  }
  const rows = [];
  for (const combo of asArray(combos)) {
    const name = combo?.name;
    if (!name) continue;
    const members = new Set(asArray(combo.models).map((m) => String(m)));
    let n = 0;
    for (const [model, c] of counts) {
      if (model === name || members.has(model)) n += c;
    }
    if (n > 0) rows.push({ name, requests: n });
  }
  return rows
    .sort((a, b) => b.requests - a.requests || a.name.localeCompare(b.name))
    .slice(0, TOP_LIMIT);
}

/**
 * Peringkat model dari agregat usage (murni).
 * @param {Array<{model:string,provider:string,requests:number}>} modelStats
 */
export function buildModelLeaderboard(modelStats) {
  return asArray(modelStats)
    .map((m) => ({
      model: m?.model || "",
      provider: m?.provider || "",
      requests: toInt(m?.requests),
    }))
    .filter((m) => m.model && m.requests > 0)
    .sort((a, b) => b.requests - a.requests || a.model.localeCompare(b.model))
    .slice(0, TOP_LIMIT);
}

/**
 * Bangun payload gamifikasi dari potongan data lokal (murni).
 * @param {object} input
 * @param {object} input.stats - lihat evaluateBadges/calculatePoints
 * @param {Array} input.combos
 * @param {Array} input.routingDecisions - baris log mentah (jalur lama;
 *   dipakai hanya bila input.modelCounts tidak diisi)
 * @param {Array} input.modelCounts - agregat [{chosenModel, requests}]
 *   dari countRoutingDecisionsByModel (jalur baru, diutamakan)
 * @param {Array} input.modelStats
 * @param {object} input.earnedAt - { [badgeId]: tanggalDidapatISO }
 */
export function buildGamificationData(input = {}) {
  const stats = input.stats || {};
  const earnedAt = input.earnedAt && typeof input.earnedAt === "object" ? input.earnedAt : {};
  const badges = evaluateBadges(stats).map((b) => ({
    ...b,
    tanggalDidapat: b.didapat ? earnedAt[b.id] || null : null,
  }));
  const poin = calculatePoints(stats);
  const level = calculateLevel(poin);
  return {
    badges,
    poin,
    // Level dari engine XP asli OmniRoute (gamificationXp.js).
    level: {
      level,
      title: getLevelTitle(level),
      tier: getLevelTier(level),
      xp: poin,
      xpToNextLevel: xpToNextLevel(poin),
    },
    leaderboard: {
      combos: input.modelCounts
        ? buildComboLeaderboardFromCounts(input.combos, input.modelCounts)
        : buildComboLeaderboard(input.combos, input.routingDecisions),
      models: buildModelLeaderboard(input.modelStats),
    },
    stats: {
      providerCount: toInt(stats.providerCount),
      comboCount: toInt(stats.comboCount),
      freeModelsUsed: toInt(stats.freeModelsUsed),
      routedRequests: toInt(stats.routedRequests),
      smartRequests: toInt(stats.smartRequests),
      scannedProviders: toInt(stats.scannedProviders),
      healthyProviders: toInt(stats.healthyProviders),
    },
  };
}

// ─── Pengumpul data lokal ─────────────────────────────────────────────────

/** Provider unik yang terhubung (aktif), mengikuti konvensi radar.js. */
export function countConnectedProviders(connections) {
  const active = asArray(connections).filter((c) => c && c.isActive !== false);
  return new Set(active.map((c) => c.provider).filter(Boolean)).size;
}

/** Model gratis berbeda yang pernah dipakai (cocok katalog vs usage). */
export function countFreeModelsUsed(catalogEntries, modelStats) {
  const freeSet = new Set(
    asArray(catalogEntries)
      .map((e) => (e?.provider && e?.modelId ? `${e.provider}/${e.modelId}` : null))
      .filter(Boolean)
  );
  if (freeSet.size === 0) return 0;
  const used = new Set();
  for (const m of asArray(modelStats)) {
    if (!m?.model || !m?.provider) continue;
    if (toInt(m.requests) <= 0) continue;
    const key = `${m.provider}/${m.model}`;
    if (freeSet.has(key)) used.add(key);
  }
  return used.size;
}

/**
 * Ringkas hasil scan liveness: scan terakhir per provider.
 * Dipakai bersama getLatestLivenessVerdicts (sudah 1 baris per provider)
 * maupun listScanResults lama (urut id DESC — kemunculan pertama per
 * provider adalah yang terbaru).
 * @returns {{scannedProviders:number, healthyProviders:number}}
 */
export function summarizeLivenessScans(scanResults) {
  const latestByProvider = new Map();
  for (const r of asArray(scanResults)) {
    if (!r || r.kind !== "liveness" || !r.provider) continue;
    // listScanResults mengurutkan id DESC — kemunculan pertama per
    // provider adalah yang terbaru.
    if (!latestByProvider.has(r.provider)) latestByProvider.set(r.provider, r);
  }
  let healthy = 0;
  for (const r of latestByProvider.values()) {
    if (LIVENESS_PASS_VERDICTS.includes(r.verdict)) healthy += 1;
  }
  return { scannedProviders: latestByProvider.size, healthyProviders: healthy };
}

/** Request smart/auto-routing: mode live + strategy terisi, bukan shadow/chaos.
 * Cermin SQL-nya ada di countSmartRoutingDecisions (yurRepo.js) — bila
 * definisi ini berubah, ubah keduanya. */
export function isSmartRoutingDecision(d) {
  if (!d || d.mode !== "live") return false;
  const s = d.strategy;
  if (!s || typeof s !== "string") return false;
  if (s === "shadow") return false;
  if (s.startsWith("chaos:")) return false;
  return true;
}

/**
 * Kumpulkan data gamifikasi dari repo yang sudah ada.
 * Badge yang baru didapat dicatat ke yurKv (idempotent — badge yang
 * sudah tercatat tidak ditulis ulang, tanggal pertamanya dipertahankan).
 */
export async function getGamificationData() {
  const [
    connections,
    combos,
    catalogEntries,
    latestLiveness,
    smartRequests,
    modelCounts,
    routedRequests,
    usageStats,
  ] = await Promise.all([
    getProviderConnections().catch(() => []),
    getCombos().catch(() => []),
    listFreeCatalogEntries().catch(() => []),
    // Badge "Semua Sehat": scan TERAKHIR per provider, agregat di DB
    // (getLatestLivenessVerdicts) — bukan listScanResults({limit: 200})
    // yang memotong provider di luar jendela.
    getLatestLivenessVerdicts().catch(() => []),
    // Badge "Rute Cerdas" + leaderboard combo: COUNT/GROUP BY di DB —
    // bukan listRoutingDecisions({limit: 5000}) yang memotong log.
    countSmartRoutingDecisions().catch(() => 0),
    countRoutingDecisionsByModel({ mode: "live" }).catch(() => []),
    countRoutingDecisions({ mode: "live" }).catch(() => 0),
    getUsageStats("all").catch(() => null),
  ]);

  const providerCount = countConnectedProviders(connections);
  const comboCount = asArray(combos).length;

  // Kunci byModel berbentuk "model (providerId)" — providerId mentah
  // diambil dari kunci, karena value.provider bisa berupa nama tampil.
  const modelStats = Object.entries(usageStats?.byModel || {}).map(([key, m]) => {
    const match = String(key).match(/^(.*) \((.*)\)$/);
    return {
      model: m?.rawModel || (match ? match[1] : String(key)),
      provider: match ? match[2] : (m?.provider || ""),
      requests: toInt(m?.requests),
    };
  });

  const freeModelsUsed = countFreeModelsUsed(catalogEntries, modelStats);
  const { scannedProviders, healthyProviders } = summarizeLivenessScans(latestLiveness);

  const stats = {
    providerCount,
    comboCount,
    freeModelsUsed,
    routedRequests: toInt(routedRequests),
    smartRequests: toInt(smartRequests),
    scannedProviders,
    healthyProviders,
  };

  // Catat badge yang baru didapat (idempotent).
  let earnedAt = {};
  try {
    const stored = await yurKv.get(GAMIFICATION_BADGES_KV_KEY, {});
    earnedAt = stored && typeof stored === "object" ? stored : {};
    const now = new Date().toISOString();
    const newlyEarned = evaluateBadges(stats).filter((b) => b.didapat && !earnedAt[b.id]);
    if (newlyEarned.length > 0) {
      const next = { ...earnedAt };
      for (const b of newlyEarned) next[b.id] = now;
      await yurKv.set(GAMIFICATION_BADGES_KV_KEY, next);
      earnedAt = next;
    }
  } catch {
    // Gagal baca/tulis KV = badge tetap dievaluasi, hanya tanpa tanggal.
    earnedAt = {};
  }

  return buildGamificationData({
    stats,
    combos,
    modelCounts,
    modelStats,
    earnedAt,
  });
}
