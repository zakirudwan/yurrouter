// SSRF3 revise routes: connectionProxy error return intended (P1-4),
// proxy pool userinfo remote (P2-11).
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:dns", () => ({
  default: {
    promises: { lookup: async () => [{ address: "93.184.216.34", family: 4 }] },
    lookup: (host, opts, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }]),
  },
}));
const models = vi.hoisted(() => ({
  getProxyPoolById: vi.fn(), createProxyPool: vi.fn(), getProviderConnections: vi.fn(),
  getProxyPools: vi.fn(), updateProxyPool: vi.fn(), deleteProxyPool: vi.fn(),
}));
vi.mock("@/models", () => models);
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => false }));

const { resolveConnectionProxyConfig } = await import("../../src/lib/network/connectionProxy.js");
const poolsRoute = await import("../../src/app/api/proxy-pools/route.js");
const poolRoute = await import("../../src/app/api/proxy-pools/[id]/route.js");
const { proxyAwareFetch, setRawFetchForTests } = await import("../../open-sse/utils/proxyFetch.js");

const req = (body) => ({
  url: "https://dashboard.example.com/api/proxy-pools",
  headers: new Headers(),
  json: async () => body,
});
beforeEach(() => { vi.clearAllMocks(); setRawFetchForTests(null); });

describe("P1-4 connectionProxy error return tetap intended", () => {
  it("getProxyPoolById throw: proxyPoolId dipertahankan + strictProxy fail-closed bentuk persis", async () => {
    models.getProxyPoolById.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const out = await resolveConnectionProxyConfig({ proxyPoolId: "pool1" });
    expect(out).toEqual({
      source: "error",
      proxyPoolId: "pool1",
      proxyPool: null,
      connectionProxyEnabled: false,
      connectionProxyUrl: "",
      connectionNoProxy: "",
      strictProxy: true,
    });
    // Bentuk itu masuk proxyFetch = intended, throw persis, nol direct.
    const raw = vi.fn(async () => new Response("ok"));
    setRawFetchForTests(raw);
    const err = await proxyAwareFetch("https://api.example.com/", {}, out).catch((e) => e);
    expect(err.message).toBe("[ProxyFetch] Proxy required but none resolved (strictProxy=true)");
    expect(err.nonRetryable).toBe(true);
    expect(raw).not.toHaveBeenCalled();
  });
  it("pool strict tidak usable: strict+poolId dipertahankan (intended)", async () => {
    models.getProxyPoolById.mockResolvedValue({
      id: "pool1", isActive: false, proxyUrl: "http://127.0.0.1:7890", strictProxy: true, type: "http",
    });
    const out = await resolveConnectionProxyConfig({ proxyPoolId: "pool1" });
    expect(out.strictProxy).toBe(true);
    expect(out.proxyPoolId).toBe("pool1");
    const raw = vi.fn(async () => new Response("ok"));
    setRawFetchForTests(raw);
    const err = await proxyAwareFetch("https://api.example.com/", {}, out).catch((e) => e);
    expect(err.message).toBe("[ProxyFetch] Proxy required but none resolved (strictProxy=true)");
    expect(raw).not.toHaveBeenCalled();
  });
  it("tanpa poolId error legacy: strict tetap false (Qoder/tanpa proxy tidak patah)", async () => {
    const out = await resolveConnectionProxyConfig({});
    expect(out.strictProxy).toBe(false);
    expect(out.proxyPoolId).toBeNull();
  });
});

describe("P2-11 userinfo URL proxy pool remote", () => {
  it("POST remote pool http userinfo sah diterima (proxy, bukan target)", async () => {
    models.createProxyPool.mockImplementation(async (input) => ({ id: "p1", ...input }));
    const res = await poolsRoute.POST(req({
      name: "auth-proxy", proxyUrl: "http://user:secret@93.184.216.34:8080", type: "http",
    }));
    expect(res.status).toBe(201);
    expect(models.createProxyPool).toHaveBeenCalledWith(expect.objectContaining({
      proxyUrl: "http://user:secret@93.184.216.34:8080",
    }));
  });
  it("POST remote pool socks5 userinfo sah diterima", async () => {
    models.createProxyPool.mockImplementation(async (input) => ({ id: "p1", ...input }));
    const res = await poolsRoute.POST(req({
      name: "socks-proxy", proxyUrl: "socks5://user:secret@93.184.216.34:1080", type: "http",
    }));
    expect(res.status).toBe(201);
  });
  it("POST remote pool relay userinfo tetap ditolak", async () => {
    const res = await poolsRoute.POST(req({
      name: "relay", proxyUrl: "https://user:secret@relay.example.com/", type: "vercel",
    }));
    expect(res.status).toBe(400);
    expect(models.createProxyPool).not.toHaveBeenCalled();
  });
  it("POST remote pool proxy metadata/privat tetap ditolak walau userinfo", async () => {
    for (const proxyUrl of [
      "http://user:secret@169.254.169.254:8080",
      "http://user:secret@192.168.1.5:8080",
      "http://user:secret@100.100.100.200:8080",
    ]) {
      const res = await poolsRoute.POST(req({ name: "x", proxyUrl, type: "http" }));
      expect(res.status, proxyUrl).toBe(400);
    }
    expect(models.createProxyPool).not.toHaveBeenCalled();
  });
  it("PUT remote pool http userinfo sah diterima; relay existing userinfo ditolak", async () => {
    models.getProxyPoolById.mockResolvedValue({
      id: "p1", name: "a", proxyUrl: "http://93.184.216.34:8080", type: "http",
    });
    models.updateProxyPool.mockImplementation(async (id, updates) => ({ id, ...updates }));
    const res = await poolRoute.PUT(
      req({ proxyUrl: "http://user:secret@93.184.216.35:8080" }), { params: { id: "p1" } });
    expect(res.status).toBe(200);

    models.getProxyPoolById.mockResolvedValue({
      id: "p2", name: "r", proxyUrl: "https://relay.example.com/", type: "vercel",
    });
    const res2 = await poolRoute.PUT(
      req({ proxyUrl: "https://user:secret@relay.example.com/" }), { params: { id: "p2" } });
    expect(res2.status).toBe(400);
  });
});
