// YurRouter Fase F (item 31) — Radar: agregator katalog penemuan lokal.
//
// buildRadarData murni: keempat seksi selalu ada, tahan data kosong
// (null/undefined/array kosong). Tidak ada fetch eksternal di sini.

import { describe, expect, it } from "vitest";
import { buildRadarData } from "@/lib/yur/radar.js";
import { NAV_ITEMS, buildCommandItems } from "@/shared/constants/navigation";

const SAMPLE = {
  combos: [
    { name: "coding", kind: "llm", models: JSON.stringify(["antigravity/gemini-3-flash", "opencode/gpt-5"]) },
    { name: "ringan", kind: "llm", models: ["mmf/mimo-auto"] },
  ],
  presets: [
    { name: "cursor-pro", source: "cursor", models: ["cursor/claude-4"], exists: false },
    { name: "coding", source: "claude", models: ["cursor/claude-4"], exists: true },
  ],
  comboHealth: new Map([
    ["coding", { status: "healthy", members: 2, requests24h: 10, successes24h: 9, successRate: 0.9 }],
    ["ringan", { status: "idle", members: 1, requests24h: 0, successes24h: 0, successRate: null }],
  ]),
  rankings: [
    { provider: "antigravity", model: "gemini-3-flash", score: 82.5, successRate: 0.95, ranked: true },
    { provider: "mmf", model: "mimo-auto", score: 61.0, successRate: 0.8, ranked: false },
  ],
  connections: [
    { provider: "antigravity", isActive: true },
    { provider: "opencode", isActive: true },
    { provider: "cursor", isActive: false },
  ],
  scanResults: [
    { provider: "antigravity", model: "gemini-3-flash", verdict: "asli", kind: "liveness", createdAt: "2026-12-02T00:00:00.000Z" },
    { provider: "antigravity", model: "gemini-3-flash", verdict: "asli", kind: "full", createdAt: "2026-12-01T00:00:00.000Z" },
    { provider: "mmf", model: "mimo-auto", verdict: "lolos-ringan", kind: "liveness", createdAt: "2026-12-02T01:00:00.000Z" },
  ],
  catalog: [
    { provider: "antigravity", modelId: "gemini-3-flash", status: "active", routable: 1, rpmLimit: 60, monthlyTokenBudget: 1000000, contextWindow: 1000000, power: 7, source: "feed" },
    { provider: "mmf", modelId: "mimo-auto", status: "active", routable: 0, rpmLimit: 30 },
    { provider: "opencode", modelId: "deepseek", status: "quarantine", routable: 1 },
  ],
  ladderCount: 3,
};

describe("buildRadarData", () => {
  it("mengembalikan keempat seksi dari data terisi", () => {
    const out = buildRadarData(SAMPLE);
    expect(out.combos.total).toBe(2);
    expect(out.combos.items[0].status).toBe("healthy");
    expect(out.combos.items[0].successRate).toBeCloseTo(0.9);
    expect(out.combos.items[1].status).toBe("idle");
    expect(out.combos.troubledCount).toBe(0);
    expect(out.combos.presets).toHaveLength(2);

    expect(out.intel.topFree).toHaveLength(2);
    expect(out.intel.topFree[0].provider).toBe("antigravity");
    expect(out.intel.connectedProviders).toEqual(["antigravity", "opencode"]);
    expect(out.intel.connectedCount).toBe(2);
    // Dedup scan per provider/model: 2 entri unik.
    expect(out.intel.recentlyScanned).toHaveLength(2);
    expect(out.intel.recentlyScanned[0].model).toBe("gemini-3-flash");

    // Offers: hanya active + routable.
    expect(out.offers.total).toBe(1);
    expect(out.offers.items[0].modelId).toBe("gemini-3-flash");
    expect(out.offers.items[0].monthlyTokenBudget).toBe(1000000);

    // Setup: semua langkah selesai (provider + combo + ladder + scan + offer).
    expect(out.setup.totalCount).toBe(5);
    expect(out.setup.doneCount).toBe(5);
    expect(out.setup.steps.every((s) => s.done)).toBe(true);
    expect(out.setup.steps.map((s) => s.id)).toEqual(["provider", "combo", "routing", "scan", "free-pool"]);
  });

  it("tahan data kosong: keempat seksi ada, checklist semua belum selesai", () => {
    const out = buildRadarData({});
    expect(out.combos).toEqual({ items: [], total: 0, troubledCount: 0, presets: [] });
    expect(out.intel.topFree).toEqual([]);
    expect(out.intel.connectedProviders).toEqual([]);
    expect(out.intel.recentlyScanned).toEqual([]);
    expect(out.offers).toEqual({ items: [], total: 0, catalogTotal: 0 });
    expect(out.setup.doneCount).toBe(0);
    expect(out.setup.steps.every((s) => !s.done)).toBe(true);
    expect(out.setup.steps.every((s) => typeof s.href === "string" && s.href.startsWith("/dashboard/"))).toBe(true);
  });

  it("tahan null per sumber (bukan crash)", () => {
    const out = buildRadarData({
      combos: null, presets: null, comboHealth: null, rankings: null,
      connections: null, scanResults: null, catalog: null, ladderCount: null,
    });
    expect(out.combos.total).toBe(0);
    expect(out.offers.total).toBe(0);
    expect(out.setup.doneCount).toBe(0);
  });

  it("combo bermasalah dihitung (degraded/down)", () => {
    const out = buildRadarData({
      combos: [{ name: "x", models: [] }],
      comboHealth: new Map([["x", { status: "down", members: 1, requests24h: 5, successes24h: 0, successRate: 0 }]]),
    });
    expect(out.combos.troubledCount).toBe(1);
    expect(out.combos.items[0].status).toBe("down");
  });
});

describe("navigasi Radar", () => {
  it("Radar terdaftar di NAV_ITEMS dan masuk command palette", () => {
    expect(NAV_ITEMS.some((i) => i.href === "/dashboard/radar" && i.label === "Radar")).toBe(true);
    expect(buildCommandItems().some((i) => i.href === "/dashboard/radar")).toBe(true);
  });
});

describe("buildRadarData checklist kill-switch strategi/varian (audit D6)", () => {
  const routingStep = (input) => buildRadarData({ ladderCount: 3, ...input }).setup.steps.find((s) => s.id === "routing");

  it("tangga terisi + config default: routing done", () => {
    const step = routingStep({
      routingConfig: {
        smartStrategy: "smart-ladder",
        strategiesEnabled: { p2c: true },
        routingPreset: "smart",
        routingVariantsEnabled: false,
      },
    });
    expect(step.done).toBe(true);
  });

  it("strategi smart di-kill-switch: routing belum done walau tangga terisi", () => {
    const step = routingStep({
      routingConfig: {
        smartStrategy: "cost-optimized",
        strategiesEnabled: { "cost-optimized": false },
        routingPreset: "smart",
        routingVariantsEnabled: false,
      },
    });
    expect(step.done).toBe(false);
    expect(step.detail).toContain("kill-switch");
    expect(step.detail).toContain("cost-optimized");
  });

  it("preset non-default tapi varian mati: routing belum done", () => {
    const step = routingStep({
      routingConfig: {
        smartStrategy: "smart-ladder",
        strategiesEnabled: {},
        routingPreset: "offline",
        routingVariantsEnabled: false,
      },
    });
    expect(step.done).toBe(false);
    expect(step.detail).toContain("offline");
  });

  it("preset non-default + varian menyala: routing done", () => {
    const step = routingStep({
      routingConfig: {
        smartStrategy: "smart-ladder",
        strategiesEnabled: {},
        routingPreset: "offline",
        routingVariantsEnabled: true,
      },
    });
    expect(step.done).toBe(true);
  });

  it("tanpa routingConfig: perilaku lama (tangga saja)", () => {
    expect(routingStep({}).done).toBe(true);
    expect(buildRadarData({ ladderCount: 0 }).setup.steps.find((s) => s.id === "routing").done).toBe(false);
  });
});
