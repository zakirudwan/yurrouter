// YurRouter Fase C (item 23) — penjelasan route-explain.
//
// Struct alasan pemilihan model + rekonstruksi dari yurRoutingLog.
// Tiap strategi mengisi field-nya saat memilih (lewat saveRoutingDecision):
// strategy eksplisit, reasons, steps (ekspansi combo-ref, tiap percobaan
// model + hasilnya), alternatives + whyNot tiap alternatif. Baris log
// yang punya strategy eksplisit + alasan + whyNot (atau tanpa alternatif)
// dilaporkan complete=true; baris lama (pra-Fase C, tanpa strategy)
// tetap direkonstruksi post-hoc dengan complete=false + note.
//
// Hook point di pipeline proxy (sudah ada, jangan diubah):
// - smartRouting.js menandai SETIAP respons smart dengan header
//   `x-yurrouter-decision-id` = id baris yurRoutingLog (tagResponse).
//   Combo/direct tidak menandai header (pemenang baru diketahui setelah
//   respons disiapkan) — id-nya dibaca dari GET /api/yur/routing/decisions.
// - UI Routing tinggal baca header itu -> GET /api/yur/route-explain?id=<id>.
// - Health per model yang dipilih diambil dari collector item 19
//   (getHealthStats, rentang 24h) — bukan snapshot saat keputusan; itu
//   dicatat eksplisit di note supaya tidak dikira snapshot.

import { getRoutingDecision } from "@/lib/db/index.js";
import { getHealthStats } from "./healthCollector.js";

export const ROUTE_EXPLAIN_VERSION = 1;

/**
 * Struct penjelasan pemilihan model (item 23).
 * @typedef {object} RouteExplanation
 * @property {number} version
 * @property {boolean} complete — false = rekonstruksi post-hoc (kerangka);
 *   true = direkam langsung oleh strategi saat memilih (Fase C).
 * @property {number|null} decisionId — id baris yurRoutingLog
 * @property {string|null} createdAt
 * @property {string} mode — 'live' | 'shadow'
 * @property {string} strategy — 'smart-ladder' | 'shadow' | 'combo' |
 *   'quota-share' | 'free-pool' | 'direct' | 'unknown'
 * @property {string|null} tier
 * @property {number|null} score
 * @property {number|null} promptChars
 * @property {string|null} chosenModel
 * @property {string|null} actualModel
 * @property {{text: string}[]} reasons
 * @property {{type: string, from?: string|null, to?: string|null, reason?: string|null, at?: string|null, model?: string|null, outcome?: string|null, latencyMs?: number|null}[]} steps
 * @property {{model: string, tier: string|null, whyNot: string|null}[]} alternatives
 * @property {string|null} outcome
 * @property {number|null} latencyMs
 * @property {number|null} costMicroUsd
 * @property {{model: string|null, tier: string|null, cached: boolean}|null} judge
 * @property {{status: string, successRate: number|null, p95LatencyMs: number|null, requests: number}|null} health
 * @property {string|null} note
 */

/**
 * Skeleton kosong untuk diisi strategi saat memilih (Fase C).
 * Bentuk struct tunggal: strategi mengisi reasons/steps/alternatives/
 * whyNot lewat saveRoutingDecision(); explainFromRoutingLog membangun
 * penjelasan dari struct ini. `complete` baru true bila baris log
 * membawa strategy eksplisit + alasan + whyNot semua alternatif.
 */
export function buildRouteExplanationSkeleton({ decisionId = null, chosenModel = null, strategy = "unknown", tier = null, score = null } = {}) {
  return {
    version: ROUTE_EXPLAIN_VERSION,
    complete: false,
    decisionId,
    createdAt: null,
    mode: "live",
    strategy,
    tier,
    score,
    promptChars: null,
    chosenModel,
    actualModel: null,
    reasons: [],
    steps: [],
    alternatives: [],
    outcome: null,
    latencyMs: null,
    costMicroUsd: null,
    judge: null,
    health: null,
    note: "Skeleton: diisi strategi saat memilih — strategy eksplisit + whyNot alternatif + steps.",
  };
}

/**
 * Penjelasan dari satu baris yurRoutingLog (format listRoutingDecisions/
 * getRoutingDecision: reasons/steps/candidates/escalations/judge sudah
 * di-parse dari JSON). `complete` = true bila baris membawa strategy
 * eksplisit + alasan + whyNot untuk tiap alternatif (atau tanpa
 * alternatif sama sekali). Baris lama tanpa strategy tetap bisa dibaca,
 * tapi complete=false + note menjelaskan batas rekonstruksinya.
 * @param {object} row baris log
 * @param {object|null} health statistik health model terpilih (item 19)
 */
export function explainFromRoutingLog(row, health = null) {
  if (!row) return null;
  const base = buildRouteExplanationSkeleton({
    decisionId: row.id ?? null,
    chosenModel: row.chosenModel || null,
    strategy: row.strategy || "unknown",
    tier: row.tier ?? null,
    score: row.score ?? null,
  });
  const reasons = (Array.isArray(row.reasons) ? row.reasons : []).map((text) => ({ text: String(text) }));
  const escalations = Array.isArray(row.escalations) ? row.escalations : [];
  const storedSteps = Array.isArray(row.steps) ? row.steps : [];
  // Langkah: yang direkam strategi (ekspansi, percobaan) + eskalasi
  // tingkat + pilihan akhir — urutan kronologis apa adanya.
  const steps = [
    ...storedSteps,
    ...escalations.map((e) => ({
      type: "escalation",
      from: e?.from ?? null,
      to: e?.to ?? null,
      reason: e?.reason ?? null,
      at: e?.at ?? null,
    })),
    {
      type: "chosen",
      model: row.actualModel || row.chosenModel || null,
      outcome: row.outcome ?? null,
      latencyMs: row.latencyMs ?? null,
    },
  ];
  const chosen = row.chosenModel || null;
  const alternatives = (Array.isArray(row.candidates) ? row.candidates : [])
    .filter((c) => c?.model && c.model !== chosen)
    .map((c) => ({ model: c.model, tier: c.tier ?? null, whyNot: c.reason ?? c.whyNot ?? null }));
  // Strategy eksplisit bila baris menyimpannya; kalau tidak, turunkan
  // dari mode (kompatibel baris lama pra-Fase C).
  const strategy = row.strategy
    || (row.mode === "shadow" ? "shadow" : row.mode === "combo" ? "combo" : (row.tier ? "smart-ladder" : "unknown"));
  const complete = !!row.strategy
    && reasons.length > 0
    && alternatives.every((a) => a.whyNot);
  return {
    ...base,
    complete,
    createdAt: row.createdAt ?? null,
    mode: row.mode ?? "live",
    strategy,
    promptChars: row.promptChars ?? null,
    actualModel: row.actualModel ?? null,
    reasons,
    steps,
    alternatives,
    outcome: row.outcome ?? null,
    latencyMs: row.latencyMs ?? null,
    costMicroUsd: row.costMicroUsd ?? null,
    judge: row.judge
      ? { model: row.judge.model ?? null, tier: row.judge.tier ?? null, cached: !!row.judge.cached }
      : null,
    health: health
      ? { status: health.status, successRate: health.successRate, p95LatencyMs: health.p95LatencyMs, requests: health.requests }
      : null,
    note: complete
      ? (row.mode === "shadow"
        ? "Bayangan (yang AKAN dipilih smart routing bila request itu lewat auto/smart) — direkam langsung saat memilih. Health = kondisi 24 jam terakhir, bukan snapshot saat keputusan."
        : "Direkam langsung strategi saat memilih (Fase C). Health = kondisi 24 jam terakhir, bukan snapshot saat keputusan.")
      : "Rekonstruksi post-hoc dari yurRoutingLog (baris lama tanpa strategy eksplisit dan/atau tanpa whyNot alternatif). Health = kondisi 24 jam terakhir, bukan snapshot saat keputusan.",
  };
}

/**
 * Penjelasan satu keputusan routing berdasarkan id baris log
 * (nilai header x-yurrouter-decision-id). Fail-open: null bila
 * id tidak ada / log tidak ditemukan / DB gagal dibaca.
 */
export async function getRouteExplanation(id) {
  try {
    const row = await getRoutingDecision(Number(id));
    if (!row) return null;
    let health = null;
    const chosen = row.actualModel || row.chosenModel;
    if (chosen && chosen.includes("/")) {
      const [provider, ...rest] = chosen.split("/");
      health = await getHealthStats({ provider, model: rest.join("/"), range: "24h" });
    }
    return explainFromRoutingLog(row, health);
  } catch {
    return null;
  }
}
