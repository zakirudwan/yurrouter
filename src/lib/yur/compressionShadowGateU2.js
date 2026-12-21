// Evaluator gate kompresi U2: memutuskan GO / CONDITIONAL_GO /
// NO_GO / INSUFFICIENT_DATA dari event shadow U1 + usage provider +
// replay korpus sintetis. Modul murni, nol IO, nol endpoint.
//
// Lapis:
//  L0 kecukupan data (eligible, span, hari, jendela).
//  L1 gate join U1 apa adanya (alasan diteruskan) + share retry.
//  L2 kalibrasi estimator chars4-v1 terhadap promptTokens provider:
//     r = finalTokensEst / promptTokens. finalTokensEst diambil dari
//     field event U1 apa adanya; bila field tidak ada/rusak, diturunkan
//     dari finalChars estimator ceil/4, lalu baseline-net — TIDAK ada
//     field event baru yang dikarang batch ini. sessionHash juga TIDAK
//     ditambah (keputusan terpisah). Cache-heavy (cached >50% prompt)
//     dipisah: promptTokens provider yang mayoritas cache tidak
//     sebanding dengan estimasi body penuh. Net konservatif =
//     min(net mentah, net * k), k = 1/median(r): estimator yang
//     melebih-lebihkan tidak boleh menggelembungkan klaim hemat.
//  L3 distribusi per-request (attempt joined PERTAMA per requestId,
//     retry tidak dobel): agregat, median/p25, share negatif,
//     bootstrap CI95 deterministik, konsentrasi top1%, strata,
//     pxpipe summary_invalid.
//  L4 replay korpus dedup sesi (holdout 70/30 hash id): duplikat
//     tool_result identik dihitung sekali, first-occurrence/urutan/
//     pasangan tool/is_error dipertahankan, cap kontribusi per sesi.
//
// Korpus sintetis saja (tanpa data live) maksimum CONDITIONAL_GO
// berlabel synthetic — JANGAN klaim GO penuh dari korpus. Penanda
// sintetis korpus sendiri (req-sintetis-/prov-sintetis-/dst dari
// generator) MEMAKSA synthetic walau caller lupa opts.synthetic;
// provenance live selebihnya asersi caller, dicatat di notes.
// Opts pelonggar di-clamp ke ambang produksi TANPA jalan keluar:
// allowTestThresholds tidak membuka ambang verdict (beda gate U1);
// ia hanya membuka seed/resamples bootstrap untuk tes.
// Input rusak/null -> verdict terstruktur, bukan throw. Laporan
// skema tertutup: angka + kode snake_case, nol prompt/secret.

import { createHash } from "crypto";
import { computeCompressionShadowGate } from "./compressionShadowGate.js";

export const COMPRESSION_GATE_U2_DEFAULTS = Object.freeze({
  minEligible: 200,
  minSpanHours: 24,
  minDistinctDays: 2,
  maxOutOfWindowRatio: 0.05,
  maxRetryShare: 0.30,
  minCalibrationN: 150,
  calibrationMedianMin: 0.70,
  calibrationMedianMax: 1.43,
  maxCalibrationP90P10Ratio: 3,
  maxCalibrationMedianAbsDev: 0.35,
  maxFormatBiasRatio: 0.30,
  cacheHeavyRatio: 0.5,
  maxNegativeShare: 0.40,
  minBootstrapLower: -0.02,
  maxTop1Share: 0.50,
  maxDominantStratumShare: 0.70,
  minStrataCount: 3,
  stratumMinEligible: 30,
  maxPxpipeInvalidRatio: 0.01,
  minCorpusSessions: 50,
  minCorpusAggregateSavedPct: 5,
  minCorpusMedianSavedPct: 2,
  maxNegativeControlSavedPct: 0.5,
  maxSessionContributionShare: 0.05,
  maxSessionExpansionPct: 0.5,
  minL3Requests: 150,
  minCorpusHoldoutSessions: 10,
  minCorpusNegativeControlSessions: 5,
});

// Arah clamp: "min" = opts hanya boleh menaikkan, "max" = hanya
// boleh menurunkan. calibrationMedianMin/Max: rentang hanya boleh
// menyempit. minBootstrapLower: hanya boleh naik (lebih ketat).
const CLAMP_DIRECTION = {
  minEligible: "min", minSpanHours: "min", minDistinctDays: "min",
  maxOutOfWindowRatio: "max", maxRetryShare: "max",
  minCalibrationN: "min", calibrationMedianMin: "min",
  calibrationMedianMax: "max", maxCalibrationP90P10Ratio: "max",
  maxCalibrationMedianAbsDev: "max", maxFormatBiasRatio: "max",
  cacheHeavyRatio: "min", maxNegativeShare: "max",
  minBootstrapLower: "min", maxTop1Share: "max",
  maxDominantStratumShare: "max", minStrataCount: "min",
  stratumMinEligible: "min", maxPxpipeInvalidRatio: "max",
  minCorpusSessions: "min", minCorpusAggregateSavedPct: "min",
  minCorpusMedianSavedPct: "min", maxNegativeControlSavedPct: "max",
  maxSessionContributionShare: "max", maxSessionExpansionPct: "max",
  minL3Requests: "min", minCorpusHoldoutSessions: "min",
  minCorpusNegativeControlSessions: "min",
};

function resolveThresholds(opts) {
  const t = { ...COMPRESSION_GATE_U2_DEFAULTS };
  for (const key of Object.keys(t)) {
    const v = opts?.[key];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    t[key] = CLAMP_DIRECTION[key] === "min" ? Math.max(t[key], v) : Math.min(t[key], v);
  }
  return t;
}

function mulberry32(seed) {
  let a = ((Number.isInteger(seed) ? seed : 20261221) >>> 0) || 1;
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)));
  return sorted[idx];
}

function median(sorted) {
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Bootstrap CI95 mean, deterministik: nilai di-sort dulu (shuffle
 * input = hasil identik), resampling mulberry32 seed tetap.
 */
export function bootstrapCi(values, opts = {}) {
  const clean = (Array.isArray(values) ? values : [])
    .filter((v) => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (!clean.length) return { mean: null, lower: null, upper: null, n: 0, resamples: 0 };
  const resamples = Number.isInteger(opts?.resamples) && opts.resamples > 0
    ? Math.min(opts.resamples, 20000) : 2000;
  const rng = mulberry32(opts?.seed);
  const means = [];
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < clean.length; i++) sum += clean[Math.floor(rng() * clean.length)];
    means.push(sum / clean.length);
  }
  means.sort((a, b) => a - b);
  return {
    mean: clean.reduce((s, v) => s + v, 0) / clean.length,
    lower: percentile(means, 0.025),
    upper: percentile(means, 0.975),
    n: clean.length,
    resamples,
  };
}

const DEDUP_STUB_CHARS = 32;

function sessionTurns(session) {
  return Array.isArray(session?.turns) ? session.turns : null;
}

/**
 * Simulasi dedup tool_result dalam sesi: kemunculan pertama utuh,
 * duplikat hash identik berikutnya diganti stub referensi (sekali
 * per kemunculan ekstra), is_error TIDAK pernah di-dedup, urutan
 * turn + pasangan tool_use/tool_result dipertahankan. Stub yang
 * lebih besar dari teks asli tidak dipakai (nol ekspansi buatan).
 * Split holdout 70/30 deterministik dari hash id sesi.
 */
export function simulateSessionDedup(corpusSessions, opts = {}) {
  const t = resolveThresholds(opts && typeof opts === "object" ? opts : {});
  const rawSessions = (Array.isArray(corpusSessions) ? corpusSessions : [])
    .filter((s) => s && typeof s === "object" && sessionTurns(s));
  // Dedup sesi: id sama ATAU konten sama (hash turn+flag kontrol)
  // dihitung sekali — salinan sesi tidak menggelembungkan jumlah
  // sesi/holdout/kontrol negatif.
  const seenIds = new Set();
  const seenContent = new Set();
  const sessions = [];
  let duplicateSessionsDropped = 0;
  // Urut (id, hash konten) dulu: shuffle input = dedup identik.
  const hashed = rawSessions.map((session) => ({
    session,
    contentHash: createHash("sha256").update(JSON.stringify([
      session.negativeControl === true,
      sessionTurns(session).map((turn) => [
        turn?.kind || null, turn?.id || null,
        typeof turn?.text === "string" ? turn.text : "",
        turn?.isError === true,
      ]),
    ])).digest("hex"),
  })).sort((a, b) =>
    String(a.session.id || "").localeCompare(String(b.session.id || ""))
    || a.contentHash.localeCompare(b.contentHash));
  for (const { session, contentHash } of hashed) {
    const id = typeof session.id === "string" && session.id ? session.id : null;
    if ((id && seenIds.has(id)) || seenContent.has(contentHash)) {
      duplicateSessionsDropped++;
      continue;
    }
    if (id) seenIds.add(id);
    seenContent.add(contentHash);
    sessions.push(session);
  }
  const perSession = [];
  let duplicateReplacements = 0;
  let firstOccurrencePreserved = true;
  let orderPreserved = true;
  let toolPairsPreserved = true;
  let isErrorPreserved = true;
  let maxExpansionPct = 0;

  // Urut id supaya shuffle input = hasil identik.
  const ordered = [...sessions].sort((a, b) =>
    String(a.id || "").localeCompare(String(b.id || "")));

  for (const session of ordered) {
    const turns = sessionTurns(session);
    const seen = new Map(); // hash -> teks pertama
    let baselineChars = 0;
    let dedupedChars = 0;
    const outKinds = [];
    const toolUseIds = [];
    const toolResultIds = [];
    for (const turn of turns) {
      const text = typeof turn?.text === "string" ? turn.text : "";
      baselineChars += text.length;
      outKinds.push(turn?.kind || "unknown");
      if (turn?.kind === "tool_use" && turn.id) toolUseIds.push(turn.id);
      if (turn?.kind === "tool_result" && turn.id) toolResultIds.push(turn.id);
      let outChars = text.length;
      if (turn?.kind === "tool_result" && text.length > DEDUP_STUB_CHARS) {
        if (turn.isError === true) {
          // Trace error dipertahankan persis, tidak di-dedup.
        } else {
          const hash = createHash("sha256").update(text).digest("hex");
          if (seen.has(hash)) {
            outChars = DEDUP_STUB_CHARS;
            duplicateReplacements++;
          } else {
            seen.set(hash, text);
          }
        }
      }
      dedupedChars += outChars;
    }
    if (outKinds.length !== turns.length) orderPreserved = false;
    const pairOk = toolResultIds.every((id) => toolUseIds.includes(id));
    if (!pairOk) toolPairsPreserved = false;
    const savedChars = baselineChars - dedupedChars;
    const expansionPct = baselineChars > 0
      ? Math.max(0, (dedupedChars - baselineChars) / baselineChars) * 100 : 0;
    maxExpansionPct = Math.max(maxExpansionPct, expansionPct);
    const idHash = createHash("sha256").update(String(session.id || "")).digest();
    perSession.push({
      id: typeof session.id === "string" ? session.id.slice(0, 64) : null,
      negativeControl: session.negativeControl === true,
      holdout: idHash[0] % 100 >= 70,
      baselineChars,
      dedupedChars,
      savedChars,
      savedPct: baselineChars > 0 ? (savedChars / baselineChars) * 100 : 0,
    });
  }

  const holdout = perSession.filter((s) => s.holdout);
  // Holdout kosong TIDAK fallback ke train: evaluator menandai
  // INSUFFICIENT; agregat dari set kosong = 0.
  const evalSet = holdout;
  const totalBaseline = evalSet.reduce((s, x) => s + x.baselineChars, 0);
  const totalSaved = evalSet.reduce((s, x) => s + x.savedChars, 0);
  // Cap kontribusi: satu sesi tidak boleh menyumbang lebih dari
  // maxSessionContributionShare dari total SAVED holdout — sesi
  // raksasa tunggal tidak bisa mengangkat agregat (gaming), dan
  // baseline raksasanya sendiri tidak menggelembungkan cap.
  const capChars = t.maxSessionContributionShare * Math.max(0, totalSaved);
  const cappedSaved = evalSet.reduce(
    (s, x) => s + Math.min(x.savedChars, capChars), 0);
  const savedPcts = evalSet.map((s) => s.savedPct).sort((a, b) => a - b);
  // Kontrol negatif dievaluasi dari SEMUA sesi kontrol (lebih
  // ketat + minimumnya tidak bergantung undian holdout).
  const ncUse = perSession.filter((s) => s.negativeControl);
  const ncBaseline = ncUse.reduce((s, x) => s + x.baselineChars, 0);
  const ncSaved = ncUse.reduce((s, x) => s + x.savedChars, 0);

  return {
    sessions: perSession.length,
    duplicateSessionsDropped,
    holdoutSessions: holdout.length,
    trainSessions: perSession.length - holdout.length,
    duplicateReplacements,
    aggregateSavedPct: totalBaseline > 0 ? (totalSaved / totalBaseline) * 100 : 0,
    cappedAggregateSavedPct: totalBaseline > 0 ? (cappedSaved / totalBaseline) * 100 : 0,
    medianSavedPct: median(savedPcts) ?? 0,
    negativeControlSessions: ncUse.length,
    negativeControlSavedPct: ncBaseline > 0 ? (ncSaved / ncBaseline) * 100 : 0,
    checks: {
      firstOccurrencePreserved,
      orderPreserved,
      toolPairsPreserved,
      isErrorPreserved,
      maxExpansionPct,
    },
  };
}

function cleanLabel(value, cap) {
  return typeof value === "string" && value.length >= 1 && value.length <= cap
    && /^[A-Za-z0-9][A-Za-z0-9._\-/:+@\[\]]*$/.test(value)
    ? value : "unknown";
}

const NOTE_ENUM = new Set([
  "rtk_pipeline_pre_dispatch_not_measured",
  "gcf_pre_dispatch_not_measured",
  "persona_pre_dispatch_not_measured",
  "rtk_cursor_pre_translate_not_measured",
]);

function cachedTokensOf(usage) {
  const candidates = [usage?.cachedTokens, usage?.cacheReadTokens,
    usage?.tokens?.cached, usage?.tokens?.cacheRead, usage?.meta?.cachedTokens];
  for (const c of candidates) {
    if (typeof c === "number" && Number.isFinite(c) && c >= 0) return c;
  }
  return 0;
}

function finalTokensEstOf(ev) {
  if (typeof ev?.finalTokensEst === "number" && Number.isFinite(ev.finalTokensEst)
    && ev.finalTokensEst >= 0) return { value: ev.finalTokensEst, source: "event_field" };
  if (typeof ev?.finalChars === "number" && Number.isFinite(ev.finalChars) && ev.finalChars > 0) {
    return { value: Math.ceil(ev.finalChars / 4), source: "final_chars_estimator" };
  }
  if (typeof ev?.baselineTokensEst === "number" && Number.isFinite(ev.baselineTokensEst)
    && typeof ev?.netSavedTokensEst === "number" && Number.isFinite(ev.netSavedTokensEst)) {
    return { value: Math.max(0, ev.baselineTokensEst - ev.netSavedTokensEst),
      source: "baseline_minus_net" };
  }
  return { value: null, source: "missing" };
}

export function evaluateCompressionGateU2(input = {}, opts = {}) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const o = opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {};
  const events = Array.isArray(src.events) ? src.events : [];
  const usageRows = Array.isArray(src.usageRows) ? src.usageRows : [];
  const corpusSessions = Array.isArray(src.corpusSessions) ? src.corpusSessions : null;
  const t = resolveThresholds(o);
  // Penanda generator korpus sintetis: data berpenanda ini tidak
  // pernah boleh jadi GO penuh walau caller mengklaim live.
  const SYNTHETIC_MARKER = /^(?:req-sintetis-|req-yatim-|prov-sintetis-|model-sintetis-)/;
  const hasMarker = (row) => !!row && typeof row === "object" && [
    row.requestId, row.provider, row.model,
  ].some((v) => typeof v === "string" && SYNTHETIC_MARKER.test(v));
  const syntheticMarkersDetected = events.some(hasMarker) || usageRows.some(hasMarker);
  const synthetic = o.synthetic === true || syntheticMarkersDetected
    || (events.length === 0 && !!corpusSessions?.length);

  const reasons = [];            // NO_GO / INSUFFICIENT
  const conditionalReasons = [];
  const insufficient = [];

  // ---- L1 dulu (eligible dipakai L0) ----
  const gate = computeCompressionShadowGate(
    { events, usageRows },
    { legacyWindowExplicit: o.legacyWindowExplicit === true });

  // Klasifikasi joined/missing/orphan/noUsage (cermin gate U1):
  // L0 span/hari/jendela HANYA dari baris eligible — event noUsage
  // nyasar di masa jauh tidak boleh mengangkat span, ts orphan
  // usage (eligible) ikut dihitung.
  const keyedEvents = events.filter((ev) => ev && typeof ev === "object"
    && typeof ev.requestId === "string" && ev.requestId
    && Number.isInteger(ev.attemptSeq) && ev.attemptSeq > 0);
  const usageByKey = new Map();
  const usageRequestIds = new Set();
  for (const row of usageRows) {
    if (!row || typeof row.requestId !== "string" || !row.requestId) continue;
    if (!Number.isInteger(row.attemptSeq) || row.attemptSeq <= 0) continue;
    usageRequestIds.add(row.requestId);
    const key = `${row.requestId}#${row.attemptSeq}`;
    if (!usageByKey.has(key)) usageByKey.set(key, row);
  }
  const joinedPairs = [];
  const eligibleTsRaw = [];
  const seenEventKeys = new Set();
  for (const ev of keyedEvents) {
    const key = `${ev.requestId}#${ev.attemptSeq}`;
    if (seenEventKeys.has(key)) continue;
    seenEventKeys.add(key);
    const usage = usageByKey.get(key);
    if (usage) {
      joinedPairs.push({ ev, usage });
      eligibleTsRaw.push(ev.ts);
    } else if (usageRequestIds.has(ev.requestId)) {
      eligibleTsRaw.push(ev.ts); // missing = eligible
    }
    // noUsage: di luar eligible, ts-nya tidak dihitung L0.
  }
  for (const [key, row] of usageByKey) {
    if (seenEventKeys.has(key)) continue;
    // Orphan = eligible; ts dari ts numerik atau timestamp ISO.
    eligibleTsRaw.push(typeof row.ts === "number" ? row.ts
      : typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN);
  }

  // ---- L0 kecukupan ----
  // ts di luar rentang Date sah (±8.64e15) disaring: toISOString
  // pada ts raksasa melempar RangeError, evaluator tidak boleh throw.
  const MAX_DATE_MS = 8_640_000_000_000_000;
  const tsList = eligibleTsRaw
    .filter((ts) => typeof ts === "number" && Number.isFinite(ts)
      && ts > 0 && ts <= MAX_DATE_MS)
    .sort((a, b) => a - b);
  const spanHours = tsList.length >= 2
    ? (tsList[tsList.length - 1] - tsList[0]) / 3600_000 : 0;
  const distinctDays = new Set(tsList.map((ts) => new Date(ts).toISOString().slice(0, 10))).size;
  let outOfWindowRatio = 0;
  const hasWindow = typeof o.sinceMs === "number" && Number.isFinite(o.sinceMs)
    && typeof o.untilMs === "number" && Number.isFinite(o.untilMs);
  if (hasWindow && tsList.length) {
    const out = tsList.filter((ts) => ts < o.sinceMs || ts > o.untilMs).length;
    outOfWindowRatio = out / tsList.length;
  }
  if (gate.eligible < t.minEligible) insufficient.push("eligible_below_min");
  if (spanHours < t.minSpanHours) insufficient.push("span_below_24h");
  if (distinctDays < t.minDistinctDays) insufficient.push("distinct_days_below_2");
  if (outOfWindowRatio > t.maxOutOfWindowRatio) insufficient.push("window_mismatch");

  // ---- L1 verdict ----
  for (const r of gate.invalidReasons) {
    if (r === "eligible_below_min") continue; // sudah L0 insufficient
    reasons.push(r);
  }
  const retryShare = joinedPairs.length
    ? joinedPairs.filter((p) => p.ev.attemptSeq > 1).length / joinedPairs.length : 0;
  if (retryShare > t.maxRetryShare) conditionalReasons.push("retry_share_above_30pct");

  const byRequest = new Map();
  for (const pair of joinedPairs) {
    const cur = byRequest.get(pair.ev.requestId);
    if (!cur || pair.ev.attemptSeq < cur.ev.attemptSeq) byRequest.set(pair.ev.requestId, pair);
  }
  // Urut requestId: shuffle input = laporan identik.
  const perRequest = [...byRequest.values()]
    .sort((a, b) => a.ev.requestId.localeCompare(b.ev.requestId));

  // ---- L2 kalibrasi ----
  const ratios = [];
  const ratioByFormat = new Map();
  let cacheHeavyCount = 0;
  const cacheHeavyRatios = [];
  const finalSourceCounts = {};
  // Konsistensi finalTokensEst vs baseline-net bila field ada:
  // toleransi max(4 token, 2% baseline) per event (pembulatan
  // estimator); >1% event tercek tak konsisten = NO_GO.
  let finalCheckedCount = 0;
  let finalInconsistentCount = 0;
  for (const { ev, usage } of perRequest) {
    if (typeof ev.finalTokensEst === "number" && Number.isFinite(ev.finalTokensEst)
      && ev.finalTokensEst >= 0
      && typeof ev.baselineTokensEst === "number" && Number.isFinite(ev.baselineTokensEst)
      && typeof ev.netSavedTokensEst === "number" && Number.isFinite(ev.netSavedTokensEst)) {
      finalCheckedCount++;
      const expected = ev.baselineTokensEst - ev.netSavedTokensEst;
      const tolerance = Math.max(4, Math.abs(ev.baselineTokensEst) * 0.02);
      if (Math.abs(ev.finalTokensEst - expected) > tolerance) finalInconsistentCount++;
    }
    const prompt = usage.promptTokens;
    if (typeof prompt !== "number" || !Number.isFinite(prompt) || prompt <= 0) continue;
    const fin = finalTokensEstOf(ev);
    finalSourceCounts[fin.source] = (finalSourceCounts[fin.source] || 0) + 1;
    if (fin.value === null) continue;
    const r = fin.value / prompt;
    if (cachedTokensOf(usage) / prompt > t.cacheHeavyRatio) {
      cacheHeavyCount++;
      cacheHeavyRatios.push(r);
      continue;
    }
    ratios.push(r);
    const fmt = cleanLabel(ev.format, 32);
    if (!ratioByFormat.has(fmt)) ratioByFormat.set(fmt, []);
    ratioByFormat.get(fmt).push(r);
  }
  ratios.sort((a, b) => a - b);
  const medianRatio = median(ratios);
  const p10 = percentile(ratios, 0.10);
  const p90 = percentile(ratios, 0.90);
  const medianAbsDev = median(ratios.map((r) => Math.abs(r - 1)).sort((a, b) => a - b));
  const correctionK = medianRatio && medianRatio > 0 ? 1 / medianRatio : 1;
  if (ratios.length < t.minCalibrationN) insufficient.push("calibration_n_below_min");
  else {
    if (medianRatio < t.calibrationMedianMin || medianRatio > t.calibrationMedianMax) {
      reasons.push("calibration_median_out_of_range");
    }
    // p10=0 dengan p90>0 = spread tak hingga, bukan lolos diam-diam.
    if (p10 !== null && (p10 === 0 ? p90 > 0
      : p90 / p10 > t.maxCalibrationP90P10Ratio)) {
      reasons.push("calibration_spread_above_3x");
    }
    if (medianAbsDev !== null && medianAbsDev > t.maxCalibrationMedianAbsDev) {
      reasons.push("calibration_median_abs_dev_above_0_35");
    }
    // Bias format: median format menyimpang >30% dari median
    // keseluruhan (n>=30) = estimator bias spesifik format.
    let formatBias = false;
    for (const list of ratioByFormat.values()) {
      if (list.length < 30 || !medianRatio) continue;
      const fm = median([...list].sort((a, b) => a - b));
      if (Math.abs(fm / medianRatio - 1) > t.maxFormatBiasRatio) formatBias = true;
    }
    if (formatBias) reasons.push("format_bias_above_30pct");
  }
  if (finalCheckedCount > 0 && finalInconsistentCount / finalCheckedCount > 0.01) {
    reasons.push("final_tokens_inconsistent");
  }

  // ---- L3 distribusi per-request ----
  let netRawTokens = 0;
  let netConservativeTokens = 0;
  let baselineTokens = 0;
  const netPcts = [];
  const positiveNets = [];
  let negativeCount = 0;
  let pxpipeApplied = 0;
  let pxpipeInvalid = 0;
  for (const { ev } of perRequest) {
    const net = ev.netSavedTokensEst;
    const baseline = ev.baselineTokensEst;
    if (typeof net !== "number" || !Number.isFinite(net)
      || typeof baseline !== "number" || !Number.isFinite(baseline) || baseline <= 0) continue;
    if (net > baseline) continue; // sudah invalid di L1
    const conservative = Math.min(net, net * correctionK);
    netRawTokens += net;
    netConservativeTokens += conservative;
    baselineTokens += baseline;
    netPcts.push(conservative / baseline);
    if (conservative < 0) negativeCount++;
    if (conservative > 0) positiveNets.push(conservative);
    const px = ev.stages?.pxpipe;
    if (px?.applied === true) {
      pxpipeApplied++;
      if (px.reason === "summary_invalid") pxpipeInvalid++;
    }
  }
  const sortedPcts = [...netPcts].sort((a, b) => a - b);
  const shareNegative = netPcts.length ? negativeCount / netPcts.length : 0;
  const aggregateNetPct = baselineTokens > 0 ? netConservativeTokens / baselineTokens : null;
  // Verdict: seed tetap + resamples minimum 1000 — caller tidak
  // boleh mengutak-atik CI sampai lolos. allowTestThresholds hanya
  // membuka bootstrap ini, BUKAN ambang verdict.
  const ci = o.allowTestThresholds === true
    ? bootstrapCi(netPcts, { seed: o.bootstrapSeed, resamples: o.bootstrapResamples })
    : bootstrapCi(netPcts, {
      seed: 20261221,
      resamples: Math.max(1000,
        Number.isInteger(o.bootstrapResamples) ? o.bootstrapResamples : 2000),
    });
  positiveNets.sort((a, b) => b - a);
  const top1Count = Math.max(1, Math.ceil(netPcts.length * 0.01));
  const totalPositive = positiveNets.reduce((s, v) => s + v, 0);
  const top1Share = totalPositive > 0
    ? positiveNets.slice(0, top1Count).reduce((s, v) => s + v, 0) / totalPositive : 0;
  const pxpipeInvalidRatio = pxpipeApplied > 0 ? pxpipeInvalid / pxpipeApplied : 0;

  if (netPcts.length < t.minL3Requests) insufficient.push("l3_requests_below_min");
  if (netPcts.length) {
    if (aggregateNetPct === null || aggregateNetPct <= 0) reasons.push("net_pct_non_positive");
    if (shareNegative > t.maxNegativeShare) reasons.push("negative_share_above_40pct");
    if (ci.lower === null || ci.lower <= t.minBootstrapLower) {
      reasons.push("bootstrap_ci_lower_below_threshold");
    }
    if (top1Share > t.maxTop1Share) reasons.push("top1pct_concentration_above_50pct");
    if (pxpipeInvalidRatio > t.maxPxpipeInvalidRatio) {
      reasons.push("pxpipe_summary_invalid_above_1pct");
    }
  }
  // Strata dari gate U1 (eligible per provider|model|format).
  const strataEligible = Object.values(gate.strata)
    .map((s) => s.eligible).sort((a, b) => b - a);
  const dominantStratumShare = gate.eligible > 0 && strataEligible.length
    ? strataEligible[0] / gate.eligible : 0;
  const strataAboveMin = strataEligible.filter((n) => n >= t.stratumMinEligible).length;
  if (gate.eligible >= t.minEligible) {
    if (dominantStratumShare > t.maxDominantStratumShare) {
      conditionalReasons.push("dominant_stratum_above_70pct");
    }
    if (strataAboveMin < t.minStrataCount) {
      conditionalReasons.push("strata_below_3_eligible_30");
    }
  }

  // ---- L4 replay korpus ----
  let l4 = null;
  if (!corpusSessions || !corpusSessions.length) {
    conditionalReasons.push("corpus_replay_missing");
  } else {
    l4 = simulateSessionDedup(corpusSessions, o);
    if (l4.sessions < t.minCorpusSessions) insufficient.push("corpus_sessions_below_min");
    if (l4.holdoutSessions < t.minCorpusHoldoutSessions) {
      insufficient.push("corpus_holdout_below_min");
    }
    if (l4.negativeControlSessions < t.minCorpusNegativeControlSessions) {
      insufficient.push("corpus_negative_control_below_min");
    }
    if (l4.sessions >= t.minCorpusSessions
      && l4.holdoutSessions >= t.minCorpusHoldoutSessions
      && l4.negativeControlSessions >= t.minCorpusNegativeControlSessions) {
      if (l4.cappedAggregateSavedPct < t.minCorpusAggregateSavedPct) {
        reasons.push("corpus_aggregate_saved_below_5pct");
      }
      if (l4.medianSavedPct < t.minCorpusMedianSavedPct) {
        reasons.push("corpus_median_saved_below_2pct");
      }
      if (l4.negativeControlSavedPct > t.maxNegativeControlSavedPct) {
        reasons.push("corpus_negative_control_above_0_5pct");
      }
      if (l4.checks.maxExpansionPct > t.maxSessionExpansionPct) {
        reasons.push("corpus_session_expansion_above_0_5pct");
      }
      if (!l4.checks.firstOccurrencePreserved || !l4.checks.orderPreserved
        || !l4.checks.toolPairsPreserved || !l4.checks.isErrorPreserved) {
        reasons.push("corpus_preservation_check_failed");
      }
    }
  }

  if (synthetic) conditionalReasons.push("synthetic_corpus_only");

  const notes = [...new Set(events.flatMap((ev) =>
    Array.isArray(ev?.notes) ? ev.notes.filter((n) => NOTE_ENUM.has(n)) : []))].sort();
  notes.push("provenance_caller_asserted", "session_hash_not_measured");

  let verdict;
  if (insufficient.length) verdict = "INSUFFICIENT_DATA";
  else if (reasons.length) verdict = "NO_GO";
  else if (conditionalReasons.length) verdict = "CONDITIONAL_GO";
  else verdict = "GO";

  return {
    v: 1,
    verdict,
    synthetic,
    syntheticMarkersDetected,
    reasons: [...new Set([...insufficient, ...reasons])],
    conditionalReasons: [...new Set(conditionalReasons)],
    scope: "post_translate_chatcore",
    notes,
    thresholds: t,
    layers: {
      l0: {
        eligible: gate.eligible, spanHours, distinctDays,
        outOfWindowRatio, windowChecked: hasWindow,
      },
      l1: {
        valid: gate.valid, joined: gate.joined, missing: gate.missing,
        orphan: gate.orphan, noUsage: gate.noUsage, joinRate: gate.joinRate,
        noUsageRatio: gate.noUsageRatio, retryShare,
        invalidReasons: gate.invalidReasons,
        accounting: gate.accounting,
      },
      l2: {
        n: ratios.length, medianRatio, p10, p90,
        p90p10Ratio: p10 && p10 > 0 ? p90 / p10 : null,
        medianAbsDev, correctionK, cacheHeavyCount,
        cacheHeavyMedianRatio: median([...cacheHeavyRatios].sort((a, b) => a - b)),
        finalTokensSource: finalSourceCounts,
        finalCheckedCount, finalInconsistentCount,
        finalConsistencyTolerance: "max(4,2pct_baseline)",
      },
      l3: {
        requests: netPcts.length,
        aggregateNetPct,
        medianNetPct: median(sortedPcts),
        p25NetPct: percentile(sortedPcts, 0.25),
        shareNegative,
        bootstrapCi95: ci,
        top1Share,
        dominantStratumShare,
        strataAboveMin,
        pxpipeApplied, pxpipeInvalid, pxpipeInvalidRatio,
        netRawTokens, netConservativeTokens, baselineTokens,
      },
      l4,
    },
  };
}
