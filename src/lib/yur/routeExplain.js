// YurRouter Fase 0 — kerangka item 23 (route explain).
//
// Struct alasan pemilihan model + rekonstruksi post-hoc dari yurRoutingLog.
// SKELETON SAJA: tiap strategi mengisi field-nya sendiri di Fase C
// (combo, quota-share, free-pool, smart-ladder lanjutan). Yang sudah
// tercatat hari ini oleh smartRouting.js: score, tier, reasons (string[]),
// candidates [{tier, model}], escalations [{from, to, reason, at}],
// outcome, latencyMs, costMicroUsd, judge. Yang BELUM tercatat dan
// menjadi tugas Fase C: strategy eksplisit + whyNot tiap alternatif
// (kenapa kandidat lain tidak dipilih) — sampai saat itu `complete`
// selalu false dan `note` menjelaskan batas rekonstruksi.
//
// Hook point di pipeline proxy (sudah ada, jangan diubah):
// - smartRouting.js menandai SETIAP respons dengan header
//   `x-yurrouter-decision-id` = id baris yurRoutingLog (tagResponse).
// - UI Fase C tinggal baca header itu -> GET /api/yur/route-explain?id=<id>.
// - Health per model yang dipilih diambil dari collector item 19
//   (getHealthStats, rentang 24h) — bukan snapshot saat keputusan.
//   Fase C boleh menambahkan snapshot health ke baris log bila perlu.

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
 * Strategi memanggil ini, lalu mengisi reasons/steps/alternatives/whyNot
 * sebelum menyimpan lewat saveRoutingDecision().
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
    note: "Skeleton (Fase 0): diisi tiap strategi di Fase C — strategy eksplisit + whyNot alternatif.",
  };
}

/**
 * Rekonstruksi penjelasan dari satu baris yurRoutingLog
 * (format listRoutingDecisions/getRoutingDecision: reasons/candidates/
 * escalations/judge sudah di-parse dari JSON).
 * @param {object} row baris log
 * @param {object|null} health statistik health model terpilih (item 19)
 */
export function explainFromRoutingLog(row, health = null) {
  if (!row) return null;
  const reasons = (Array.isArray(row.reasons) ? row.reasons : []).map((text) => ({ text: String(text) }));
  const escalations = Array.isArray(row.escalations) ? row.escalations : [];
  const steps = escalations.map((e) => ({
    type: "escalation",
    from: e?.from ?? null,
    to: e?.to ?? null,
    reason: e?.reason ?? null,
    at: e?.at ?? null,
  }));
  steps.push({
    type: "chosen",
    model: row.actualModel || row.chosenModel || null,
    outcome: row.outcome ?? null,
    latencyMs: row.latencyMs ?? null,
  });
  const chosen = row.chosenModel || null;
  const alternatives = (Array.isArray(row.candidates) ? row.candidates : [])
    .filter((c) => c?.model && c.model !== chosen)
    .map((c) => ({ model: c.model, tier: c.tier ?? null, whyNot: null }));
  return {
    version: ROUTE_EXPLAIN_VERSION,
    complete: false,
    decisionId: row.id ?? null,
    createdAt: row.createdAt ?? null,
    mode: row.mode ?? "live",
    // Baris log hari ini tidak menyimpan strategy: 'live' + tier = smart-ladder,
    // 'shadow' = mode shadow. Fase C menambahkan strategy eksplisit.
    strategy: row.mode === "shadow" ? "shadow" : (row.tier ? "smart-ladder" : "unknown"),
    tier: row.tier ?? null,
    score: row.score ?? null,
    promptChars: row.promptChars ?? null,
    chosenModel: chosen,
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
    note: "Rekonstruksi post-hoc dari yurRoutingLog (kerangka Fase 0). whyNot alternatif + strategy eksplisit diisi Fase C; health = kondisi 24 jam terakhir, bukan snapshot saat keputusan.",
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
