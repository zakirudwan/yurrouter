// R4: port matematika freeScore.js (Wilson, skor latensi,
// peluruhan waktu, inti kombinasi scoreFreeModel) + inti drift
// latensi latency.js ke Rust (rust/yur-native/src/free_score.rs,
// latency.rs) dengan fallback JS identik di native.js.
//
// Langkah "diff" rust-anything: korpus yang sama lewat fallback
// (YUR_NATIVE_PATH ke path tidak ada) dan addon asli, hasil wajib
// sama/nyaris sama — float dibandingkan toleransi 1e-9 (ln/pow/
// sqrt Rust vs V8 bisa beda ulp terakhir), struktur/null/boolean
// persis. Tanpa binary Rust hanya fallback yang dibuktikan.
// latency.js sendiri tidak diimpor di sini (menarik DB); inti
// drift dibuktikan lewat wrapper native.js, wiring konsumennya
// oleh tes drift di yur-fase8.test.js.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const triple =
  process.platform === "linux"
    ? `linux-${process.arch}-gnu`
    : `${process.platform}-${process.arch}`;
const localBinary = path.join(repoRoot, "rust/yur-native", `yur-native.${triple}.node`);
const hasBinary = existsSync(localBinary);

async function loadModules() {
  vi.resetModules();
  const freeScore = await import("../../src/lib/yur/freeScore.js");
  const native = await import("../../src/lib/yur/native.js");
  return { freeScore, native };
}

async function loadNative() {
  vi.unstubAllEnvs();
  return loadModules();
}

async function loadFallback() {
  vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
  return loadModules();
}

afterEach(() => {
  vi.unstubAllEnvs();
});

// Perbandingan dalam: angka toleransi, sisanya persis (termasuk
// null vs 0 dan NaN vs NaN).
function expectCloseDeep(actual, expected, at = "root") {
  if (typeof expected === "number") {
    expect(typeof actual, at).toBe("number");
    if (Number.isNaN(expected)) {
      expect(Number.isNaN(actual), at).toBe(true);
    } else if (!Number.isFinite(expected)) {
      expect(actual, at).toBe(expected);
    } else {
      expect(Math.abs(actual - expected), `${at}: ${actual} vs ${expected}`).toBeLessThanOrEqual(
        1e-9 * Math.max(1, Math.abs(expected)),
      );
    }
    return;
  }
  if (expected === null || typeof expected !== "object") {
    expect(actual, at).toBe(expected);
    return;
  }
  expect(actual, at).not.toBeNull();
  expect(Object.keys(actual).sort(), at).toEqual(Object.keys(expected).sort());
  for (const k of Object.keys(expected)) {
    expectCloseDeep(actual[k], expected[k], `${at}.${k}`);
  }
}

const WILSON_CORPUS = [
  [0, 0], [5, 0], [1, 1], [9, 10], [900, 1000], [0, 50], [100, 100],
  [-1, 10], [5, 3], [2.5, 7.5], [19, 20], [NaN, 10], [5, NaN],
  [Infinity, 10], [5, Infinity], ["9", "10"], [null, null],
  [undefined, 10], [9, 10, 0], [9, 10, 2.58], [9, 10, NaN], [9, 10, "2"],
];

const LATENCY_CORPUS = [
  null, undefined, 0, -250, 1, 100, 499, 500, 1000, 2000, 15000,
  20000, 50000, 1e9, NaN, Infinity, "2000", "",
];

const DECAY_CORPUS = [
  0, -3600000, NaN, Infinity, -Infinity, 3600000, 12 * 3600000,
  24 * 3600000, 6 * 3600000, 365 * 24 * 3600000, "100", null, undefined,
];

function baseStats(overrides = {}) {
  return {
    successes: 100,
    failures: 0,
    p95LatencyMs: 500,
    probesOk: 10,
    probesTotal: 10,
    authenticityVerdict: "asli",
    quotaHeadroom: 1,
    ...overrides,
  };
}

const SCORE_CORPUS = [
  {},
  baseStats(),
  baseStats({ authenticityVerdict: "palsu" }),
  baseStats({ authenticityVerdict: "lolos-ringan" }),
  baseStats({ authenticityVerdict: "curiga" }),
  baseStats({ authenticityVerdict: null }),
  baseStats({ p95LatencyMs: null, quotaHeadroom: null }),
  baseStats({ p95LatencyMs: 0 }),
  baseStats({ p95LatencyMs: 999999 }),
  baseStats({ quotaHeadroom: 0 }),
  baseStats({ quotaHeadroom: 1.5 }),
  baseStats({ quotaHeadroom: -0.5 }),
  baseStats({ quotaHeadroom: "0.5" }),
  baseStats({ quotaHeadroom: NaN }),
  baseStats({ successes: 0, failures: 0, probesOk: 0, probesTotal: 0 }),
  baseStats({ successes: 19, failures: 0 }),
  baseStats({ successes: 20, failures: 0 }),
  baseStats({ successes: NaN, failures: 5 }),
  baseStats({ successes: 5, failures: NaN }),
  baseStats({ successes: 100000, failures: 0, probesOk: 100000, probesTotal: 100000, quotaHeadroom: null }),
  baseStats({ successes: 37.5, failures: 12.25, p95LatencyMs: 1731, probesOk: 8.5, probesTotal: 10, quotaHeadroom: 0.42 }),
  baseStats({ successes: -5, failures: 0 }),
];

const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const hour = (iso) => Math.floor(Date.parse(iso) / 3600000);
const ROLLUP_CORPUS = [
  [],
  [
    { bucketHour: hour("2026-12-01T12:00:00.000Z"), requests: 100, successes: 100, failures: 0, latencySumMs: 50000, latencyCount: 100, latLt500: 100 },
    { bucketHour: hour("2026-12-02T12:00:00.000Z"), requests: 100, successes: 50, failures: 50, latencySumMs: 50000, latencyCount: 100, latLt500: 100 },
  ],
  // Bucket masa depan: umur negatif -> bobot 1. Baris chaos dibuang.
  [
    { bucketHour: hour("2026-12-03T12:00:00.000Z"), requests: 10, successes: 10, failures: 0, latencySumMs: 2000, latencyCount: 10, latLt500: 10 },
    { source: "chaos", bucketHour: hour("2026-12-02T12:00:00.000Z"), requests: 999, successes: 0, failures: 999, latencySumMs: 1, latencyCount: 999, latGte15000: 999 },
  ],
  [{ requests: 3, successes: 2, failures: 1, latencySumMs: 9000, latencyCount: 3, latLt5000: 3 }],
];

// [hasBaseline, samples, currentOk, baseTtft, baseTps, curTtft, curTps]
const DRIFT_CORPUS = [
  [true, 2, true, 500, 20, 2000, 5],
  [false, 0, true, undefined, undefined, 2000, 5],
  [true, 5, false, 500, 20, 2000, 5],
  [true, 5, true, 500, 20, 1100, 20],
  [true, 5, true, 500, 20, 500, 9],
  [true, 5, true, 500, 20, 550, 19],
  [true, 3, true, 500, 20, 750, 20],
  [true, 3, true, 500, 20, 751, 20],
  [true, 3, true, 750, 20, 500, 20],
  [true, 3, true, 2000, 5, 500, 20],
  [true, 5, true, 0, 20, 500, 20],
  [true, 5, true, 0, 0, 0, 0],
  [true, "5", true, 500, 20, 1100, 20],
  [true, NaN, true, 500, 20, 2000, 5],
];

// [hasBaseline, prevSamples, prevTtft, prevTps, measTtft, measTps]
const BASELINE_CORPUS = [
  [false, 0, undefined, undefined, 512, 19.95],
  [true, 4, 500, 20, 600, 22],
  [true, 1, 501, 20, 502, 20.1],
  [true, "4", 500, 20, 600, 22],
  [true, 9, 333, 17.3, 999, 3.33],
];

// Fuzz deterministik (LCG tetap): statistik skor acak-terbatas
// supaya kombinasi komponen null/pecahan ikut terbandingkan.
function fuzzStats(count) {
  let seed = 0x51ab3;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const verdicts = ["asli", "lolos-ringan", "curiga", "belum-terverifikasi", "palsu", null];
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({
      successes: Math.floor(rnd() * 2000) + (rnd() < 0.3 ? rnd() : 0),
      failures: Math.floor(rnd() * 200),
      p95LatencyMs: rnd() < 0.25 ? null : Math.floor(rnd() * 30000),
      probesOk: Math.floor(rnd() * 50),
      probesTotal: Math.floor(rnd() * 50),
      authenticityVerdict: verdicts[Math.floor(rnd() * verdicts.length)],
      quotaHeadroom: rnd() < 0.3 ? null : rnd(),
    });
  }
  return out;
}

describe("R4 native vs fallback: freeScore + drift latensi", () => {
  it("wilson/latencyScore/timeDecayWeight identik di korpus", async () => {
    const fallback = await loadFallback();
    expect(fallback.native.isNative()).toBe(false);
    const expectedWilson = WILSON_CORPUS.map((a) => fallback.freeScore.wilsonLowerBound(...a));
    const expectedLatency = LATENCY_CORPUS.map((a) => fallback.freeScore.latencyScore(a));
    const expectedDecay = DECAY_CORPUS.map((a) => fallback.freeScore.timeDecayWeight(a));

    if (!hasBinary) return; // tanpa addon: fallback saja yang terbukti
    const native = await loadNative();
    expect(native.native.isNative()).toBe(true);
    WILSON_CORPUS.forEach((a, i) =>
      expectCloseDeep(native.freeScore.wilsonLowerBound(...a), expectedWilson[i], `wilson[${i}]`),
    );
    LATENCY_CORPUS.forEach((a, i) =>
      expectCloseDeep(native.freeScore.latencyScore(a), expectedLatency[i], `latency[${i}]`),
    );
    DECAY_CORPUS.forEach((a, i) =>
      expectCloseDeep(native.freeScore.timeDecayWeight(a), expectedDecay[i], `decay[${i}]`),
    );
  });

  it("scoreFreeModel + aggregateDecayedRollupRows identik di korpus + fuzz", async () => {
    const fuzz = fuzzStats(300);
    const fallback = await loadFallback();
    const expected = SCORE_CORPUS.map((s) => fallback.freeScore.scoreFreeModel(s));
    const expectedFuzz = fuzz.map((s) => fallback.freeScore.scoreFreeModel(s));
    const expectedRollup = ROLLUP_CORPUS.map((rows) =>
      fallback.freeScore.aggregateDecayedRollupRows(rows, NOW),
    );

    if (!hasBinary) return;
    const native = await loadNative();
    expect(native.native.isNative()).toBe(true);
    SCORE_CORPUS.forEach((s, i) =>
      expectCloseDeep(native.freeScore.scoreFreeModel(s), expected[i], `score[${i}]`),
    );
    fuzz.forEach((s, i) =>
      expectCloseDeep(native.freeScore.scoreFreeModel(s), expectedFuzz[i], `fuzz[${i}]`),
    );
    ROLLUP_CORPUS.forEach((rows, i) =>
      expectCloseDeep(
        native.freeScore.aggregateDecayedRollupRows(rows, NOW),
        expectedRollup[i],
        `rollup[${i}]`,
      ),
    );
  });

  it("inti drift + rata-rata baseline latensi identik di korpus", async () => {
    const fallback = await loadFallback();
    const expectedDrift = DRIFT_CORPUS.map((a) => fallback.native.detectLatencyDriftCore(...a));
    const expectedBase = BASELINE_CORPUS.map((a) => fallback.native.updateLatencyBaseline(...a));

    if (!hasBinary) return;
    const native = await loadNative();
    expect(native.native.isNative()).toBe(true);
    DRIFT_CORPUS.forEach((a, i) =>
      expectCloseDeep(native.native.detectLatencyDriftCore(...a), expectedDrift[i], `drift[${i}]`),
    );
    BASELINE_CORPUS.forEach((a, i) =>
      expectCloseDeep(native.native.updateLatencyBaseline(...a), expectedBase[i], `baseline[${i}]`),
    );
  });
});
