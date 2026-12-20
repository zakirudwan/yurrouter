import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../open-sse/services/oauthCredentialManager.js", () => ({
  refreshProviderCredentials: vi.fn(),
}));

import { refreshProviderCredentials } from "../../open-sse/services/oauthCredentialManager.js";
import {
  parseGrokCliModels,
  resolveGrokCliModels,
} from "../../open-sse/services/grokCliModels.js";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Grok CLI live models", () => {
  beforeEach(() => vi.clearAllMocks());

  it("normalizes official model metadata", () => {
    expect(parseGrokCliModels({
      models: [{
        model_id: "grok-build",
        display_name: "Grok Build",
        context_window: 500000,
        max_output_tokens: 64000,
        supported_in_api: false,
      }],
    })).toEqual([
      expect.objectContaining({
        id: "grok-build",
        name: "Grok Build",
        contextLength: 500000,
        maxOutputTokens: 64000,
        supported_in_api: false,
      }),
    ]);
  });

  it("refreshes and retries through selected proxy", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "expired" }, 401))
      .mockResolvedValueOnce(jsonResponse({ data: [{ id: "grok-build" }] }));
    const onCredentialsRefreshed = vi.fn();
    const proxyOptions = {
      connectionProxyEnabled: true,
      connectionProxyUrl: "http://proxy.test:8080",
      strictProxy: true,
    };
    refreshProviderCredentials.mockResolvedValue({ accessToken: "new-token" });

    const result = await resolveGrokCliModels({
      accessToken: "old-token",
      refreshToken: "refresh-token",
      providerSpecificData: { email: "user@example.com" },
    }, { fetchFn, proxyOptions, onCredentialsRefreshed });

    expect(result.models).toEqual([
      expect.objectContaining({
        id: "grok-build",
        contextLength: 500000,
        maxOutputTokens: 64000,
      }),
    ]);
    expect(refreshProviderCredentials).toHaveBeenCalledWith(
      "grok-cli",
      expect.any(Object),
      expect.anything(),
      proxyOptions,
    );
    expect(onCredentialsRefreshed).toHaveBeenCalledWith(expect.objectContaining({ accessToken: "new-token" }));
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[0][2]).toBe(proxyOptions);
    expect(fetchFn.mock.calls[1][1].headers.Authorization).toBe("Bearer new-token");
    expect(fetchFn.mock.calls[1][1].headers["x-grok-client-version"]).toBe("1.0.44");
  });

  // P2 reviewer ea6e9563: grokCliModels masih allowlist gate —
  // refreshProviderCredentials + onCredentialsRefreshed tanpa CAS.
  // Dengan injeksi bound gate, refresh + persist CAS lewat pintu dan
  // onCredentialsRefreshed tidak dipanggil lagi.
  it("refresh 401 lewat bound gate injeksi, tanpa persist onCredentialsRefreshed", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "expired" }, 401))
      .mockResolvedValueOnce(jsonResponse({ data: [{ id: "grok-build" }] }));
    const onCredentialsRefreshed = vi.fn();
    const gateCalls = [];
    const refreshConnectionCredentials = async (provider, credentials, opts) => {
      gateCalls.push({ provider, opts });
      const result = await opts.refreshFn({ ...credentials });
      return { refreshed: true, casApplied: true, credentials: { ...credentials, ...result } };
    };
    refreshProviderCredentials.mockResolvedValue({
      accessToken: "new-token",
      refreshToken: "rt-new",
      expiresAt: "2026-12-20T05:00:00.000Z",
      lastRefreshAt: "2026-12-20T01:00:00.000Z",
      idToken: "id-new",
    });

    const result = await resolveGrokCliModels({
      connectionId: "grok-conn",
      accessToken: "old-token",
      refreshToken: "refresh-token",
      providerSpecificData: { email: "user@example.com" },
    }, { fetchFn, onCredentialsRefreshed, refreshConnectionCredentials });

    expect(result.models).toEqual([
      expect.objectContaining({ id: "grok-build" }),
    ]);
    expect(gateCalls).toHaveLength(1);
    expect(gateCalls[0].provider).toBe("grok-cli");
    expect(gateCalls[0].opts.force).toBe(true);
    expect(onCredentialsRefreshed).not.toHaveBeenCalled();
    expect(fetchFn.mock.calls[1][1].headers.Authorization).toBe("Bearer " + "new-token");
  });
});
