// SSRF3 B+C: proxyFetch validasi/fallback/strip/NO_PROXY, guarded
// lookup, testUtils cap/redirect credential body, sampingan.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const pf = await import("../../open-sse/utils/proxyFetch.js");
const shared = await import("../../open-sse/utils/proxyShared.js");
const guard = await import("../../src/shared/utils/ssrfGuard.js");

const PROXY_VARS = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"];
let savedEnv;
beforeEach(() => {
  savedEnv = Object.fromEntries(PROXY_VARS.map((k) => [k, process.env[k]]));
  for (const k of PROXY_VARS) delete process.env[k];
  pf.resetDirectDispatchersForTests?.();
});
afterEach(() => {
  pf.setRawFetchForTests(null);
  for (const k of PROXY_VARS) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
  vi.restoreAllMocks();
});
const connProxy = (url, extra = {}) => ({ connectionProxyEnabled: true, connectionProxyUrl: url, ...extra });

describe("guarded lookup connect-time", () => {
  const lookupWith = (addrs) => (h, o, cb) => cb(null, addrs);
  const run = (mode, impl, host = "api.example.com") => new Promise((resolve) => {
    shared.createGuardedLookup(mode, impl)(host, { all: true }, (err, addrs) => resolve({ err, addrs }));
  });
  it("campuran publik+privat public-only = Blocked nonRetryable", async () => {
    const { err } = await run("public-only", lookupWith([
      { address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 },
    ]));
    expect(err.message).toMatch(/Blocked URL/); expect(err.nonRetryable).toBe(true);
  });
  it("kosong/malformed = Blocked nonRetryable; DNS error retryable", async () => {
    expect((await run("public-only", lookupWith([]))).err.nonRetryable).toBe(true);
    expect((await run("public-only", lookupWith([{ address: "bukan-ip", family: 4 }]))).err.nonRetryable).toBe(true);
    const dnsErr = Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    const { err } = await run("public-only", (h, o, cb) => cb(dnsErr));
    expect(err).toBe(dnsErr); expect(err.nonRetryable).toBeUndefined();
  });
  it("non-metadata: privat boleh, metadata resolved diblokir; alamat sama dikembalikan", async () => {
    const addrs = [{ address: "192.168.1.5", family: 4 }];
    const ok = await run("non-metadata", lookupWith(addrs));
    expect(ok.err).toBeNull(); expect(ok.addrs).toEqual(addrs);
    const bad = await run("non-metadata", lookupWith([{ address: "169.254.169.254", family: 4 }]));
    expect(bad.err.nonRetryable).toBe(true);
    const badHost = await run("non-metadata", lookupWith(addrs), "metadata.google.internal");
    expect(badHost.err.nonRetryable).toBe(true);
  });
});

describe("proxyFetch validasi target/skema", () => {
  it("skema proxy di luar allowlist throw eksplisit, nol fallback direct walau non-strict", async () => {
    const raw = vi.fn(async () => new Response("ok"));
    pf.setRawFetchForTests(raw);
    for (const p of ["ftp://127.0.0.1:21", "socks4://127.0.0.1:1080", "gopher://127.0.0.1:70"]) {
      const err = await pf.proxyAwareFetch("https://api.example.com/", {}, connProxy(p)).catch((e) => e);
      expect(err.nonRetryable).toBe(true);
    }
    expect(raw).not.toHaveBeenCalled();
  });
  it("target userinfo/skema non-http/metadata ditolak sebelum proxy", async () => {
    const raw = vi.fn(async () => new Response("ok"));
    pf.setRawFetchForTests(raw);
    for (const u of ["https://user:pass@api.example.com/", "ftp://api.example.com/", "http://169.254.169.254/", "http://metadata.goog/"]) {
      const err = await pf.proxyAwareFetch(u, {}, connProxy("http://127.0.0.1:7890")).catch((e) => e);
      expect(err.message).toMatch(/Blocked URL/); expect(err.nonRetryable).toBe(true);
    }
    expect(raw).not.toHaveBeenCalled();
  });
  it("proxy publik + target literal privat throw; proxy LAN + privat boleh", async () => {
    const raw = vi.fn(async () => new Response("ok"));
    pf.setRawFetchForTests(raw);
    const err = await pf.proxyAwareFetch("http://192.168.1.5/v1", {}, connProxy("http://93.184.216.34:8080")).catch((e) => e);
    expect(err.nonRetryable).toBe(true); expect(raw).not.toHaveBeenCalled();
    const res = await pf.proxyAwareFetch("http://192.168.1.5/v1", {}, connProxy("http://127.0.0.1:7890"));
    expect(res.status).toBe(200); expect(raw).toHaveBeenCalledTimes(1);
  });
  it("redirect follow + proxy throw; direct follow dipertahankan", async () => {
    const raw = vi.fn(async () => new Response("ok"));
    pf.setRawFetchForTests(raw);
    const err = await pf.proxyAwareFetch("https://api.example.com/", { redirect: "follow" }, connProxy("http://127.0.0.1:7890")).catch((e) => e);
    expect(err.nonRetryable).toBe(true); expect(raw).not.toHaveBeenCalled();
    const res = await pf.proxyAwareFetch("https://api.example.com/", { redirect: "follow" });
    expect(res.status).toBe(200);
  });
  it("fallback direct hanya env-proxy; proxy koneksi dimaksud gagal = NOL direct; directFallback error = throw nonRetryable", async () => {
    // Upstream2: ekspektasi lama dibalik untuk proxy per-koneksi —
    // intended gagal jaringan tidak pernah direct-retry walau non-strict.
    let calls = 0;
    pf.setRawFetchForTests(async () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
      return new Response("direct-ok");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const connErr = await pf.proxyAwareFetch("https://api.example.com/", {}, connProxy("http://user:secretpw@127.0.0.1:7890")).catch((e) => e);
    expect(connErr.nonRetryable).toBe(true); expect(calls).toBe(1);
    expect(connErr.message).not.toContain("secretpw");

    // Env-proxy saja: fallback direct lama dipertahankan.
    process.env.HTTPS_PROXY = "http://127.0.0.1:7890";
    calls = 0;
    const res = await pf.proxyAwareFetch("https://api.example.com/", {});
    expect(await res.text()).toBe("direct-ok"); expect(calls).toBe(2);
    delete process.env.HTTPS_PROXY;

    calls = 0;
    const err = await pf.proxyAwareFetch("https://api.example.com/",
      { directFallback: "error" }, connProxy("http://127.0.0.1:7890")).catch((e) => e);
    expect(err.nonRetryable).toBe(true); expect(calls).toBe(1);
  });
  it("warn fallback masking: tanpa password proxy / relay_secret", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => {
      calls++;
      if (calls === 1) throw new Error("gagal relay_secret=abcdef0123456789 user:secretpw@host");
      return new Response("ok");
    });
    const warns = [];
    vi.spyOn(console, "warn").mockImplementation((...a) => warns.push(a.join(" ")));
    // Fallback direct kini hanya jalur env-proxy (intended koneksi = throw).
    process.env.HTTPS_PROXY = "http://user:secretpw@127.0.0.1:7890";
    await pf.proxyAwareFetch("https://api.example.com/", {});
    delete process.env.HTTPS_PROXY;
    expect(warns.join("\n")).not.toContain("secretpw");
    expect(warns.join("\n")).not.toContain("abcdef0123456789");
    expect(warns.join("\n")).toContain("127.0.0.1:7890");
  });
  it("connectionNoProxy bypass = direct sungguhan, env proxy tidak diterapkan", async () => {
    process.env.HTTPS_PROXY = "http://127.0.0.1:9999";
    const seen = [];
    pf.setRawFetchForTests(async (url, opts) => { seen.push(opts); return new Response("ok"); });
    await pf.proxyAwareFetch("https://api.example.com/", {},
      connProxy("http://127.0.0.1:7890", { connectionNoProxy: "api.example.com" }));
    expect(seen).toHaveLength(1);
    // Dispatcher direct (bukan ProxyAgent): tidak ada uri proxy.
    expect(seen[0].dispatcher?.constructor?.name).not.toBe("ProxyAgent");
  });
  it("response via proxy di-strip hop-by-hop; direct tidak", async () => {
    pf.setRawFetchForTests(async () => new Response("ok", {
      headers: { connection: "close", "content-length": "2", "x-keep": "1", "set-cookie": "a=b" },
    }));
    const viaProxy = await pf.proxyAwareFetch("https://api.example.com/", {}, connProxy("http://127.0.0.1:7890"));
    expect(viaProxy.headers.get("connection")).toBeNull();
    expect(viaProxy.headers.get("content-length")).toBeNull();
    expect(viaProxy.headers.get("x-keep")).toBe("1");
  });
  it("connectGuard direct: agent variant keyed mode (dispatcher beda per mode)", async () => {
    const seen = [];
    pf.setRawFetchForTests(async (url, opts) => { seen.push(opts.dispatcher); return new Response("ok"); });
    await pf.proxyAwareFetch("https://api.example.com/", { connectGuard: "public-only" });
    await pf.proxyAwareFetch("http://nas.local/", { connectGuard: "non-metadata" });
    await pf.proxyAwareFetch("https://api.example.com/", { connectGuard: "public-only" });
    expect(seen[0]).toBeTruthy(); expect(seen[0]).not.toBe(seen[1]); expect(seen[2]).toBe(seen[0]);
  });
  it("relay lokal + target metadata tetap diblokir", async () => {
    const raw = vi.fn(async () => new Response("ok"));
    pf.setRawFetchForTests(raw);
    const err = await pf.proxyAwareFetch("http://169.254.169.254/", {},
      { vercelRelayUrl: "http://127.0.0.1:3000/relay" }).catch((e) => e);
    expect(err.nonRetryable).toBe(true); expect(raw).not.toHaveBeenCalled();
  });
});

describe("guard transport redirect credential body + cap probe", () => {
  it("307 cross-origin body kredensial: reject opsi guard, drop opsi drop", async () => {
    const orig = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      if (calls === 1) return new Response(null, { status: 307, headers: { location: "https://93.184.216.35/x" } });
      return new Response("ok");
    };
    try {
      await expect(guard.fetchPublic("https://93.184.216.34/x", {
        method: "POST", headers: { Authorization: "Bearer k" }, body: JSON.stringify({ api_key: "k" }),
      })).rejects.toThrow(/Blocked URL/);
      expect(calls).toBe(1);
    } finally { globalThis.fetch = orig; }
  });
  it("readBodyTextCapped streaming cancel saat lewat cap", async () => {
    let cancelled = false;
    let i = 0;
    const body = new ReadableStream({
      pull(c) { if (i++ < 3) c.enqueue(new Uint8Array(10)); else c.close(); },
      cancel() { cancelled = true; },
    });
    await expect(shared.readBodyTextCapped(new Response(body), 15)).rejects.toThrow(/too large/);
    expect(cancelled).toBe(true);
  });
});

describe("sampingan", () => {
  it("opencodeTls key hash kredensial: password beda = session beda, key tanpa password", async () => {
    const { __test__ } = await import("../../open-sse/services/opencodeTlsClient.js");
    const a = __test__.sessionProxyKey("socks5://user:pw-one@127.0.0.1:9050");
    const b = __test__.sessionProxyKey("socks5://user:pw-two@127.0.0.1:9050");
    expect(a).not.toBe(b);
    expect(a).not.toContain("pw-one");
    expect(a).toContain("127.0.0.1:9050");
  });
  it("outboundProxy ALLOWED selaras: socks4/socks5h ditolak, socks5 diterima", async () => {
    const { applyOutboundProxyEnv } = await import("../../src/lib/network/outboundProxy.js");
    for (const bad of ["socks4://127.0.0.1:1080", "socks5h://127.0.0.1:1080"]) {
      expect(() => applyOutboundProxyEnv(
        { outboundProxyEnabled: true, outboundProxyUrl: bad, outboundNoProxy: "" })).toThrow(/socks/i);
      expect(process.env.ALL_PROXY || "").not.toBe(bad);
    }
    // Fix2: skema tak didukung apa pun (ftp) throw eksplisit, bukan
    // diabaikan senyap lalu direct.
    expect(() => applyOutboundProxyEnv(
      { outboundProxyEnabled: true, outboundProxyUrl: "ftp://127.0.0.1:21", outboundNoProxy: "" })).toThrow(/OutboundProxy/);
    expect(process.env.ALL_PROXY || "").not.toBe("ftp://127.0.0.1:21");
    applyOutboundProxyEnv({ outboundProxyEnabled: false });
    applyOutboundProxyEnv({ outboundProxyEnabled: true, outboundProxyUrl: "socks5://127.0.0.1:1080", outboundNoProxy: "" });
    expect(process.env.ALL_PROXY).toBe("socks5://127.0.0.1:1080");
    applyOutboundProxyEnv({ outboundProxyEnabled: false });
  });
});

describe("SSRF3 revise P1-1 credential body 307/308", () => {
  const redirectFetch = (seen) => async (url, init) => {
    seen.push({ url: String(url), init });
    if (seen.length === 1) return new Response(null, {
      status: 307, headers: { location: "https://93.184.216.35/x" },
    });
    return new Response("ok");
  };
  it.each([
    ["form client_secret", "grant_type=authorization_code&code=abc&client_secret=shh", "application/x-www-form-urlencoded"],
    ["form code_verifier saja", "code_verifier=verifier123", "application/x-www-form-urlencoded"],
    ["form grant_type saja", "grant_type=refresh_token&refresh_token=rt", "application/x-www-form-urlencoded"],
    ["JSON code", JSON.stringify({ code: "abc", redirect_uri: "https://app/cb" }), "application/json"],
    ["JSON code_verifier", JSON.stringify({ code_verifier: "v" }), "application/json"],
    ["JSON grant_type", JSON.stringify({ grant_type: "authorization_code" }), "application/json"],
  ])("%s cross-origin 307 ditolak fetchPublic, hop2 tidak di-fetch", async (_n, body, ct) => {
    const orig = globalThis.fetch; const seen = [];
    globalThis.fetch = redirectFetch(seen);
    try {
      const err = await guard.fetchPublic("https://93.184.216.34/token", {
        method: "POST", headers: { "Content-Type": ct }, body,
      }).catch((e) => e);
      expect(err.message).toMatch(/Blocked URL/); expect(err.nonRetryable).toBe(true);
      expect(seen).toHaveLength(1);
    } finally { globalThis.fetch = orig; }
  });
  it("URLSearchParams body code ditolak", async () => {
    const orig = globalThis.fetch; const seen = [];
    globalThis.fetch = redirectFetch(seen);
    try {
      await expect(guard.fetchPublic("https://93.184.216.34/token", {
        method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code: "abc" }),
      })).rejects.toThrow(/Blocked URL/);
      expect(seen).toHaveLength(1);
    } finally { globalThis.fetch = orig; }
  });
  it("mode drop: body+method+content-* dibuang, hop2 GET tanpa kredensial", async () => {
    const seen = [];
    const res = await guard.fetchConfiguredTransport("https://93.184.216.34/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Bearer <redacted>" },
      body: "grant_type=authorization_code&code=abc&client_secret=shh",
    }, {
      transport: redirectFetch(seen),
      crossOriginCredentialBody: "drop",
    });
    expect(res.status).toBe(200); expect(seen).toHaveLength(2);
    expect(seen[1].init.method).toBe("GET");
    expect(seen[1].init.body).toBeUndefined();
    const h = new Headers(seen[1].init.headers);
    expect(h.get("content-type")).toBeNull();
    expect(h.get("authorization")).toBeNull();
  });
  it("fetchConfigured default guard aktif: cross-origin form code ditolak", async () => {
    const orig = globalThis.fetch; const seen = [];
    globalThis.fetch = redirectFetch(seen);
    try {
      await expect(guard.fetchConfigured("http://127.0.0.1:11434/token", {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "grant_type=authorization_code&code=abc",
      })).rejects.toThrow(/Blocked URL/);
      expect(seen).toHaveLength(1);
    } finally { globalThis.fetch = orig; }
  });
  it("regresi self-hosted: fetchConfigured same-origin 307 form code tetap diikuti body utuh", async () => {
    const orig = globalThis.fetch; const seen = [];
    globalThis.fetch = async (url, init) => {
      seen.push({ url: String(url), init });
      if (seen.length === 1) return new Response(null, { status: 307, headers: { location: "/token2" } });
      return new Response("ok");
    };
    try {
      const res = await guard.fetchConfigured("http://127.0.0.1:11434/token", {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "grant_type=authorization_code&code=abc",
      });
      expect(res.status).toBe(200); expect(seen).toHaveLength(2);
      expect(seen[1].init.method).toBe("POST");
      expect(seen[1].init.body).toContain("code=abc");
    } finally { globalThis.fetch = orig; }
  });
  it("body non-kredensial cross-origin 307 tetap diikuti", async () => {
    const orig = globalThis.fetch; const seen = [];
    globalThis.fetch = redirectFetch(seen);
    try {
      const res = await guard.fetchPublic("https://93.184.216.34/x", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "halo", model: "m" }),
      });
      expect(res.status).toBe(200); expect(seen).toHaveLength(2);
      expect(seen[1].init.body).toContain("halo");
    } finally { globalThis.fetch = orig; }
  });
});

describe("SSRF3 revise metadata/relay/strict/mask", () => {
  it("P2-5 isMetadataIp: NAT64 local-use + Alibaba (+mapped/NAT64/6to4)", () => {
    for (const ip of [
      "100.100.100.200", "::ffff:100.100.100.200", "::ffff:6464:64c8",
      "64:ff9b::100.100.100.200", "64:ff9b::169.254.169.254",
      "64:ff9b:1:a9fe:a9fe::", "64:ff9b:1:6464:64c8::",
      "64:ff9b:1::a9fe:a9fe", "2002:6464:64c8::1", "2002:a9fe:a9fe::1",
    ]) expect(shared.isMetadataIp(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "100.100.100.201", "64:ff9b:1:5db8:d822::", "64:ff9b::93.184.216.34"]) {
      expect(shared.isMetadataIp(ip), ip).toBe(false);
    }
    expect(shared.isMetadataHost("100.100.100.200")).toBe(true);
    expect(shared.isMetadataHost("[64:ff9b:1:a9fe:a9fe::]")).toBe(true);
  });
  it("P2-6 endpoint relay metadata diblokir sebelum fetch", async () => {
    const raw = vi.fn(async () => new Response("ok"));
    pf.setRawFetchForTests(raw);
    for (const relay of [
      "https://169.254.169.254/relay", "https://metadata.google.internal/relay",
      "https://100.100.100.200/relay", "http://[64:ff9b:1:a9fe:a9fe::]/relay",
    ]) {
      const err = await pf.proxyAwareFetch("https://api.example.com/", {}, { vercelRelayUrl: relay }).catch((e) => e);
      expect(err.message, relay).toMatch(/Blocked URL/);
      expect(err.nonRetryable, relay).toBe(true);
    }
    expect(raw).not.toHaveBeenCalled();
  });
  it("P2-10 strictProxy + connectionNoProxy bypass sah tidak throw, direct", async () => {
    const seen = [];
    pf.setRawFetchForTests(async (url, opts) => { seen.push(opts); return new Response("ok"); });
    const res = await pf.proxyAwareFetch("https://api.example.com/", {},
      connProxy("http://127.0.0.1:7890", { connectionNoProxy: "api.example.com", strictProxy: true, proxyPoolId: "pool1" }));
    expect(res.status).toBe(200); expect(seen).toHaveLength(1);
    expect(seen[0].dispatcher?.constructor?.name).not.toBe("ProxyAgent");
  });
  it("P1-4 strict + proxyPoolId/connectionProxyPoolId tanpa proxy resolve = throw bentuk persis; Qoder strict saja direct", async () => {
    const raw = vi.fn(async () => new Response("ok"));
    pf.setRawFetchForTests(raw);
    for (const opts of [
      { strictProxy: true, proxyPoolId: "pool1" },
      { strictProxy: true, connectionProxyPoolId: "pool1" },
    ]) {
      const err = await pf.proxyAwareFetch("https://api.example.com/", {}, opts).catch((e) => e);
      expect(err.message).toBe("[ProxyFetch] Proxy required but none resolved (strictProxy=true)");
      expect(err.nonRetryable).toBe(true); expect(err.code).toBe("PROXY_CONFIG");
    }
    expect(raw).not.toHaveBeenCalled();
    const res = await pf.proxyAwareFetch("https://api.example.com/", {}, { strictProxy: true });
    expect(res.status).toBe(200);
  });
  it("P3 maskProxyError password %zz tidak throw + tetap termasking", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => {
      calls++;
      if (calls === 1) throw new Error("gagal user %zzpass di proxy");
      return new Response("ok");
    });
    const warns = [];
    vi.spyOn(console, "warn").mockImplementation((...a) => warns.push(a.join(" ")));
    // Unit langsung: ProxyAgent sendiri menolak URI %zz sebelum
    // fallback, jadi maskProxyError diuji sebagai fungsi publik.
    expect(pf.maskProxyError("http://user:%zzpass@127.0.0.1:7890",
      new Error("gagal user %zzpass di proxy"))).toBe("gagal *** *** di proxy");
    // Fallback direct hanya env-proxy sejak upstream2 (intended = throw).
    process.env.HTTPS_PROXY = "http://user:%25zzpass@127.0.0.1:7890";
    const res = await pf.proxyAwareFetch("https://api.example.com/", {});
    delete process.env.HTTPS_PROXY;
    expect(res.status).toBe(200);
    expect(warns.join("\n")).not.toContain("%zzpass");
    expect(warns.join("\n")).toContain("***");
  });
  it("P3 Blocked errors nonRetryable (assertPublicUrl/downgrade/too-many/pin conflict)", async () => {
    expect((() => { try { guard.assertPublicUrl("http://127.0.0.1/"); } catch (e) { return e; } })().nonRetryable).toBe(true);
    const transport = async () => new Response(null, { status: 302, headers: { location: "http://93.184.216.35/x" } });
    const down = await guard.fetchConfiguredTransport("https://93.184.216.34/x", {}, { transport }).catch((e) => e);
    expect(down.message).toMatch(/downgrade/); expect(down.nonRetryable).toBe(true);
    const loop = async () => new Response(null, { status: 302, headers: { location: "/x" } });
    const many = await guard.fetchConfiguredTransport("https://93.184.216.34/x", {}, { transport: loop, maxRedirects: 1 }).catch((e) => e);
    expect(many.message).toMatch(/too many redirects/); expect(many.nonRetryable).toBe(true);
    const pin = await guard.fetchConfiguredTransport("https://93.184.216.34/x",
      { dispatcher: {} }, { transport: loop, pinPublicHops: true }).catch((e) => e);
    expect(pin.nonRetryable).toBe(true);
  });
  it("P2-9 outbound socks5h/socks4: error eksplisit, env lama dipertahankan", async () => {
    const { applyOutboundProxyEnv } = await import("../../src/lib/network/outboundProxy.js");
    applyOutboundProxyEnv({ outboundProxyEnabled: true, outboundProxyUrl: "http://127.0.0.1:8080", outboundNoProxy: "" });
    expect(process.env.ALL_PROXY).toBe("http://127.0.0.1:8080/");
    for (const bad of ["socks5h://127.0.0.1:1080", "socks4://127.0.0.1:1080", "socks4a://127.0.0.1:1080"]) {
      expect(() => applyOutboundProxyEnv(
        { outboundProxyEnabled: true, outboundProxyUrl: bad, outboundNoProxy: "" }), bad).toThrow(/socks/i);
      expect(process.env.ALL_PROXY).toBe("http://127.0.0.1:8080/");
      expect(process.env.HTTP_PROXY).toBe("http://127.0.0.1:8080/");
    }
    applyOutboundProxyEnv({ outboundProxyEnabled: false });
  });
});
