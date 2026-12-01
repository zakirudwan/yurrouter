// YurRouter Fase 0 — kerangka item 23 (route explain).
import { describe, expect, it } from "vitest";

import {
  buildRouteExplanationSkeleton,
  explainFromRoutingLog,
  ROUTE_EXPLAIN_VERSION,
} from "../../src/lib/yur/routeExplain.js";

const ROW = {
  id: 42,
  createdAt: "2026-12-01T17:00:00.000Z",
  mode: "live",
  sessionId: "abc",
  apiKeyHash: "deadbeef",
  promptChars: 120,
  score: 7,
  tier: "medium",
  reasons: ["prompt kompleks", "butuh penalaran"],
  chosenModel: "anthropic/claude-sonnet-4",
  actualModel: "anthropic/claude-sonnet-4",
  candidates: [
    { tier: "light", model: "openai/gpt-4o-mini" },
    { tier: "medium", model: "anthropic/claude-sonnet-4" },
    { tier: "heavy", model: "anthropic/claude-opus-4" },
  ],
  escalations: [
    { from: "light", to: "medium", reason: "tingkat sebelumnya habis", at: "2026-12-01T17:00:01.000Z" },
  ],
  outcome: "success",
  latencyMs: 1234,
  costMicroUsd: 1500,
  judge: { model: "x/judge", tier: "medium", cached: false },
};

describe("buildRouteExplanationSkeleton", () => {
  it("returns the empty struct with skeleton note", () => {
    const s = buildRouteExplanationSkeleton({ decisionId: 7, chosenModel: "a/b", strategy: "combo" });
    expect(s.version).toBe(ROUTE_EXPLAIN_VERSION);
    expect(s.complete).toBe(false);
    expect(s.decisionId).toBe(7);
    expect(s.chosenModel).toBe("a/b");
    expect(s.strategy).toBe("combo");
    expect(s.reasons).toEqual([]);
    expect(s.steps).toEqual([]);
    expect(s.alternatives).toEqual([]);
    expect(s.note).toMatch(/Skeleton/);
  });

  it("defaults to unknown strategy", () => {
    expect(buildRouteExplanationSkeleton({}).strategy).toBe("unknown");
  });
});

describe("explainFromRoutingLog", () => {
  it("returns null for a missing row", () => {
    expect(explainFromRoutingLog(null)).toBeNull();
    expect(explainFromRoutingLog(undefined)).toBeNull();
  });

  it("reconstructs reasons, steps, alternatives from a live smart-ladder row", () => {
    const e = explainFromRoutingLog(ROW, {
      status: "healthy", successRate: 0.99, p95LatencyMs: 800, requests: 120,
    });
    expect(e.decisionId).toBe(42);
    expect(e.mode).toBe("live");
    expect(e.strategy).toBe("smart-ladder");
    expect(e.tier).toBe("medium");
    expect(e.score).toBe(7);
    expect(e.reasons).toEqual([{ text: "prompt kompleks" }, { text: "butuh penalaran" }]);
    // 1 eskalasi + 1 langkah final (model terpilih)
    expect(e.steps).toHaveLength(2);
    expect(e.steps[0]).toMatchObject({ type: "escalation", from: "light", to: "medium" });
    expect(e.steps[1]).toMatchObject({ type: "chosen", model: "anthropic/claude-sonnet-4", outcome: "success", latencyMs: 1234 });
    // alternatif = kandidat minus model terpilih; whyNot belum diisi (Fase C)
    expect(e.alternatives).toEqual([
      { model: "openai/gpt-4o-mini", tier: "light", whyNot: null },
      { model: "anthropic/claude-opus-4", tier: "heavy", whyNot: null },
    ]);
    expect(e.judge).toEqual({ model: "x/judge", tier: "medium", cached: false });
    expect(e.health).toEqual({ status: "healthy", successRate: 0.99, p95LatencyMs: 800, requests: 120 });
    expect(e.complete).toBe(false);
    expect(e.note).toMatch(/post-hoc/);
  });

  it("marks shadow mode and unknown strategy without tier", () => {
    expect(explainFromRoutingLog({ ...ROW, mode: "shadow" }).strategy).toBe("shadow");
    expect(explainFromRoutingLog({ ...ROW, tier: null }).strategy).toBe("unknown");
  });

  it("handles rows without candidates/escalations/judge/health", () => {
    const e = explainFromRoutingLog({ id: 1, mode: "live", chosenModel: "a/b" });
    expect(e.steps).toHaveLength(1); // hanya langkah final
    expect(e.steps[0]).toMatchObject({ type: "chosen", model: "a/b" });
    expect(e.alternatives).toEqual([]);
    expect(e.judge).toBeNull();
    expect(e.health).toBeNull();
  });
});
