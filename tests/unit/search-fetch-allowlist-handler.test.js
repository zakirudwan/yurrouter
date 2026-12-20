// Batch C3 search/fetch allowlist (20 Des 2026):
// - searchViaChat (tanpa searchConfig): enforcementModel =
//   searchViaChat.defaultModel dari registry, lock tetap
//   websearch:<provider>; klien tidak bisa menyuntik model.
// - Dedicated search/fetch: disabledGateModel 'search'|'fetch'
//   (hanya gate disabled, enabled exempt di auth), entri kanonik
//   disabled 'search'/'fetch'.
// - noAuth (searxng) cek disabled eksplisit sebelum bypass.
// - credentialFallback: permanentDenied tidak fallback (disabled di
//   provider asal tetap 403, tidak diakali lewat provider terkait).
// - Combo webSearch: anggota denied dilewati, semua denied = 403.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ combos: [] }));
const mocks = vi.hoisted(() => ({
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(),
  clearAccountError: vi.fn(),
  searchCore: vi.fn(),
  fetchCore: vi.fn(),
}));

vi.mock("../../src/sse/services/auth.js", () => ({
  getProviderCredentials: mocks.getProviderCredentials,
  markAccountUnavailable: mocks.markAccountUnavailable,
  clearAccountError: mocks.clearAccountError,
  extractApiKey: () => null,
  resolveValidApiKey: vi.fn(async () => true),
}));
vi.mock("@/lib/yur/rateLimit.js", () => ({
  enforceV1RateLimit: vi.fn(async () => null),
}));
vi.mock("@/lib/yur/keyQuota.js", () => ({
  enforceV1KeyQuota: vi.fn(async () => null),
}));
vi.mock("@/lib/yur/connectionPin.js", () => ({
  resolvePinnedConnectionId: () => null,
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(async () => ({ requireApiKey: false })),
  getCombos: vi.fn(async () => state.combos),
}));
vi.mock("open-sse/handlers/search/index.js", () => ({
  handleSearchCore: mocks.searchCore,
}));
vi.mock("open-sse/handlers/fetch/index.js", () => ({
  handleFetchCore: mocks.fetchCore,
}));
vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
  request: vi.fn(), maskKey: (k) => k,
}));
vi.mock("../../src/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: vi.fn(async (provider, creds) => creds),
  updateProviderCredentials: vi.fn(async () => {}),
}));
vi.mock("../../src/sse/services/comboSteps.js", () => ({
  expandComboByName: vi.fn(async (name, { combos }) => {
    const combo = (combos || []).find((c) => c.name === name);
    return combo ? { members: combo.models, warnings: [], blocked: [] } : null;
  }),
}));
vi.mock("../../src/sse/services/keyAccess.js", () => ({
  getKeyAccessContext: vi.fn(async () => null),
  enforceKeyAccessProvider: vi.fn(async () => null),
  comboAllowedPredicate: vi.fn(async () => null),
}));
vi.mock("@/shared/utils/ssrfGuard.js", () => ({
  assertPublicUrlResolved: vi.fn(async () => {}),
}));

const { handleSearch } = await import("../../src/sse/handlers/search.js");
const { handleFetch } = await import("../../src/sse/handlers/fetch.js");

const denied = (model = "search", provider = "tavily") => ({
  allRateLimited: true,
  permanentDenied: {
    status: 403, code: "modelNotEnabled",
    message: `Model ${model} is not enabled for provider ${provider}`,
  },
  retryAfter: null,
});
const okCreds = { connectionId: "c1", connectionName: "C1", apiKey: "k" };
const searchReq = (body) => new Request("http://x/v1/search", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ query: "halo", ...body }),
});
const fetchReq = (body) => new Request("http://x/v1/fetch", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ url: "https://example.com/", ...body }),
});

beforeEach(() => {
  vi.clearAllMocks();
  state.combos = [];
  mocks.markAccountUnavailable.mockResolvedValue({ shouldFallback: false });
  mocks.clearAccountError.mockResolvedValue(undefined);
  mocks.searchCore.mockResolvedValue({
    success: true,
    response: Response.json({ results: [{ title: "x" }] }),
  });
  mocks.fetchCore.mockResolvedValue({
    success: true, data: { content: "halo" },
  });
  mocks.getProviderCredentials.mockResolvedValue(okCreds);
});

describe("searchViaChat enforcementModel", { timeout: 20000 }, () => {
  it("perplexity: enforcementModel=defaultModel registry, lock websearch:perplexity", async () => {
    const res = await handleSearch(searchReq({ provider: "perplexity" }));
    expect(res.status).toBe(200);
    const [providerId, , lockKey, options] =
      mocks.getProviderCredentials.mock.calls[0];
    expect(providerId).toBe("perplexity");
    expect(lockKey).toBe("websearch:perplexity");
    expect(options).toMatchObject({ enforcementModel: "sonar" });
    expect(options.disabledGateModel).toBeUndefined();
  });
  it("klien tidak bisa suntik model/enforcementModel", async () => {
    const res = await handleSearch(searchReq({
      provider: "perplexity", enforcementModel: "sonar-pro",
      provider_options: { model: "sonar-pro" },
    }));
    expect(res.status).toBe(200);
    expect(mocks.getProviderCredentials.mock.calls[0][3])
      .toMatchObject({ enforcementModel: "sonar" });
  });
  it("denied: 403 modelNotEnabled, core tidak dipanggil", async () => {
    mocks.getProviderCredentials.mockResolvedValue(denied("sonar", "perplexity"));
    const res = await handleSearch(searchReq({ provider: "perplexity" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("modelNotEnabled");
    expect(mocks.searchCore).not.toHaveBeenCalled();
  });
});

describe("dedicated search/fetch disabledGateModel", { timeout: 20000 }, () => {
  it("tavily search: disabledGateModel 'search', tanpa enforcementModel", async () => {
    const res = await handleSearch(searchReq({ provider: "tavily" }));
    expect(res.status).toBe(200);
    const [, , lockKey, options] = mocks.getProviderCredentials.mock.calls[0];
    expect(lockKey).toBe("websearch:tavily");
    expect(options).toMatchObject({ disabledGateModel: "search" });
    expect(options.enforcementModel).toBeUndefined();
  });
  it("firecrawl fetch: disabledGateModel 'fetch', lock webfetch", async () => {
    const res = await handleFetch(fetchReq({ provider: "firecrawl" }));
    expect(res.status).toBe(200);
    const [, , lockKey, options] = mocks.getProviderCredentials.mock.calls[0];
    expect(lockKey).toBe("webfetch:firecrawl");
    expect(options).toMatchObject({ disabledGateModel: "fetch" });
    expect(options.enforcementModel).toBeUndefined();
  });
  it("fetch denied: 403, core tidak dipanggil", async () => {
    mocks.getProviderCredentials.mockResolvedValue(denied("fetch", "firecrawl"));
    const res = await handleFetch(fetchReq({ provider: "firecrawl" }));
    expect(res.status).toBe(403);
    expect(mocks.fetchCore).not.toHaveBeenCalled();
  });
});

describe("noAuth + credentialFallback", { timeout: 20000 }, () => {
  it("searxng noAuth: cek disabled eksplisit sebelum bypass, denied = 403", async () => {
    mocks.getProviderCredentials.mockResolvedValue(denied("search", "searxng"));
    const res = await handleSearch(searchReq({ provider: "searxng" }));
    expect(res.status).toBe(403);
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(1);
    expect(mocks.getProviderCredentials.mock.calls[0][3])
      .toMatchObject({ disabledGateModel: "search" });
    expect(mocks.searchCore).not.toHaveBeenCalled();
  });
  it("searxng tidak disabled: bypass tetap jalan credentials null", async () => {
    mocks.getProviderCredentials.mockResolvedValue({ id: "noauth" });
    const res = await handleSearch(searchReq({ provider: "searxng" }));
    expect(res.status).toBe(200);
    expect(mocks.searchCore.mock.calls[0][0].credentials).toBeNull();
  });
  it("ollama-search disabled di asal: 403, fallback ollama tidak dicoba", async () => {
    mocks.getProviderCredentials.mockResolvedValue(
      denied("search", "ollama-search"));
    const res = await handleSearch(searchReq({ provider: "ollama-search" }));
    expect(res.status).toBe(403);
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(1);
    expect(mocks.getProviderCredentials.mock.calls[0][0]).toBe("ollama-search");
    expect(mocks.searchCore).not.toHaveBeenCalled();
  });
  it("ollama-search tanpa kredensial sendiri: fallback tetap jalan dgn gate sama", async () => {
    mocks.getProviderCredentials
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(okCreds);
    const res = await handleSearch(searchReq({ provider: "ollama-search" }));
    expect(res.status).toBe(200);
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(2);
    expect(mocks.getProviderCredentials.mock.calls[1][0]).toBe("ollama");
    expect(mocks.getProviderCredentials.mock.calls[1][3])
      .toMatchObject({ disabledGateModel: "search" });
  });
});

describe("combo webSearch denied", { timeout: 20000 }, () => {
  beforeEach(() => {
    state.combos = [{
      name: "webcombo", kind: "webSearch", models: ["tavily", "exa"],
    }];
  });
  it("anggota denied dilewati, anggota lain melayani", async () => {
    mocks.getProviderCredentials.mockImplementation(async (provider) =>
      provider === "tavily" ? denied("search", "tavily") : okCreds);
    const res = await handleSearch(searchReq({ provider: "webcombo" }));
    expect(res.status).toBe(200);
    expect(mocks.searchCore).toHaveBeenCalledTimes(1);
  });
  it("semua denied: 403 bukan 503", async () => {
    mocks.getProviderCredentials.mockImplementation(async (provider) =>
      denied("search", provider));
    const res = await handleSearch(searchReq({ provider: "webcombo" }));
    expect(res.status).toBe(403);
    expect(mocks.searchCore).not.toHaveBeenCalled();
  });
});
