// YurRouter Fase 0 (item 19) — collector health matrix.
//
// Satu-satunya sumber data kesehatan per model untuk: health matrix,
// peringkat penyedia gratis (item 14), auto-promote (21), route-explain
// (23), strategi routing (24/25), kesehatan combo (9). Semua fase lain
// membaca dari sini — jangan bikin collector kedua.
//
// Desain (diadaptasi dari OmniRoute providerHealthMatrix.ts, yang
// mengagregasi call_logs saat dibaca):
// - Tulis: tiap request (sukses/gagal) dicatat SEKALI ke tabel rollup
//   yurHealthRollup (satu baris per provider/model/akun/jam/sumber).
//   Latensi disimpan sebagai histogram bucket supaya p95 bisa diestimasi
//   tanpa menyimpan tiap sampel. Penulis tunggal = recordModelSuccess /
//   recordModelFailure di modelHealth.js (sudah terkanonikalisasi +
//   fail-open); modul ini tidak dipanggil langsung dari jalur panas.
// - Baca: agregasi baris rollup dalam rentang (1h/24h/7d/30d) → statistik
//   + status per model + skor per provider.
// - source: 'traffic' (request nyata) | 'probe' (liveness/scan) |
//   'chaos' (Fase F item 32: tes rusak sengaja — TERSIMPAN tapi
//   DIKELUARKAN dari semua agregasi kesehatan, lihat
//   aggregateRollupRows + getHealthMatrix di bawah).
//   dibedakan karena endpoint-nya 'yur-scan' (light/full scan) atau
//   'yur-scan-liveness' (liveness saja); 'yur-chat'/'yur-compare'
//   tetap dihitung sebagai traffic. Aturan anti-ganda: probe liveness
//   dicatat SEKALI oleh runLiveness() di scan.js — jalur traffic
//   (saveUsageStats + cabang error chatCore) melewati endpoint
//   'yur-scan-liveness'. Probe light/full scan tidak punya pencatat
//   langsung, jadi dicatat sekali oleh jalur traffic (source 'probe').
//
// Fail-open: semua fungsi pencatatan menelan error sendiri — kegagalan
// bookkeeping tidak boleh merusak request (pola yang sama seperti
// modelHealth.js).

import { upsertHealthRollup, listHealthRollup } from "@/lib/db/index.js";
import { estimateP95FromBuckets as nativeEstimateP95 } from "./native.js";

/** Rentang agregasi yang didukung (id -> ms). */
export const HEALTH_RANGES = {
  "1h": 3600 * 1000,
  "24h": 24 * 3600 * 1000,
  "7d": 7 * 24 * 3600 * 1000,
  "30d": 30 * 24 * 3600 * 1000,
};

/** Bucket histogram latensi (batas atas ms; bucket terakhir terbuka). */
export const LATENCY_BUCKETS = [
  { max: 500, col: "latLt500" },
  { max: 1000, col: "latLt1000" },
  { max: 2000, col: "latLt2000" },
  { max: 5000, col: "latLt5000" },
  { max: 15000, col: "latLt15000" },
  { max: Infinity, col: "latGte15000" },
];

/** Jam (epoch) dari satu timestamp — kunci bucket rollup. */
export function hourBucketOf(ts = Date.now()) {
  return Math.floor(Number(ts) / 3600000);
}

/** Bucket jam paling lama yang masih masuk dalam rentang (inklusif). */
export function sinceBucketHourOf(range, now = Date.now()) {
  const ms = HEALTH_RANGES[range] ?? HEALTH_RANGES["24h"];
  return hourBucketOf(now - ms);
}

/**
 * Estimasi p95 dari histogram bucket. Mengembalikan batas atas bucket
 * tempat kumulatif mencapai 95% — untuk bucket terbuka (>=15000) nilainya
 * 15000 dan harus dibaca sebagai ">=15000". null bila tidak ada sampel
 * latensi.
 */
export function estimateP95FromBuckets(buckets, latencyCount) {
  // Unit Rust R2 (native.js); fallback JS identik.
  return nativeEstimateP95(buckets, latencyCount);
}

/**
 * Agregasi baris rollup mentah jadi satu statistik (murni, bisa dites).
 * @param {Array<object>} rows baris yurHealthRollup
 */
export function aggregateRollupRows(rows) {
  const out = {
    requests: 0,
    successes: 0,
    failures: 0,
    successRate: null,
    avgLatencyMs: null,
    p95LatencyMs: null,
    latencyCount: 0,
    lastError: null,
    lastStatus: null,
    firstBucketHour: null,
    lastBucketHour: null,
  };
  let latencySum = 0;
  const buckets = { latLt500: 0, latLt1000: 0, latLt2000: 0, latLt5000: 0, latLt15000: 0, latGte15000: 0 };
  for (const r of rows || []) {
    // Fase F (item 32): baris chaos (tes rusak sengaja) TIDAK PERNAH
    // masuk agregasi kesehatan — skor/status tidak boleh bergerak
    // karena tes. Barisnya tetap tersimpan (source='chaos') supaya
    // bisa diaudit, tapi di sini dilewati.
    if (r?.source === "chaos") continue;
    out.requests += Number(r.requests || 0);
    out.successes += Number(r.successes || 0);
    out.failures += Number(r.failures || 0);
    latencySum += Number(r.latencySumMs || 0);
    out.latencyCount += Number(r.latencyCount || 0);
    for (const { col } of LATENCY_BUCKETS) buckets[col] += Number(r[col] || 0);
    if (r.lastError && !out.lastError) out.lastError = r.lastError;
    if (r.lastStatus) out.lastStatus = r.lastStatus;
    if (r.bucketHour !== null && r.bucketHour !== undefined) {
      if (out.firstBucketHour === null || r.bucketHour < out.firstBucketHour) out.firstBucketHour = r.bucketHour;
      if (out.lastBucketHour === null || r.bucketHour > out.lastBucketHour) out.lastBucketHour = r.bucketHour;
    }
  }
  if (out.requests > 0) out.successRate = out.successes / out.requests;
  if (out.latencyCount > 0) out.avgLatencyMs = Math.round(latencySum / out.latencyCount);
  out.p95LatencyMs = estimateP95FromBuckets(buckets, out.latencyCount);
  return out;
}

/**
 * Klasifikasi status model — sistem asli OmniRoute cc595e50
 * (src/lib/monitoring/providerHealthMatrix.ts: classifyModel +
 * hasFailureStatus + computeSuccessRate), MIT License, Copyright (c) 2026
 * Cheaper Inference - Diego Souza; see LICENSE-OMNIROUTE.
 * Adaptasi YurRouter: lastStatus bisa string "error"/"ok" (rollup) selain
 * kode HTTP numerik OmniRoute, dan successRate YurRouter berupa fraksi
 * 0..1 (OmniRoute persen 0..100) — dikonversi di sini. "locked"
 * (karantina masking) diteruskan pemanggil dari yurMaskingStatus.
 */
function hasFailureStatus(status) {
  if (status === "error") return true;
  return typeof status === "number" && (status < 200 || status >= 400);
}

function computeSuccessRate(requests, successes) {
  return requests > 0 ? Math.round((successes / requests) * 100) : null;
}

export function classifyModelHealth(stats, locked = false) {
  if (locked) return "locked";
  if (!stats || stats.requests === 0) return "idle";
  if (hasFailureStatus(stats.lastStatus)) return "error";
  const successRate =
    typeof stats.successes === "number"
      ? computeSuccessRate(stats.requests, stats.successes)
      : stats.successRate !== null && stats.successRate !== undefined
        ? stats.successRate * 100
        : null;
  if (successRate !== null && successRate < 95) return "degraded";
  return "healthy";
}

/** Bobot peluruhan waktu untuk skor item 14: 0.5^(umur/12 jam). */
export function timeDecayWeight(ageMs) {
  if (!Number.isFinite(ageMs) || ageMs <= 0) return 1;
  return Math.pow(0.5, ageMs / (12 * 3600 * 1000));
}

/**
 * Catat satu sampel. provider/model HARUS sudah terkanonikalisasi oleh
 * pemanggil (modelHealth.js). Fail-open: mengembalikan null bila gagal.
 */
export async function recordHealthSample({ provider, model, connectionId = "", ok, latencyMs = null, errorKind = null, source = "traffic" } = {}) {
  if (!provider || !model) return null;
  try {
    await upsertHealthRollup({
      provider,
      model,
      connectionId: connectionId || "",
      bucketHour: hourBucketOf(),
      // Fase F (item 32): 'chaos' disimpan apa adanya (bukan traffic)
      // supaya bisa diaudit + difilter dari agregasi.
      source: source === "probe" ? "probe" : source === "chaos" ? "chaos" : "traffic",
      ok: ok === true,
      latencyMs,
      errorKind,
    });
    return true;
  } catch {
    return null;
  }
}

/** Statistik satu model dalam satu rentang (sumber traffic + probe digabung; chaos dikeluarkan). */
export async function getHealthStats({ provider, model, range = "24h" } = {}) {
  if (!provider || !model) return null;
  const rows = await listHealthRollup({
    provider,
    model,
    sinceBucketHour: sinceBucketHourOf(range),
  });
  // Pertahanan lapis kedua (aggregateRollupRows sudah melewati chaos):
  // model yang HANYA punya baris chaos tetap berstatus idle (0 request).
  const stats = aggregateRollupRows(rows.filter((r) => r?.source !== "chaos"));
  return { provider, model, range, status: classifyModelHealth(stats), ...stats };
}

/**
 * Health matrix: satu baris per provider dengan model-modelnya.
 * @returns {{ checkedAt, range, summary, providers }}
 * Provider score = 1 - penalti (model error x0.5, degraded x0.2),
 * dikunci 0..1, 2 desimal (adaptasi rumus OmniRoute; tanpa circuit
 * breaker/lockout karena YurRouter belum punya keduanya).
 */
export async function getHealthMatrix({ range = "24h" } = {}) {
  const rows = await listHealthRollup({ sinceBucketHour: sinceBucketHourOf(range) });
  const byProvider = new Map();
  // Fase F (item 32): baris chaos tidak masuk matrix sama sekali —
  // provider/model yang hanya muncul lewat tes chaos tidak tampil.
  for (const r of rows.filter((r) => r?.source !== "chaos")) {
    if (!byProvider.has(r.provider)) byProvider.set(r.provider, new Map());
    const models = byProvider.get(r.provider);
    const key = `${r.provider}/${r.model}`;
    if (!models.has(key)) models.set(key, { provider: r.provider, model: r.model, rows: [] });
    models.get(key).rows.push(r);
  }
  const providers = [];
  let healthyCount = 0;
  let degradedCount = 0;
  let downCount = 0;
  let modelCount = 0;
  for (const [providerId, models] of byProvider) {
    const modelRows = [];
    let errorModels = 0;
    let degradedModels = 0;
    let requests = 0;
    let successes = 0;
    for (const m of models.values()) {
      const stats = aggregateRollupRows(m.rows);
      const status = classifyModelHealth(stats);
      if (status === "error") errorModels++;
      else if (status === "degraded") degradedModels++;
      requests += stats.requests;
      successes += stats.successes;
      modelCount++;
      modelRows.push({ provider: m.provider, model: m.model, status, ...stats });
    }
    const total = modelRows.length || 1;
    const score = Math.max(0, Math.min(1, 1 - (errorModels / total) * 0.5 - (degradedModels / total) * 0.2));
    const state = errorModels > 0 && errorModels === total ? "down" : errorModels > 0 || degradedModels > 0 ? "degraded" : "healthy";
    if (state === "healthy") healthyCount++;
    else if (state === "degraded") degradedCount++;
    else downCount++;
    providers.push({
      provider: providerId,
      state,
      score: Math.round(score * 100) / 100,
      requests,
      successRate: requests > 0 ? successes / requests : null,
      models: modelRows.sort((a, b) => b.requests - a.requests),
    });
  }
  providers.sort((a, b) => a.score - b.score || b.requests - a.requests);
  return {
    checkedAt: new Date().toISOString(),
    range,
    summary: {
      providerCount: providers.length,
      modelCount,
      healthyCount,
      degradedCount,
      downCount,
    },
    providers,
  };
}
