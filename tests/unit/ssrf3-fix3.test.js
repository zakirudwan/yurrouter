// SSRF3 fix3: (1) import DB legacy (socks5h enabled tersimpan) ->
// catch route settings/database fail-closed, bukan warn lalu egress
// env lama/direct; (2) applyOutboundProxyFailClosed membersihkan
// NO_PROXY/no_proxy (NO_PROXY=* tidak boleh membypass discard) +
// mengisi proxy lowercase discard; (3) P3 credential body scan
// DataView/ArrayBuffer-view lain, bukan cuma Uint8Array/ArrayBuffer.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("node:dns", () => ({
  default: {
    promises: {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    },
    lookup: (host, opts, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }]),
  },
}));
const db = vi.hoisted(() => ({
  exportDb: vi.fn(), getSettings: vi.fn(), importDb: vi.fn(),
}));
vi.mock("@/lib/localDb", () => db);
vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardPassword: async () => true,
}));
vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: async () => "cli-token-test",
}));

const outbound = await import("../../src/lib/network/outboundProxy.js");
const { hasActiveEnvProxy, activeEnvProxyUrl, fetchConfiguredTransport } =
  await import("../../src/shared/utils/ssrfGuard.js");
const databaseRoute = await import("../../src/app/api/settings/database/route.js");

const DISCARD = "http://127.0.0.1:9";
const PROXY_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
  "http_proxy", "https_proxy", "all_proxy"];
const ENV_KEYS = [...PROXY_KEYS, "NO_PROXY", "no_proxy",
  "NINE_ROUTER_PROXY_MANAGED", "NINE_ROUTER_PROXY_URL", "NINE_ROUTER_NO_PROXY"];
const savedEnv = {};
beforeEach(() => {
  vi.clearAllMocks();
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.restoreAllMocks();
});

function expectFailClosedEnv() {
  for (const k of PROXY_KEYS) expect(process.env[k], k).toBe(DISCARD);
  expect(process.env.NO_PROXY).toBeUndefined();
  expect(process.env.no_proxy).toBeUndefined();
  expect(process.env.NINE_ROUTER_NO_PROXY).toBeUndefined();
  expect(process.env.NINE_ROUTER_PROXY_MANAGED).toBe("1");
  expect(process.env.NINE_ROUTER_PROXY_URL).toBe(DISCARD);
}

describe("fix3 fail-closed NO_PROXY=* tetap fail-closed", () => {
  it("NO_PROXY/no_proxy=* dibersihkan, lowercase discard, bypass mati", () => {
    process.env.NO_PROXY = "*";
    process.env.no_proxy = "*";
    process.env.NINE_ROUTER_NO_PROXY = "*";
    process.env.http_proxy = "http://127.0.0.1:7890";
    outbound.applyOutboundProxyFailClosed(
      new Error("[OutboundProxy] Skema proxy socks5h: tidak didukung"));
    expectFailClosedEnv();
    // Bukti perilaku: env proxy aktif untuk host apa pun (tidak ada
    // bypass NO_PROXY yang membuat egress direct melewati discard).
    expect(hasActiveEnvProxy("https://api.example.com/x")).toBe(true);
    expect(activeEnvProxyUrl("https://api.example.com/x")).toBe(DISCARD);
    expect(hasActiveEnvProxy("http://api.example.com/x")).toBe(true);
    expect(activeEnvProxyUrl("http://api.example.com/x")).toBe(DISCARD);
    expect(outbound.getOutboundProxyError()).toMatch(/socks5h/);
  });
  it("apply sah sesudah fail-closed NO_PROXY=*: env normal, error bersih", () => {
    process.env.NO_PROXY = "*";
    outbound.applyOutboundProxyFailClosed(new Error("socks5h legacy"));
    outbound.applyOutboundProxyEnv({
      outboundProxyEnabled: true,
      outboundProxyUrl: "http://127.0.0.1:7890",
      outboundNoProxy: "example.com",
    });
    expect(outbound.getOutboundProxyError()).toBeNull();
    expect(process.env.HTTPS_PROXY).toBe("http://127.0.0.1:7890/");
    expect(process.env.NO_PROXY).toBe("example.com");
    // Lowercase discard ikut pulih (bukan tertinggal memblokir
    // pembaca env lowercase sesudah operator memperbaiki settings).
    expect(process.env.https_proxy).toBe("http://127.0.0.1:7890/");
    expect(process.env.http_proxy).toBe("http://127.0.0.1:7890/");
    expect(process.env.all_proxy).toBe("http://127.0.0.1:7890/");
    expect(process.env.no_proxy).toBe("example.com");
    // Disable sesudahnya membersihkan managed uppercase+lowercase.
    outbound.applyOutboundProxyEnv({ outboundProxyEnabled: false });
    for (const k of [...PROXY_KEYS, "NO_PROXY", "no_proxy"]) {
      expect(process.env[k], k).toBeUndefined();
    }
  });
});

describe("fix3 import DB legacy -> fail-closed", () => {
  const post = () => databaseRoute.POST({
    headers: new Headers(),
    json: async () => ({ password: "x", settings: {} }),
  });
  it("import settings socks5h enabled: 200 import, env discard (bukan env lama/direct)", async () => {
    // Env lama: direct + NO_PROXY=* — sebelum fix catch hanya warn,
    // egress tetap direct walau settings hasil import minta proxy.
    process.env.NO_PROXY = "*";
    process.env.no_proxy = "*";
    db.importDb.mockResolvedValue(undefined);
    db.getSettings.mockResolvedValue({
      outboundProxyEnabled: true,
      outboundProxyUrl: "socks5h://127.0.0.1:1080",
      outboundNoProxy: "",
    });
    const res = await post();
    expect(res.status).toBe(200);
    expect(db.importDb).toHaveBeenCalledTimes(1);
    expectFailClosedEnv();
    expect(hasActiveEnvProxy("https://api.example.com/x")).toBe(true);
    expect(outbound.getOutboundProxyError()).toMatch(/socks5h/);
  });
  it("import settings proxy sah: env terpasang, tidak fail-closed", async () => {
    db.importDb.mockResolvedValue(undefined);
    db.getSettings.mockResolvedValue({
      outboundProxyEnabled: true,
      outboundProxyUrl: "http://127.0.0.1:7890",
      outboundNoProxy: "example.com",
    });
    const res = await post();
    expect(res.status).toBe(200);
    expect(process.env.HTTPS_PROXY).toBe("http://127.0.0.1:7890/");
    expect(process.env.NO_PROXY).toBe("example.com");
    expect(outbound.getOutboundProxyError()).toBeNull();
  });
  it("import settings legacy disabled: sah disimpan, tidak fail-closed", async () => {
    db.importDb.mockResolvedValue(undefined);
    db.getSettings.mockResolvedValue({
      outboundProxyEnabled: false,
      outboundProxyUrl: "socks5h://127.0.0.1:1080",
      outboundNoProxy: "",
    });
    const res = await post();
    expect(res.status).toBe(200);
    expect(process.env.HTTPS_PROXY).toBeUndefined();
    expect(outbound.getOutboundProxyError()).toBeNull();
  });
});

describe("fix3 P3 credential body DataView/view lain", () => {
  const redirectTransport = (seen) => async (url) => {
    seen.push(String(url));
    if (seen.length === 1) return new Response(null,
      { status: 307, headers: { location: "https://93.184.216.35/x" } });
    return new Response("ok", { status: 200 });
  };
  const enc = (s) => new TextEncoder().encode(s);
  it("DataView berkredensial (termasuk offset buffer): 307 cross-origin ditolak", async () => {
    const plain = enc('{"client_secret":"s"}');
    const padded = new Uint8Array(plain.byteLength + 8);
    padded.set(enc("XXXXXXXX"), 0);
    padded.set(plain, 8);
    for (const body of [
      new DataView(plain.buffer, plain.byteOffset, plain.byteLength),
      new DataView(padded.buffer, 8, plain.byteLength),
      new Int8Array(plain.buffer, plain.byteOffset, plain.byteLength),
    ]) {
      const seen = [];
      await expect(fetchConfiguredTransport("https://api.example.com/x",
        { method: "POST", body },
        { transport: redirectTransport(seen), crossOriginCredentialBody: "reject" }),
      ).rejects.toThrow(/credential body/);
      expect(seen).toHaveLength(1);
    }
  });
  it("DataView bersih: redirect jalan; DataView >256KiB residual tidak dipindai", async () => {
    const clean = enc('{"hello":"world"}');
    const seen1 = [];
    const res1 = await fetchConfiguredTransport("https://api.example.com/x",
      { method: "POST", body: new DataView(clean.buffer, clean.byteOffset, clean.byteLength) },
      { transport: redirectTransport(seen1), crossOriginCredentialBody: "reject" });
    expect(res1.status).toBe(200);
    expect(seen1).toHaveLength(2);
    const big = new Uint8Array(256 * 1024 + 1);
    big.set(enc('{"client_secret":"s"}'));
    const seen2 = [];
    const res2 = await fetchConfiguredTransport("https://api.example.com/x",
      { method: "POST", body: new DataView(big.buffer) },
      { transport: redirectTransport(seen2), crossOriginCredentialBody: "reject" });
    expect(res2.status).toBe(200);
    expect(seen2).toHaveLength(2);
  });
});
