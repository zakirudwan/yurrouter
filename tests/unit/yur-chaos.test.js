// YurRouter Fase F (item 32) — Chaos mode: skenario rusak sengaja.
// Diuji bagian murni + pengecualian metrik (tanpa DB / tanpa upstream):
// resolusi aktivasi, respons sintetis, dan bukti bahwa N request chaos
// tidak mengubah agregasi kesehatan (item 19) maupun peringkat gratis
// (item 14, aggregateDecayedRollupRows).
import { describe, it, expect } from "vitest";
import {
  CHAOS_SCENARIOS,
  CHAOS_SLOW_DELAY_MS,
  normalizeChaosMode,
  resolveChaos,
  chaosDelayMs,
  buildChaosResponse,
} from "../../src/lib/yur/chaos.js";
import { aggregateRollupRows } from "../../src/lib/yur/healthCollector.js";
import { aggregateDecayedRollupRows } from "../../src/lib/yur/freeScore.js";
import { validateRoutingRules, mergeKeyRules } from "../../src/lib/yur/keyRules.js";
import { DEFAULT_CONFIG } from "../../src/lib/yur/routingConfig.js";

const trafficRow = (requests, successes) => ({
  provider: "antigravity", model: "gemini-test", bucketHour: 500000,
  source: "traffic", requests, successes, failures: requests - successes,
  latencySumMs: 1000 * requests, latencyCount: requests,
  latLt500: 0, latLt1000: 0, latLt2000: requests, latLt5000: 0, latLt15000: 0, latGte15000: 0,
  lastError: null, lastStatus: "ok",
});
const chaosRow = (requests) => ({
  ...trafficRow(requests, 0),
  source: "chaos", successes: 0, failures: requests, lastError: "chaos:error-500", lastStatus: "error",
});

describe("normalizeChaosMode", () => {
  it("4 skenario valid dikenali", () => {
    for (const name of ["timeout", "error-500", "slow", "garbage"]) {
      expect(normalizeChaosMode(name)).toBe(name);
      expect(CHAOS_SCENARIOS[name]).toBeTruthy();
    }
  });
  it("'off'/kosong/tak dikenal -> null", () => {
    expect(normalizeChaosMode("off")).toBeNull();
    expect(normalizeChaosMode("")).toBeNull();
    expect(normalizeChaosMode(null)).toBeNull();
    expect(normalizeChaosMode(undefined)).toBeNull();
    expect(normalizeChaosMode("nuke-database")).toBeNull();
  });
});

describe("resolveChaos: aktivasi selalu spesifik, global saja tidak jalan", () => {
  it("default global mati -> chaos tidak jalan walau combo disetel", () => {
    expect(DEFAULT_CONFIG.chaosEnabled).toBe(false);
    const r = resolveChaos({
      config: DEFAULT_CONFIG,
      comboName: "uji", comboStrategies: { uji: { chaosMode: "error-500" } },
    });
    expect(r.active).toBe(false);
    expect(r.source).toBe("disabled");
  });
  it("global menyala saja tanpa combo/key -> chaos TIDAK jalan", () => {
    const r = resolveChaos({ config: { chaosEnabled: true }, comboName: "uji", comboStrategies: {} });
    expect(r.active).toBe(false);
    expect(r.scenario).toBeNull();
    expect(r.source).toBe("none");
  });
  it("global menyala + combo disetel -> aktif dari combo", () => {
    const r = resolveChaos({
      config: { chaosEnabled: true },
      comboName: "uji", comboStrategies: { uji: { chaosMode: "error-500" } },
    });
    expect(r).toMatchObject({ active: true, scenario: "error-500", source: "combo" });
  });
  it("global menyala + key disetel -> aktif dari key", () => {
    const r = resolveChaos({
      config: { chaosEnabled: true },
      comboName: "uji", comboStrategies: {},
      keyRules: { chaosMode: "timeout" },
    });
    expect(r).toMatchObject({ active: true, scenario: "timeout", source: "key" });
  });
  it("combo menang atas key; combo 'off' mematikan walau key menyala", () => {
    const comboWins = resolveChaos({
      config: { chaosEnabled: true },
      comboName: "uji", comboStrategies: { uji: { chaosMode: "slow" } },
      keyRules: { chaosMode: "timeout" },
    });
    expect(comboWins).toMatchObject({ active: true, scenario: "slow", source: "combo" });
    const comboOff = resolveChaos({
      config: { chaosEnabled: true },
      comboName: "uji", comboStrategies: { uji: { chaosMode: "off" } },
      keyRules: { chaosMode: "timeout" },
    });
    expect(comboOff).toMatchObject({ active: false, source: "off" });
  });
  it("key 'off' mematikan bila combo tidak disetel", () => {
    const r = resolveChaos({
      config: { chaosEnabled: true },
      comboName: "uji", comboStrategies: {},
      keyRules: { chaosMode: "off" },
    });
    expect(r).toMatchObject({ active: false, source: "off" });
  });
});

describe("buildChaosResponse: error yang benar, tanpa upstream", () => {
  it("error-500 -> 500 dengan label chaos di body", async () => {
    const res = buildChaosResponse("error-500");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error.message).toMatch(/chaos: error-500/);
  });
  it("timeout -> 504", async () => {
    const res = buildChaosResponse("timeout");
    expect(res.status).toBe(504);
    const body = await res.json();
    expect(body.error.message).toMatch(/chaos: timeout/);
  });
  it("slow -> 504 (delay dilakukan pemanggil, bukan di sini)", () => {
    expect(chaosDelayMs("slow")).toBe(CHAOS_SLOW_DELAY_MS);
    expect(chaosDelayMs("slow")).toBeGreaterThanOrEqual(1000);
    expect(chaosDelayMs("error-500")).toBe(0);
    const res = buildChaosResponse("slow");
    expect(res.status).toBe(504);
  });
  it("garbage -> 200 dengan body JSON malformed (tidak bisa di-parse)", async () => {
    const res = buildChaosResponse("garbage");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(() => JSON.parse(text)).toThrow();
    expect(text).toContain("CHAOS-GARBAGE");
  });
});

describe("pengecualian metrik: chaos tidak mengubah agregasi kesehatan", () => {
  it("aggregateRollupRows: 50 request chaos di atas traffic tidak mengubah skor sama sekali", () => {
    const trafficOnly = aggregateRollupRows([trafficRow(100, 98)]);
    const withChaos = aggregateRollupRows([trafficRow(100, 98), chaosRow(50)]);
    expect(withChaos).toEqual(trafficOnly);
    expect(withChaos.requests).toBe(100);
    expect(withChaos.successRate).toBeCloseTo(0.98);
  });
  it("aggregateRollupRows: hanya baris chaos -> 0 request (idle, bukan error)", () => {
    const s = aggregateRollupRows([chaosRow(10)]);
    expect(s.requests).toBe(0);
    expect(s.successRate).toBeNull();
    expect(s.lastStatus).toBeNull();
  });
  it("aggregateDecayedRollupRows (peringkat gratis item 14): chaos tidak mengubah angka", () => {
    const nowMs = 500000 * 3600000 + 1000;
    const trafficOnly = aggregateDecayedRollupRows([trafficRow(100, 98)], nowMs);
    const withChaos = aggregateDecayedRollupRows([trafficRow(100, 98), chaosRow(50)], nowMs);
    expect(withChaos).toEqual(trafficOnly);
    const chaosOnly = aggregateDecayedRollupRows([chaosRow(10)], nowMs);
    expect(chaosOnly.requests).toBe(0);
  });
});

describe("keyRules: chaosMode per key", () => {
  it("nilai valid diterima, tak dikenal ditolak", () => {
    expect(validateRoutingRules({ chaosMode: "garbage" })).toMatchObject({ ok: true });
    expect(validateRoutingRules({ chaosMode: "off" }).ok).toBe(true);
    const bad = validateRoutingRules({ chaosMode: "hapus-data" });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/chaosMode/);
  });
  it("merge: key menang atas templat (bukan irisan)", () => {
    const merged = mergeKeyRules({ chaosMode: "timeout" }, { chaosMode: "slow" });
    expect(merged.chaosMode).toBe("slow");
    expect(mergeKeyRules({ chaosMode: "timeout" }, null).chaosMode).toBe("timeout");
    expect(mergeKeyRules(null, null)).toBeNull();
  });
});
