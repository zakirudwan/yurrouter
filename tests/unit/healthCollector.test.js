// YurRouter Fase 0 (item 19) — collector health matrix.
import { describe, expect, it } from "vitest";

import {
  hourBucketOf,
  sinceBucketHourOf,
  estimateP95FromBuckets,
  aggregateRollupRows,
  classifyModelHealth,
  timeDecayWeight,
  HEALTH_RANGES,
} from "../../src/lib/yur/healthCollector.js";
import { latencyBucketColumn, buildRollupUpsertSql } from "../../src/lib/db/repos/yurRepo.js";

describe("hour buckets", () => {
  it("hourBucketOf floors to the hour", () => {
    expect(hourBucketOf(0)).toBe(0);
    expect(hourBucketOf(3599999)).toBe(0);
    expect(hourBucketOf(3600000)).toBe(1);
    expect(hourBucketOf(3600000 * 5 + 12345)).toBe(5);
  });

  it("sinceBucketHourOf respects the range", () => {
    const now = 3600000 * 100;
    expect(sinceBucketHourOf("1h", now)).toBe(99);
    expect(sinceBucketHourOf("24h", now)).toBe(76);
    expect(sinceBucketHourOf("7d", now)).toBe(100 - 168);
    expect(sinceBucketHourOf("bogus", now)).toBe(76); // fallback 24h
    expect(Object.keys(HEALTH_RANGES).sort()).toEqual(["1h", "24h", "30d", "7d"]);
  });
});

describe("latency buckets", () => {
  it("latencyBucketColumn maps thresholds", () => {
    expect(latencyBucketColumn(0)).toBe("latLt500");
    expect(latencyBucketColumn(499)).toBe("latLt500");
    expect(latencyBucketColumn(500)).toBe("latLt1000");
    expect(latencyBucketColumn(1999)).toBe("latLt2000");
    expect(latencyBucketColumn(4999)).toBe("latLt5000");
    expect(latencyBucketColumn(14999)).toBe("latLt15000");
    expect(latencyBucketColumn(15000)).toBe("latGte15000");
    expect(latencyBucketColumn(999999)).toBe("latGte15000");
    expect(latencyBucketColumn(null)).toBe(null);
    expect(latencyBucketColumn(undefined)).toBe(null);
    expect(latencyBucketColumn(-5)).toBe(null);
    expect(latencyBucketColumn(NaN)).toBe(null);
  });

  it("estimateP95FromBuckets finds the 95th-percentile bucket", () => {
    // 100 samples: 90 <500ms, 4 <1000ms, 6 <2000ms → cumulative 94 at <1000,
    // so the 95th sample lands in <2000.
    const buckets = { latLt500: 90, latLt1000: 4, latLt2000: 6, latLt5000: 0, latLt15000: 0, latGte15000: 0 };
    expect(estimateP95FromBuckets(buckets, 100)).toBe(2000);
    // 96 <500ms → p95 inside the first bucket.
    expect(estimateP95FromBuckets({ ...buckets, latLt500: 96, latLt1000: 2, latLt2000: 2 }, 100)).toBe(500);
    // All slow → open bucket reports 15000 as a lower bound.
    expect(estimateP95FromBuckets({ latLt500: 0, latLt1000: 0, latLt2000: 0, latLt5000: 0, latLt15000: 0, latGte15000: 10 }, 10)).toBe(15000);
    expect(estimateP95FromBuckets(buckets, 0)).toBe(null);
    expect(estimateP95FromBuckets({}, 0)).toBe(null);
  });
});

describe("aggregateRollupRows", () => {
  it("sums rows and derives rates + latency", () => {
    const rows = [
      { requests: 90, successes: 88, failures: 2, latencySumMs: 90000, latencyCount: 90, latLt500: 80, latLt1000: 10, latLt2000: 0, latLt5000: 0, latLt15000: 0, latGte15000: 0, lastError: null, lastStatus: "ok", bucketHour: 10 },
      { requests: 10, successes: 9, failures: 1, latencySumMs: 20000, latencyCount: 10, latLt500: 5, latLt1000: 3, latLt2000: 2, latLt5000: 0, latLt15000: 0, latGte15000: 0, lastError: "rate_limited", lastStatus: "error", bucketHour: 11 },
    ];
    const s = aggregateRollupRows(rows);
    expect(s.requests).toBe(100);
    expect(s.successes).toBe(97);
    expect(s.failures).toBe(3);
    expect(s.successRate).toBeCloseTo(0.97);
    expect(s.avgLatencyMs).toBe(1100);
    // 100 latency samples: 85 <500, 13 <1000, 2 <2000 → p95 in <1000.
    expect(s.p95LatencyMs).toBe(1000);
    expect(s.latencyCount).toBe(100);
    expect(s.firstBucketHour).toBe(10);
    expect(s.lastBucketHour).toBe(11);
    expect(s.lastStatus).toBe("error");
    expect(s.lastError).toBe("rate_limited");
  });

  it("returns nulls on empty input", () => {
    const s = aggregateRollupRows([]);
    expect(s.requests).toBe(0);
    expect(s.successRate).toBe(null);
    expect(s.avgLatencyMs).toBe(null);
    expect(s.p95LatencyMs).toBe(null);
    expect(s.firstBucketHour).toBe(null);
  });
});

describe("classifyModelHealth", () => {
  it("idle without requests", () => {
    expect(classifyModelHealth({ requests: 0 })).toBe("idle");
    expect(classifyModelHealth(null)).toBe("idle");
  });

  it("error when the last sample failed", () => {
    expect(classifyModelHealth({ requests: 10, successRate: 0.9, lastStatus: "error" })).toBe("error");
  });

  it("degraded below 95% success", () => {
    expect(classifyModelHealth({ requests: 100, successRate: 0.9, lastStatus: "ok" })).toBe("degraded");
    expect(classifyModelHealth({ requests: 100, successRate: 0.949, lastStatus: "ok" })).toBe("degraded");
  });

  it("healthy at or above 95% with last sample ok", () => {
    expect(classifyModelHealth({ requests: 100, successRate: 0.95, lastStatus: "ok" })).toBe("healthy");
    expect(classifyModelHealth({ requests: 100, successRate: 1, lastStatus: "ok" })).toBe("healthy");
  });
});

describe("timeDecayWeight", () => {
  it("halves every 12h", () => {
    expect(timeDecayWeight(0)).toBe(1);
    expect(timeDecayWeight(12 * 3600 * 1000)).toBeCloseTo(0.5);
    expect(timeDecayWeight(24 * 3600 * 1000)).toBeCloseTo(0.25);
    expect(timeDecayWeight(-100)).toBe(1);
  });
});

describe("buildRollupUpsertSql", () => {
  it("builds a one-statement upsert for a success with latency", () => {
    const { sql, params } = buildRollupUpsertSql({
      provider: "ag", model: "gemini-2.5-flash", connectionId: "c1",
      bucketHour: 123, source: "traffic", ok: true, latencyMs: 750,
    });
    expect(sql).toContain("INSERT INTO yurHealthRollup");
    expect(sql).toContain("ON CONFLICT(provider, model, connectionId, bucketHour, source)");
    expect(sql).toContain("requests = requests + 1");
    expect(params[0]).toBe("ag");
    expect(params[1]).toBe("gemini-2.5-flash");
    expect(params[2]).toBe("c1");
    expect(params[3]).toBe(123);
    expect(params[4]).toBe("traffic");
    expect(params[5]).toBe(1); // successes
    expect(params[6]).toBe(0); // failures
    expect(params[7]).toBe(750); // latencySumMs
    expect(params[8]).toBe(1); // latencyCount
    // bucket columns: 750ms → latLt1000 (index 10)
    expect(params[9]).toBe(0); // latLt500
    expect(params[10]).toBe(1); // latLt1000
    expect(params[15]).toBe(null); // lastError on success
    expect(params[16]).toBe("ok");
  });

  it("records a failure without latency", () => {
    const { params } = buildRollupUpsertSql({
      provider: "ag", model: "x", bucketHour: 5, source: "probe",
      ok: false, latencyMs: null, errorKind: "rate_limited",
    });
    expect(params[4]).toBe("probe");
    expect(params[5]).toBe(0);
    expect(params[6]).toBe(1);
    expect(params[7]).toBe(0); // no latency sum
    expect(params[8]).toBe(0); // no latency count
    expect(params[15]).toBe("rate_limited");
    expect(params[16]).toBe("error");
  });
});
