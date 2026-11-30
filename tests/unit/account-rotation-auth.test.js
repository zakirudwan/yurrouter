/**
 * Account rotation wiring — Fase 2 (YurRouter).
 *
 * Exercises the real src/sse/services/auth.js selection + cooldown code
 * against a mocked localDb (in-memory connection records that the mocked
 * updateProviderConnection mutates, like the real SQLite-backed repo).
 * Upstream providers are NOT called: two simulated API-key accounts.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const NOW = Date.parse("2026-08-01T12:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();

const mocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  updateProviderConnection: vi.fn(),
  getSettings: vi.fn(),
  getProxyPools: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
  getAntigravityQuotaCache: vi.fn(),
  getAntigravityModelQuota: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: mocks.getProviderConnections,
  updateProviderConnection: mocks.updateProviderConnection,
  getSettings: mocks.getSettings,
  getProxyPools: mocks.getProxyPools,
  validateApiKey: vi.fn(),
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
  pickProxyPoolId: vi.fn(),
}));

vi.mock("@/shared/constants/providers.js", () => ({
  resolveProviderId: (id) => id,
  FREE_PROVIDERS: {},
}));

vi.mock("@/sse/services/antigravityQuota.js", () => ({
  getAntigravityQuotaCache: mocks.getAntigravityQuotaCache,
  getAntigravityModelQuota: mocks.getAntigravityModelQuota,
}));

vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  maskKey: vi.fn(() => "masked"),
}));

import { getProviderCredentials, markAccountUnavailable } from "@/sse/services/auth.js";
import { clearAllSessionPins } from "../../open-sse/services/accountRotation.js";

function apiKeyConn(id, overrides = {}) {
  return {
    id,
    provider: "openai",
    authType: "apikey",
    apiKey: `key-${id}`,
    isActive: true,
    priority: id === "a" ? 1 : 2,
    ...overrides,
  };
}

describe("getProviderCredentials rotation (mock DB)", () => {
  let store;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    clearAllSessionPins();
    store = [apiKeyConn("a"), apiKeyConn("b")];
    mocks.getProviderConnections.mockImplementation(async () => store.map((c) => ({ ...c })));
    // Apply patches to the store like the real repo does.
    mocks.updateProviderConnection.mockImplementation(async (id, patch) => {
      const target = store.find((c) => c.id === id);
      if (target) Object.assign(target, patch);
      return target || null;
    });
    mocks.resolveConnectionProxyConfig.mockResolvedValue({
      connectionProxyEnabled: false,
      connectionProxyUrl: "",
      connectionNoProxy: "",
      proxyPoolId: null,
      vercelRelayUrl: "",
      strictProxy: false,
    });
    mocks.getAntigravityQuotaCache.mockReturnValue(new Map());
    mocks.getAntigravityModelQuota.mockReturnValue(null);
    mocks.getProxyPools.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("least-used alternates between two simulated accounts", async () => {
    mocks.getSettings.mockResolvedValue({ fallbackStrategy: "least-used" });
    store[0].usageCount = 1;
    store[1].usageCount = 1;

    // Tie at 1 use each, neither used before → priority order picks A.
    let creds = await getProviderCredentials("openai", null, "gpt-x");
    expect(creds.connectionId).toBe("a");
    expect(store[0].usageCount).toBe(2);

    // A now has 2 uses, B has 1 → B.
    creds = await getProviderCredentials("openai", null, "gpt-x");
    expect(creds.connectionId).toBe("b");
    expect(store[1].usageCount).toBe(2);

    // Tie again at 2 → least-recently-used (A) wins.
    creds = await getProviderCredentials("openai", null, "gpt-x");
    expect(creds.connectionId).toBe("a");
  });

  it("round-robin alternates with sticky limit 1", async () => {
    mocks.getSettings.mockResolvedValue({ fallbackStrategy: "round-robin", stickyRoundRobinLimit: 1 });
    const first = await getProviderCredentials("openai", null, "gpt-x");
    expect(first.connectionId).toBe("a");
    const second = await getProviderCredentials("openai", null, "gpt-x");
    expect(second.connectionId).toBe("b");
    const third = await getProviderCredentials("openai", null, "gpt-x");
    expect(third.connectionId).toBe("a");
  });

  it("the same session keeps its account while it stays healthy", async () => {
    mocks.getSettings.mockResolvedValue({ fallbackStrategy: "round-robin", stickyRoundRobinLimit: 1 });
    const opts = { sessionId: "session-1" };
    const first = await getProviderCredentials("openai", null, "gpt-x", opts);
    expect(first.connectionId).toBe("a");
    // Without the pin this call would rotate to B (A at its sticky limit).
    const second = await getProviderCredentials("openai", null, "gpt-x", opts);
    expect(second.connectionId).toBe("a");
    // A different session is not pinned: it rotates to B.
    const other = await getProviderCredentials("openai", null, "gpt-x", { sessionId: "session-2" });
    expect(other.connectionId).toBe("b");
  });

  it("fill-first always takes the priority account and writes no bookkeeping", async () => {
    mocks.getSettings.mockResolvedValue({ fallbackStrategy: "fill-first" });
    const creds = await getProviderCredentials("openai", null, "gpt-x");
    expect(creds.connectionId).toBe("a");
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("a 429 with Retry-After locks the account for exactly that long", async () => {
    mocks.getSettings.mockResolvedValue({ fallbackStrategy: "fill-first" });
    const resetsAtMs = NOW + 120_000;
    const result = await markAccountUnavailable("a", 429, "rate limit", "openai", "gpt-x", resetsAtMs);
    expect(result.shouldFallback).toBe(true);
    expect(result.cooldownMs).toBe(120_000);
    const patch = mocks.updateProviderConnection.mock.calls[0][1];
    expect(patch["modelLock_gpt-x"]).toBe(iso(NOW + 120_000));

    // The locked account is skipped: the next selection takes B.
    store[0]["modelLock_gpt-x"] = iso(NOW + 120_000);
    const creds = await getProviderCredentials("openai", null, "gpt-x");
    expect(creds.connectionId).toBe("b");
  });

  it("after the Retry-After window the account is selectable again", async () => {
    mocks.getSettings.mockResolvedValue({ fallbackStrategy: "fill-first" });
    store[0]["modelLock_gpt-x"] = iso(NOW + 120_000);
    // Inside the window: B.
    expect((await getProviderCredentials("openai", null, "gpt-x")).connectionId).toBe("b");
    // Past the window: A again.
    vi.setSystemTime(NOW + 121_000);
    expect((await getProviderCredentials("openai", null, "gpt-x")).connectionId).toBe("a");
  });
});
