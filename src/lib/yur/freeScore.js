// YurRouter Fase D (item 14) — skor peringkat penyedia gratis.
//
// Fungsi MURNI di atas data health matrix (item 19): tanpa impor DB,
// tanpa impor registry — bisa di-unit-test tanpa database. Rumus dari
// review Claude 1 Des 2026 (claude-review-35-fitur-2026-12-01.md, Item 14),
// diverifikasi terhadap field NYATA YurRouter (bukan asumsi review):
//
//   S (sukses)       = batas bawah Wilson 95% dari successes/(successes+failures)
//                      — dari baris yurHealthRollup source='traffic' SAJA
//                      (perbaikan L8: baris source='probe' HANYA masuk
//                      komponen A — sebelumnya probe terhitung ganda di S
//                      dan A karena agg mencakup semua source).
//   L (latensi)      = clamp(1 − ln(p95/500)/ln(20000/500), 0, 1)
//                      — p95 = ESTIMASI batas-atas bucket (bukan p95 eksak),
//                        bucket terbuka >=15000 dilaporkan sebagai 15000.
//   A (ketersediaan) = batas bawah Wilson dari probe liveness — TIDAK ADA
//                      kolom probesOk/probesTotal tersimpan; diturunkan dari
//                      baris rollup source='probe' (listHealthRollup({source})).
//   Q (keaslian)     = pemetaan verdict yurMaskingStatus: asli→1.0,
//                      lolos-ringan→0.75, curiga→0.5, belum-terverifikasi→0.5,
//                      palsu→GERBANG KELUAR (skor null, tidak diranking).
//                      TIDAK ADA enum verified/unknown/failed di YurRouter.
//   C (kapasitas)    = remainingFrac dari quotaSummary() (strategies.js) —
//                      TIDAK ADA kolom quotaHeadroom tersimpan;
//                      yurModelHealth.quotaRemaining (TEXT, sering null)
//                      jangan diandalkan. null → komponen dibuang, bobot
//                      dinormalisasi ulang.
//   Peluruhan waktu  = 0.5^(umur/12 jam) per baris rollup (bucketHour) —
//                      dipakai aggregateDecayedRollupRows(); umur dihitung
//                      dari AWAL bucket jam (konservatif, selisih ≤1 jam).
//   Penyusutan       = skor akhir 100 * (confidence*raw + (1−confidence)*0.5),
//                      confidence = n/(n+10), n = jumlah sampel efektif
//                      (tertimbang peluruhan). ranked = n >= 20; n < 20 →
//                      label "data belum cukup", dirankingkan di bawah yang
//                      cukup data.
//   JANGAN ELO dulu (butuh data adu pasangan — tahap dua bisa diturunkan
//   dari fallback combo).
//   Bobot/konstanta BELUM dikalibrasi — tuning setelah ada data nyata.

/** Bobot komponen (sebelum normalisasi ulang atas komponen yang ada). */
export const WEIGHTS = { s: 0.35, l: 0.2, a: 0.2, q: 0.15, c: 0.1 };

/** Prior penyusutan: model tanpa data condong ke skor tengah. */
export const PRIOR = 0.5;

/** Konstanta confidence: confidence = n/(n+CONFIDENCE_K). */
export const CONFIDENCE_K = 10;

/** Sampel efektif minimum supaya masuk peringkat. */
export const MIN_SAMPLES = 20;

/** Label untuk model yang sampelnya belum cukup. */
export const INSUFFICIENT_LABEL = "data belum cukup";

/** z untuk interval Wilson 95%. */
export const WILSON_Z = 1.96;

/** Acuan rumus latensi: p95 = 500 ms → 1, p95 = 20000 ms → 0. */
export const LATENCY_REF_MS = 500;
export const LATENCY_MAX_MS = 20000;

/** Histogram bucket latensi — HARUS mirror LATENCY_BUCKETS di
 *  healthCollector.js (did duplikasi di sini supaya modul ini tetap murni
 *  tanpa menarik impor DB lewat healthCollector). */
export const LATENCY_BUCKETS = [
  { max: 500, col: "latLt500" },
  { max: 1000, col: "latLt1000" },
  { max: 2000, col: "latLt2000" },
  { max: 5000, col: "latLt5000" },
  { max: 15000, col: "latLt15000" },
  { max: Infinity, col: "latGte15000" },
];

/** Bobot peluruhan waktu — mirror timeDecayWeight() di healthCollector.js:
 *  0.5^(umur/12 jam). Diduplikasi supaya modul ini tetap murni. */
export function timeDecayWeight(ageMs) {
  if (!Number.isFinite(ageMs) || ageMs <= 0) return 1;
  return Math.pow(0.5, ageMs / (12 * 3600 * 1000));
}

/**
 * Batas bawah interval Wilson 95% untuk proporsi sukses.
 * Mengalahkan % mentah pada n kecil: 1/1 (100% mentah) → ~0.21,
 * sementara 900/1000 (90% mentah) → ~0.88.
 * @returns {number|null} null bila total <= 0.
 */
export function wilsonLowerBound(successes, total, z = WILSON_Z) {
  const n = Number(total);
  const k = Number(successes);
  if (!Number.isFinite(n) || !Number.isFinite(k) || n <= 0) return null;
  const p = Math.max(0, Math.min(1, k / n));
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return Math.max(0, Math.min(1, (centre - margin) / denom));
}

/**
 * Skor latensi dari p95 (ms): 1 pada <=500 ms, 0 pada >=20000 ms,
 * log-linear di antaranya, dijepit 0..1.
 * @returns {number|null} null bila p95 tidak diketahui.
 */
export function latencyScore(p95Ms) {
  const p95 = Number(p95Ms);
  if (!Number.isFinite(p95) || p95 <= 0) return null;
  const raw = 1 - Math.log(p95 / LATENCY_REF_MS) / Math.log(LATENCY_MAX_MS / LATENCY_REF_MS);
  return Math.max(0, Math.min(1, raw));
}

/**
 * Pemetaan verdict yurMaskingStatus → komponen keaslian Q.
 * - asli → 1.0; lolos-ringan → 0.75; curiga → 0.5;
 *   belum-terverifikasi (atau tanpa baris status = belum pernah discan) → 0.5.
 * - palsu → GERBANG KELUAR: { score: null, gated: true }.
 * Verdict lain yang tak dikenal diperlakukan sebagai belum-terverifikasi.
 */
export function mapAuthenticityVerdict(verdict) {
  switch (String(verdict || "")) {
    case "asli":
      return { score: 1.0, gated: false };
    case "lolos-ringan":
      return { score: 0.75, gated: false };
    case "curiga":
      return { score: 0.5, gated: false };
    case "palsu":
      return { score: null, gated: true };
    case "belum-terverifikasi":
    case "":
    case "null":
    case "undefined":
      return { score: 0.5, gated: false };
    default:
      return { score: 0.5, gated: false };
  }
}

/** Estimasi p95 dari histogram bucket (tertimbang peluruhan). Mirror
 *  estimateP95FromBuckets() di healthCollector.js, tapi menerima hitungan
 *  pecahan (hasil peluruhan). Bucket terbuka >=15000 dilaporkan 15000. */
export function estimateP95FromBuckets(buckets, latencyCount) {
  if (!latencyCount || latencyCount <= 0) return null;
  const target = Math.ceil(0.95 * latencyCount);
  let cumulative = 0;
  for (const { max, col } of LATENCY_BUCKETS) {
    cumulative += Number(buckets?.[col] || 0);
    if (cumulative >= target) return max === Infinity ? 15000 : max;
  }
  return null;
}

/**
 * Agregasi baris rollup dengan peluruhan waktu per baris (bentuk hasil
 * sama seperti aggregateRollupRows di healthCollector.js, tapi hitungan
 * berupa jumlah EFEKTIF — successes/failures/requests/latencyCount
 * pecahan karena dikali bobot 0.5^(umur/12 jam)). Baris tanpa bucketHour
 * diberi bobot 1.
 * @param {Array<object>} rows baris yurHealthRollup
 * @param {number} nowMs acuan "sekarang" (default Date.now())
 */
export function aggregateDecayedRollupRows(rows, nowMs = Date.now()) {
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
    // masuk agregasi peringkat — sama seperti healthCollector.
    if (r?.source === "chaos") continue;
    const bucketHour = Number(r.bucketHour);
    const ageMs = Number.isFinite(bucketHour) ? nowMs - bucketHour * 3600000 : 0;
    const w = timeDecayWeight(ageMs);
    out.requests += Number(r.requests || 0) * w;
    out.successes += Number(r.successes || 0) * w;
    out.failures += Number(r.failures || 0) * w;
    latencySum += Number(r.latencySumMs || 0) * w;
    out.latencyCount += Number(r.latencyCount || 0) * w;
    for (const { col } of LATENCY_BUCKETS) buckets[col] += Number(r[col] || 0) * w;
    if (r.lastError && !out.lastError) out.lastError = r.lastError;
    if (r.lastStatus) out.lastStatus = r.lastStatus;
    if (Number.isFinite(bucketHour)) {
      if (out.firstBucketHour === null || bucketHour < out.firstBucketHour) out.firstBucketHour = bucketHour;
      if (out.lastBucketHour === null || bucketHour > out.lastBucketHour) out.lastBucketHour = bucketHour;
    }
  }
  if (out.requests > 0) out.successRate = out.successes / out.requests;
  if (out.latencyCount > 0) out.avgLatencyMs = Math.round(latencySum / out.latencyCount);
  out.p95LatencyMs = estimateP95FromBuckets(buckets, out.latencyCount);
  return out;
}

/**
 * Skor peringkat satu model gratis (murni).
 *
 * @param {object} stats
 * @param {number} stats.successes jumlah sukses efektif (boleh tertimbang peluruhan)
 * @param {number} stats.failures jumlah gagal efektif
 * @param {number|null} stats.p95LatencyMs estimasi p95 (null bila tak ada sampel latensi)
 * @param {number} stats.probesOk sukses probe liveness efektif (baris source='probe')
 * @param {number} stats.probesTotal total probe liveness efektif
 * @param {string|null} stats.authenticityVerdict verdict yurMaskingStatus
 *   ('asli' | 'lolos-ringan' | 'curiga' | 'belum-terverifikasi' | 'palsu' | null)
 * @param {number|null} stats.quotaHeadroom remainingFrac 0..1 (null bila tak diketahui)
 * @returns {{ score, confidence, ranked, gated, gateReason, n, breakdown, weights, raw }}
 *   score 0..100 (null bila gated); ranked = n >= 20 dan tidak gated;
 *   breakdown {s,l,a,q,c} nilai 0..1 atau null; weights bobot
 *   ternormalisasi yang benar-benar dipakai (0 untuk komponen null).
 */
export function scoreFreeModel({
  successes = 0,
  failures = 0,
  p95LatencyMs = null,
  probesOk = 0,
  probesTotal = 0,
  authenticityVerdict = null,
  quotaHeadroom = null,
} = {}) {
  const n = Number(successes || 0) + Number(failures || 0);
  const s = wilsonLowerBound(successes, n);
  const l = latencyScore(p95LatencyMs);
  const a = wilsonLowerBound(probesOk, probesTotal);
  const { score: q, gated } = mapAuthenticityVerdict(authenticityVerdict);
  const c =
    typeof quotaHeadroom === "number" && Number.isFinite(quotaHeadroom)
      ? Math.max(0, Math.min(1, quotaHeadroom))
      : null;

  const breakdown = { s, l, a, q, c };

  // Normalisasi ulang bobot atas komponen yang tersedia saja.
  const weights = {};
  let wSum = 0;
  for (const k of Object.keys(WEIGHTS)) {
    weights[k] = breakdown[k] === null ? 0 : WEIGHTS[k];
    wSum += weights[k];
  }
  if (wSum > 0) {
    for (const k of Object.keys(weights)) weights[k] /= wSum;
  }

  let raw = null;
  if (wSum > 0) {
    raw = 0;
    for (const k of Object.keys(WEIGHTS)) raw += weights[k] * (breakdown[k] ?? 0);
  }

  const confidence = n / (n + CONFIDENCE_K);
  const score = gated || raw === null ? null : 100 * (confidence * raw + (1 - confidence) * PRIOR);
  const ranked = !gated && raw !== null && n >= MIN_SAMPLES;

  return {
    score,
    confidence,
    ranked,
    gated,
    gateReason: gated ? "palsu" : null,
    n,
    breakdown,
    weights,
    raw,
  };
}
