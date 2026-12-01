// YurRouter Fase C (item 21) — auto-promote pemenang combo naik ke posisi #1.
//
// Sinyal: pemenang combo = anggota dengan sukses terbanyak 24 jam terakhir
// (health matrix item 19 — SATU-SATUNYA sumber data kesehatan; jangan
// bikin collector kedua). Keputusan dibaca dari matrix, BUKAN dari satu
// kemenangan sesaat: satu event menang di handleComboChat hanya menjadi
// PEMICU evaluasi (di-throttle), bukan bukti promosi.
//
// Hysteresis (anti-flapping):
//   - margin: sukses pemenang harus melebihi #1 saat ini minimal
//     autoPromoteMinWins (default 3) DAN rasio sukses pemenang
//     >= autoPromoteMinSuccessRate (default 0.9) dengan sampel
//     >= autoPromoteMinRequests (default 5);
//   - cooldown: maksimal 1 promosi per combo per autoPromoteCooldownMs
//     (default 1 jam);
//   - TTL: boost kedaluwarsa setelah autoPromoteTtlMs (default 24 jam),
//     lalu dievaluasi ulang dari data segar.
//
// Efek (dua-duanya, satu keputusan):
//   1. Tangga: power pemenang didongkrak ke PUNCAK tingkatnya sekarang
//      (ringan 4 / menengah 7 / berat 10) di namespace TERPISAH
//      `powerOverridesAuto` via saveRoutingConfig — tidak menyentuh
//      powerOverrides manual (manual selalu menang) dan tidak menyentuh
//      sessionPins/autoTune. Catatan jujur: power mengatur tingkat +
//      tie-break termurah; biaya masih mendominasi urutan termurah —
//      efek #2 di bawah yang secara harfiah menaruh pemenang di #1.
//   2. Urutan combo: langkah model langsung pemenang dipindah ke indeks 0
//      di definisi combo (updateCombo) — request berikut mencoba dia
//      dulu. Dilewati bila pemenang berasal dari combo-ref/wildcard
//      (tidak bisa direpresentasikan sebagai langkah) atau strategi
//      combo = fusion (urutan panel tidak bermakna; models[0] adalah
//      judge otomatis).
//
// Flag: autoPromoteEnabled (default MATI) di routing:config.

import { getRoutingConfig, saveRoutingConfig } from "./routingConfig.js";
import { getHealthMatrix } from "./healthCollector.js";
import { tierOfPower } from "./scorer.js";
import { getCombos, updateCombo } from "@/lib/db/index.js";
import { getSettings } from "@/lib/localDb";
import { expandComboSteps, canonicalProviderId } from "@/sse/services/comboSteps.js";

const TOP_OF_TIER = { light: 4, medium: 7, heavy: 10 };
// Pemicu evaluasi dari jalur panas: maksimal 1x per combo per 5 menit
// (cooldown hysteresis di config tetap berlaku di atasnya).
const TRIGGER_MIN_INTERVAL_MS = 5 * 60 * 1000;
const lastTriggerAt = new Map();

function isExpired(entry, ttlMs, now) {
  if (!entry || typeof entry !== "object") return true;
  const at = Date.parse(entry.promotedAt || "");
  if (!Number.isFinite(at)) return true;
  return now - at > ttlMs;
}

/** Buang boost kedaluwarsa dari namespace auto (murni, tanpa tulis DB). */
export function pruneExpiredAutoOverrides(powerOverridesAuto = {}, ttlMs, now = Date.now()) {
  const out = {};
  for (const [k, v] of Object.entries(powerOverridesAuto || {})) {
    if (!isExpired(v, ttlMs, now)) out[k] = v;
  }
  return out;
}

function healthMapFromMatrix(matrix) {
  const map = new Map();
  for (const p of matrix?.providers || []) {
    for (const m of p.models || []) {
      map.set(`${m.provider}/${m.model}`, {
        requests: m.requests || 0,
        successes: m.successes || 0,
        successRate: m.successRate ?? null,
      });
    }
  }
  return map;
}

function statsFor(healthMap, modelStr) {
  const slash = String(modelStr).indexOf("/");
  if (slash <= 0) return { requests: 0, successes: 0, successRate: null };
  const provider = canonicalProviderId(String(modelStr).slice(0, slash));
  const model = String(modelStr).slice(slash + 1);
  return healthMap.get(`${provider}/${model}`) || { requests: 0, successes: 0, successRate: null };
}

/**
 * Evaluasi + terapkan auto-promote untuk satu combo (atau semua bila
 * comboName null). Mengembalikan hasil per combo — tidak throw (fail-open).
 */
export async function evaluateAutoPromote({ comboName = null } = {}) {
  const now = Date.now();
  const cfg = await getRoutingConfig();
  if (!cfg.autoPromoteEnabled) {
    return { enabled: false, evaluated: [] };
  }
  const minWins = cfg.autoPromoteMinWins ?? 3;
  const minRequests = cfg.autoPromoteMinRequests ?? 5;
  const minRate = cfg.autoPromoteMinSuccessRate ?? 0.9;
  const cooldownMs = cfg.autoPromoteCooldownMs ?? 3600_000;
  const ttlMs = cfg.autoPromoteTtlMs ?? 24 * 3600_000;

  let combos = [];
  try {
    combos = await getCombos();
  } catch {
    return { enabled: true, evaluated: [], error: "gagal memuat combo" };
  }
  if (comboName) {
    combos = combos.filter((c) => c.name === comboName);
    if (!combos.length) return { enabled: true, evaluated: [], error: `combo "${comboName}" tidak ditemukan` };
  }
  // Hanya combo model biasa (bukan virtual) dengan >= 2 anggota.
  combos = combos.filter((c) => (!c.kind || c.kind === "llm") && Array.isArray(c.models) && c.models.length > 0);

  let matrix;
  try {
    matrix = await getHealthMatrix({ range: "24h" });
  } catch {
    return { enabled: true, evaluated: [], error: "gagal membaca health matrix" };
  }
  const healthMap = healthMapFromMatrix(matrix);
  const settings = await getSettings().catch(() => ({}));
  const comboStrategies = settings.comboStrategies || {};

  let auto = pruneExpiredAutoOverrides(cfg.powerOverridesAuto || {}, ttlMs, now);
  const evaluated = [];
  let changed = false;

  for (const combo of combos) {
    const entry = { combo: combo.name, action: "skip", reason: "" };
    evaluated.push(entry);
    let expansion;
    try {
      expansion = await expandComboSteps(combo.models || [], { combos });
    } catch {
      entry.reason = "gagal ekspansi langkah combo";
      continue;
    }
    const members = expansion.members || [];
    if (members.length < 2) {
      entry.reason = "anggota hasil ekspansi < 2";
      continue;
    }
    const incumbent = members[0];
    const incumbentStats = statsFor(healthMap, incumbent);
    // Pemenang: sukses terbanyak, tie-break rasio sukses lalu urutan.
    let winner = null;
    let winnerStats = null;
    for (const m of members) {
      const s = statsFor(healthMap, m);
      if (!winnerStats
        || s.successes > winnerStats.successes
        || (s.successes === winnerStats.successes && (s.successRate ?? 0) > (winnerStats.successRate ?? 0))) {
        winner = m;
        winnerStats = s;
      }
    }
    if (!winner || winner === incumbent) {
      entry.action = "noop";
      entry.reason = winner === incumbent ? "pemenang sudah di posisi #1" : "tidak ada pemenang";
      entry.winner = winner || null;
      continue;
    }
    // Hysteresis: sampel + rasio + margin atas #1.
    if ((winnerStats.requests || 0) < minRequests) {
      entry.reason = `pemenang baru ${winnerStats.requests} request 24 jam (< ${minRequests})`;
      continue;
    }
    if ((winnerStats.successRate ?? 0) < minRate) {
      entry.reason = `rasio sukses pemenang ${((winnerStats.successRate ?? 0) * 100).toFixed(0)}% (< ${(minRate * 100).toFixed(0)}%)`;
      continue;
    }
    const margin = (winnerStats.successes || 0) - (incumbentStats.successes || 0);
    if (margin < minWins) {
      entry.reason = `margin sukses ${margin} (< ${minWins}) atas #1 ${incumbent}`;
      continue;
    }
    // Cooldown per combo.
    const lastPromo = Object.values(auto)
      .filter((v) => v?.combo === combo.name)
      .map((v) => Date.parse(v.promotedAt || ""))
      .filter(Number.isFinite);
    const lastAt = lastPromo.length ? Math.max(...lastPromo) : 0;
    if (now - lastAt < cooldownMs) {
      entry.reason = `cooldown: promosi terakhir ${Math.round((now - lastAt) / 60000)} mnt lalu (< ${Math.round(cooldownMs / 60000)} mnt)`;
      continue;
    }
    // Terapkan: (1) boost tangga ke puncak tingkat pemenang sekarang.
    const winnerTier = tierOfPower(await currentPowerOf(winner));
    const boostedPower = TOP_OF_TIER[winnerTier] ?? 5;
    auto = {
      ...auto,
      [winner]: {
        power: boostedPower,
        source: "auto-promote",
        combo: combo.name,
        promotedAt: new Date(now).toISOString(),
        wins: winnerStats.successes,
        incumbentWins: incumbentStats.successes,
        reason: `pemenang combo ${combo.name}: ${winnerStats.successes} sukses 24 jam vs ${incumbentStats.successes} (#1 ${incumbent})`,
      },
    };
    changed = true;
    entry.action = "promoted";
    entry.winner = winner;
    entry.power = boostedPower;
    entry.reason = auto[winner].reason;
    // (2) Urutan combo: pindah langkah model langsung ke #1 (bukan fusion;
    // bukan pemenang dari ref/wildcard).
    const strategy = comboStrategies[combo.name]?.fallbackStrategy || settings.comboStrategy || "fallback";
    if (strategy !== "fusion") {
      const idx = (combo.models || []).findIndex((raw) => {
        if (typeof raw === "string") return raw.toLowerCase() === winner.toLowerCase();
        if (raw?.type === "model" && typeof raw.model === "string") return raw.model.toLowerCase() === winner.toLowerCase();
        return false;
      });
      if (idx > 0) {
        const next = [...combo.models];
        const [step] = next.splice(idx, 1);
        next.unshift(step);
        try {
          await updateCombo(combo.id, { models: next });
          entry.reordered = true;
        } catch {
          entry.reordered = false;
          entry.reason += " (gagal menulis ulang urutan combo; boost tangga tetap jalan)";
        }
      } else if (idx === 0) {
        entry.reordered = false;
        entry.reason += " (langkah pemenang sudah #1 di definisi combo; boost tangga tetap jalan)";
      } else {
        entry.reordered = false;
        entry.reason += " (pemenang dari combo-ref/wildcard — urutan combo tidak diubah; boost tangga tetap jalan)";
      }
    } else {
      entry.reordered = false;
      entry.reason += " (strategi fusion — urutan combo tidak diubah; boost tangga tetap jalan)";
    }
  }

  if (changed) {
    try {
      await saveRoutingConfig({ powerOverridesAuto: auto });
    } catch {
      return { enabled: true, evaluated, error: "gagal menyimpan powerOverridesAuto" };
    }
  }
  return { enabled: true, evaluated, promotions: auto };
}

/** Power tangga pemenang sekarang (untuk menentukan puncak tingkatnya). */
async function currentPowerOf(modelStr) {
  try {
    const { loadLadderEntries } = await import("./ladder.js");
    const entries = await loadLadderEntries();
    const found = entries.find((e) => e.modelStr.toLowerCase() === String(modelStr).toLowerCase());
    if (found) return found.power;
  } catch { /* abaikan */ }
  return 5;
}

/**
 * Pemicu dari jalur panas (dipanggil fire-and-forget saat satu combo
 * menang di handleComboChat). Di-throttle per combo; evaluasi penuh
 * (hysteresis + cooldown) tetap berjalan di evaluateAutoPromote.
 */
export function triggerAutoPromote(comboName) {
  if (!comboName) return;
  const now = Date.now();
  const last = lastTriggerAt.get(comboName) || 0;
  if (now - last < TRIGGER_MIN_INTERVAL_MS) return;
  lastTriggerAt.set(comboName, now);
  evaluateAutoPromote({ comboName }).catch(() => {});
}
