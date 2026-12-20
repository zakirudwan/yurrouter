// SSRF3c helper: fetchConfiguredGuarded (media/validate kelas B) +
// fetchOAuth (kelas A publik terpin / B configured) + fetchPublic
// cap/deadline (kelas A). Mock hanya boundary transport + DNS.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));
vi.mock("node:dns", () => ({
  default: { promises: { lookup: lookupMock }, lookup: (h, o, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }]) },
  promises: { lookup: lookupMock },
}));
vi.mock("dns", () => ({
  default: { promises: { lookup: lookupMock }, lookup: (h, o, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }]) },
  promises: { lookup: lookupMock },
}));

const guard = await import("../../src/shared/utils/ssrfGuard.js");
const PUB = [{ address: "93.184.216.34", family: 4 }];
const originalFetch = globalThis.fetch;
beforeEach(() => {
  lookupMock.mockReset();
  lookupMock.mockResolvedValue(PUB);
  for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"]) delete process.env[k];
});
afterEach(() => { globalThis.fetch = originalFetch; vi.unstubAllEnvs(); });

describe("fetchConfiguredGuarded kelas B", () => {
  it("localhost/LAN sah, connectGuard non-metadata, cap streaming", async () => {
    const calls = [];
    const transport = async (u, i, p) => { calls.push([u, i, p]); return new Response("x".repeat(100), { status: 200 }); };
    const res = await guard.fetchConfiguredGuarded("http://127.0.0.1:8188/prompt",
      { method: "POST", body: "{}" }, { transport, maxBytes: 10, timeoutMs: 5000 });
    expect(calls[0][1].connectGuard).toBe("non-metadata");
    await expect(res.text()).rejects.toThrow(/cap|too large/i);
  });

  it("metadata/userinfo/skema hop awal ditolak sebelum transport", async () => {
    const transport = vi.fn();
    await expect(guard.fetchConfiguredGuarded("http://169.254.169.254/latest", {}, { transport })).rejects.toThrow(/Blocked URL/);
    await expect(guard.fetchConfiguredGuarded("http://user:pass@127.0.0.1:8188/", {}, { transport })).rejects.toThrow(/Blocked URL/);
    await expect(guard.fetchConfiguredGuarded("file:///etc/passwd", {}, { transport })).rejects.toThrow(/Blocked URL/);
    expect(transport).not.toHaveBeenCalled();
  });

  it("hostname publik connectGuard public-only; redirect cross-origin strip header+query, directFallback error", async () => {
    const calls = [];
    const transport = async (u, i) => {
      calls.push([u, i]);
      if (calls.length === 1) return new Response(null, { status: 302, headers: { location: "https://other.example.test/cb?keep=1&api_key=SECRET&code=abc" } });
      return new Response("ok", { status: 200 });
    };
    const res = await guard.fetchConfiguredGuarded("https://api.example.test/v1?api_key=SECRET",
      { headers: { authorization: "Bearer SECRET", "x-keep": "1" } }, { transport, maxBytes: 1024, timeoutMs: 5000 });
    expect(await res.text()).toBe("ok");
    expect(calls[0][1].connectGuard).toBe("public-only");
    expect(calls[1][0]).toContain("keep=1");
    expect(calls[1][0]).not.toContain("SECRET");
    expect(calls[1][0]).not.toContain("code=abc");
    const h = new Headers(calls[1][1].headers);
    expect(h.get("authorization")).toBeNull();
    expect(h.get("x-keep")).toBe("1");
    expect(calls[1][1].directFallback).toBe("error");
  });

  it("redirect ke privat/metadata + downgrade diblokir; 307 credential body cross-origin ditolak", async () => {
    const toPrivate = async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } });
    await expect(guard.fetchConfiguredGuarded("https://api.example.test/", {}, { transport: toPrivate })).rejects.toThrow(/Blocked URL/);
    const downgrade = async () => new Response(null, { status: 302, headers: { location: "http://other.example.test/" } });
    await expect(guard.fetchConfiguredGuarded("https://api.example.test/", {}, { transport: downgrade })).rejects.toThrow(/downgrade/);
    const replay = async () => new Response(null, { status: 307, headers: { location: "https://other.example.test/token" } });
    await expect(guard.fetchConfiguredGuarded("https://api.example.test/token",
      { method: "POST", body: "grant_type=refresh_token&refresh_token=SECRET", headers: { "content-type": "application/x-www-form-urlencoded" } },
      { transport: replay })).rejects.toThrow(/credential body/);
  });

  it("deadline gabung signal pemanggil: timeout menang, abort pemanggil diteruskan", async () => {
    const slow = (u, i) => new Promise((_, reject) => {
      if (i.signal.aborted) return reject(i.signal.reason);
      i.signal.addEventListener("abort", () => reject(i.signal.reason), { once: true });
    });
    await expect(guard.fetchConfiguredGuarded("http://127.0.0.1:8188/", {}, { transport: slow, timeoutMs: 30 }))
      .rejects.toThrow(/deadline|timeout/i);
    const ctl = new AbortController();
    const p = guard.fetchConfiguredGuarded("http://127.0.0.1:8188/", { signal: ctl.signal }, { transport: slow, timeoutMs: 5000 });
    ctl.abort(new Error("caller-stop"));
    await expect(p).rejects.toThrow("caller-stop");
  });

  it("env-proxy publik + hostname: assertPublicUrlResolved (rebind privat ditolak)", async () => {
    process.env.HTTPS_PROXY = "http://proxy.example.test:8080";
    lookupMock.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
    const transport = vi.fn();
    await expect(guard.fetchConfiguredGuarded("https://api.example.test/", {}, { transport }))
      .rejects.toThrow(/Blocked URL/);
    expect(transport).not.toHaveBeenCalled();
  });
});

describe("fetchPublic cap+deadline kelas A", () => {
  it("cap streaming + pin dispatcher tetap", async () => {
    globalThis.fetch = vi.fn(async () => new Response("y".repeat(100), { status: 200 }));
    const res = await guard.fetchPublic("https://cdn.example.test/img", {}, { maxBytes: 10, timeoutMs: 5000 });
    expect(globalThis.fetch.mock.calls[0][1].dispatcher).toBeTruthy();
    await expect(res.text()).rejects.toThrow(/cap|too large/i);
  });
  it("URL privat ditolak", async () => {
    globalThis.fetch = vi.fn();
    await expect(guard.fetchPublic("http://127.0.0.1/x", {}, { maxBytes: 10 })).rejects.toThrow(/Blocked URL/);
  });
});

describe("fetchOAuth", () => {
  it("publik terpin, redirect maks 3, strip header+query cross-origin, cap 1MiB default", async () => {
    const calls = [];
    const transport = async (u, i) => {
      calls.push([u, i]);
      return new Response(null, { status: 302, headers: { location: `https://hop${calls.length}.example.test/cb?keep=1&access_token=SECRET` } });
    };
    await expect(guard.fetchOAuth("https://auth.example.test/token?client_secret=SECRET",
      { method: "POST", body: "grant_type=refresh_token&refresh_token=SECRET", headers: { authorization: "Bearer SECRET" } },
      { transport })).rejects.toThrow(/credential body|too many redirects/);
    expect(calls.length).toBeLessThanOrEqual(4);
  });

  it("redirect GET cross-origin strip query kredensial, hop berikut publik", async () => {
    const calls = [];
    const transport = async (u, i) => {
      calls.push([u, i]);
      if (calls.length === 1) return new Response(null, { status: 302, headers: { location: "https://other.example.test/cb?keep=1&code=SECRET" } });
      return new Response("{}", { status: 200 });
    };
    const res = await guard.fetchOAuth("https://auth.example.test/authorize?code=SECRET",
      { headers: { authorization: "Bearer SECRET" } }, { transport });
    expect(res.status).toBe(200);
    expect(calls[1][0]).not.toContain("SECRET");
    expect(new Headers(calls[1][1].headers).get("authorization")).toBeNull();
    expect(calls[0][1].dispatcher).toBeTruthy(); // pin direct tanpa proxy
  });

  it("configured LAN awal sah, hop keluar privat ditolak", async () => {
    const transport = async (u) => u.includes("127.0.0.1")
      ? new Response(null, { status: 302, headers: { location: "http://10.0.0.9/admin" } })
      : new Response("ok");
    await expect(guard.fetchOAuth("http://127.0.0.1:8929/oauth/token",
      { method: "POST", body: "grant_type=x" }, { transport, mode: "configured" }))
      .rejects.toThrow(/Blocked URL/);
    const ok = await guard.fetchOAuth("http://127.0.0.1:8929/oauth/token",
      { method: "POST", body: "grant_type=x" },
      { transport: async () => new Response("{}"), mode: "configured" });
    expect(ok.status).toBe(200);
  });

  it("strict tanpa proxy ditolak sebelum transport; NO_PROXY pin direct", async () => {
    const transport = vi.fn(async () => new Response("{}"));
    await expect(guard.fetchOAuth("https://auth.example.test/token", {},
      { transport, proxyOptions: { strictProxy: true, enabled: true, url: "" } }))
      .rejects.toThrow(/proxy/i);
    expect(transport).not.toHaveBeenCalled();
    const calls = [];
    const res = await guard.fetchOAuth("https://auth.example.test/token", {},
      { transport: async (u, i, p) => { calls.push([u, i, p]); return new Response("{}"); },
        proxyOptions: { enabled: true, url: "http://proxy.example.test:8080", noProxy: "auth.example.test" } });
    expect(res.status).toBe(200);
    expect(calls[0][1].dispatcher).toBeTruthy();
  });

  it("proxy eksplisit publik: hostname rebind privat ditolak; proxy LAN split-horizon lolos literal", async () => {
    lookupMock.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
    const transport = vi.fn(async () => new Response("{}"));
    await expect(guard.fetchOAuth("https://auth.example.test/token", {},
      { transport, proxyOptions: { enabled: true, url: "http://proxy.example.test:8080" } }))
      .rejects.toThrow(/Blocked URL/);
    const res = await guard.fetchOAuth("https://auth.example.test/token", {},
      { transport, proxyOptions: { enabled: true, url: "http://192.168.1.10:8080" } });
    expect(res.status).toBe(200);
  });

  it("timeout default + cap: body > cap gagal dibaca", async () => {
    const transport = async () => new Response("z".repeat(2048), { status: 200 });
    const res = await guard.fetchOAuth("https://auth.example.test/token", {}, { transport, maxBytes: 100 });
    await expect(res.text()).rejects.toThrow(/cap|too large/i);
  });

  it("allowHosts + httpsOnly (xAI/Kiro-IdP/Windsurf)", async () => {
    const transport = vi.fn(async () => new Response("{}"));
    await expect(guard.fetchOAuth("https://evil.example.test/token", {},
      { transport, allowHosts: ["auth.x.ai", ".x.ai"] })).rejects.toThrow(/Blocked URL/);
    await expect(guard.fetchOAuth("http://api.example.test/token", {},
      { transport, httpsOnly: true })).rejects.toThrow(/Blocked URL/);
    expect(transport).not.toHaveBeenCalled();
  });
});

describe("connectGuard hop awal configured (revise P2)", () => {
  // Transport tes meniru kontrak proxyAwareFetch: connectGuard
  // diterjemahkan ke guarded lookup; DNS palsu me-rebind hostname
  // ke alamat `rebind`. Tanpa connectGuard, transport lolos —
  // persis lubang lama (mutation: cabut bungkus -> tes merah).
  const honoringTransport = (rebind, calls) => async (u, i, p) => {
    calls.push([u, i, p]);
    if (i.connectGuard && !i.dispatcher) {
      const host = new URL(u).hostname;
      const isLiteral = /^[0-9.]+$/.test(host) || host.includes(":") || host === "localhost";
      if (!isLiteral) {
        const lookup = guard.createGuardedLookup(i.connectGuard,
          (h, o, cb) => cb(null, [{ address: rebind, family: 4 }]));
        await new Promise((resolve, reject) =>
          lookup(host, { all: true }, (err) => (err ? reject(err) : resolve())));
      }
    }
    return new Response("{}", { status: 200 });
  };

  it("fetchOAuth configured: hostname rebind LAN/metadata diblokir public-only", async () => {
    for (const rebind of ["192.168.1.50", "169.254.169.254", "10.0.0.9"]) {
      const calls = [];
      await expect(guard.fetchOAuth("https://nas.example.test/oauth/token",
        { method: "POST", body: "grant_type=x" },
        { transport: honoringTransport(rebind, calls), mode: "configured" }))
        .rejects.toThrow(/Blocked URL/);
      expect(calls[0][1].connectGuard).toBe("public-only");
    }
  });

  it("fetchOAuth configured: literal LAN + localhost jalan non-metadata; hostname publik jalan", async () => {
    for (const url of ["http://192.168.1.50:8929/oauth/token", "http://localhost:8929/oauth/token", "http://127.0.0.1:8929/oauth/token"]) {
      const calls = [];
      const res = await guard.fetchOAuth(url, { method: "POST", body: "grant_type=x" },
        { transport: honoringTransport("192.168.1.50", calls), mode: "configured" });
      expect(res.status).toBe(200);
      expect(calls[0][1].connectGuard).toBe("non-metadata");
    }
    const calls = [];
    const res = await guard.fetchOAuth("https://auth.example.test/token", {},
      { transport: honoringTransport("93.184.216.34", calls), mode: "configured" });
    expect(res.status).toBe(200);
    expect(calls[0][1].connectGuard).toBe("public-only");
  });

  it("fetchOAuth configured: connectGuard per hop same-origin, hop keluar terpin", async () => {
    const calls = [];
    const transport = async (u, i, p) => {
      calls.push([u, i, p]);
      if (calls.length === 1) return new Response(null, { status: 302, headers: { location: "https://nas.example.test/step2" } });
      if (calls.length === 2) return new Response(null, { status: 302, headers: { location: "https://other.example.test/cb" } });
      return new Response("{}", { status: 200 });
    };
    const res = await guard.fetchOAuth("https://nas.example.test/oauth/token", {},
      { transport, mode: "configured" });
    expect(res.status).toBe(200);
    expect(calls[0][1].connectGuard).toBe("public-only");
    expect(calls[1][1].connectGuard).toBe("public-only");
    expect(calls[2][1].dispatcher).toBeTruthy(); // keluar origin: pin publik
  });

  it("fetchConfigured lama: lubang sama ditutup (hostname public-only, literal/localhost non-metadata)", async () => {
    const calls = [];
    globalThis.fetch = honoringTransport("192.168.1.50", calls);
    await expect(guard.fetchConfigured("https://nas.example.test/v1/models"))
      .rejects.toThrow(/Blocked URL/);
    expect(calls[0][1].connectGuard).toBe("public-only");
    for (const url of ["http://192.168.1.50:11434/api/tags", "http://localhost:11434/api/tags"]) {
      calls.length = 0;
      const res = await guard.fetchConfigured(url);
      expect(res.status).toBe(200);
      expect(calls[0][1].connectGuard).toBe("non-metadata");
    }
  });
});
