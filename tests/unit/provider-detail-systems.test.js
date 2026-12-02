// YurRouter — Omni-style provider detail systems.
// Run: cd tests && npx vitest run unit/provider-detail-systems.test.js

import { describe, expect, it } from "vitest";
import {
  CONNECTION_PIN_HEADER,
  resolvePinnedConnectionId,
} from "@/lib/yur/connectionPin.js";
import { planProxyAssignments } from "@/lib/yur/proxyAssignments.js";
import {
  isSyncableUpstreamModel,
  normalizeUpstreamModelId,
} from "@/lib/yur/providerModelSync.js";

describe("connection pin header", () => {
  it("prefers x-yurrouter-connection over legacy header and body", () => {
    const headers = new Headers({
      [CONNECTION_PIN_HEADER]: " conn-new ",
      "x-connection-id": "conn-legacy",
    });
    expect(resolvePinnedConnectionId(headers, { preferredConnectionId: "conn-body" }))
      .toBe("conn-new");
  });

  it("falls back to legacy header, then body, and rejects whitespace ids", () => {
    expect(resolvePinnedConnectionId({ "X-Connection-Id": "conn-legacy" })).toBe("conn-legacy");
    expect(resolvePinnedConnectionId({}, { preferredConnectionId: "conn-body" })).toBe("conn-body");
    expect(resolvePinnedConnectionId({ [CONNECTION_PIN_HEADER]: "bad id" })).toBeNull();
  });
});

describe("proxy assignments", () => {
  const connections = [
    { id: "a", providerSpecificData: { proxyPoolId: "old", connectionProxyEnabled: true, connectionProxyUrl: "http://legacy" } },
    { id: "b", providerSpecificData: {} },
    { id: "c", providerSpecificData: {} },
  ];
  const pools = [
    { id: "p1", isActive: true },
    { id: "p2", isActive: true },
    { id: "off", isActive: false },
  ];

  it("distributes active pools round-robin and clears legacy proxy", () => {
    const plan = planProxyAssignments({ connections, proxyPools: pools, mode: "distribute" });
    expect(plan.assignments.map((a) => a.proxyPoolId)).toEqual(["p1", "p2", "p1"]);
    expect(plan.assignments[0].providerSpecificData.connectionProxyEnabled).toBe(false);
    expect(plan.assignments[0].providerSpecificData.connectionProxyUrl).toBe("");
  });

  it("removes pool and legacy proxy from every target", () => {
    const plan = planProxyAssignments({ connections, proxyPools: pools, mode: "remove" });
    expect(plan.assignments.every((a) => a.proxyPoolId === null)).toBe(true);
    expect(plan.assignments[0].providerSpecificData.proxyPoolId).toBeUndefined();
    expect(plan.assignments[0].providerSpecificData.connectionProxyUrl).toBe("");
  });

  it("rejects distribute without active pools and inactive single pool", () => {
    expect(planProxyAssignments({ connections, proxyPools: [], mode: "distribute" }).error)
      .toMatch(/No active/);
    expect(planProxyAssignments({ connections, proxyPools: pools, mode: "single", proxyPoolId: "off" }).error)
      .toMatch(/not found or inactive/);
  });
});

describe("provider model sync normalization", () => {
  it("strips only the owning provider/alias prefix", () => {
    expect(normalizeUpstreamModelId("antigravity", "ag", "antigravity/gemini-x")).toBe("gemini-x");
    expect(normalizeUpstreamModelId("antigravity", "ag", "ag/gemini-x")).toBe("gemini-x");
    expect(normalizeUpstreamModelId("nous", "nous", "stepfun/step-5:free")).toBe("stepfun/step-5:free");
  });

  it("syncs chat/llm models only", () => {
    expect(isSyncableUpstreamModel({ id: "a" })).toBe(true);
    expect(isSyncableUpstreamModel({ id: "a", type: "chat" })).toBe(true);
    expect(isSyncableUpstreamModel({ id: "a", type: "embedding" })).toBe(false);
    expect(isSyncableUpstreamModel({ id: "a", kind: "image" })).toBe(false);
  });
});
