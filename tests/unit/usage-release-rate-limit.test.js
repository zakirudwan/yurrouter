// Adapted from 9Router d70dace (MIT, decolua) usage-release-rate-limit tests.
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getProviderConnectionById: vi.fn(),
  validateApiKey: vi.fn(),
  updateProviderConnection: vi.fn(),
  getSettings: vi.fn(),
  getProxyPools: vi.fn(),
}));
vi.mock("@/lib/localDb", () => db);
vi.mock("@/lib/network/connectionProxy", () => ({
  pickProxyPoolId: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
}));
vi.mock("@/sse/utils/logger.js", () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }));

const { releaseRateLimitFromUsage } = await import("../../src/sse/services/auth.js");

const future = () => new Date(Date.now() + 86_400_000).toISOString();
const locked = (over = {}) => ({
  id: "conn-1", provider: "claude", errorCode: 429,
  lastErrorAt: new Date(Date.now() - 60_000).toISOString(),
  modelLock___all: future(), ...over,
});

beforeEach(() => vi.clearAllMocks());

describe("releaseRateLimitFromUsage", () => {
  it("unlocks when every measured window has capacity", async () => {
    db.getProviderConnectionById.mockResolvedValue(locked());
    const ok = await releaseRateLimitFromUsage("conn-1",
      { quotas: { "session (5h)": { remainingPercentage: 80 }, "weekly (7d)": { remainingPercentage: 40 } } },
      Date.now());
    expect(ok).toBe(true);
    expect(db.updateProviderConnection).toHaveBeenCalledWith("conn-1", expect.objectContaining({
      modelLock___all: null, testStatus: "active", errorCode: null, backoffLevel: 0,
    }));
  });

  it("keeps the lock when a window is exhausted", async () => {
    db.getProviderConnectionById.mockResolvedValue(locked());
    const ok = await releaseRateLimitFromUsage("conn-1",
      { quotas: { "session (5h)": { remainingPercentage: 0 } } }, Date.now());
    expect(ok).toBe(false);
    expect(db.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("keeps the lock on soft-failure usage (message) and non-429 errors", async () => {
    db.getProviderConnectionById.mockResolvedValue(locked());
    expect(await releaseRateLimitFromUsage("conn-1", { message: "unavailable", quotas: {} }, Date.now())).toBe(false);
    db.getProviderConnectionById.mockResolvedValue(locked({ errorCode: 401 }));
    expect(await releaseRateLimitFromUsage("conn-1",
      { quotas: { w: { remainingPercentage: 90 } } }, Date.now())).toBe(false);
    expect(db.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("keeps the lock when a fresh 429 landed during the usage read", async () => {
    const readStartedAt = Date.now() - 10_000;
    db.getProviderConnectionById.mockResolvedValue(locked({ lastErrorAt: new Date().toISOString() }));
    const ok = await releaseRateLimitFromUsage("conn-1",
      { quotas: { w: { remainingPercentage: 90 } } }, readStartedAt);
    expect(ok).toBe(false);
  });

  it("codex: needs limitReached false AND a measured window", async () => {
    db.getProviderConnectionById.mockResolvedValue(locked({ provider: "cx" }));
    // limitReached defaults false when rate_limit is absent: quotas:{} proves nothing.
    expect(await releaseRateLimitFromUsage("conn-1", { quotas: {}, limitReached: false }, Date.now())).toBe(false);
    const quotas = { session: { remainingPercentage: 50 }, weekly: { remainingPercentage: 50 } };
    expect(await releaseRateLimitFromUsage("conn-1", { quotas, limitReached: true }, Date.now())).toBe(false);
    expect(await releaseRateLimitFromUsage("conn-1", { quotas, limitReached: false }, Date.now())).toBe(true);
  });

  it("multi-model: exhausted unrelated model does not block per-model release", async () => {
    db.getProviderConnectionById.mockResolvedValue(locked({
      provider: "antigravity",
      modelLock___all: null,
      "modelLock_gemini-3.8-flash": future(),
      "modelLock_claude-opus-5-5": future(),
    }));
    const ok = await releaseRateLimitFromUsage("conn-1", { quotas: {
      "gemini-3.8-flash": { remainingPercentage: 60 },
      "claude-opus-5-5": { remainingPercentage: 0 },
    } }, Date.now());
    expect(ok).toBe(true);
    const update = db.updateProviderConnection.mock.calls[0][1];
    expect(update["modelLock_gemini-3.8-flash"]).toBeNull();
    expect(update).not.toHaveProperty("modelLock_claude-opus-5-5");
    expect(update).not.toHaveProperty("errorCode"); // partial: status stays 429
  });
});
