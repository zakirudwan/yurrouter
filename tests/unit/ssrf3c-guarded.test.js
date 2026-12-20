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
  for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) delete process.env[k];
  // NO_PROXY loopback dipertahankan (setup.js): undici paket berbagi
  // global dispatcher env-proxy Node; tanpa ini fetch ke server
  // lokal asli menggantung lewat egress proxy VM.
  process.env.NO_PROXY = "localhost,127.0.0.1,::1";
  process.env.no_proxy = process.env.NO_PROXY;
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

// ─── P1: Response paket undici BUKAN instanceof Response global ───
// Transport asli (rawFetch proxyFetch) memakai undici paket, Node
// global Response salinan lain: instanceof false. Wrap cap/deadline
// lama jatuh ke spread {...res, body} yang membuang status/ok/
// headers/json (properti Response ada di prototype, bukan own).
// Regresi wajib transport undici asli + server lokal asli, bukan
// mock global Response (mock itu justru menutupi bug ini).
describe("P1 capped guarded fetch: Response undici paket utuh e2e", () => {
  async function withLocalServer(fn) {
    const http = await import("node:http");
    const server = http.createServer((req, res) => {
      if (req.url === "/created") {
        res.writeHead(201, { "content-type": "application/json", "x-marker": "created" });
        res.end(JSON.stringify({ hello: "world" }));
      } else if (req.url === "/accepted") {
        res.writeHead(202, { "content-type": "application/json", "x-marker": "accepted" });
        res.end(JSON.stringify({ queued: true }));
      } else if (req.url === "/limited") {
        res.writeHead(429, { "content-type": "application/json", "x-marker": "limited", "retry-after": "7" });
        res.end(JSON.stringify({ error: "slow down" }));
      } else if (req.url === "/no-content") {
        res.writeHead(204, { "x-marker": "empty" });
        res.end();
      } else if (req.url === "/not-modified") {
        res.writeHead(304, { "x-marker": "cached" });
        res.end();
      } else if (req.url === "/big") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("x".repeat(100));
      } else { res.writeHead(404); res.end(); }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      return await fn(`http://127.0.0.1:${server.address().port}`);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  }
  async function undiciTransport() {
    const { fetch: undiciFetch, Response: UndiciResponse } = await import("undici");
    // Prasyarat bug: salinan beda dari global. Bila suatu hari sama,
    // tes ini tetap harus lolos (kontrak, bukan implementasi).
    expect(UndiciResponse).not.toBe(Response);
    return (u, i) => undiciFetch(u, i);
  }

  it("fetchOAuth configured: status+ok+headers+json+url utuh sesudah cap/deadline", async () => {
    const transport = await undiciTransport();
    await withLocalServer(async (base) => {
      const res = await guard.fetchOAuth(`${base}/created`,
        { method: "POST", body: "grant_type=x" }, { transport, mode: "configured" });
      expect(res.status).toBe(201);
      expect(res.ok).toBe(true);
      expect(res.headers.get("x-marker")).toBe("created");
      expect(res.url).toBe(`${base}/created`);
      expect(res.redirected).toBe(false);
      await expect(res.json()).resolves.toEqual({ hello: "world" });
      const limited = await guard.fetchOAuth(`${base}/limited`, {}, { transport, mode: "configured" });
      expect(limited.status).toBe(429);
      expect(limited.ok).toBe(false);
      expect(limited.headers.get("retry-after")).toBe("7");
      await expect(limited.json()).resolves.toEqual({ error: "slow down" });
    });
  });

  it("fetchConfiguredGuarded: status+ok+headers+json utuh, cap tetap menggigit", async () => {
    const transport = await undiciTransport();
    await withLocalServer(async (base) => {
      const res = await guard.fetchConfiguredGuarded(`${base}/accepted`, {},
        { transport, maxBytes: 1024, timeoutMs: 5000 });
      expect(res.status).toBe(202);
      expect(res.ok).toBe(true);
      expect(res.headers.get("x-marker")).toBe("accepted");
      expect(res.url).toBe(`${base}/accepted`);
      await expect(res.json()).resolves.toEqual({ queued: true });
      const big = await guard.fetchConfiguredGuarded(`${base}/big`, {},
        { transport, maxBytes: 10, timeoutMs: 5000 });
      expect(big.status).toBe(200);
      await expect(big.text()).rejects.toThrow(/cap|too large/i);
    });
  });

  it("fetchConfigured cap: global fetch = undici paket (patchedFetch produksi)", async () => {
    globalThis.fetch = await undiciTransport();
    await withLocalServer(async (base) => {
      const res = await guard.fetchConfigured(`${base}/created`, {},
        { maxBytes: 1024, timeoutMs: 5000 });
      expect(res.status).toBe(201);
      expect(res.ok).toBe(true);
      expect(res.headers.get("x-marker")).toBe("created");
      expect(res.url).toBe(`${base}/created`);
      await expect(res.json()).resolves.toEqual({ hello: "world" });
    });
  });

  it("204/304 null-body: status+headers utuh, tidak throw Response init", async () => {
    const transport = await undiciTransport();
    await withLocalServer(async (base) => {
      const empty = await guard.fetchConfiguredGuarded(`${base}/no-content`, {},
        { transport, maxBytes: 1024, timeoutMs: 5000 });
      expect(empty.status).toBe(204);
      expect(empty.ok).toBe(true);
      expect(empty.headers.get("x-marker")).toBe("empty");
      await expect(empty.text()).resolves.toBe("");
      const cached = await guard.fetchConfiguredGuarded(`${base}/not-modified`, {},
        { transport, maxBytes: 1024, timeoutMs: 5000 });
      expect(cached.status).toBe(304);
      expect(cached.ok).toBe(false);
      expect(cached.headers.get("x-marker")).toBe("cached");
    });
    // Transport duck-typed ber-body stream pada status null-body
    // (mis. adapter relay): new Response(stream, {status:204})
    // throw — wrap wajib membuang body, bukan meledak.
    const { Headers: UndiciHeaders } = await import("undici");
    for (const status of [204, 304]) {
      const duck = async (u) => ({
        status, statusText: status === 204 ? "No Content" : "Not Modified",
        headers: new UndiciHeaders({ "x-marker": "synthetic" }),
        body: new ReadableStream({
          start(c) { c.enqueue(new TextEncoder().encode("x")); c.close(); },
        }),
        url: u, redirected: false, type: "basic",
      });
      const res = await guard.fetchConfiguredGuarded("http://127.0.0.1:8188/x", {},
        { transport: duck, maxBytes: 1024, timeoutMs: 5000 });
      expect(res.status).toBe(status);
      expect(res.ok).toBe(status === 204);
      expect(res.headers.get("x-marker")).toBe("synthetic");
      await expect(res.text()).resolves.toBe("");
    }
  });

  it("proxyAwareFetch maxResponseBytes: cap tidak membuang status/headers/json", async () => {
    const { proxyAwareFetch, setRawFetchForTests } = await import("../../open-sse/utils/proxyFetch.js");
    setRawFetchForTests(await undiciTransport());
    try {
      await withLocalServer(async (base) => {
        const res = await proxyAwareFetch(`${base}/created`, { maxResponseBytes: 1024 });
        expect(res.status).toBe(201);
        expect(res.ok).toBe(true);
        expect(res.headers.get("x-marker")).toBe("created");
        await expect(res.json()).resolves.toEqual({ hello: "world" });
      });
    } finally { setRawFetchForTests(null); }
  });

  it("P3 fetchConfigured: env-proxy publik + hostname rebind privat ditolak sebelum transport (paritas fetchOAuth)", async () => {
    process.env.HTTPS_PROXY = "http://proxy.example.test:8080";
    lookupMock.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
    globalThis.fetch = vi.fn(async () => new Response("{}"));
    await expect(guard.fetchConfigured("https://nas.example.test/v1/models",
      {}, { maxBytes: 1024, timeoutMs: 5000 })).rejects.toThrow(/Blocked URL/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    // Proxy LAN split-horizon: DNS internal sah, tidak di-pre-reject.
    process.env.HTTPS_PROXY = "http://192.168.1.10:8080";
    const res = await guard.fetchConfigured("https://nas.example.test/v1/models",
      {}, { maxBytes: 1024, timeoutMs: 5000 });
    expect(res.status).toBe(200);
  });
});

// ─── P1: headerEntries instanceof Headers global gagal untuk Headers
// paket undici (salinan beda) ───
// Transport asli rawFetch = undici paket: res.headers BUKAN instanceof
// Headers global, headerEntries jatuh ke Object.entries (kosong) ->
// strip proxy/relay membuang SEMUA header kecuali set-cookie
// (getSetCookie duck-typed), location hilang sehingga redirect manual
// pemanggil tidak bisa diikuti. Caller yang memasang Headers undici
// juga kehilangan semua header request. Regresi wajib transport asli
// (proxy CONNECT tunnel + relay lokal), bukan mock global Headers.
describe("P1 headerEntries: Headers undici paket utuh lewat proxy tunnel + relay", () => {
  const HOP = {
    connection: "x-hop-secret", "x-hop-secret": "leak",
    "keep-alive": "timeout=5", "proxy-authenticate": "Basic realm=x",
    "content-encoding": "identity",
  };
  function assertKept(res, { location = null, marker }) {
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("x-marker")).toBe(marker);
    expect(res.headers.get("retry-after")).toBeTruthy();
    if (location) expect(res.headers.get("location")).toBe(location);
    expect(res.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    // Hop-by-hop + nominasi Connection wajib dibuang.
    for (const h of ["connection", "x-hop-secret", "keep-alive",
      "proxy-authenticate", "transfer-encoding", "content-encoding",
      "content-length"]) {
      expect(res.headers.get(h), h).toBeNull();
    }
  }
  async function withServers(fn) {
    const http = await import("node:http");
    const net = await import("node:net");
    const seen = { origin: [], relay: [] };
    const origin = http.createServer((req, res) => {
      seen.origin.push([req.url, req.headers]);
      if (req.url === "/redir") {
        res.writeHead(302, { "content-type": "application/json", location: "/final",
          "retry-after": "7", "x-marker": "redir",
          "set-cookie": ["a=1; Path=/", "b=2; Path=/"], ...HOP });
        res.end("{}");
      } else {
        res.writeHead(200, { "content-type": "application/json", "x-marker": "final",
          "retry-after": "3", "set-cookie": ["a=1; Path=/", "b=2; Path=/"], ...HOP });
        res.end(JSON.stringify({ ok: true }));
      }
    });
    await new Promise((r) => origin.listen(0, "127.0.0.1", r));
    const originBase = `http://127.0.0.1:${origin.address().port}`;
    // Proxy HTTP asli: undici ProxyAgent men-tunnel via CONNECT.
    const proxy = http.createServer((req, res) => { res.writeHead(502); res.end(); });
    proxy.on("connect", (req, sock, head) => {
      const [host, port] = req.url.split(":");
      const up = net.connect(Number(port), host, () => {
        sock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head?.length) up.write(head);
        up.pipe(sock); sock.pipe(up);
      });
      up.on("error", () => sock.destroy());
      sock.on("error", () => up.destroy());
    });
    await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
    // Relay lokal asli: target+path dari header x-relay-*.
    const relay = http.createServer((req, res) => {
      seen.relay.push([req.headers["x-relay-path"], req.headers]);
      if (req.headers["x-relay-path"] === "/redir") {
        res.writeHead(302, { "content-type": "application/json",
          location: `${originBase}/final`, "retry-after": "7", "x-marker": "redir",
          "set-cookie": ["a=1; Path=/", "b=2; Path=/"], ...HOP });
        res.end("{}");
      } else {
        res.writeHead(200, { "content-type": "application/json", "x-marker": "final",
          "retry-after": "3", "set-cookie": ["a=1; Path=/", "b=2; Path=/"], ...HOP });
        res.end(JSON.stringify({ ok: true }));
      }
    });
    await new Promise((r) => relay.listen(0, "127.0.0.1", r));
    try {
      return await fn({
        originBase, seen,
        proxyUrl: `http://127.0.0.1:${proxy.address().port}`,
        relayUrl: `http://127.0.0.1:${relay.address().port}/relay`,
      });
    } finally {
      for (const s of [origin, proxy, relay]) { s.closeAllConnections?.(); s.close(); }
    }
  }
  async function callerHeaders() {
    const { Headers: UndiciHeaders } = await import("undici");
    expect(new UndiciHeaders() instanceof Headers).toBe(false);
    return new UndiciHeaders({
      authorization: "Bearer caller-token", "x-req-marker": "req-1",
      connection: "x-req-hop", "x-req-hop": "leak",
      "x-relay-secret": "caller-spoof",
    });
  }

  it("proxy tunnel: header response dipertahankan, hop-by-hop dibuang, redirect manual diikuti 200", async () => {
    const { proxyAwareFetch } = await import("../../open-sse/utils/proxyFetch.js");
    await withServers(async ({ originBase, proxyUrl, seen }) => {
      const opts = { enabled: true, url: proxyUrl, strictProxy: true };
      const res = await proxyAwareFetch(`${originBase}/redir`,
        { redirect: "manual", headers: await callerHeaders() }, opts);
      expect(res.status).toBe(302);
      assertKept(res, { location: "/final", marker: "redir" });
      await res.text();
      // Header request caller (Headers undici) sampai, nominasi dibuang.
      const reqHeaders = seen.origin[0][1];
      expect(reqHeaders.authorization).toBe("Bearer caller-token");
      expect(reqHeaders["x-req-marker"]).toBe("req-1");
      expect(reqHeaders["x-req-hop"]).toBeUndefined();
      expect(reqHeaders["x-relay-secret"]).toBeUndefined();
      const final = await proxyAwareFetch(new URL(res.headers.get("location"), originBase).toString(),
        { redirect: "manual" }, opts);
      expect(final.status).toBe(200);
      assertKept(final, { marker: "final" });
      await expect(final.json()).resolves.toEqual({ ok: true });
    });
  });

  it("relay lokal: location dipertahankan, redirect manual diikuti 200 lewat relay", async () => {
    const { proxyAwareFetch } = await import("../../open-sse/utils/proxyFetch.js");
    await withServers(async ({ originBase, relayUrl, seen }) => {
      const opts = { vercelRelayUrl: relayUrl };
      const res = await proxyAwareFetch(`${originBase}/redir`,
        { redirect: "manual", headers: await callerHeaders() }, opts);
      expect(res.status).toBe(302);
      assertKept(res, { location: `${originBase}/final`, marker: "redir" });
      await res.text();
      const relayHeaders = seen.relay[0][1];
      expect(relayHeaders.authorization).toBe("Bearer caller-token");
      expect(relayHeaders["x-req-marker"]).toBe("req-1");
      expect(relayHeaders["x-req-hop"]).toBeUndefined();
      // x-relay-secret caller dibuang (relay tanpa secret di URL).
      expect(relayHeaders["x-relay-secret"]).toBeUndefined();
      const final = await proxyAwareFetch(res.headers.get("location"),
        { redirect: "manual" }, opts);
      expect(final.status).toBe(200);
      assertKept(final, { marker: "final" });
      await expect(final.json()).resolves.toEqual({ ok: true });
      expect(seen.relay.map(([p]) => p)).toEqual(["/redir", "/final"]);
    });
  });

  it("strip helper: Headers undici + array + objek polos berheader entries/get", async () => {
    const { stripRequestHeaders, stripResponseHeaders } =
      await import("../../open-sse/utils/proxyShared.js");
    const { Headers: UndiciHeaders } = await import("undici");
    const req = stripRequestHeaders(new UndiciHeaders({
      authorization: "Bearer t", connection: "x-hop", "x-hop": "leak",
    }));
    expect(req.get("authorization")).toBe("Bearer t");
    expect(req.get("x-hop")).toBeNull();
    const res = stripResponseHeaders(new UndiciHeaders({
      "content-type": "application/json", location: "/final",
      connection: "x-hop", "x-hop": "leak",
    }));
    expect(res.get("content-type")).toBe("application/json");
    expect(res.get("location")).toBe("/final");
    expect(res.get("x-hop")).toBeNull();
    // Objek polos dengan header bernama entries/get bukan Headers-like.
    const plain = stripRequestHeaders({ entries: "e1", get: "g1", "x-a": "1" });
    expect(plain.get("entries")).toBe("e1");
    expect(plain.get("get")).toBe("g1");
    expect(plain.get("x-a")).toBe("1");
    const arr = stripRequestHeaders([["x-a", "1"], ["connection", "x-hop"], ["x-hop", "leak"]]);
    expect(arr.get("x-a")).toBe("1");
    expect(arr.get("x-hop")).toBeNull();
  });

  it("audit instanceof Headers lain: claudeCliVersion + tlsStealth terima Headers undici", async () => {
    const { Headers: UndiciHeaders } = await import("undici");
    const { applyClaudeCliVersion } = await import("../../open-sse/utils/claudeCliVersion.js");
    const out = applyClaudeCliVersion(new UndiciHeaders({
      "user-agent": "claude-cli/0.0.1 (external)", "x-api-key": "k1",
    }));
    expect(new Headers(out).get("x-api-key")).toBe("k1");
    expect(new Headers(out).get("user-agent")).toMatch(/^claude-cli\/\d+\.\d+\.\d+ \(external\)$/);
    expect(new Headers(out).get("user-agent")).not.toContain("0.0.1");

    const { stealthFetch, resetStealthSessionsForTests } =
      await import("../../src/lib/yur/tlsStealth.js");
    let captured;
    const loadWreq = async () => ({
      createSession: async () => ({
        fetch: async (url, opts) => { captured = opts; return new Response("ok", { status: 200 }); },
        close: async () => {},
      }),
    });
    try {
      await stealthFetch("https://api.example.com/v1",
        { headers: new UndiciHeaders({ "user-agent": "caller-ua", "x-api-key": "k2" }) },
        { enabled: true, loadWreq, fallbackFetch: async () => new Response("fb", { status: 200 }) });
    } finally { resetStealthSessionsForTests(); }
    const sent = Object.fromEntries(Object.entries(captured.headers)
      .map(([k, v]) => [k.toLowerCase(), v]));
    expect(sent["user-agent"]).toBe("caller-ua");
    expect(sent["x-api-key"]).toBe("k2");
  });

  it("audit mimo socksFetch: Headers undici caller sampai ke origin lewat SOCKS5 lokal", async () => {
    const http = await import("node:http");
    const net = await import("node:net");
    const { Headers: UndiciHeaders } = await import("undici");
    let originHeaders = null;
    const origin = http.createServer((req, res) => {
      originHeaders = req.headers;
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise((r) => origin.listen(0, "127.0.0.1", r));
    // SOCKS5 minimal asli: greeting + CONNECT + pipe.
    const socks = net.createServer((sock) => {
      let buf = Buffer.alloc(0); let stage = 0;
      sock.on("data", (chunk) => {
        if (stage === 2) return; // sudah pipe
        buf = Buffer.concat([buf, chunk]);
        if (stage === 0) {
          if (buf.length < 2 || buf.length < 2 + buf[1]) return;
          buf = buf.subarray(2 + buf[1]);
          sock.write(Buffer.from([0x05, 0x00]));
          stage = 1;
          if (!buf.length) return;
        }
        if (stage === 1) {
          if (buf.length < 4) return;
          const atyp = buf[3];
          let host; let off;
          if (atyp === 0x01) { if (buf.length < 10) return; host = [...buf.subarray(4, 8)].join("."); off = 8; }
          else if (atyp === 0x03) { const len = buf[4]; if (buf.length < 5 + len + 2) return; host = buf.subarray(5, 5 + len).toString(); off = 5 + len; }
          else { sock.destroy(); return; }
          const port = buf.readUInt16BE(off);
          const rest = buf.subarray(off + 2);
          stage = 2;
          const up = net.connect(port, host, () => {
            sock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            if (rest.length) up.write(rest);
            up.pipe(sock); sock.pipe(up);
          });
          up.on("error", () => sock.destroy());
        }
      });
      sock.on("error", () => {});
    });
    await new Promise((r) => socks.listen(0, "127.0.0.1", r));
    try {
      const { loginUpstreamFetch } = await import("../../src/lib/mimoLoginSession.js");
      const res = await loginUpstreamFetch(
        `http://127.0.0.1:${origin.address().port}/me`,
        { headers: new UndiciHeaders({ authorization: "Bearer mimo", "x-req-marker": "m1" }) },
        { proxyUrl: `socks5://127.0.0.1:${socks.address().port}` });
      expect(res.status).toBe(200);
      await res.text();
      expect(originHeaders.authorization).toBe("Bearer mimo");
      expect(originHeaders["x-req-marker"]).toBe("m1");
    } finally {
      origin.closeAllConnections?.(); origin.close(); socks.close();
    }
  });
});
