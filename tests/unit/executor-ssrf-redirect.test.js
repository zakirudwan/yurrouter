// Executor redirect SSRF: hop cross-origin wajib publik, kredensial dicabut,
// same-origin privat terkonfigurasi tetap boleh, blocked tidak di-retry.
import { describe, it, expect, vi, beforeEach } from "vitest";

const fetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const { BaseExecutor } = await import("../../open-sse/executors/base.js");
const { assertPublicUrlResolved, fetchConfigured } = await import("../../src/shared/utils/ssrfGuard.js");

function res(status, location) {
  return {
    status,
    headers: { get: (n) => (n.toLowerCase() === "location" ? location || null : "") },
    body: { cancel: async () => {} },
  };
}
beforeEach(() => fetchMock.mockReset());

describe("executor redirect SSRF", () => {
  it("307 ke metadata diblokir, target tidak di-fetch, tidak retry", async () => {
    const ex = new BaseExecutor("test", { baseUrl: "https://93.184.216.34/api", retry: { 502: { attempts: 3, delayMs: 0 } } });
    fetchMock.mockResolvedValue(res(307, "http://169.254.169.254/latest/meta-data/"));
    await expect(ex.execute({ model: "m", body: {}, stream: false, credentials: { apiKey: "k" } }))
      .rejects.toThrow(/Blocked URL/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].redirect).toBe("manual");
  });

  it("cross-origin publik diikuti, kredensial dicabut", async () => {
    const ex = new BaseExecutor("test", {
      baseUrl: "https://93.184.216.34/api",
      headers: { "x-api-key": "secret", key: "secret2", "x-custom-token": "secret3", "x-session-affinity": "sess", "x-keep": "yes" },
      retry: { 502: { attempts: 0 } },
    });
    fetchMock
      .mockResolvedValueOnce(res(307, "https://93.184.216.35/api"))
      .mockResolvedValueOnce(res(200));
    const out = await ex.execute({ model: "m", body: { a: 1 }, stream: false, credentials: { apiKey: "k" } });
    expect(out.response.status).toBe(200);
    const second = fetchMock.mock.calls[1][1];
    expect(second.method).toBe("POST");
    expect(second.headers.Authorization).toBeUndefined();
    expect(second.headers["x-api-key"]).toBeUndefined();
    expect(second.headers.key).toBeUndefined();
    expect(second.headers["x-custom-token"]).toBeUndefined();
    expect(second.headers["x-session-affinity"]).toBeUndefined();
    expect(second.headers["x-keep"]).toBe("yes");
  });

  it("same-origin privat lokal diikuti, 302 POST jadi GET", async () => {
    const ex = new BaseExecutor("test", { baseUrl: "http://127.0.0.1:11434/api", retry: { 502: { attempts: 0 } } });
    fetchMock
      .mockResolvedValueOnce(res(302, "/api2"))
      .mockResolvedValueOnce(res(200));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: {} });
    expect(out.response.status).toBe(200);
    expect(fetchMock.mock.calls[1][0]).toBe("http://127.0.0.1:11434/api2");
    expect(fetchMock.mock.calls[1][1].method).toBe("GET");
    expect(fetchMock.mock.calls[1][1].body).toBeUndefined();
  });

  it("strictDns fail-closed untuk hostname tak ter-resolve", async () => {
    await expect(assertPublicUrlResolved("https://nonexistent.invalid.example/", { strictDns: true }))
      .rejects.toThrow(/Blocked URL/);
  });

  it("fetchConfigured: downgrade https->http cross-origin diblokir", async () => {
    const orig = globalThis.fetch;
    globalThis.fetch = async () => new Response(null, { status: 307, headers: { location: "http://93.184.216.35/api" } });
    try {
      await expect(fetchConfigured("https://93.184.216.34/api", { headers: { "x-custom-token": "s" } }))
        .rejects.toThrow(/downgrade/);
    } finally { globalThis.fetch = orig; }
  });

  it("fetchConfigured: header generik kredensial dicabut cross-origin", async () => {
    const orig = globalThis.fetch;
    const seen = [];
    globalThis.fetch = async (url, init) => {
      seen.push(new Headers(init.headers));
      if (seen.length === 1) return new Response(null, { status: 307, headers: { location: "https://93.184.216.35/api" } });
      return new Response("ok", { status: 200 });
    };
    try {
      const out = await fetchConfigured("https://93.184.216.34/api", {
        headers: { "x-custom-token": "s", "x-session-id": "s2", "x-keep": "yes" },
      });
      expect(out.status).toBe(200);
      expect(seen[1].get("x-custom-token")).toBeNull();
      expect(seen[1].get("x-session-id")).toBeNull();
      expect(seen[1].get("x-keep")).toBe("yes");
    } finally { globalThis.fetch = orig; }
  });

  it("executor: downgrade https->http cross-origin diblokir", async () => {
    const ex = new BaseExecutor("test", { baseUrl: "https://93.184.216.34/api", retry: { 502: { attempts: 0 } } });
    fetchMock.mockResolvedValue(res(307, "http://93.184.216.35/api"));
    await expect(ex.execute({ model: "m", body: {}, stream: false, credentials: { apiKey: "k" } }))
      .rejects.toThrow(/downgrade/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("REVISE pin executor hormati connectionNoProxy", () => {
  it("hop cross-origin yang cocok NO_PROXY koneksi = direct dipin; tak cocok = via proxy tanpa pin", async () => {
    const proxyOptions = {
      connectionProxyEnabled: true,
      connectionProxyUrl: "http://127.0.0.1:7890",
      connectionNoProxy: "93.184.216.35",
    };
    const ex = new BaseExecutor("test", { baseUrl: "https://93.184.216.34/api", retry: { 502: { attempts: 0 } } });
    fetchMock
      .mockResolvedValueOnce(res(307, "https://93.184.216.35/api"))
      .mockResolvedValueOnce(res(200));
    const out = await ex.execute({
      model: "m", body: {}, stream: false, credentials: { apiKey: "k" }, proxyOptions,
    });
    expect(out.response.status).toBe(200);
    // Hop NO_PROXY direct wajib membawa dispatcher terpin.
    expect(fetchMock.mock.calls[1][1].dispatcher).toBeTruthy();
    fetchMock.mock.calls[1][1].dispatcher.close?.().catch?.(() => {});

    fetchMock.mockReset();
    const ex2 = new BaseExecutor("test", { baseUrl: "https://93.184.216.34/api", retry: { 502: { attempts: 0 } } });
    fetchMock
      .mockResolvedValueOnce(res(307, "https://93.184.216.36/api"))
      .mockResolvedValueOnce(res(200));
    const out2 = await ex2.execute({
      model: "m", body: {}, stream: false, credentials: { apiKey: "k" }, proxyOptions,
    });
    expect(out2.response.status).toBe(200);
    // Hop via proxy koneksi: pin tidak dikomposisi (residual terdokumentasi).
    expect(fetchMock.mock.calls[1][1].dispatcher).toBeFalsy();
  });
});
