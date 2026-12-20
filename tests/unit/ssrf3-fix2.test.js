// SSRF3 fix2: strict webIdentity Gemini/Grok nol egress, executor
// env-proxy publik assertPublic hop awal, outbound socks legacy
// fail-closed terlihat, credential body unicode/Blob/biner besar,
// pool PUT ganti type validasi URL existing vs tipe efektif.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("node:dns", () => ({
  default: {
    promises: {
      lookup: async (host) => {
        if (String(host).includes("invalid.example")) throw new Error("ENOTFOUND");
        return [{ address: "93.184.216.34", family: 4 }];
      },
    },
    lookup: (host, opts, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }]),
  },
}));
const httpsCtl = vi.hoisted(() => ({ calls: 0 }));
vi.mock("node:https", async () => {
  const { EventEmitter } = await import("node:events");
  return { default: { request: (opts, cb) => {
    httpsCtl.calls++;
    const req = new EventEmitter();
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = 200; res.setEncoding = () => {}; res.destroy = () => {};
      cb(res); res.emit("data", '"SNlM0e":"x"'); res.emit("end");
    };
    req.setTimeout = () => {}; req.destroy = () => {};
    return req;
  } } };
});
const grokCtl = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../../open-sse/services/grokTlsClient.js", () => ({
  GROK_TLS_USER_AGENT: "grok-test",
  grokTlsFetch: async () => {
    grokCtl.calls++;
    return new Response(JSON.stringify({ status: "authenticated", session: { email: "a@b.c" } }), { status: 200 });
  },
}));
const fetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
  maskRelaySecret: (u) => u,
}));
const models = vi.hoisted(() => ({
  getProxyPoolById: vi.fn(), updateProxyPool: vi.fn(), getProviderConnections: vi.fn(),
}));
vi.mock("@/models", () => models);
const localReq = vi.hoisted(() => ({ value: false }));
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => localReq.value }));
const settingsDb = vi.hoisted(() => ({ getSettings: vi.fn(), updateSettings: vi.fn() }));
vi.mock("@/lib/localDb", () => settingsDb);
vi.mock("open-sse/services/combo.js", () => ({ resetComboRotation: vi.fn() }));
vi.mock("@/lib/auth/oidc", () => ({ validateOidcSettingsPatch: () => null }));
vi.mock("@/lib/yur/pipelineSettings", () => ({
  normalizeComboStrategies: (v) => ({ value: v }), normalizeFairshare: (v) => ({ value: v }),
  normalizePersonaSettings: (v) => ({ value: v }),
}));
vi.mock("@/lib/yur/featureFlags", () => ({
  normalizeFeatureFlags: (v) => v || {}, flagEnvOverrides: () => ({}), allFlags: () => ({}),
}));
vi.mock("bcryptjs", () => ({ default: { compare: vi.fn(), genSalt: vi.fn(), hash: vi.fn() } }));
vi.mock("next/headers", () => ({ cookies: async () => ({}) }));
vi.mock("@/lib/auth/dashboardSession", () => ({
  revokeAllDashboardSessions: vi.fn(), setDashboardAuthCookie: vi.fn(),
}));

const { fetchWebIdentity } = await import("../../open-sse/services/webIdentity.js");
const { BaseExecutor } = await import("../../open-sse/executors/base.js");
const { fetchConfiguredTransport } = await import("../../src/shared/utils/ssrfGuard.js");
const outbound = await import("../../src/lib/network/outboundProxy.js");
const settingsRoute = await import("../../src/app/api/settings/route.js");
const poolRoute = await import("../../src/app/api/proxy-pools/[id]/route.js");

const ENV_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
  "http_proxy", "https_proxy", "all_proxy", "no_proxy",
  "NINE_ROUTER_PROXY_MANAGED", "NINE_ROUTER_PROXY_URL", "NINE_ROUTER_NO_PROXY"];
const savedEnv = {};
beforeEach(() => {
  vi.clearAllMocks(); httpsCtl.calls = 0; grokCtl.calls = 0; localReq.value = false;
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  globalThis.fetch = vi.fn(async () => new Response("{}", { status: 200 }));
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
  vi.restoreAllMocks();
});

const strictUnresolved = {
  connectionProxyEnabled: false, connectionProxyUrl: "", strictProxy: true, proxyPoolId: "pool1",
};

describe("P1 strict pool webIdentity hoist", () => {
  it("Gemini strict+poolId tanpa proxy: unknown strictProxy, nol https/fetch egress", async () => {
    const out = await fetchWebIdentity("gemini-web", "__Secure-1PSID=abc",
      { effectiveProxy: strictUnresolved, localCaller: false });
    expect(out.status).toBe("unknown");
    expect(out.error || "").toMatch(/strictProxy/);
    expect(httpsCtl.calls).toBe(0);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("Grok strict+poolId tanpa proxy: unknown strictProxy, nol grokTls/fetch egress", async () => {
    const out = await fetchWebIdentity("grok-web", "sso=abc",
      { effectiveProxy: strictUnresolved, localCaller: false });
    expect(out.status).toBe("unknown");
    expect(out.error || "").toMatch(/strictProxy/);
    expect(grokCtl.calls).toBe(0);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("strict tanpa poolId (Qoder-shape) Gemini tetap direct sah", async () => {
    const out = await fetchWebIdentity("gemini-web", "__Secure-1PSID=abc",
      { effectiveProxy: { strictProxy: true }, localCaller: false });
    expect(out.status).toBe("valid");
    expect(httpsCtl.calls).toBe(1);
  });
  it("strict+poolId tapi proxy ter-resolve: tidak diblokir hoist (jalur proxy)", async () => {
    fetchMock.mockResolvedValue(new Response('"SNlM0e":"x"', { status: 200 }));
    const out = await fetchWebIdentity("gemini-web", "__Secure-1PSID=abc", {
      effectiveProxy: {
        connectionProxyEnabled: true, connectionProxyUrl: "http://127.0.0.1:7890",
        strictProxy: true, proxyPoolId: "pool1",
      },
      localCaller: false,
    });
    expect(out.status).toBe("valid");
    expect(httpsCtl.calls).toBe(0);
    expect(fetchMock).toHaveBeenCalled();
  });
});

describe("P2 executor env-proxy publik hop awal", () => {
  const mk = () => new BaseExecutor("test",
    { baseUrl: "https://nonexistent.invalid.example/v1", retry: { 502: { attempts: 0 } } });
  const okRes = () => ({
    status: 200, headers: { get: () => "" }, body: { cancel: vi.fn(async () => {}) },
  });
  it("env proxy publik: assertPublic hop awal (DNS gagal blokir, nol fetch)", async () => {
    process.env.HTTPS_PROXY = "http://93.184.216.34:8080";
    const err = await mk().execute({ model: "m", body: {}, stream: false, credentials: {} })
      .catch((e) => e);
    expect(err.message).toMatch(/Blocked URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("env proxy LAN: split-horizon, tidak assertPublic", async () => {
    process.env.HTTPS_PROXY = "http://127.0.0.1:7890";
    fetchMock.mockResolvedValue(okRes());
    await mk().execute({ model: "m", body: {}, stream: false, credentials: {} });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("NO_PROXY bypass env proxy publik: tidak assertPublic (direct ter-guard)", async () => {
    process.env.HTTPS_PROXY = "http://93.184.216.34:8080";
    process.env.NO_PROXY = "nonexistent.invalid.example";
    fetchMock.mockResolvedValue(okRes());
    await mk().execute({ model: "m", body: {}, stream: false, credentials: {} });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("connectionNoProxy bypass + env publik: env tidak diterapkan, tidak assertPublic", async () => {
    process.env.HTTPS_PROXY = "http://93.184.216.34:8080";
    fetchMock.mockResolvedValue(okRes());
    await mk().execute({
      model: "m", body: {}, stream: false, credentials: {},
      proxyOptions: {
        connectionProxyEnabled: true, connectionProxyUrl: "http://93.184.216.35:8080",
        connectionNoProxy: "nonexistent.invalid.example",
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("connection proxy LAN menang atas env publik: tidak assertPublic", async () => {
    process.env.HTTPS_PROXY = "http://93.184.216.34:8080";
    fetchMock.mockResolvedValue(okRes());
    await mk().execute({
      model: "m", body: {}, stream: false, credentials: {},
      proxyOptions: { connectionProxyEnabled: true, connectionProxyUrl: "http://127.0.0.1:7890" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("P2 outbound socks legacy fail-closed terlihat", () => {
  it("validate: enabled+socks5h/socks4/ftp/malformed = error; disabled legacy = null; socks5 sah = null", () => {
    for (const url of ["socks5h://127.0.0.1:1080", "socks4://127.0.0.1:1080",
      "socks4a://127.0.0.1:1080", "ftp://127.0.0.1:21", "bukan url"]) {
      expect(outbound.validateOutboundProxySettings(
        { outboundProxyEnabled: true, outboundProxyUrl: url }), url).toBeTruthy();
    }
    expect(outbound.validateOutboundProxySettings(
      { outboundProxyEnabled: false, outboundProxyUrl: "socks5h://127.0.0.1:1080" })).toBeNull();
    expect(outbound.validateOutboundProxySettings(
      { outboundProxyEnabled: true, outboundProxyUrl: "socks5://127.0.0.1:1080" })).toBeNull();
    expect(outbound.validateOutboundProxySettings(
      { outboundProxyEnabled: true, outboundProxyUrl: "" })).toBeNull();
  });
  it("apply enabled skema tak didukung: throw sebelum sentuh env lama", () => {
    process.env.HTTPS_PROXY = "http://127.0.0.1:7890";
    expect(() => outbound.applyOutboundProxyEnv(
      { outboundProxyEnabled: true, outboundProxyUrl: "ftp://127.0.0.1:21" })).toThrow(/OutboundProxy/);
    expect(process.env.HTTPS_PROXY).toBe("http://127.0.0.1:7890");
  });
  it("settings PATCH simpan socks5h enabled: 400 sebelum updateSettings", async () => {
    settingsDb.getSettings.mockResolvedValue(
      { outboundProxyEnabled: false, outboundProxyUrl: "", outboundNoProxy: "" });
    const res = await settingsRoute.PATCH({
      json: async () => ({ outboundProxyEnabled: true, outboundProxyUrl: "socks5h://127.0.0.1:1080" }),
      headers: new Headers(),
    });
    expect(res.status).toBe(400);
    expect(settingsDb.updateSettings).not.toHaveBeenCalled();
  });
  it("settings PATCH enable saja, URL legacy tersimpan: 400 sebelum simpan (efektif)", async () => {
    settingsDb.getSettings.mockResolvedValue(
      { outboundProxyEnabled: false, outboundProxyUrl: "socks4://127.0.0.1:1080", outboundNoProxy: "" });
    const res = await settingsRoute.PATCH({
      json: async () => ({ outboundProxyEnabled: true }), headers: new Headers(),
    });
    expect(res.status).toBe(400);
    expect(settingsDb.updateSettings).not.toHaveBeenCalled();
  });
  it("settings PATCH ganti URL legacy saat enabled tersimpan: 400; disable+legacy sah 200", async () => {
    settingsDb.getSettings.mockResolvedValue(
      { outboundProxyEnabled: true, outboundProxyUrl: "http://127.0.0.1:7890", outboundNoProxy: "" });
    const bad = await settingsRoute.PATCH({
      json: async () => ({ outboundProxyUrl: "socks5h://127.0.0.1:1080" }), headers: new Headers(),
    });
    expect(bad.status).toBe(400);
    expect(settingsDb.updateSettings).not.toHaveBeenCalled();
    settingsDb.updateSettings.mockResolvedValue(
      { outboundProxyEnabled: false, outboundProxyUrl: "socks5h://127.0.0.1:1080", outboundNoProxy: "" });
    const ok = await settingsRoute.PATCH({
      json: async () => ({ outboundProxyEnabled: false, outboundProxyUrl: "socks5h://127.0.0.1:1080" }),
      headers: new Headers(),
    });
    expect(ok.status).toBe(200);
  });
  it("init gagal (legacy restart): fail-closed env discard + error terlihat, bukan direct", async () => {
    const err = new Error("[OutboundProxy] Skema proxy socks5h: tidak didukung");
    outbound.applyOutboundProxyFailClosed(err);
    expect(process.env.HTTPS_PROXY).toBe("http://127.0.0.1:9");
    expect(process.env.HTTP_PROXY).toBe("http://127.0.0.1:9");
    expect(process.env.ALL_PROXY).toBe("http://127.0.0.1:9");
    expect(outbound.getOutboundProxyError()).toMatch(/socks5h/);
    // GET settings menampilkan errornya (terlihat operator).
    settingsDb.getSettings.mockResolvedValue(
      { outboundProxyEnabled: true, outboundProxyUrl: "socks5h://127.0.0.1:1080", outboundNoProxy: "" });
    const res = await settingsRoute.GET();
    const body = await res.json();
    expect(body.outboundProxyError).toMatch(/socks5h/);
    // Apply sah sesudahnya membersihkan error + env normal.
    outbound.applyOutboundProxyEnv(
      { outboundProxyEnabled: true, outboundProxyUrl: "http://127.0.0.1:7890", outboundNoProxy: "" });
    expect(outbound.getOutboundProxyError()).toBeNull();
    expect(process.env.HTTPS_PROXY).toBe("http://127.0.0.1:7890/");
  });
});

describe("P3 credential body unicode/Blob/biner", () => {
  const redirectTransport = (seen) => async (url) => {
    seen.push(String(url));
    if (seen.length === 1) return new Response(null,
      { status: 307, headers: { location: "https://93.184.216.35/x" } });
    return new Response("ok", { status: 200 });
  };
  it("JSON unicode-escape client_\\u0073ecret / \\u0063ode: 307 cross-origin ditolak", async () => {
    for (const body of ['{"client_\\u0073ecret":"s"}', '{"\\u0063ode":"c"}',
      '{"grant\\u005ftype":"authorization_code"}']) {
      const seen = [];
      await expect(fetchConfiguredTransport("https://api.example.com/x",
        { method: "POST", body },
        { transport: redirectTransport(seen), crossOriginCredentialBody: "reject" }),
      ).rejects.toThrow(/credential body/);
      expect(seen).toHaveLength(1);
    }
  });
  it("Blob kecil berkredensial: 307 cross-origin ditolak, hop2 tidak jalan", async () => {
    const seen = [];
    await expect(fetchConfiguredTransport("https://api.example.com/x",
      { method: "POST", body: new Blob(['{"client_secret":"s"}'], { type: "application/json" }) },
      { transport: redirectTransport(seen), crossOriginCredentialBody: "reject" }),
    ).rejects.toThrow(/credential body/);
    expect(seen).toHaveLength(1);
  });
  it("Blob kecil bersih + biner >256KiB: tidak dipindai (residual terdokumentasi), redirect jalan", async () => {
    const seen1 = [];
    const res1 = await fetchConfiguredTransport("https://api.example.com/x",
      { method: "POST", body: new Blob(['{"hello":"world"}']) },
      { transport: redirectTransport(seen1), crossOriginCredentialBody: "reject" });
    expect(res1.status).toBe(200);
    expect(seen1).toHaveLength(2);
    // Biner >256KiB (upload besar) sengaja tidak didecode/dipindai:
    // pola kredensial di dalamnya TIDAK memicu guard body (header
    // kredensial tetap memicu). Residual dicatat di ssrfGuard.
    const big = new Uint8Array(256 * 1024 + 1);
    big.set(new TextEncoder().encode('{"client_secret":"s"}'));
    const seen2 = [];
    const res2 = await fetchConfiguredTransport("https://api.example.com/x",
      { method: "POST", body: big },
      { transport: redirectTransport(seen2), crossOriginCredentialBody: "reject" });
    expect(res2.status).toBe(200);
    expect(seen2).toHaveLength(2);
    const seen3 = [];
    await expect(fetchConfiguredTransport("https://api.example.com/x",
      { method: "POST", headers: { Authorization: "Bearer k" }, body: big },
      { transport: redirectTransport(seen3), crossOriginCredentialBody: "reject" }),
    ).rejects.toThrow(/credential body/);
    expect(seen3).toHaveLength(1);
  });
});

describe("P3 pool PUT ganti type validasi URL existing", () => {
  const req = (body) => ({ url: "https://dash.example.com/x", headers: new Headers(), json: async () => body });
  it("remote: http pool socks5 publik -> type vercel tanpa proxyUrl: 400, tidak update", async () => {
    models.getProxyPoolById.mockResolvedValue(
      { id: "p1", name: "a", proxyUrl: "socks5://93.184.216.34:1080", type: "http" });
    const res = await poolRoute.PUT(req({ type: "vercel" }), { params: { id: "p1" } });
    expect(res.status).toBe(400);
    expect(models.updateProxyPool).not.toHaveBeenCalled();
  });
  it("remote: http pool loopback -> type vercel tanpa proxyUrl: 400 (relay privat)", async () => {
    models.getProxyPoolById.mockResolvedValue(
      { id: "p1", name: "a", proxyUrl: "http://127.0.0.1:7890", type: "http" });
    const res = await poolRoute.PUT(req({ type: "vercel" }), { params: { id: "p1" } });
    expect(res.status).toBe(400);
    expect(models.updateProxyPool).not.toHaveBeenCalled();
  });
  it("remote: relay userinfo existing -> type http: host publik userinfo sah 200; relay bersih -> http 200", async () => {
    models.getProxyPoolById.mockResolvedValue(
      { id: "p1", name: "a", proxyUrl: "https://relay.example.com/", type: "vercel" });
    models.updateProxyPool.mockImplementation(async (id, updates) => ({ id, ...updates }));
    const res = await poolRoute.PUT(req({ type: "http" }), { params: { id: "p1" } });
    expect(res.status).toBe(200);
    expect(models.updateProxyPool).toHaveBeenCalledWith("p1", { type: "http" });
  });
  it("remote: PUT nama saja pool LAN existing tidak divalidasi ulang (200)", async () => {
    models.getProxyPoolById.mockResolvedValue(
      { id: "p1", name: "a", proxyUrl: "http://127.0.0.1:7890", type: "http" });
    models.updateProxyPool.mockImplementation(async (id, updates) => ({ id, ...updates }));
    const res = await poolRoute.PUT(req({ name: "b" }), { params: { id: "p1" } });
    expect(res.status).toBe(200);
  });
  it("lokal: ganti type ke vercel URL socks existing tetap skema 400", async () => {
    localReq.value = true;
    models.getProxyPoolById.mockResolvedValue(
      { id: "p1", name: "a", proxyUrl: "socks5://127.0.0.1:1080", type: "http" });
    const res = await poolRoute.PUT(req({ type: "vercel" }), { params: { id: "p1" } });
    expect(res.status).toBe(400);
    expect(models.updateProxyPool).not.toHaveBeenCalled();
  });
});
