// Katalog live Kiro mengikuti plan/akun: halaman nextToken, region + fallback
// us-east-1, profileArn per jenis auth, header auth-method, cache per koneksi,
// dan batas konteks hanya dari upstream (bukan default 200k).
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetchOAuth: vi.fn() }));
vi.mock("../../src/shared/utils/ssrfGuard.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchOAuth: mocks.fetchOAuth,
}));

const { resolveKiroModels, clearKiroModelCache, invalidateKiroModelCache } =
  await import("../../open-sse/services/kiroModels.js");
const { KIRO_DEFAULT_PROFILE_ARNS } =
  await import("../../open-sse/config/kiroConstants.js");

const US_PROFILE = "arn:aws:codewhisperer:us-east-1:123456789012:profile/ABC";
const EU_PROFILE = "arn:aws:codewhisperer:eu-central-1:123456789012:profile/EU";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function okModels(models, extra = {}) {
  return jsonResponse({ models, ...extra });
}

function baseCredentials(overrides = {}) {
  return {
    connectionId: "kiro-conn-1",
    accessToken: "at-1",
    refreshToken: "rt-1",
    providerSpecificData: { profileArn: US_PROFILE, authMethod: "builder-id" },
    ...overrides,
    ...(overrides.providerSpecificData
      ? { providerSpecificData: { ...overrides.providerSpecificData } }
      : {}),
  };
}

const requestOptions = { maxBytes: 8 * 1024 * 1024, timeoutMs: 30000 };

beforeEach(() => {
  vi.clearAllMocks();
  clearKiroModelCache();
});

describe("Kiro live catalog — per-plan discovery", () => {
  it("follows nextToken pages and accepts both models and availableModels", async () => {
    mocks.fetchOAuth
      .mockResolvedValueOnce(okModels(
        [{ modelId: "claude-sonnet-5", modelName: "Sonnet 5" }],
        { nextToken: "page-2" },
      ))
      .mockResolvedValueOnce(jsonResponse({
        availableModels: [{ modelId: "claude-opus-5", modelName: "Opus 5" }],
      }));

    const result = await resolveKiroModels(baseCredentials());

    expect(result.rawModels.map((m) => m.modelId)).toEqual(["claude-sonnet-5", "claude-opus-5"]);
    expect(result.models.map((m) => m.id)).toEqual(expect.arrayContaining([
      "claude-sonnet-5",
      "claude-sonnet-5-thinking",
      "claude-sonnet-5-agentic",
      "claude-sonnet-5-thinking-agentic",
      "claude-opus-5",
      "claude-opus-5-thinking",
      "claude-opus-5-agentic",
      "claude-opus-5-thinking-agentic",
    ]));
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(2);

    const [firstUrl, firstInit, firstOptions] = mocks.fetchOAuth.mock.calls[0];
    expect(firstUrl).toContain("https://q.us-east-1.amazonaws.com/ListAvailableModels?");
    expect(firstUrl).toContain("origin=AI_EDITOR");
    expect(firstUrl).toContain(`profileArn=${encodeURIComponent(US_PROFILE)}`);
    expect(firstUrl).not.toContain("nextToken=");
    expect(firstInit.method).toBe("GET");
    expect(firstInit.headers.Authorization).toBe("Bearer at-1");
    expect(firstInit.headers.TokenType).toBeUndefined();
    expect(firstOptions).toEqual(requestOptions);

    const secondUrl = mocks.fetchOAuth.mock.calls[1][0];
    expect(secondUrl).toContain("nextToken=page-2");
    expect(secondUrl).toContain(`profileArn=${encodeURIComponent(US_PROFILE)}`);
    expect(mocks.fetchOAuth.mock.calls[1][1].headers.TokenType).toBeUndefined();
  });

  it("stops after 10 pages like the Kiro IDE", async () => {
    let page = 0;
    mocks.fetchOAuth.mockImplementation(async () => {
      page += 1;
      return okModels(
        [{ modelId: `model-${page}`, modelName: `Model ${page}` }],
        { nextToken: `page-${page + 1}` },
      );
    });

    const result = await resolveKiroModels(baseCredentials());

    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(10);
    expect(result.rawModels.map((m) => m.modelId)).toEqual(
      Array.from({ length: 10 }, (_, i) => `model-${i + 1}`),
    );
  });

  it("prefers the profileArn region, then falls back to us-east-1 origin-only", async () => {
    const urls = [];
    mocks.fetchOAuth.mockImplementation(async (url, init) => {
      urls.push({ url, profileArn: init.headers.Authorization && new URL(url).searchParams.get("profileArn") });
      if (url.startsWith("https://q.eu-central-1.amazonaws.com/") && new URL(url).searchParams.get("profileArn")) {
        return new Response("Invalid profileArn.", { status: 400 });
      }
      if (url.startsWith("https://q.eu-central-1.amazonaws.com/")) {
        return new Response("regional catalog unavailable", { status: 500 });
      }
      return okModels([{ modelId: "claude-sonnet-5", modelName: "Sonnet 5" }]);
    });

    const result = await resolveKiroModels(baseCredentials({
      providerSpecificData: {
        profileArn: EU_PROFILE,
        region: "ap-southeast-1",
        authMethod: "builder-id",
      },
    }));

    expect(result.models.map((m) => m.id)).toContain("claude-sonnet-5");
    expect(urls.map((entry) => entry.url.split("?")[0])).toEqual([
      "https://q.eu-central-1.amazonaws.com/ListAvailableModels",
      "https://q.eu-central-1.amazonaws.com/ListAvailableModels",
      "https://q.us-east-1.amazonaws.com/ListAvailableModels",
    ]);
    expect(urls.map((entry) => entry.profileArn)).toEqual([EU_PROFILE, null, null]);
  });

  it("uses a valid stored region and falls back to us-east-1; rejects malformed regions", async () => {
    mocks.fetchOAuth
      .mockResolvedValueOnce(new Response("down", { status: 502 }))
      .mockResolvedValueOnce(okModels([{ modelId: "eu-fallback" }]));

    const result = await resolveKiroModels(baseCredentials({
      providerSpecificData: { region: "eu-central-1", authMethod: "api_key" },
    }));

    expect(result.models.map((m) => m.id)).toContain("eu-fallback");
    expect(mocks.fetchOAuth.mock.calls.map((call) => call[0].split("?")[0])).toEqual([
      "https://q.eu-central-1.amazonaws.com/ListAvailableModels",
      "https://q.us-east-1.amazonaws.com/ListAvailableModels",
    ]);

    vi.clearAllMocks();
    clearKiroModelCache();
    mocks.fetchOAuth.mockResolvedValueOnce(okModels([{ modelId: "safe-region" }]));
    await resolveKiroModels(baseCredentials({
      connectionId: "kiro-conn-bad-region",
      providerSpecificData: { region: "evil.example/x", authMethod: "api_key" },
    }));
    expect(mocks.fetchOAuth.mock.calls[0][0]).toMatch(
      /^https:\/\/q\.us-east-1\.amazonaws\.com\/ListAvailableModels\?/,
    );
    expect(mocks.fetchOAuth.mock.calls[0][0]).not.toContain("evil.example");
  });

  it("uses the shared default profileArn for OAuth/social but never for account-bound auth", async () => {
    const cases = [
      {
        name: "builder-id",
        psd: { authMethod: "builder-id" },
        profileArn: KIRO_DEFAULT_PROFILE_ARNS["builder-id"],
        tokenType: undefined,
      },
      {
        name: "social",
        psd: { authMethod: "github" },
        profileArn: KIRO_DEFAULT_PROFILE_ARNS.social,
        tokenType: undefined,
      },
      {
        name: "api-key",
        psd: { authMethod: "api_key" },
        profileArn: null,
        tokenType: "API_KEY",
      },
      {
        name: "external-idp",
        psd: { authMethod: "external_idp" },
        profileArn: null,
        tokenType: "EXTERNAL_IDP",
      },
      {
        name: "idc",
        psd: { authMethod: "idc" },
        profileArn: null,
        tokenType: undefined,
      },
    ];

    for (const entry of cases) {
      vi.clearAllMocks();
      clearKiroModelCache();
      mocks.fetchOAuth.mockResolvedValueOnce(okModels([{ modelId: `model-${entry.name}` }]));
      await resolveKiroModels(baseCredentials({
        connectionId: `kiro-conn-${entry.name}`,
        providerSpecificData: { ...entry.psd },
      }));
      const [url, init] = mocks.fetchOAuth.mock.calls[0];
      const sentProfileArn = new URL(url).searchParams.get("profileArn");
      expect(sentProfileArn, entry.name).toBe(entry.profileArn);
      expect(init.headers.TokenType, entry.name).toBe(entry.tokenType);
    }
  });

  it("keeps a stored profileArn and TokenType for account-bound auth", async () => {
    mocks.fetchOAuth.mockResolvedValueOnce(okModels([{ modelId: "api-key-model" }]));
    await resolveKiroModels(baseCredentials({
      providerSpecificData: { profileArn: US_PROFILE, authMethod: "api_key" },
    }));
    const [url, init] = mocks.fetchOAuth.mock.calls[0];
    expect(new URL(url).searchParams.get("profileArn")).toBe(US_PROFILE);
    expect(init.headers.TokenType).toBe("API_KEY");
  });

  it("stops on 401 without trying fallback endpoints", async () => {
    mocks.fetchOAuth.mockResolvedValue(new Response("Unauthorized", { status: 401 }));
    const result = await resolveKiroModels({
      accessToken: "at-1",
      providerSpecificData: { profileArn: EU_PROFILE, authMethod: "builder-id" },
    });
    expect(result).toBeNull();
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(1);
  });

  it("fails an attempt atomically when a later page fails and tries the next attempt", async () => {
    let pageCalls = 0;
    mocks.fetchOAuth.mockImplementation(async (url) => {
      pageCalls += 1;
      if (pageCalls === 1) {
        return okModels([{ modelId: "partial-model" }], { nextToken: "page-2" });
      }
      if (pageCalls === 2) return new Response("page 2 failed", { status: 500 });
      return okModels([{ modelId: "fallback-model" }]);
    });

    const result = await resolveKiroModels(baseCredentials());

    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(3);
    expect(result.models.map((m) => m.id)).toContain("fallback-model");
    expect(result.models.map((m) => m.id)).not.toContain("partial-model");
    expect(result.rawModels.map((m) => m.modelId)).toEqual(["fallback-model"]);
  });

  it("returns null without caching when every attempt returns an empty catalog", async () => {
    mocks.fetchOAuth.mockResolvedValue(okModels([]));
    const credentials = baseCredentials();
    const empty = await resolveKiroModels(credentials);
    expect(empty).toBeNull();
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(2);
    // Empty catalog is not cached: a later call retries and can recover.
    mocks.fetchOAuth.mockResolvedValue(okModels([{ modelId: "recovered" }]));
    const recovered = await resolveKiroModels(credentials);
    expect(recovered.models.map((m) => m.id)).toContain("recovered");
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(3);
  });

  it("scopes the cache per connection, authMethod and egressKey", async () => {
    mocks.fetchOAuth.mockImplementation(async () =>
      okModels([{ modelId: "catalog-model", modelName: "Catalog" }]));

    const connA = baseCredentials({ connectionId: "conn-A" });
    const connB = baseCredentials({ connectionId: "conn-B" });
    await resolveKiroModels(connA);
    await resolveKiroModels(connA);
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(1);

    await resolveKiroModels(connB);
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(2);

    await resolveKiroModels(baseCredentials({
      connectionId: "conn-A",
      providerSpecificData: { profileArn: US_PROFILE, authMethod: "external_idp" },
    }));
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(3);

    await resolveKiroModels(connA, { egressKey: "proxy-a" });
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(4);
    await resolveKiroModels(connA, { egressKey: "proxy-a" });
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(4);

    invalidateKiroModelCache(connA, { egressKey: "proxy-a" });
    await resolveKiroModels(connA, { egressKey: "proxy-a" });
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(5);
    // Other entries (default key of connA) remain cached.
    await resolveKiroModels(connA);
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(5);
  });

  it("carries upstream context/output/prompt-caching and never stamps a 200k default", async () => {
    mocks.fetchOAuth.mockResolvedValueOnce(okModels([
      {
        modelId: "claude-sonnet-5",
        modelName: "Sonnet 5",
        rateMultiplier: 2,
        description: "Sonnet description",
        tokenLimits: { maxInputTokens: 1000000, maxOutputTokens: 65536 },
        promptCaching: {
          supportsPromptCaching: true,
          minimumTokensPerCacheCheckpoint: 1024,
          maximumCacheCheckpointsPerRequest: 4,
        },
      },
      { modelId: "auto", modelName: "Auto" },
    ]));

    const result = await resolveKiroModels(baseCredentials());
    const sonnet = result.models.filter((m) => m.upstreamModelId === "claude-sonnet-5");
    expect(sonnet).toHaveLength(4);
    for (const variant of sonnet) {
      expect(variant.contextLength).toBe(1000000);
      expect(variant.outputTokenLimit).toBe(65536);
      expect(variant.rateMultiplier).toBe(2);
      expect(variant.description).toBe("Sonnet description");
      expect(variant.promptCaching).toEqual({
        supportsPromptCaching: true,
        minimumTokensPerCacheCheckpoint: 1024,
        maximumCacheCheckpointsPerRequest: 4,
      });
    }
    expect(sonnet[0].name).toBe("Kiro Sonnet 5 (2.0x credit)");

    const auto = result.models.filter((m) => m.upstreamModelId === "auto");
    expect(auto).toHaveLength(2);
    for (const variant of auto) {
      expect("contextLength" in variant).toBe(false);
      expect("outputTokenLimit" in variant).toBe(false);
      expect("promptCaching" in variant).toBe(false);
    }
  });

  it("dedupes models and variants and ignores malformed promptCaching", async () => {
    mocks.fetchOAuth.mockResolvedValueOnce(okModels([
      {
        modelId: "claude-sonnet-5",
        promptCaching: { supportsPromptCaching: "yes", minimumTokensPerCacheCheckpoint: 10 },
      },
      {
        modelId: "claude-sonnet-5",
        modelName: "Duplicate",
        promptCaching: { supportsPromptCaching: false },
      },
      { id: "  ", modelName: "Blank id" },
    ]));

    const result = await resolveKiroModels(baseCredentials());
    expect(result.rawModels).toHaveLength(3);
    expect(result.models.filter((m) => m.upstreamModelId === "claude-sonnet-5")).toHaveLength(4);
    for (const variant of result.models) {
      expect(variant.name).not.toContain("Duplicate");
      expect("promptCaching" in variant).toBe(false);
    }
  });
});
