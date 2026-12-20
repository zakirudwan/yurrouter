// SSRF3 C testUtils P1: webIdentity guard, Cline, BFL, UC, GitLab,
// cap body probe, redirect credential body.
import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("node:dns", () => ({
  default: {
    promises: { lookup: async () => [{ address: "93.184.216.34", family: 4 }] },
    lookup: (host, opts, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }]),
  },
}));
const httpsCtl = vi.hoisted(() => ({ handler: null }));
vi.mock("node:https", async () => {
  const { EventEmitter } = await import("node:events");
  return { default: { request: (opts, cb) => {
    const req = new EventEmitter();
    req.end = () => httpsCtl.handler?.(opts, cb, req);
    req.setTimeout = () => {};
    req.destroy = (e) => { if (e) req.emit("error", e); };
    return req;
  } } };
});
vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: vi.fn(), updateProviderConnection: vi.fn(),
}));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: vi.fn() }));
vi.mock("@/lib/network/proxyTest", () => ({ testProxyUrl: vi.fn() }));

const testUtils = await import("../../src/app/api/providers/[id]/test/testUtils.js");
const { fetchWebIdentity } = await import("../../open-sse/services/webIdentity.js");
const bfl = (await import("../../open-sse/handlers/imageProviders/blackForestLabs.js")).default;
const gitlab = (await import("../../src/lib/oauth/providers/gitlab.js")).default;
const { setRawFetchForTests } = await import("../../open-sse/utils/proxyFetch.js");

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; setRawFetchForTests(null); vi.restoreAllMocks(); });

describe("testUtils cap + redirect credential body", () => {
  it("cap body streaming probe: lewat maxResponseBytes cancel + error", async () => {
    let cancelled = false; let i = 0;
    const body = new ReadableStream({
      pull(c) { if (i++ < 3) c.enqueue(new Uint8Array(10)); else c.close(); },
      cancel() { cancelled = true; },
    });
    globalThis.fetch = vi.fn(async () => new Response(body, { status: 200 }));
    const res = await testUtils.fetchWithConnectionProxy(
      "https://api.example.com/models", { maxResponseBytes: 15 }, null, false);
    await expect(res.text()).rejects.toThrow(/too large/);
    expect(cancelled).toBe(true);
  });
  it("307 cross-origin body kredensial ditolak, hop kedua tidak di-fetch", async () => {
    globalThis.fetch = vi.fn(async () => new Response(null, {
      status: 307, headers: { location: "https://93.184.216.35/x" },
    }));
    await expect(testUtils.fetchWithConnectionProxy("https://api.example.com/x", {
      method: "POST", headers: { Authorization: "Bearer k" },
      body: JSON.stringify({ api_key: "k" }),
    }, null, false)).rejects.toThrow(/Blocked URL/);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
  it("Cline probe: proxy diteruskan + signal timeout", async () => {
    const raw = vi.fn(async () => new Response("{}", { status: 200 }));
    setRawFetchForTests(raw);
    expect(typeof testUtils.probeClineAccessToken).toBe("function");
    const res = await testUtils.probeClineAccessToken("tok",
      { connectionProxyEnabled: true, connectionProxyUrl: "http://127.0.0.1:7890", connectionNoProxy: "" }, false);
    expect(res.status).toBe(200);
    expect(raw).toHaveBeenCalledTimes(1);
    expect(raw.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(raw.mock.calls[0][1].dispatcher?.constructor?.name).toBe("ProxyAgent");
  });
});

describe("webIdentity jalur guard", () => {
  it("redirect cross-origin: cookie dicabut di hop kedua", async () => {
    const seen = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      seen.push({ url: String(url), headers: new Headers(init.headers), redirect: init.redirect });
      if (seen.length === 1) return new Response(null, {
        status: 302, headers: { location: "https://93.184.216.35/session" },
      });
      return new Response(JSON.stringify({ user: { email: "a@b.c" } }), { status: 200 });
    });
    const out = await fetchWebIdentity("chatgpt-web", "__Secure-next-auth.session-token=abc",
      { effectiveProxy: null, localCaller: false });
    expect(out.status).toBe("valid");
    expect(seen[0].headers.get("cookie")).toContain("abc");
    expect(seen[1].headers.get("cookie")).toBeNull();
    expect(seen[0].redirect).toBe("manual");
  });
  it("proxy diteruskan ke probe identity", async () => {
    const raw = vi.fn(async () => new Response(
      JSON.stringify({ user: { email: "a@b.c" } }), { status: 200 }));
    setRawFetchForTests(raw);
    const out = await fetchWebIdentity("chatgpt-web", "__Secure-next-auth.session-token=abc", {
      effectiveProxy: { connectionProxyEnabled: true, connectionProxyUrl: "http://127.0.0.1:7890", connectionNoProxy: "" },
      localCaller: false,
    });
    expect(out.status).toBe("valid");
    expect(raw.mock.calls[0][1].dispatcher?.constructor?.name).toBe("ProxyAgent");
  });
});

describe("BFL polling_url fetchPublic", () => {
  it("polling_url privat diblokir tanpa fetch", async () => {
    globalThis.fetch = vi.fn(async () => new Response("{}"));
    const submit = new Response(JSON.stringify({ polling_url: "http://169.254.169.254/poll" }), { status: 200 });
    await expect(bfl.parseResponse(submit, { headers: { "x-key": "k" } }))
      .rejects.toThrow(/Blocked URL/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("x-key hanya ke host BFL sama; host lain tanpa x-key", async () => {
    const seen = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      seen.push({ url: String(url), headers: new Headers(init.headers) });
      return new Response(JSON.stringify({ status: "Ready", result: { sample: "https://cdn.example.com/a.png" } }), { status: 200 });
    });
    const submit = new Response(JSON.stringify({ polling_url: "https://93.184.216.35/poll" }), { status: 200 });
    await bfl.parseResponse(submit, { headers: { "x-key": "secret-key" } });
    expect(seen[0].headers.get("x-key")).toBeNull();
  }, 10000);
});

describe("GitLab exchange fetcher ter-thread", () => {
  it("fetcher meta dipakai untuk token + userinfo, cap/timeout diteruskan", async () => {
    const calls = [];
    const fetcher = async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).includes("/oauth/token")) {
        return new Response(JSON.stringify({ access_token: "at" }), { status: 200 });
      }
      return new Response(JSON.stringify({ username: "u" }), { status: 200 });
    };
    const cfg = { defaultBaseUrl: "https://gitlab.example.com", tokenUrlPath: "/oauth/token", userInfoUrlPath: "/api/v4/user" };
    const out = await gitlab.exchangeToken(cfg, "code", "https://app/cb", "verifier", "state",
      { baseUrl: "https://gitlab.example.com", clientId: "cid", fetcher });
    expect(out.access_token).toBe("at");
    expect(calls).toHaveLength(2);
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("SSRF3 revise p1", () => {
  it("P2-8 BFL x-key hanya https scheme sama base: polling http host sama tanpa x-key", async () => {
    const seen = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      seen.push({ url: String(url), headers: new Headers(init.headers) });
      return new Response(JSON.stringify({ status: "Ready", result: {} }), { status: 200 });
    });
    // BASE_URL BFL https://api.bfl.ai (registry) — polling http host sama.
    const submit = new Response(JSON.stringify({ polling_url: "http://api.bfl.ai/poll" }), { status: 200 });
    await bfl.parseResponse(submit, { headers: { "x-key": "secret-key" } });
    expect(seen[0].headers.get("x-key")).toBeNull();
  }, 10000);
  it("P1-2 Gemini cap >2MiB settle (tidak hang): status 0 error cap", async () => {
    const { EventEmitter } = await import("node:events");
    httpsCtl.handler = (opts, cb) => {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.setEncoding = () => {};
      res.destroy = () => { res.emit("aborted"); res.emit("close"); };
      cb(res);
      const chunk = "x".repeat(1024 * 1024);
      res.emit("data", chunk); res.emit("data", chunk); res.emit("data", chunk);
    };
    try {
      const out = await Promise.race([
        fetchWebIdentity("gemini-web", "__Secure-1PSID=abc", { effectiveProxy: null, localCaller: false }),
        new Promise((r) => setTimeout(() => r({ status: "HANG" }), 3000)),
      ]);
      expect(out.status).toBe("unknown");
      expect(out.error || "").toMatch(/too large|cap|exceeds/i);
    } finally { httpsCtl.handler = null; }
  }, 10000);
  it("P1-2 Gemini destroy(error) + close tanpa end settle", async () => {
    const { EventEmitter } = await import("node:events");
    httpsCtl.handler = (opts, cb) => {
      const res = new EventEmitter();
      res.statusCode = 200; res.setEncoding = () => {};
      res.destroy = (e) => { if (e) res.emit("error", e); res.emit("close"); };
      cb(res);
      res.destroy(new Error("socket reset"));
    };
    try {
      const out = await Promise.race([
        fetchWebIdentity("gemini-web", "__Secure-1PSID=abc", { effectiveProxy: null, localCaller: false }),
        new Promise((r) => setTimeout(() => r({ status: "HANG" }), 3000)),
      ]);
      expect(out.status).toBe("unknown");
    } finally { httpsCtl.handler = null; }
  }, 10000);
  it("P3 Cline redirect Blocked: valid false + error Blocked, bukan throw/token-invalid", async () => {
    globalThis.fetch = vi.fn(async () => new Response(null, {
      status: 302, headers: { location: "http://169.254.169.254/latest" },
    }));
    const localDb = await import("@/lib/localDb");
    const connProxy = await import("@/lib/network/connectionProxy");
    localDb.getProviderConnectionById.mockResolvedValue({
      id: "c1", provider: "cline", authType: "oauth",
      accessToken: "tok", refreshToken: "rt", providerSpecificData: {},
    });
    localDb.updateProviderConnection.mockResolvedValue({});
    connProxy.resolveConnectionProxyConfig.mockResolvedValue({
      connectionProxyEnabled: false, connectionProxyUrl: "", connectionNoProxy: "", strictProxy: false,
    });
    const out = await testUtils.testSingleConnection("c1", { localCaller: false })
      .catch((e) => ({ threw: e.message }));
    expect(out.threw).toBeUndefined();
    expect(out.valid).toBe(false);
    expect(out.error).toMatch(/Blocked URL/);
  });
  it("P1-4 testUtils strict+poolId tanpa proxy resolve: throw bentuk persis, nol fetch direct", async () => {
    globalThis.fetch = vi.fn(async () => new Response("{}"));
    const err = await testUtils.fetchWithConnectionProxy("https://api.example.com/x", {}, {
      connectionProxyEnabled: false, connectionProxyUrl: "", strictProxy: true, proxyPoolId: "pool1",
    }, false).catch((e) => e);
    expect(err.message).toBe("[ProxyFetch] Proxy required but none resolved (strictProxy=true)");
    expect(err.nonRetryable).toBe(true);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("P1-4 webIdentity strict+poolId tanpa proxy: unknown, nol fetch direct", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ user: { email: "a@b.c" } })));
    const out = await fetchWebIdentity("chatgpt-web", "__Secure-next-auth.session-token=<redacted>", {
      effectiveProxy: { connectionProxyEnabled: false, connectionProxyUrl: "", strictProxy: true, proxyPoolId: "pool1" },
      localCaller: false,
    });
    expect(out.status).toBe("unknown");
    expect(out.error || "").toMatch(/strictProxy/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("UC signed_url privat/metadata diblokir fetchPublic, PUT tidak jalan", async () => {
    const { UcWebExecutor } = await import("../../open-sse/executors/uc-web.js");
    const jwt = `h.${Buffer.from(JSON.stringify({ uid: "u1" })).toString("base64url")}.s`;
    const clientJwt = `h.${Buffer.from(JSON.stringify({ sid: "sid1" })).toString("base64url")}.s`;
    const calls = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      calls.push(String(url));
      if (String(url).includes("/tokens")) return new Response(JSON.stringify({ jwt }), { status: 200 });
      if (String(url).includes("generate-signed-url")) {
        return new Response(JSON.stringify({ signed_url: "http://169.254.169.254/put", blob_name: "b" }), { status: 200 });
      }
      return new Response("ok", { status: 200 });
    });
    setRawFetchForTests((...args) => globalThis.fetch(...args));
    const ex = new UcWebExecutor();
    const err = await ex.generateMedia({
      prompt: "p", kind: "video", model: "wan-2.6", images: ["data:image/png;base64,iVBORw0KGgo="],
      credentials: { apiKey: `__client=${clientJwt}` },
    }).catch((e) => e);
    expect(err.message).toMatch(/Blocked URL/);
    expect(calls.some((u) => u.includes("169.254"))).toBe(false);
  });
  it("UC signed_url publik sah: PUT jalan tanpa header kredensial", async () => {
    const { UcWebExecutor } = await import("../../open-sse/executors/uc-web.js");
    const jwt = `h.${Buffer.from(JSON.stringify({ uid: "u1" })).toString("base64url")}.s`;
    const clientJwt = `h.${Buffer.from(JSON.stringify({ sid: "sid1" })).toString("base64url")}.s`;
    const seen = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      seen.push({ url: String(url), init });
      if (String(url).includes("/tokens")) return new Response(JSON.stringify({ jwt }), { status: 200 });
      if (String(url).includes("generate-signed-url")) {
        return new Response(JSON.stringify({ signed_url: "https://93.184.216.34/put?sig=x", blob_name: "b" }), { status: 200 });
      }
      if (String(url).includes("/put")) return new Response("", { status: 200 });
      if (String(url).includes("image_to_video")) {
        return new Response(JSON.stringify({ url: "https://93.184.216.34/result.png", timeout_seconds: 1 }), { status: 200 });
      }
      return new Response("img", { status: 200, headers: { "content-type": "image/png" } });
    });
    setRawFetchForTests((...args) => globalThis.fetch(...args));
    const ex = new UcWebExecutor();
    const out = await ex.generateMedia({
      prompt: "p", kind: "video", model: "wan-2.6", images: ["data:image/png;base64,iVBORw0KGgo="],
      credentials: { apiKey: `__client=${clientJwt}` },
    }).catch((e) => e);
    // pollResultUrl interval 5s: generateMedia mungkin masih polling —
    // yang diuji PUT-nya; bila timeout poll, PUT tetap terbukti jalan.
    const put = seen.find((s) => s.url.includes("/put"));
    expect(put).toBeTruthy();
    expect(put.init.method).toBe("PUT");
    expect(new Headers(put.init.headers).get("authorization")).toBeNull();
    expect(out).toBeTruthy();
  }, 20000);
});
