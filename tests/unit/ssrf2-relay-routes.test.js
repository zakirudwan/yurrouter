// SSRF batch 2 routes: PUT pool masking restore, headroom proxy
// strip/cap/timeout, deploy assert placeholder + masking respons.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const SECRET = "a".repeat(48);
vi.mock("@/models", () => ({
  getProxyPoolById: vi.fn(),
  updateProxyPool: vi.fn(async (id, updates) => ({ id, ...updates })),
  createProxyPool: vi.fn(async (data) => ({ id: "pool-1", ...data })),
  getProxyPools: vi.fn(async () => []),
  getProviderConnections: vi.fn(async () => []),
}));
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => true }));
vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(async () => ({ headroomUrl: "http://127.0.0.1:8787" })),
}));

const models = await import("@/models");
const detail = await import("../../src/app/api/proxy-pools/[id]/route.js");
const headroom = await import("../../src/app/api/headroom/proxy/[...path]/route.js");
const vercelDeploy = await import("../../src/app/api/proxy-pools/vercel-deploy/route.js");

const realFetch = globalThis.fetch;
beforeEach(() => vi.clearAllMocks());
afterEach(() => { globalThis.fetch = realFetch; });

function putPool(proxyUrl) {
  return detail.PUT(new Request("http://localhost/api/proxy-pools/p1", {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ proxyUrl }),
  }), { params: Promise.resolve({ id: "p1" }) });
}

describe("PUT pool relay_secret=*** restore", () => {
  beforeEach(() => {
    models.getProxyPoolById.mockResolvedValue({
      id: "p1", proxyUrl: `https://relay.example/relay?relay_secret=${SECRET}`,
    });
  });
  it("origin+path sama -> secret lama pulih, respons termasking", async () => {
    const res = await putPool("https://relay.example/relay?relay_secret=***&x=1");
    expect(res.status).toBe(200);
    expect(models.updateProxyPool.mock.calls[0][1].proxyUrl).toContain(SECRET);
    expect(JSON.stringify(await res.json())).not.toContain(SECRET);
  });
  it("beda host -> 400, tidak update", async () => {
    const res = await putPool("https://evil.example/relay?relay_secret=***");
    expect(res.status).toBe(400);
    expect(models.updateProxyPool).not.toHaveBeenCalled();
  });
  it("beda path -> 400", async () => {
    const res = await putPool("https://relay.example/other?relay_secret=***");
    expect(res.status).toBe(400);
  });
});

describe("headroom proxy", () => {
  it("strip cookie/auth/hop-by-hop, response set-cookie dibuang, signal timeout", async () => {
    let captured;
    globalThis.fetch = async (url, init) => {
      captured = { url: String(url), init };
      return new Response("ok", {
        status: 200,
        headers: [["content-type", "text/plain"], ["set-cookie", "a=1"], ["content-length", "2"]],
      });
    };
    const res = await headroom.GET(new Request("http://localhost/api/headroom/proxy/stats", {
      headers: { cookie: "s=1", authorization: "Bearer x", connection: "x-hop", "x-hop": "1", "x-keep": "y" },
    }), { params: Promise.resolve({ path: ["stats"] }) });
    expect(res.status).toBe(200);
    const sent = new Headers(captured.init.headers);
    expect(sent.get("cookie")).toBeNull();
    expect(sent.get("authorization")).toBeNull();
    expect(sent.get("x-hop")).toBeNull();
    expect(sent.get("x-keep")).toBe("y");
    expect(captured.init.signal).toBeInstanceOf(AbortSignal);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("content-length")).toBeNull();
  });
  it(">128 header -> 431 tanpa fetch; content-length >64MiB -> 413", async () => {
    let called = 0;
    globalThis.fetch = async () => { called++; return new Response("ok"); };
    const headers = {};
    for (let i = 0; i < 140; i++) headers[`x-h-${i}`] = "v";
    const res = await headroom.GET(new Request("http://localhost/api/headroom/proxy/stats", { headers }),
      { params: Promise.resolve({ path: ["stats"] }) });
    expect(res.status).toBe(431);
    const res2 = await headroom.POST(new Request("http://localhost/api/headroom/proxy/stats", {
      method: "POST", body: "x", headers: { "content-length": String(65 * 1024 * 1024) },
    }), { params: Promise.resolve({ path: ["stats"] }) });
    expect(res2.status).toBe(413);
    expect(called).toBe(0);
  });
  it("HTML dashboard >4MiB -> 502", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    globalThis.fetch = async () => new Response(new ReadableStream({
      pull(c) { if (sent >= 5) return c.close(); sent++; c.enqueue(chunk); },
    }), { status: 200, headers: { "content-type": "text/html" } });
    const res = await headroom.GET(new Request("http://localhost/api/headroom/proxy/dashboard"),
      { params: Promise.resolve({ path: ["dashboard"] }) });
    expect(res.status).toBe(502);
  });
});

describe("vercel deploy", () => {
  it("kode terupload tanpa placeholder, secret 48-hex tertanam, respons termasking", async () => {
    const uploads = [];
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes("/v13/deployments") && init?.method === "POST") {
        uploads.push(JSON.parse(init.body));
        return Response.json({ id: "d1", projectId: "p1" });
      }
      if (u.includes("/v9/projects/")) return Response.json({});
      if (u.includes("/v13/deployments/d1")) return Response.json({ readyState: "READY", url: "relay-x.vercel.app" });
      throw new Error(`unexpected ${u}`);
    };
    const res = await vercelDeploy.POST(new Request("http://localhost/api/proxy-pools/vercel-deploy", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ vercelToken: "tok", projectName: "relay-x" }),
    }));
    expect([200,201]).toContain(res.status);
    const code = uploads[0].files.find((f) => f.file === "api/relay.js").data;
    expect(code).not.toContain("__RELAY_SECRET__");
    expect(code).toMatch(/const __secret = "[0-9a-f]{48}"/);
    expect(code).toContain("crypto.subtle.digest");
    const body = await res.json();
    expect(body.proxyPool.proxyUrl).toContain("relay_secret=***");
    expect(models.createProxyPool.mock.calls[0][0].proxyUrl).toMatch(/relay_secret=[0-9a-f]{48}/);
  });
});

describe("REVISE PUT pool userinfo termasking round-trip", () => {
  function putBody(body) {
    return detail.PUT(new Request("http://localhost/api/proxy-pools/p1", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }), { params: Promise.resolve({ id: "p1" }) });
  }
  beforeEach(() => {
    models.getProxyPoolById.mockResolvedValue({
      id: "p1", name: "Lama",
      proxyUrl: `https://proxyuser:proxypass@relay.example/relay?relay_secret=${SECRET}`,
    });
  });
  it("edit nama saja dengan URL termasking: userinfo + secret utuh", async () => {
    const res = await putBody({
      name: "Baru",
      proxyUrl: "https://***@relay.example/relay?relay_secret=***",
    });
    expect(res.status).toBe(200);
    const updates = models.updateProxyPool.mock.calls[0][1];
    expect(updates.name).toBe("Baru");
    expect(updates.proxyUrl).toContain("proxyuser:proxypass@relay.example/relay");
    expect(updates.proxyUrl).toContain(SECRET);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain("proxypass");
    expect(text).not.toContain(SECRET);
  });
  it("userinfo termasking saja (tanpa relay_secret) origin+path sama pulih", async () => {
    const res = await putBody({ proxyUrl: "https://***@relay.example/relay" });
    expect(res.status).toBe(200);
    expect(models.updateProxyPool.mock.calls[0][1].proxyUrl)
      .toContain("proxyuser:proxypass@relay.example/relay");
  });
  it("userinfo termasking beda host -> 400, tidak update", async () => {
    const res = await putBody({ proxyUrl: "https://***@evil.example/relay?relay_secret=***" });
    expect(res.status).toBe(400);
    expect(models.updateProxyPool).not.toHaveBeenCalled();
  });
  it("userinfo termasking beda path -> 400, tidak update", async () => {
    const res = await putBody({ proxyUrl: "https://***@relay.example/other" });
    expect(res.status).toBe(400);
    expect(models.updateProxyPool).not.toHaveBeenCalled();
  });
  it("userinfo termasking tapi pool lama tanpa userinfo -> 400", async () => {
    models.getProxyPoolById.mockResolvedValue({
      id: "p1", proxyUrl: `https://relay.example/relay?relay_secret=${SECRET}`,
    });
    const res = await putBody({ proxyUrl: "https://***@relay.example/relay" });
    expect(res.status).toBe(400);
    expect(models.updateProxyPool).not.toHaveBeenCalled();
  });
  it("userinfo eksplisit baru tetap dipakai apa adanya", async () => {
    const res = await putBody({ proxyUrl: "https://newuser:newpass@relay.example/relay" });
    expect(res.status).toBe(200);
    expect(models.updateProxyPool.mock.calls[0][1].proxyUrl)
      .toContain("newuser:newpass@relay.example/relay");
  });
});

describe("REVISE headroom cap sebelum strip", () => {
  it(">128 header yang semuanya akan di-strip tetap 431 tanpa fetch", async () => {
    let called = 0;
    globalThis.fetch = async () => { called++; return new Response("ok"); };
    const headers = {};
    for (let i = 0; i < 140; i++) headers[`x-forwarded-h-${i}`] = "v";
    const res = await headroom.GET(new Request("http://localhost/api/headroom/proxy/stats", { headers }),
      { params: Promise.resolve({ path: ["stats"] }) });
    expect(res.status).toBe(431);
    expect(called).toBe(0);
  });
});
