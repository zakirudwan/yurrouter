// P2 reviewer ea6e9563: testUtils provider-test masih allowlist gate —
// refreshProviderCredentials + fetch token langsung gemini/claude/kiro/
// cline + persist updateProviderConnection tanpa CAS. Manual test
// bersamaan refresh chat bisa memakai RT berotasi yang sama.
// Kontrak baru: refresh lewat bound gate refreshConnectionCredentials
// (single-flight + adopsi DB + persist CAS); update testStatus sesudahnya
// tidak boleh menulis ulang kredensial tanpa CAS.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
  testProxyUrl: vi.fn(),
  refreshConnectionCredentials: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: mocks.getProviderConnectionById,
  updateProviderConnection: mocks.updateProviderConnection,
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
}));

vi.mock("@/lib/network/proxyTest", () => ({
  testProxyUrl: mocks.testProxyUrl,
}));

vi.mock("@/sse/services/tokenRefresh.js", () => ({
  refreshConnectionCredentials: mocks.refreshConnectionCredentials,
}));

const { testSingleConnection } = await import(
  "../../src/app/api/providers/[id]/test/testUtils.js"
);

describe("testUtils refresh lewat bound gate (allowlist migrasi)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveConnectionProxyConfig.mockResolvedValue({});
    mocks.updateProviderConnection.mockResolvedValue(undefined);
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "claude-conn",
      provider: "claude",
      authType: "oauth",
      accessToken: "at-old",
      refreshToken: "rt-old",
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      providerSpecificData: {},
    });
    mocks.refreshConnectionCredentials.mockResolvedValue({
      refreshed: true,
      casApplied: true,
      credentials: {
        connectionId: "claude-conn",
        accessToken: "at-new",
        refreshToken: "rt-new",
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        lastRefreshAt: new Date().toISOString(),
      },
    });
  });

  it("token kedaluwarsa: bound gate force, update DB hanya testStatus tanpa kredensial", async () => {
    const result = await testSingleConnection("claude-conn", { localCaller: true });
    expect(result.valid).toBe(true);
    expect(result.refreshed).toBe(true);
    expect(mocks.refreshConnectionCredentials).toHaveBeenCalledTimes(1);
    const [provider, credentials, opts] =
      mocks.refreshConnectionCredentials.mock.calls[0];
    expect(provider).toBe("claude");
    expect(credentials.connectionId).toBe("claude-conn");
    expect(opts.force).toBe(true);
    // Persist kredensial sudah dilakukan CAS di dalam gate; tulis
    // testStatus tidak boleh membawa access/refresh token tanpa CAS.
    expect(mocks.updateProviderConnection).toHaveBeenCalledTimes(1);
    const [, updateData] = mocks.updateProviderConnection.mock.calls[0];
    expect(updateData.testStatus).toBe("active");
    expect(updateData).not.toHaveProperty("accessToken");
    expect(updateData).not.toHaveProperty("refreshToken");
  });
});
