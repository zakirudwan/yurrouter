/**
 * Item 14 — skor peringkat penyedia gratis (fungsi murni freeScore.js).
 * Tanpa database / registry: semua kasus memakai angka literal.
 */

import { describe, it, expect } from "vitest";
import {
  wilsonLowerBound,
  latencyScore,
  mapAuthenticityVerdict,
  aggregateDecayedRollupRows,
  scoreFreeModel,
  WEIGHTS,
  MIN_SAMPLES,
  INSUFFICIENT_LABEL,
} from "@/lib/yur/freeScore.js";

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

describe("wilsonLowerBound", () => {
  it("mengalahkan % mentah pada n kecil: 9/10 < 900/1000 padahal mentahnya sama-sama 90%", () => {
    const small = wilsonLowerBound(9, 10);
    const large = wilsonLowerBound(900, 1000);
    expect(small).toBeLessThan(large);
    expect(small).toBeLessThan(0.9);
    expect(large).toBeGreaterThan(0.87);
  });

  it("1/1 (100% mentah) jauh di bawah 100/100", () => {
    expect(wilsonLowerBound(1, 1)).toBeLessThan(0.3);
    expect(wilsonLowerBound(100, 100)).toBeGreaterThan(0.95);
  });

  it("0/0 dan total 0 mengembalikan null", () => {
    expect(wilsonLowerBound(0, 0)).toBeNull();
    expect(wilsonLowerBound(5, 0)).toBeNull();
  });

  it("0 sukses → 0", () => {
    expect(wilsonLowerBound(0, 50)).toBe(0);
  });
});

describe("latencyScore", () => {
  it("500 ms → 1, 20000 ms → 0", () => {
    expect(latencyScore(500)).toBeCloseTo(1, 10);
    expect(latencyScore(20000)).toBeCloseTo(0, 10);
  });

  it("dijepit: di bawah 500 ms tetap 1, di atas 20000 ms tetap 0", () => {
    expect(latencyScore(100)).toBe(1);
    expect(latencyScore(50000)).toBe(0);
  });

  it("p95 2000 ms berada di tengah (log-linear)", () => {
    const v = latencyScore(2000);
    expect(v).toBeGreaterThan(0.4);
    expect(v).toBeLessThan(0.7);
  });

  it("p95 null → null (komponen dibuang, bukan 0)", () => {
    expect(latencyScore(null)).toBeNull();
    expect(latencyScore(undefined)).toBeNull();
  });
});

describe("mapAuthenticityVerdict", () => {
  it("asli → 1.0, lolos-ringan → 0.75, curiga → 0.5, belum-terverifikasi → 0.5", () => {
    expect(mapAuthenticityVerdict("asli")).toEqual({ score: 1.0, gated: false });
    expect(mapAuthenticityVerdict("lolos-ringan")).toEqual({ score: 0.75, gated: false });
    expect(mapAuthenticityVerdict("curiga")).toEqual({ score: 0.5, gated: false });
    expect(mapAuthenticityVerdict("belum-terverifikasi")).toEqual({ score: 0.5, gated: false });
  });

  it("tanpa baris status (null) diperlakukan sebagai belum-terverifikasi → 0.5", () => {
    expect(mapAuthenticityVerdict(null)).toEqual({ score: 0.5, gated: false });
    expect(mapAuthenticityVerdict(undefined)).toEqual({ score: 0.5, gated: false });
  });

  it("palsu → gerbang keluar (score null, gated)", () => {
    expect(mapAuthenticityVerdict("palsu")).toEqual({ score: null, gated: true });
  });
});

describe("scoreFreeModel", () => {
  it("gerbang palsu: skor null, tidak ranked, gateReason palsu", () => {
    const r = scoreFreeModel(baseStats({ authenticityVerdict: "palsu" }));
    expect(r.score).toBeNull();
    expect(r.gated).toBe(true);
    expect(r.gateReason).toBe("palsu");
    expect(r.ranked).toBe(false);
  });

  it("n < 20 → tidak ranked (label 'data belum cukup' dipakai API/UI)", () => {
    const r = scoreFreeModel(baseStats({ successes: 19, failures: 0 }));
    expect(r.n).toBe(19);
    expect(r.ranked).toBe(false);
    expect(INSUFFICIENT_LABEL).toBe("data belum cukup");
    expect(r.score).not.toBeNull();
  });

  it("n = 20 persis → ranked", () => {
    const r = scoreFreeModel(baseStats({ successes: 20, failures: 0 }));
    expect(r.n).toBe(20);
    expect(r.ranked).toBe(true);
    expect(MIN_SAMPLES).toBe(20);
  });

  it("tanpa data (n=0) → skor 50 (prior) dengan confidence 0", () => {
    const r = scoreFreeModel({ successes: 0, failures: 0 });
    expect(r.confidence).toBe(0);
    expect(r.score).toBeCloseTo(50, 10);
    expect(r.ranked).toBe(false);
  });

  it("data besar + semua komponen 1 → skor mendekati 100", () => {
    const r = scoreFreeModel(baseStats({ successes: 1000, failures: 0, probesOk: 100, probesTotal: 100 }));
    expect(r.score).toBeGreaterThan(95);
    expect(r.ranked).toBe(true);
  });

  it("komponen null dinormalisasi ulang: tanpa kuota & tanpa latensi, bobot tersisa berjumlah 1", () => {
    const r = scoreFreeModel(baseStats({ p95LatencyMs: null, quotaHeadroom: null }));
    const wSum = Object.values(r.weights).reduce((a, b) => a + b, 0);
    expect(wSum).toBeCloseTo(1, 10);
    expect(r.weights.c).toBe(0);
    expect(r.weights.l).toBe(0);
    expect(r.breakdown.c).toBeNull();
    expect(r.breakdown.l).toBeNull();
    // S, A, Q masih berbobot proporsional: s = .35/.70, a = .2/.70, q = .15/.70
    expect(r.weights.s).toBeCloseTo(0.35 / 0.7, 10);
    expect(r.weights.a).toBeCloseTo(0.2 / 0.7, 10);
    expect(r.weights.q).toBeCloseTo(0.15 / 0.7, 10);
  });

  it("semua komponen ~1 kecuali kuota null → raw tetap ~1 (bobot ternormalisasi)", () => {
    // Wilson tidak pernah tepat 1, jadi pakai n besar dan toleransi longgar.
    const r = scoreFreeModel(baseStats({ successes: 100000, failures: 0, probesOk: 100000, probesTotal: 100000, quotaHeadroom: null }));
    expect(r.raw).toBeCloseTo(1, 2);
  });

  it("kuota 0 menekan skor mentah tepat sebesar bobot C", () => {
    const full = scoreFreeModel(baseStats({ successes: 1000, failures: 0, probesOk: 100, probesTotal: 100 }));
    const empty = scoreFreeModel(baseStats({ successes: 1000, failures: 0, probesOk: 100, probesTotal: 100, quotaHeadroom: 0 }));
    expect(empty.raw).toBeLessThan(full.raw);
    expect(full.raw - empty.raw).toBeCloseTo(WEIGHTS.c, 10);
  });

  it("Wilson dipakai untuk S: 19/20 kalah dari 190/200 walau mentahnya sama 95%", () => {
    const small = scoreFreeModel(baseStats({ successes: 19, failures: 1, probesOk: 10, probesTotal: 10 }));
    const large = scoreFreeModel(baseStats({ successes: 190, failures: 10, probesOk: 10, probesTotal: 10 }));
    expect(small.breakdown.s).toBeLessThan(large.breakdown.s);
  });
});

describe("aggregateDecayedRollupRows", () => {
  const NOW = Date.parse("2026-12-02T12:00:00.000Z");
  const hour = (iso) => Math.floor(Date.parse(iso) / 3600000);

  it("baris 24 jam lalu berbobot 0.25, baris jam ini berbobot ~1", () => {
    const rows = [
      { bucketHour: hour("2026-12-01T12:00:00.000Z"), requests: 100, successes: 100, failures: 0, latencySumMs: 50000, latencyCount: 100, latLt500: 100, latLt1000: 0, latLt2000: 0, latLt5000: 0, latLt15000: 0, latGte15000: 0 },
      { bucketHour: hour("2026-12-02T12:00:00.000Z"), requests: 100, successes: 50, failures: 50, latencySumMs: 50000, latencyCount: 100, latLt500: 100, latLt1000: 0, latLt2000: 0, latLt5000: 0, latLt15000: 0, latGte15000: 0 },
    ];
    const agg = aggregateDecayedRollupRows(rows, NOW);
    // sukses efektif = 100*0.25 + 50*~1 ≈ 75; gagal efektif = 0 + 50*~1 ≈ 50
    expect(agg.successes).toBeCloseTo(75, 0);
    expect(agg.failures).toBeCloseTo(50, 0);
    expect(agg.successRate).toBeCloseTo(75 / 125, 2);
  });

  it("p95 dari bucket tertimbang: semua sampel <500 ms → 500", () => {
    const rows = [
      { bucketHour: hour("2026-12-02T12:00:00.000Z"), requests: 10, successes: 10, failures: 0, latencySumMs: 2000, latencyCount: 10, latLt500: 10, latLt1000: 0, latLt2000: 0, latLt5000: 0, latLt15000: 0, latGte15000: 0 },
    ];
    expect(aggregateDecayedRollupRows(rows, NOW).p95LatencyMs).toBe(500);
  });

  it("tanpa baris → nol dan p95 null", () => {
    const agg = aggregateDecayedRollupRows([], NOW);
    expect(agg.requests).toBe(0);
    expect(agg.p95LatencyMs).toBeNull();
    expect(agg.successRate).toBeNull();
  });
});
