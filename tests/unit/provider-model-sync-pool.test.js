// YurRouter — provider model catalog refresh pool (9Router v0.6.5 selective).
// Run: cd tests && npx vitest run unit/provider-model-sync-pool.test.js

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  settings: { providerModelSync: {} },
  connections: [],
  customModels: [],
  connectionCalls: [],
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => JSON.parse(JSON.stringify(state.settings)),
  updateSettings: async (updates) => {
    state.settings = { ...state.settings, ...JSON.parse(JSON.stringify(updates)) };
    return state.settings;
  },
  getProviderConnections: async (filter = {}) => {
    state.connectionCalls.push({ ...filter });
    const list = state.connections;
    return filter.provider ? list.filter((c) => c.provider === filter.provider) : list;
  },
  getCustomModels: async () => state.customModels.map((m) => ({ ...m })),
  addCustomModel: async (model) => {
    const existing = state.customModels.find(
      (m) => m.providerAlias === model.providerAlias && m.id === model.id
        && (m.type || "llm") === model.type,
    );
    if (existing) {
      Object.assign(existing, model);
      return false;
    }
    state.customModels.push({ ...model });
    return true;
  },
}));

vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: async () => "test-cli-token",
}));

import {
  PROVIDER_MODEL_SYNC_DUE_MS,
  PROVIDER_MODEL_SYNC_INTERVAL_MS,
  PROVIDER_MODEL_SYNC_MAX_CONCURRENT,
  PROVIDER_MODEL_SYNC_RETRY_MS,
  PROVIDER_MODEL_SYNC_UNAVAILABLE_RETRY_MS,
  runDueProviderModelSyncs,
  selectProviderModelSyncConnection,
  syncProviderModels,
} from "@/lib/yur/providerModelSync.js";

const HOUR = 60 * 60 * 1000;
const BASE_URL = `http://127.0.0.1:${process.env.PORT || "20129"}`;

async function waitFor(predicate, timeoutMs = 1000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const conn = (id, extra = {}) => ({
  id,
  provider: "openai",
  authType: "apikey",
  isActive: true,
  apiKey: `sk-${id}`,
  ...extra,
});

const okModels = (models) => ({
  ok: true,
  status: 200,
  json: async () => ({ models }),
});

const failResponse = (status = 500, body = { error: "boom" }) => ({
  ok: false,
  status,
  json: async () => body,
});

let fetchMock;

beforeEach(() => {
  state.settings = { providerModelSync: {} };
  state.connections = [];
  state.customModels = [];
  state.connectionCalls = [];
  delete globalThis.__yurProviderModelSyncPool;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete globalThis.__yurProviderModelSyncPool;
});

describe("selectProviderModelSyncConnection", () => {
  const now = Date.parse("2026-12-25T10:00:00Z");

  it("rejects inactive, bad-status, rate-limited, model-locked, and expired OAuth accounts", () => {
    const list = [
      conn("inactive", { isActive: false }),
      conn("error", { testStatus: "error" }),
      conn("expired", { testStatus: "expired" }),
      conn("failed", { testStatus: "failed" }),
      conn("invalid", { testStatus: "invalid" }),
      conn("rate", { rateLimitedUntil: new Date(now + 60_000).toISOString() }),
      conn("locked", { modelLock_gpt4: new Date(now + 60_000).toISOString() }),
      conn("oauth-dead", { apiKey: undefined, refreshToken: undefined, expiresAt: new Date(now - 1_000).toISOString() }),
      conn("oauth-dead-token", { apiKey: undefined, refreshToken: undefined, tokenExpiresAt: new Date(now - 1_000).toISOString() }),
      conn("ok"),
    ];
    expect(selectProviderModelSyncConnection(list, null, now)?.id).toBe("ok");
  });

  it("keeps expired OAuth with refreshToken or apiKey and prioritizes healthy accounts", () => {
    const list = [
      conn("neutral", { testStatus: "unknown" }),
      conn("active", { testStatus: "active" }),
      conn("success", { testStatus: "success" }),
      conn("oauth-refresh", {
        apiKey: undefined,
        refreshToken: "refresh-1",
        expiresAt: new Date(now - 1_000).toISOString(),
      }),
      conn("apikey-expired", { expiresAt: new Date(now - 1_000).toISOString() }),
    ];
    expect(selectProviderModelSyncConnection(list, null, now)?.id).toBe("active");
    expect(selectProviderModelSyncConnection(list, "active", now)?.id).toBe("success");
    expect(selectProviderModelSyncConnection(list, "success", now)?.id).toBe("neutral");
    expect(selectProviderModelSyncConnection(list, "neutral", now)?.id).toBe("oauth-refresh");
    expect(selectProviderModelSyncConnection(list, "oauth-refresh", now)?.id).toBe("apikey-expired");
    expect(selectProviderModelSyncConnection(list, "apikey-expired", now)?.id).toBe("active");
  });

  it("returns null when no candidate is available", () => {
    expect(selectProviderModelSyncConnection([], null, now)).toBeNull();
    expect(selectProviderModelSyncConnection([
      conn("off", { isActive: false }),
      conn("bad", { testStatus: "error" }),
    ], null, now)).toBeNull();
  });
});

describe("provider model sync pool", () => {
  it("exports the 6h/60s cadence and concurrency constants", () => {
    expect(PROVIDER_MODEL_SYNC_DUE_MS).toBe(6 * HOUR);
    expect(PROVIDER_MODEL_SYNC_INTERVAL_MS).toBe(60 * 1000);
    expect(PROVIDER_MODEL_SYNC_MAX_CONCURRENT).toBe(4);
    expect(PROVIDER_MODEL_SYNC_UNAVAILABLE_RETRY_MS).toBe(60 * 1000);
    expect(PROVIDER_MODEL_SYNC_RETRY_MS).toBe(30 * 60 * 1000);
  });

  it("stays opt-in via autoSync === true and drops stale pool state", async () => {
    state.connections = [conn("c1")];
    state.settings.providerModelSync = {
      openai: { autoSync: false, lastSyncedAt: "2000-01-01T00:00:00.000Z" },
      anthropic: { lastSyncedAt: "2000-01-01T00:00:00.000Z" },
    };
    globalThis.__yurProviderModelSyncPool = {
      pending: new Map(),
      retryAfter: new Map([["anthropic", Date.now() + 10_000]]),
      lastFailed: new Map([["anthropic", "c1"]]),
      queue: [],
      running: 0,
      settingsWriteChain: Promise.resolve(),
    };
    await expect(runDueProviderModelSyncs()).resolves.toEqual({ ran: 0, queued: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(globalThis.__yurProviderModelSyncPool.retryAfter.size).toBe(0);
    expect(globalThis.__yurProviderModelSyncPool.lastFailed.size).toBe(0);
  });

  it("is due every 6 hours and treats missing/invalid lastSyncedAt as due", async () => {
    state.connections = [conn("c1")];
    fetchMock.mockResolvedValue(okModels([{ id: "gpt-4o", name: "GPT-4o" }]));

    const now = Date.now();
    state.settings.providerModelSync = {
      openai: {
        autoSync: true,
        lastSyncedAt: new Date(now - 5 * HOUR).toISOString(),
      },
    };
    expect(await runDueProviderModelSyncs({ now })).toEqual({ ran: 0, queued: 0 });
    expect(fetchMock).not.toHaveBeenCalled();

    state.settings.providerModelSync = {
      openai: {
        autoSync: true,
        lastSyncedAt: new Date(now - 7 * HOUR).toISOString(),
      },
    };
    expect(await runDueProviderModelSyncs({ now })).toEqual({ ran: 1, queued: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state.customModels.map((m) => m.id)).toEqual(["gpt-4o"]);

    delete globalThis.__yurProviderModelSyncPool;
    state.settings.providerModelSync = {
      openai: { autoSync: true, lastSyncedAt: "not-a-date" },
    };
    expect(await runDueProviderModelSyncs({ now })).toEqual({ ran: 1, queued: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("dedupes concurrent scans for the same provider into one fetch", async () => {
    state.connections = [conn("c1")];
    state.settings.providerModelSync = {
      openai: { autoSync: true, lastSyncedAt: "2000-01-01T00:00:00.000Z" },
    };

    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    fetchMock.mockImplementation(async () => {
      await gate;
      return okModels([{ id: "gpt-4o" }]);
    });

    const first = runDueProviderModelSyncs();
    const second = runDueProviderModelSyncs();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release();
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1).toEqual({ ran: 1, queued: 1 });
    expect(r2).toEqual({ ran: 1, queued: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("caps concurrent syncs at 4, queues the rest FIFO, and keeps all settings updates", async () => {
    const providers = ["p1", "p2", "p3", "p4", "p5", "p6"];
    for (const provider of providers) {
      state.connections.push(conn(`conn-${provider}`, { provider }));
      state.settings.providerModelSync[provider] = {
        autoSync: true,
        lastSyncedAt: "2000-01-01T00:00:00.000Z",
      };
    }

    let active = 0;
    let maxActive = 0;
    const started = [];
    const releases = new Map();
    fetchMock.mockImplementation((url) => {
      const connectionId = String(url).match(/\/providers\/(conn-[^/]+)\//)[1];
      started.push(connectionId);
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise((resolve) => {
        releases.set(connectionId, () => {
          active -= 1;
          resolve(okModels([{ id: "m1" }]));
        });
      });
    });

    const run = runDueProviderModelSyncs({ limit: 10 });
    await waitFor(() => started.length === 4);
    expect(started).toEqual(["conn-p1", "conn-p2", "conn-p3", "conn-p4"]);
    expect(maxActive).toBe(4);

    // Releasing a running slot pulls the next queued provider in FIFO order.
    releases.get("conn-p1")();
    await waitFor(() => started.length === 5);
    expect(started[4]).toBe("conn-p5");
    expect(maxActive).toBe(4);

    releases.get("conn-p2")();
    await waitFor(() => started.length === 6);
    expect(started[5]).toBe("conn-p6");
    expect(maxActive).toBe(4);

    for (const id of ["conn-p3", "conn-p4", "conn-p5", "conn-p6"]) {
      releases.get(id)();
    }

    const result = await run;
    expect(result).toEqual({ ran: 6, queued: 6 });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(maxActive).toBe(4);
    // Serialized read-merge-write keeps every provider's success record.
    for (const provider of providers) {
      expect(state.settings.providerModelSync[provider].lastSyncedAt).toBeTruthy();
      expect(state.settings.providerModelSync[provider].lastSyncError).toBeNull();
      expect(state.settings.providerModelSync[provider].lastSyncCount).toBe(1);
    }
  });

  it("rotates to the next available account when one fails", async () => {
    state.connections = [
      conn("c1", { testStatus: "active" }),
      conn("c2", { testStatus: "active" }),
    ];
    state.settings.providerModelSync = {
      openai: { autoSync: true, lastSyncedAt: "2000-01-01T00:00:00.000Z" },
    };

    fetchMock.mockImplementation(async (url) => (
      url.includes("/c1/") ? failResponse(401, { error: "bad key" }) : okModels([{ id: "m1" }])
    ));

    const failed = await runDueProviderModelSyncs();
    expect(failed).toEqual({ ran: 0, queued: 1 });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${BASE_URL}/api/providers/c1/models`,
    ]);
    expect(state.settings.providerModelSync.openai.lastSyncError).toBe("bad key");
    expect(state.settings.providerModelSync.openai.lastSyncedAt).toBe("2000-01-01T00:00:00.000Z");

    // Still inside the 30-minute retry window.
    expect(await runDueProviderModelSyncs()).toEqual({ ran: 0, queued: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const later = Date.now() + PROVIDER_MODEL_SYNC_RETRY_MS + 1000;
    expect(await runDueProviderModelSyncs({ now: later })).toEqual({ ran: 1, queued: 1 });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${BASE_URL}/api/providers/c1/models`,
      `${BASE_URL}/api/providers/c2/models`,
    ]);
    expect(state.settings.providerModelSync.openai.lastSyncError).toBeNull();
    expect(state.settings.providerModelSync.openai.lastSyncedAt).not.toBe("2000-01-01T00:00:00.000Z");
    expect(globalThis.__yurProviderModelSyncPool.lastFailed.has("openai")).toBe(false);
  });

  it("backs off 60s when no account is available and never fetches", async () => {
    state.connections = [
      conn("off", { isActive: false }),
      conn("bad", { testStatus: "error" }),
    ];
    state.settings.providerModelSync = {
      openai: { autoSync: true, lastSyncedAt: "2000-01-01T00:00:00.000Z" },
    };

    expect(await runDueProviderModelSyncs()).toEqual({ ran: 0, queued: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.settings.providerModelSync.openai.lastSyncError)
      .toBe("No available account for model sync.");
    expect(state.settings.providerModelSync.openai.lastSyncedAt)
      .toBe("2000-01-01T00:00:00.000Z");

    expect(await runDueProviderModelSyncs()).toEqual({ ran: 0, queued: 0 });
    const later = Date.now() + PROVIDER_MODEL_SYNC_UNAVAILABLE_RETRY_MS + 1000;
    expect(await runDueProviderModelSyncs({ now: later })).toEqual({ ran: 0, queued: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the last saved catalog when refresh fails and updates on success", async () => {
    state.connections = [conn("c1")];
    const oldSeen = "2026-01-01T00:00:00.000Z";
    const lastGoodSync = "2026-12-01T00:00:00.000Z";
    state.customModels = [
      { providerAlias: "openai", id: "old-model", type: "llm", name: "Custom Old Name", source: "upstream", lastSeenAt: oldSeen },
      { providerAlias: "openai", id: "manual-model", type: "llm", name: "Manual", source: "manual" },
    ];
    state.settings.providerModelSync = {
      openai: { autoSync: true, lastSyncedAt: lastGoodSync },
    };

    fetchMock.mockResolvedValueOnce(failResponse(503, { error: "upstream down" }));
    expect(await runDueProviderModelSyncs()).toEqual({ ran: 0, queued: 1 });
    // Last saved list is untouched on failure.
    expect(state.customModels).toEqual([
      { providerAlias: "openai", id: "old-model", type: "llm", name: "Custom Old Name", source: "upstream", lastSeenAt: oldSeen },
      { providerAlias: "openai", id: "manual-model", type: "llm", name: "Manual", source: "manual" },
    ]);
    expect(state.settings.providerModelSync.openai.lastSyncedAt).toBe(lastGoodSync);
    expect(state.settings.providerModelSync.openai.lastSyncError).toBe("upstream down");

    fetchMock.mockResolvedValueOnce(okModels([
      { id: "old-model", name: "Upstream Old Name" },
      { id: "new-model", name: "New Model" },
    ]));
    const later = Date.now() + PROVIDER_MODEL_SYNC_RETRY_MS + 1000;
    expect(await runDueProviderModelSyncs({ now: later })).toEqual({ ran: 1, queued: 1 });
    const byId = Object.fromEntries(state.customModels.map((m) => [m.id, m]));
    expect(Object.keys(byId).sort()).toEqual(["manual-model", "new-model", "old-model"]);
    // Operator-set name survives; new upstream row lands with lastSeenAt.
    expect(byId["old-model"].name).toBe("Custom Old Name");
    expect(byId["old-model"].lastSeenAt).not.toBe(oldSeen);
    expect(byId["new-model"]).toMatchObject({ providerAlias: "openai", source: "upstream" });
    expect(state.settings.providerModelSync.openai.lastSyncError).toBeNull();
    expect(state.settings.providerModelSync.openai.lastSyncCount).toBe(2);

    // A later successful refresh that no longer reports old-model does not
    // prune it automatically (Delete All Models remains the explicit action).
    fetchMock.mockResolvedValueOnce(okModels([{ id: "new-model" }]));
    const muchLater = Date.now() + PROVIDER_MODEL_SYNC_DUE_MS + 1000;
    expect(await runDueProviderModelSyncs({ now: muchLater })).toEqual({ ran: 1, queued: 1 });
    expect(state.customModels.map((m) => m.id).sort()).toEqual(["manual-model", "new-model", "old-model"]);
  });

  it("clamps lastSyncError to 300 characters and keeps secrets out of settings", async () => {
    state.connections = [conn("c1", { apiKey: "sk-super-secret-key" })];
    state.settings.providerModelSync = {
      openai: { autoSync: true, lastSyncedAt: "2000-01-01T00:00:00.000Z" },
    };
    fetchMock.mockResolvedValueOnce(failResponse(500, { error: "e".repeat(500) }));

    expect(await runDueProviderModelSyncs()).toEqual({ ran: 0, queued: 1 });
    expect(state.settings.providerModelSync.openai.lastSyncError).toBe("e".repeat(300));
    const serialized = JSON.stringify(state.settings);
    expect(serialized).not.toContain("sk-super-secret-key");
    expect(serialized).not.toContain("test-cli-token");
  });

  it("keeps manual sync backward compatible for connectionId, active fallback, and dryRun", async () => {
    state.connections = [
      conn("inactive", { isActive: false }),
      conn("active", { testStatus: "active" }),
      conn("explicit", { isActive: false }),
    ];
    state.customModels = [
      { providerAlias: "openai", id: "old-model", type: "llm", name: "Old Name", source: "upstream" },
    ];
    fetchMock.mockResolvedValue(okModels([
      { id: "old-model", name: "Upstream Old" },
      { id: "new-model", name: "New Model" },
    ]));

    const preview = await syncProviderModels("openai", { connectionId: "explicit", dryRun: true });
    expect(preview).toMatchObject({
      connectionId: "explicit",
      dryRun: true,
      total: 2,
      newModels: ["new-model"],
      missingModels: [],
    });
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE_URL}/api/providers/explicit/models`);
    expect(state.customModels).toHaveLength(1);
    expect(state.settings.providerModelSync).toEqual({});

    const result = await syncProviderModels("openai");
    expect(result.connectionId).toBe("active");
    expect(fetchMock.mock.calls[1][0]).toBe(`${BASE_URL}/api/providers/active/models`);
    expect(state.customModels.map((m) => m.id).sort()).toEqual(["new-model", "old-model"]);
    expect(state.settings.providerModelSync.openai.lastSyncCount).toBe(2);

    // Falls back to the first connection when no connectionId and no active one.
    state.connections = [
      conn("first-fallback", { isActive: false }),
      conn("second-fallback", { isActive: false }),
    ];
    const fallback = await syncProviderModels("openai");
    expect(fallback.connectionId).toBe("first-fallback");
  });

  it("scheduler ticks every 60s and runs due providers", async () => {
    state.connections = [conn("c1")];
    state.settings.providerModelSync = {
      openai: { autoSync: true, lastSyncedAt: "2000-01-01T00:00:00.000Z" },
    };
    fetchMock.mockResolvedValue(okModels([{ id: "gpt-4o" }]));

    vi.useFakeTimers();
    try {
      const { startProviderModelSyncScheduler } = await import("@/lib/yur/providerModelSync.js");
      const timer = startProviderModelSyncScheduler();
      expect(fetchMock).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(PROVIDER_MODEL_SYNC_INTERVAL_MS);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      clearInterval(timer);
    } finally {
      vi.useRealTimers();
    }
  });
});
