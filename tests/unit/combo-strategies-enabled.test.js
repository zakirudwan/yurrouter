import { describe, expect, it } from "vitest";
import { isStrategyEnabled, pickRoutingStrategy } from "../../src/lib/yur/strategies.js";
import { DEFAULT_CONFIG } from "../../src/lib/yur/routingConfig.js";

const ALL_OFF = {
  strategiesEnabled: {
    p2c: false, "least-used": false, "cost-optimized": false,
    "reset-aware": false, "expiry-first": false, headroom: false,
    "quota-weighted": false, "quota-share": false,
  },
};
const IDS = Object.keys(ALL_OFF.strategiesEnabled);

describe("combo strategies are selectable without Routing flags", () => {
  it("defaults every strategy on", () => {
    for (const id of IDS) expect(DEFAULT_CONFIG.strategiesEnabled[id]).toBe(true);
  });

  it("treats missing flags as enabled, explicit false as kill-switch", () => {
    for (const id of IDS) {
      expect(isStrategyEnabled(id, {})).toBe(true);
      expect(isStrategyEnabled(id, ALL_OFF)).toBe(false);
    }
  });

  it("explicit combo choice runs even when Routing flags are off", async () => {
    for (const id of IDS) {
      const pick = await pickRoutingStrategy(id, ["a/m1", "b/m2"], { source: "combo", config: ALL_OFF });
      expect(pick.disabled).toBeUndefined();
      expect(pick.ordered).toHaveLength(2);
    }
  });

  it("auto source still respects the kill-switch", async () => {
    const pick = await pickRoutingStrategy("least-used", ["a/m1", "b/m2"], { source: "auto", config: ALL_OFF });
    expect(pick.disabled).toBe(true);
  });
});
