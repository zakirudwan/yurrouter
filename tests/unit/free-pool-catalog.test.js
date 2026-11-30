/**
 * Free-pool catalog — Fase 4 (YurRouter).
 * open-sse/services/freePool/catalog.js against an in-memory fake store.
 * - seed apply: insert / update / tombstone / owner-override wins
 * - liveness: death after N not_found, 429/401 never kill, ok revives
 * - live /v1/models: new ids quarantined, missing ids count as not_found
 * - quarantine gate (Fase 6 hook) + observed-model pinning
 * - pool resolution: active + routable + connected + not exhausted, ordered
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  applyEntries, applySeed, markLiveness, applyLiveModelIds,
  verifyQuarantineEntry, recordObservedModelId, resolvePoolMembers,
  DEAD_AFTER_CONSECUTIVE_FAILURES,
} from "../../open-sse/services/freePool/catalog.js";

function fakeStore(seedEntries = []) {
  const map = new Map();
  const tombstones = new Set();
  const key = (p, m) => `${p}/${m}`;
  const store = {
    getEntry: (p, m) => map.get(key(p, m)) || null,
    listEntries: (filter = {}) => [...map.values()].filter((e) =>
      (!filter.provider || e.provider === filter.provider) &&
      (!filter.status || e.status === filter.status)),
    upsertEntry: (e) => { map.set(key(e.provider, e.modelId), { ...e }); },
    isTombstoned: (p, m) => tombstones.has(key(p, m)),
    tombstone: (p, m) => { tombstones.add(key(p, m)); map.delete(key(p, m)); },
    _map: map,
  };
  for (const e of seedEntries) store.upsertEntry(e);
  return store;
}

function seedEntry(overrides = {}) {
  return {
    provider: "aihorde", modelId: "koboldcpp/test-8B", displayName: "Test 8B",
    sizeLabel: "Small", intelligenceRank: 100, speedRank: 5,
    limits: { rpm: 10, rpd: 100, tpm: 1000, tpd: null },
    monthlyTokenBudget: "1M", contextWindow: 8192,
    supportsVision: false, supportsTools: false, power: 3, powerSource: "freellmapi-size",
    routable: true, ...overrides,
  };
}

describe("applyEntries", () => {
  let store;
  beforeEach(() => { store = fakeStore(); });

  it("inserts new entries as active with source + nulls for unknowns", () => {
    const counts = applyEntries(store, [seedEntry()], "freellmapi-snapshot");
    expect(counts).toEqual({ inserted: 1, updated: 0, skippedTombstone: 0, skippedInvalid: 0 });
    const e = store.getEntry("aihorde", "koboldcpp/test-8B");
    expect(e.status).toBe("active");
    expect(e.source).toBe("freellmapi-snapshot");
    expect(e.tpdLimit).toBe(null); // unknown, not 0
    expect(e.rpmLimit).toBe(10);
    expect(e.routable).toBe(1);
  });

  it("never resurrects a tombstoned (owner-deleted) entry", () => {
    store.tombstone("aihorde", "koboldcpp/test-8B");
    const counts = applyEntries(store, [seedEntry()], "freellmapi-snapshot");
    expect(counts.skippedTombstone).toBe(1);
    expect(store.getEntry("aihorde", "koboldcpp/test-8B")).toBe(null);
  });

  it("owner overrides win per-field across feed updates", () => {
    applyEntries(store, [seedEntry()], "freellmapi-snapshot");
    const e = store.getEntry("aihorde", "koboldcpp/test-8B");
    store.upsertEntry({ ...e, rpmLimit: 2, overrideJson: { rpmLimit: 2, displayName: "Milikku" }, displayName: "Milikku" });
    applyEntries(store, [seedEntry({ limits: { rpm: 99, rpd: 100, tpm: 1000, tpd: null } })], "freellmapi-snapshot");
    const after = store.getEntry("aihorde", "koboldcpp/test-8B");
    expect(after.rpmLimit).toBe(2); // owner value kept
    expect(after.displayName).toBe("Milikku");
    expect(after.rpdLimit).toBe(100); // non-overridden field refreshes
  });

  it("never re-enables an owner-disabled entry", () => {
    applyEntries(store, [seedEntry()], "freellmapi-snapshot");
    const e = store.getEntry("aihorde", "koboldcpp/test-8B");
    store.upsertEntry({ ...e, status: "disabled" });
    applyEntries(store, [seedEntry()], "freellmapi-snapshot");
    expect(store.getEntry("aihorde", "koboldcpp/test-8B").status).toBe("disabled");
  });

  it("applySeed refuses a bad checksum", () => {
    expect(() => applySeed(store, { meta: { sha256: "deadbeef" }, entries: [] })).toThrow(/checksum/);
  });
});

describe("markLiveness", () => {
  let store;
  beforeEach(() => {
    store = fakeStore();
    applyEntries(store, [seedEntry()], "freellmapi-snapshot");
  });

  it(`dies after ${DEAD_AFTER_CONSECUTIVE_FAILURES} consecutive not_found`, () => {
    for (let i = 0; i < DEAD_AFTER_CONSECUTIVE_FAILURES - 1; i++) {
      markLiveness(store, "aihorde", "koboldcpp/test-8B", "not_found");
      expect(store.getEntry("aihorde", "koboldcpp/test-8B").status).toBe("active");
    }
    markLiveness(store, "aihorde", "koboldcpp/test-8B", "not_found");
    expect(store.getEntry("aihorde", "koboldcpp/test-8B").status).toBe("dead");
  });

  it("429 / 401 / 5xx never count toward death", () => {
    for (let i = 0; i < 10; i++) markLiveness(store, "aihorde", "koboldcpp/test-8B", "rate_limited");
    for (let i = 0; i < 10; i++) markLiveness(store, "aihorde", "koboldcpp/test-8B", "auth");
    for (let i = 0; i < 10; i++) markLiveness(store, "aihorde", "koboldcpp/test-8B", "error");
    const e = store.getEntry("aihorde", "koboldcpp/test-8B");
    expect(e.status).toBe("active");
    expect(e.consecutiveFailures).toBe(0);
  });

  it("a later success revives a dead model", () => {
    for (let i = 0; i < DEAD_AFTER_CONSECUTIVE_FAILURES; i++) {
      markLiveness(store, "aihorde", "koboldcpp/test-8B", "not_found");
    }
    expect(store.getEntry("aihorde", "koboldcpp/test-8B").status).toBe("dead");
    markLiveness(store, "aihorde", "koboldcpp/test-8B", "ok");
    const e = store.getEntry("aihorde", "koboldcpp/test-8B");
    expect(e.status).toBe("active");
    expect(e.consecutiveFailures).toBe(0);
  });
});

describe("applyLiveModelIds", () => {
  let store;
  beforeEach(() => {
    store = fakeStore();
    applyEntries(store, [seedEntry(), seedEntry({ modelId: "koboldcpp/old-8B" })], "freellmapi-snapshot");
  });

  it("quarantines brand-new ids, counts misses for absent ones", () => {
    const summary = applyLiveModelIds(store, "aihorde", ["koboldcpp/test-8B", "koboldcpp/brand-new-8B"]);
    expect(summary.seen).toBe(1);
    expect(summary.missed).toBe(1);
    expect(summary.quarantined).toBe(1);
    const fresh = store.getEntry("aihorde", "koboldcpp/brand-new-8B");
    expect(fresh.status).toBe("quarantine");
    expect(fresh.source).toBe("live-models");
    expect(fresh.routable).toBe(0);
    expect(store.getEntry("aihorde", "koboldcpp/old-8B").consecutiveFailures).toBe(1);
  });

  it("quarantine gate promotes only on scan pass (Fase 6 hook)", () => {
    applyLiveModelIds(store, "aihorde", ["koboldcpp/test-8B", "koboldcpp/brand-new-8B"]);
    expect(verifyQuarantineEntry(store, "aihorde", "koboldcpp/brand-new-8B", false, "scan-failed").status).toBe("quarantine");
    const promoted = verifyQuarantineEntry(store, "aihorde", "koboldcpp/brand-new-8B", true);
    expect(promoted.status).toBe("active");
    expect(promoted.routable).toBe(1);
    expect(promoted.verifiedAt).toBeTruthy();
  });
});

describe("recordObservedModelId", () => {
  it("pins the returned id, ignores identical ids", () => {
    const store = fakeStore();
    applyEntries(store, [seedEntry()], "freellmapi-snapshot");
    expect(recordObservedModelId(store, "aihorde", "koboldcpp/test-8B", "koboldcpp/test-8B")).toBe(null);
    const pinned = recordObservedModelId(store, "aihorde", "koboldcpp/test-8B", "koboldcpp/test-8B-2026");
    expect(pinned.observedModelId).toBe("koboldcpp/test-8B-2026");
    expect(pinned.observedAt).toBeTruthy();
  });
});

describe("resolvePoolMembers", () => {
  it("orders best-first and skips exhausted / unconnected / non-routable", () => {
    const store = fakeStore();
    applyEntries(store, [
      seedEntry({ modelId: "koboldcpp/small-8B", sizeLabel: "Small", speedRank: 9 }),
      seedEntry({ modelId: "koboldcpp/big-70B", sizeLabel: "Large", speedRank: 1 }),
      seedEntry({ modelId: "koboldcpp/dead-8B", sizeLabel: "Frontier", speedRank: 1 }),
      seedEntry({ modelId: "koboldcpp/noroute-8B", sizeLabel: "Frontier", speedRank: 1, routable: false }),
      seedEntry({ provider: "groq", modelId: "llama-3.3-70b", sizeLabel: "Frontier", speedRank: 1 }),
    ], "freellmapi-snapshot");
    const dead = store.getEntry("aihorde", "koboldcpp/dead-8B");
    store.upsertEntry({ ...dead, status: "dead" });
    const members = resolvePoolMembers(store, {
      providersWithConnection: new Set(["aihorde"]),
      isExhausted: (entry) => entry.modelId === "koboldcpp/big-70B",
    });
    // groq unconnected, dead-8B dead, noroute-8B not routable, big-70B exhausted
    expect(members).toEqual(["aihorde/koboldcpp/small-8B"]);
  });
});
