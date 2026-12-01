// YurRouter Fase A (item 5) — folder lipat Pelacak Kuota.
import { describe, expect, it } from "vitest";

import { groupConnectionsByProvider } from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

describe("groupConnectionsByProvider", () => {
  it("groups by provider in first-seen order", () => {
    const conns = [
      { id: "c1", provider: "anthropic" },
      { id: "c2", provider: "openai" },
      { id: "c3", provider: "anthropic" },
      { id: "c4", provider: "gemini-cli" },
      { id: "c5", provider: "openai" },
    ];
    expect(groupConnectionsByProvider(conns)).toEqual([
      { providerId: "anthropic", connections: [conns[0], conns[2]] },
      { providerId: "openai", connections: [conns[1], conns[4]] },
      { providerId: "gemini-cli", connections: [conns[3]] },
    ]);
  });

  it("never splits one provider into two folders (expiring-first interleave)", () => {
    const conns = [
      { id: "c1", provider: "a" },
      { id: "c2", provider: "b" },
      { id: "c3", provider: "a" },
      { id: "c4", provider: "b" },
      { id: "c5", provider: "a" },
    ];
    const groups = groupConnectionsByProvider(conns);
    expect(groups).toHaveLength(2);
    expect(groups[0].connections.map((c) => c.id)).toEqual(["c1", "c3", "c5"]);
    expect(groups[1].connections.map((c) => c.id)).toEqual(["c2", "c4"]);
  });

  it("handles empty / missing input and missing provider", () => {
    expect(groupConnectionsByProvider([])).toEqual([]);
    expect(groupConnectionsByProvider(null)).toEqual([]);
    expect(groupConnectionsByProvider(undefined)).toEqual([]);
    expect(groupConnectionsByProvider([{ id: "c1" }])).toEqual([
      { providerId: "", connections: [{ id: "c1" }] },
    ]);
  });
});
