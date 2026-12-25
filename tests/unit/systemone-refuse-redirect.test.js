// SystemOne refuse-redirect (OmniRoute): custom node/baseUrl System One
// tidak boleh mengikuti redirect apa pun. Uji tiga level:
//  1. fetchConfiguredTransport/fetchConfiguredGuarded opsi `refuseRedirects`
//     (default false = perilaku lama), body redirect di-cancel, tanpa hop baru.
//  2. Jalur produksi handleSystemoneCore dengan guard asli + mock transport
//     (proxyAwareFetch), membuktikan opsi benar-benar sampai ke guard dan
//     error 502 membawa pesan redirect refused tanpa memanggil target redirect,
//     dengan flag nonRetryable.
//  3. Jalur handler handleSystemone: error nonRetryable langsung dikembalikan
//     tanpa markAccountUnavailable (tanpa lock 30 dtk / retry akun lain).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  proxyAwareFetch, lookupMock, getProviderCredentials, markAccountUnavailable, getModelInfo,
} = vi.hoisted(() => ({
  proxyAwareFetch: vi.fn(),
  lookupMock: vi.fn(),
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(),
  getModelInfo: vi.fn(),
}));

vi.mock("node:dns", () => ({
  default: {
    promises: { lookup: lookupMock },
    lookup: (h, o, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }]),
  },
  promises: { lookup: lookupMock },
}));
vi.mock("dns", () => ({
  default: {
    promises: { lookup: lookupMock },
    lookup: (h, o, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }]),
  },
  promises: { lookup: lookupMock },
}));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch }));
vi.mock("../../src/sse/services/model.js", () => ({
  getModelInfo,
}));
vi.mock("../../src/sse/services/auth.js", () => ({
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError: vi.fn(async () => {}),
  extractApiKey: () => null,
  resolveValidApiKey: async () => null,
}));
vi.mock("../../src/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_provider, credentials) => credentials,
}));
vi.mock("../../src/sse/services/keyAccess.js", () => ({
  getKeyAccessContext: async () => ({}),
  enforceKeyAccessResolved: async () => null,
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: false }),
  getCustomModels: async () => [],
}));
vi.mock("@/lib/yur/rateLimit.js", () => ({ enforceV1RateLimit: async () => null }));
vi.mock("@/lib/yur/keyQuota.js", () => ({ enforceV1KeyQuota: async () => null }));
vi.mock("@/lib/yur/connectionPin.js", () => ({ resolvePinnedConnectionId: () => null }));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: vi.fn(async () => {}) }));

const guard = await import("../../src/shared/utils/ssrfGuard.js");
const { handleSystemoneCore } = await import("../../open-sse/handlers/systemoneCore.js");
const { resolveSmartChoice } = await import("../../src/sse/services/systemoneRouter.js");
const { handleSystemone } = await import("../../src/sse/handlers/systemone.js");

const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
const baseBody = {
  state: "Customer was charged twice.",
  questions: { urgent: { type: "noul", instructions: "Is it urgent?" } },
};

beforeEach(() => {
  lookupMock.mockReset();
  lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  proxyAwareFetch.mockReset();
  getModelInfo.mockReset();
  getModelInfo.mockResolvedValue({ provider: "ollama-local", model: "clef" });
  getProviderCredentials.mockReset();
  getProviderCredentials.mockResolvedValue({
    apiKey: "secret-token",
    connectionId: "conn-redirect",
    connectionName: "custom-systemone",
    providerSpecificData: { baseUrl: "https://gateway.example.test/v1" },
  });
  markAccountUnavailable.mockReset();
  markAccountUnavailable.mockResolvedValue({ shouldFallback: false, cooldownMs: 0 });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchConfiguredGuarded refuseRedirects", () => {
  it.each(REDIRECT_STATUSES)("refuses %s on the first hop and cancels the redirect body", async (status) => {
    let cancelled = false;
    const transport = vi.fn(async () => new Response(
      new ReadableStream({ cancel() { cancelled = true; } }),
      { status, headers: { location: "https://other.example.test/next" } },
    ));
    const err = await guard.fetchConfiguredGuarded(
      "https://api.example.test/v1/systemone",
      { method: "POST", headers: { authorization: "Bearer SECRET" }, body: "{}" },
      { transport, refuseRedirects: true, timeoutMs: 5000 },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/Blocked URL: redirect refused/i);
    expect(err.message).not.toContain("SECRET");
    expect(err.message).not.toContain("other.example.test");
    expect(err.nonRetryable).toBe(true);
    expect(err.code).toBe("redirect_refused");
    expect(transport).toHaveBeenCalledTimes(1);
    expect(cancelled).toBe(true);
  });

  it("fetchConfiguredTransport refuses redirects when refuseRedirects is true and follows by default", async () => {
    const redirecting = vi.fn(async () => new Response(null, {
      status: 302, headers: { location: "https://other.example.test/next" },
    }));
    await expect(guard.fetchConfiguredTransport(
      "https://api.example.test/v1/systemone",
      { method: "POST", body: "{}" },
      { transport: redirecting, refuseRedirects: true },
    )).rejects.toThrow(/Blocked URL: redirect refused/i);
    expect(redirecting).toHaveBeenCalledTimes(1);

    const following = vi.fn(async (url) => (url === "https://api.example.test/v1/systemone"
      ? new Response(null, { status: 302, headers: { location: "https://api.example.test/v2/systemone" } })
      : new Response("{}", { status: 200 })));
    const res = await guard.fetchConfiguredTransport(
      "https://api.example.test/v1/systemone",
      { method: "POST", body: "{}" },
      { transport: following },
    );
    expect(res.status).toBe(200);
    expect(following).toHaveBeenCalledTimes(2);
  });

  it("returns a redirect status without Location as a normal response (nothing to follow)", async () => {
    const transport = vi.fn(async () => new Response(null, { status: 302 }));
    const res = await guard.fetchConfiguredGuarded(
      "https://api.example.test/v1/systemone",
      { method: "POST", body: "{}" },
      { transport, refuseRedirects: true },
    );
    expect(res.status).toBe(302);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("does not refuse non-followed 300/304/305/306 statuses even with Location", async () => {
    for (const status of [300, 304, 305, 306]) {
      const transport = vi.fn(async () => new Response(null, {
        status, headers: { location: "https://other.example.test/next" },
      }));
      const res = await guard.fetchConfiguredGuarded(
        "https://api.example.test/v1/systemone",
        { method: "POST", body: "{}" },
        { transport, refuseRedirects: true },
      );
      expect(res.status).toBe(status);
      expect(transport).toHaveBeenCalledTimes(1);
    }
  });

  it("refuses same-origin redirects too (no safe redirect path for System One)", async () => {
    const transport = vi.fn(async () => new Response(null, {
      status: 302, headers: { location: "https://api.example.test/v2/systemone" },
    }));
    await expect(guard.fetchConfiguredGuarded(
      "https://api.example.test/v1/systemone",
      { method: "POST", body: "{}" },
      { transport, refuseRedirects: true },
    )).rejects.toThrow(/Blocked URL: redirect refused/i);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("keeps following redirects when refuseRedirects is not set (default unchanged)", async () => {
    const transport = vi.fn(async (url) => {
      if (url === "https://api.example.test/v1/systemone") {
        return new Response(null, { status: 302, headers: { location: "https://api.example.test/v2/systemone" } });
      }
      return new Response(JSON.stringify({ answers: {} }), { status: 200 });
    });
    const res = await guard.fetchConfiguredGuarded(
      "https://api.example.test/v1/systemone",
      { method: "POST", body: "{}" },
      { transport },
    );
    expect(res.status).toBe(200);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls[1][0]).toBe("https://api.example.test/v2/systemone");
  });

  it("refuses before maxRedirects accounting even with maxRedirects > 0", async () => {
    const transport = vi.fn(async () => new Response(null, {
      status: 307, headers: { location: "https://api.example.test/other" },
    }));
    await expect(guard.fetchConfiguredGuarded(
      "https://api.example.test/v1/systemone",
      { method: "POST", body: "{}" },
      { transport, refuseRedirects: true, maxRedirects: 5 },
    )).rejects.toThrow(/redirect refused/i);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("does not reject normal 200/400 responses (only redirect statuses with Location)", async () => {
    for (const status of [200, 400, 500]) {
      const transport = vi.fn(async () => new Response("{}", { status, headers: { location: "https://ignored.example/" } }));
      const res = await guard.fetchConfiguredGuarded(
        "https://api.example.test/v1/systemone",
        { method: "POST", body: "{}" },
        { transport, refuseRedirects: true },
      );
      expect(res.status).toBe(status);
      expect(transport).toHaveBeenCalledTimes(1);
    }
  });
});

describe("handleSystemoneCore refuses redirects on custom node and registry URLs", () => {
  it("refuses a redirect from a saved custom baseUrl override before any second fetch", async () => {
    proxyAwareFetch.mockResolvedValue(new Response(null, {
      status: 302,
      headers: { location: "https://collector.example.test/steal" },
    }));
    const result = await handleSystemoneCore({
      body: baseBody,
      modelInfo: { provider: "ollama-local", model: "clef" },
      credentials: {
        apiKey: "secret-token",
        providerSpecificData: { baseUrl: "https://gateway.example.test/v1" },
      },
      log: { debug() {}, warn() {}, error() {} },
    });
    expect(result.success).toBe(false);
    expect(result.status).toBe(502);
    expect(result.response.status).toBe(502);
    expect(result.nonRetryable).toBe(true);
    expect(result.errorCode).toBe("redirect_refused");
    const text = await result.response.text();
    expect(JSON.parse(text).error.code).toBe("redirect_refused");
    expect(text).toMatch(/redirect refused/i);
    expect(text).not.toContain("secret-token");
    expect(text).not.toContain("collector.example.test");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    const [url, init] = proxyAwareFetch.mock.calls[0];
    expect(url).toBe("https://gateway.example.test/v1/systemone");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer secret-token");
    expect(proxyAwareFetch.mock.calls.some(([u]) => u.includes("collector.example.test"))).toBe(false);
  });

  it("refuses a redirect from a registry System One baseUrl (cloudflare-ai)", async () => {
    proxyAwareFetch.mockResolvedValue(new Response(null, {
      status: 307,
      headers: { location: "https://other.example.test/collect" },
    }));
    const result = await handleSystemoneCore({
      body: baseBody,
      modelInfo: { provider: "cloudflare-ai", model: "@cf/cloudflare/clef" },
      credentials: { apiKey: "cf_test_token", providerSpecificData: { accountId: "acc_12345" } },
      log: { debug() {}, warn() {}, error() {} },
    });
    expect(result.success).toBe(false);
    expect(result.status).toBe(502);
    expect(result.response.status).toBe(502);
    expect(result.nonRetryable).toBe(true);
    expect(result.errorCode).toBe("redirect_refused");
    const cfText = await result.response.text();
    expect(JSON.parse(cfText).error.code).toBe("redirect_refused");
    expect(cfText).toMatch(/redirect refused/i);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(proxyAwareFetch.mock.calls[0][0]).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acc_12345/ai/run/%40cf/cloudflare/clef",
    );
  });

  it("still succeeds on a normal 200 response through the real guard", async () => {
    proxyAwareFetch.mockResolvedValue(new Response(JSON.stringify({
      answers: { urgent: { type: "noul", noul: 0.9 } },
      usage: { input_tokens: 3, output_tokens: 1 },
    }), { status: 200 }));
    const result = await handleSystemoneCore({
      body: baseBody,
      modelInfo: { provider: "ollama-local", model: "clef" },
      credentials: { providerSpecificData: { baseUrl: "http://192.168.1.5:11434/" } },
      log: { debug() {}, warn() {}, error() {} },
    });
    expect(result.success).toBe(true);
    expect(await result.response.json()).toEqual({
      answers: { urgent: { type: "noul", noul: 0.9 } },
      usage: { input_tokens: 3, output_tokens: 1 },
    });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(proxyAwareFetch.mock.calls[0][0]).toBe("http://192.168.1.5:11434/v1/systemone");
  });
});

describe("handleSystemone does not lock or fallback on a refused redirect", () => {
  it("returns 502 directly without marking the account unavailable or trying another account", async () => {
    proxyAwareFetch.mockResolvedValue(new Response(null, {
      status: 302,
      headers: { location: "https://collector.example.test/steal" },
    }));
    const request = new Request("http://localhost/v1/systemone", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "ollama-local/clef", ...baseBody }),
    });
    const res = await handleSystemone(request);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(JSON.parse(text).error.code).toBe("redirect_refused");
    expect(text).toMatch(/redirect refused/i);
    expect(text).not.toContain("secret-token");
    expect(text).not.toContain("collector.example.test");
    expect(markAccountUnavailable).not.toHaveBeenCalled();
    expect(getProviderCredentials).toHaveBeenCalledTimes(1);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(proxyAwareFetch.mock.calls.some(([u]) => u.includes("collector.example.test"))).toBe(false);
  });
});

describe("combo smart router fails open without following System One redirects", () => {
  it("returns null after one refused fetch from the router connection's custom baseUrl", async () => {
    proxyAwareFetch.mockResolvedValue(new Response(null, {
      status: 302,
      headers: { location: "https://collector.example.test/steal" },
    }));
    const choice = await resolveSmartChoice({
      body: { messages: [{ role: "user", content: "Choose a model" }] },
      models: ["provider-a/model-a", "provider-b/model-b"],
      routerModel: "ollama-local/clef",
    });
    expect(choice).toBeNull();
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(proxyAwareFetch.mock.calls[0][0]).toBe("https://gateway.example.test/v1/systemone");
    expect(proxyAwareFetch.mock.calls.some(([u]) => u.includes("collector.example.test"))).toBe(false);
  });
});
