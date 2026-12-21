// Batch upstream2 — proxy intended, media caps, cookie boundary,
// suggested-models preservasi. Mock hanya boundary transport mentah
// (setRawFetchForTests) + konteks browser palsu untuk harvest.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pf = await import("../../open-sse/utils/proxyFetch.js");
const { harvest } = await import("../../open-sse/services/webLogin.js");
const { absorbSetCookies, beginSession } = await import("../../src/lib/mimoLoginSession.js");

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
const netFail = () => Object.assign(new Error("connect ECONNREFUSED user:secretpw@127.0.0.1:7890"), { code: "ECONNREFUSED" });

describe("slice2 intended proxy gagal = NOL direct", { timeout: 20000 }, () => {
  it("koneksi non-strict gagal jaringan -> throw masked nonRetryable, raw sekali", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => { calls++; throw netFail(); });
    const err = await pf.proxyAwareFetch("https://api.example.com/", {},
      connProxy("http://user:secretpw@127.0.0.1:7890")).catch((e) => e);
    expect(calls).toBe(1);
    expect(err.nonRetryable).toBe(true);
    expect(err.message).not.toContain("secretpw");
  });

  it("env-proxy saja gagal -> fallback direct lama dipertahankan", async () => {
    process.env.HTTPS_PROXY = "http://127.0.0.1:7890";
    let calls = 0;
    pf.setRawFetchForTests(async () => { calls++; if (calls === 1) throw netFail(); return new Response("direct-ok"); });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await pf.proxyAwareFetch("https://api.example.com/", {});
    expect(await res.text()).toBe("direct-ok");
    expect(calls).toBe(2);
  });

  it("connectionNoProxy cocok = direct sah walau intended+strict", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => { calls++; return new Response("ok"); });
    const res = await pf.proxyAwareFetch("https://api.example.com/", {},
      connProxy("http://127.0.0.1:7890", { connectionNoProxy: "api.example.com", strictProxy: true }));
    expect(res.status).toBe(200);
    expect(calls).toBe(1);
  });

  it("P3-3: strict+intended tak ter-resolve+env proxy -> gate menolak, nol egress env", async () => {
    process.env.HTTPS_PROXY = "http://127.0.0.1:9999";
    const raw = vi.fn(async () => new Response("ok"));
    pf.setRawFetchForTests(raw);
    const err = await pf.proxyAwareFetch("https://api.example.com/", {},
      { connectionProxyEnabled: true, connectionProxyUrl: "", connectionProxyPoolId: "pool-strict", strictProxy: true }).catch((e) => e);
    expect(err.nonRetryable).toBe(true);
    expect(raw).not.toHaveBeenCalled();
  });

  it("P3-3: strict+intended tak ter-resolve+env proxy+NO_PROXY cocok -> tetap menolak", async () => {
    process.env.HTTPS_PROXY = "http://127.0.0.1:9999";
    process.env.NO_PROXY = "api.example.com";
    const raw = vi.fn(async () => new Response("ok"));
    pf.setRawFetchForTests(raw);
    const err = await pf.proxyAwareFetch("https://api.example.com/", {},
      { connectionProxyEnabled: true, connectionProxyUrl: "", strictProxy: true }).catch((e) => e);
    expect(err.nonRetryable).toBe(true);
    expect(raw).not.toHaveBeenCalled();
  });

  it("adapter proxyCapable intended gagal -> throw, nol direct", async () => {
    const directFetch = Object.assign(vi.fn(async () => { throw netFail(); }), { proxyCapable: true });
    const raw = vi.fn(async () => new Response("direct"));
    pf.setRawFetchForTests(raw);
    const err = await pf.proxyAwareFetch("https://api.example.com/", { directFetch },
      connProxy("http://127.0.0.1:7890")).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(raw).not.toHaveBeenCalled();
    expect(directFetch).toHaveBeenCalledTimes(1);
  });

  it("abort intended: error abort diteruskan, nol direct", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => { calls++; throw Object.assign(new Error("aborted"), { name: "AbortError" }); });
    const err = await pf.proxyAwareFetch("https://api.example.com/", {},
      connProxy("http://127.0.0.1:7890")).catch((e) => e);
    expect(calls).toBe(1);
    expect(err.name).toBe("AbortError");
  });

  it("body stream intended gagal: nol direct (body tak di-replay)", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => { calls++; throw netFail(); });
    const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("x")); c.close(); } });
    const err = await pf.proxyAwareFetch("https://api.example.com/", { method: "POST", body, duplex: "half" },
      connProxy("http://127.0.0.1:7890")).catch((e) => e);
    expect(calls).toBe(1);
    expect(err.nonRetryable).toBe(true);
  });
});

describe("slice4a webLogin harvest cookie/localStorage boundary", { timeout: 20000 }, () => {
  const cfg = {
    cookieDomain: ".deepseek.com",
    tokenSources: [{ type: "localStorage", name: "userToken" }, { type: "cookie", name: "sess", optional: true }],
  };
  const page = (url, value) => ({ url: () => url, evaluate: async () => (value ? { userToken: value } : {}) });
  const ctx = (cookies, pages) => ({ cookies: async () => cookies, pages: () => pages });

  it("localStorage hanya halaman hostname cocok dot-boundary", async () => {
    const evil = await harvest(ctx([], [page("https://evildeepseek.com/", "tok-evil"), page("https://deepseek.com.evil.com/", "tok-evil2")]), cfg);
    expect(evil.localStorageValues.userToken).toBeUndefined();
    expect(evil.ready).toBe(false);
    const good = await harvest(ctx([], [page("https://chat.deepseek.com/sign_in", "tok-good")]), cfg);
    expect(good.localStorageValues.userToken).toBe("tok-good");
    const apex = await harvest(ctx([], [page("https://deepseek.com/", "tok-apex")]), cfg);
    expect(apex.localStorageValues.userToken).toBe("tok-apex");
  });

  it("cookie evildeepseek/deepseek.com.evil ditolak, chat.deepseek/.deepseek diterima", async () => {
    const cookies = [
      { name: "a", value: "1", domain: "evildeepseek.com" },
      { name: "b", value: "2", domain: "deepseek.com.evil.com" },
      { name: "sess", value: "3", domain: "chat.deepseek.com" },
      { name: "d", value: "4", domain: ".deepseek.com" },
    ];
    const out = await harvest(ctx(cookies, [page("https://chat.deepseek.com/", "tok")]), cfg);
    expect(out.cookieHeader).toContain("sess=3");
    expect(out.cookieHeader).toContain("d=4");
    expect(out.cookieHeader).not.toContain("a=1");
    expect(out.cookieHeader).not.toContain("b=2");
  });

  it("cookieDomain kosong = tolak semua cookie + localStorage", async () => {
    const out = await harvest(
      ctx([{ name: "sess", value: "3", domain: "chat.deepseek.com" }], [page("https://chat.deepseek.com/", "tok")]),
      { ...cfg, cookieDomain: "" },
    );
    expect(out.cookieHeader).toBe("");
    expect(out.localStorageValues.userToken).toBeUndefined();
    expect(out.ready).toBe(false);
  });
});

describe("slice4b mimo parseSetCookie Domain boundary", { timeout: 20000 }, () => {
  function absorb(raw, url = "https://account.xiaomi.com/pass/serviceLogin") {
    const sess = beginSession("cn");
    const res = { headers: { getSetCookie: () => [raw] } };
    absorbSetCookies(sess, res, url);
    return [...sess.jar.values()][0];
  }
  it.each([
    ["Domain=.xiaomi.com", "xiaomi.com"],
    ["Domain=account.xiaomi.com", "account.xiaomi.com"],
    ["Domain=XIAOMI.COM", "xiaomi.com"],
    ["Domain=.xiaomi.com.", "xiaomi.com"],
    ["Domain=evil.com", "account.xiaomi.com"],
    ["Domain=account.xiaomi.com.evil.com", "account.xiaomi.com"],
    ["Domain=com", "account.xiaomi.com"],
    ["Domain=evilxiaomi.com", "account.xiaomi.com"],
    ["", "account.xiaomi.com"],
  ])("Set-Cookie %s -> domain %s", (attr, want) => {
    const c = absorb(`passToken=abc; Path=/; ${attr}`);
    expect(c.domain).toBe(want);
  });
  it("host IP: Domain suffix IP ditolak host-only, Domain IP persis diterima", () => {
    expect(absorb("a=1; Domain=0.1", "https://192.168.0.1/login").domain).toBe("192.168.0.1");
    expect(absorb("a=1; Domain=192.168.0.1", "https://192.168.0.1/login").domain).toBe("192.168.0.1");
    expect(absorb("a=1; Domain=168.0.1", "https://192.168.0.1/login").domain).toBe("192.168.0.1");
  });
});

describe("ledger suggested-models SSRF preservasi wiring route", { timeout: 20000 }, () => {
  it("private/metadata/localhost./userinfo -> {data:[]} nol egress; type asing 400", async () => {
    const { GET } = await import("../../src/app/api/providers/suggested-models/route.js");
    const origFetch = globalThis.fetch;
    let egress = 0;
    globalThis.fetch = async () => { egress++; return new Response("{}"); };
    try {
      for (const url of [
        "http://127.0.0.1:8080/models", "http://169.254.169.254/latest/meta-data",
        "http://localhost./models", "https://user:pass@api.example.com/models",
        "http://10.0.0.5/models", "http://[::1]/models",
      ]) {
        const res = await GET(new Request(`http://localhost/api/providers/suggested-models?url=${encodeURIComponent(url)}&type=openai`));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ data: [] });
      }
      expect(egress).toBe(0);
      const bad = await GET(new Request("http://localhost/api/providers/suggested-models?url=https://api.example.com/models&type=asing-xyz"));
      expect(bad.status).toBe(400);
      expect(egress).toBe(0);
    } finally { globalThis.fetch = origFetch; }
  });
});

describe("slice6 proxyFetch fresh-socket no-replay + BaseExecutor retry custom", { timeout: 20000 }, () => {
  it("noReplay policy: stale socket TIDAK replay fresh; provider biasa replay preservasi", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error("socket closed"), { code: "UND_ERR_SOCKET" });
      return new Response("fresh-ok");
    });
    const err = await pf.proxyAwareFetch("https://api.example.com/", { method: "POST", body: "{}", noReplay: true }).catch((e) => e);
    expect(calls).toBe(1);
    expect(err.code).toBe("UND_ERR_SOCKET");
    calls = 0;
    const res = await pf.proxyAwareFetch("https://api.example.com/", { method: "POST", body: "{}" });
    expect(await res.text()).toBe("fresh-ok");
    expect(calls).toBe(2);
  });

  it("BaseExecutor custom node: 504/reset nol retry internal, 503 body + ECONNREFUSED retry boleh", async () => {
    const { BaseExecutor } = await import("../../open-sse/executors/base.js");
    const mk = () => new BaseExecutor("openai-compatible-chat-uuid", {
      id: "openai-compatible-chat-uuid",
      retry: { 502: { attempts: 2, delayMs: 1 }, 503: { attempts: 2, delayMs: 1 }, 504: { attempts: 2, delayMs: 1 } },
    });
    const creds = { apiKey: "k", providerSpecificData: { baseUrl: "https://api.example.com/v1" } };
    const run = (ex) => ex.execute({ model: "m1", body: { messages: [] }, stream: false, credentials: creds, log: null });

    let calls = 0;
    pf.setRawFetchForTests(async () => { calls++; return new Response(JSON.stringify({ error: { message: "gw timeout" } }), { status: 504, headers: { "Content-Type": "application/json" } }); });
    expect((await run(mk())).response.status).toBe(504);
    expect(calls).toBe(1);

    calls = 0;
    pf.setRawFetchForTests(async () => { calls++; throw Object.assign(new Error("reset"), { code: "ECONNRESET" }); });
    await expect(run(mk())).rejects.toThrow(/reset/);
    expect(calls).toBe(1);

    calls = 0;
    pf.setRawFetchForTests(async () => { calls++; return new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: 503, headers: { "Content-Type": "application/json" } }); });
    expect((await run(mk())).response.status).toBe(503);
    expect(calls).toBeGreaterThan(1);

    calls = 0;
    pf.setRawFetchForTests(async () => { calls++; throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" }); });
    await expect(run(mk())).rejects.toThrow(/refused/);
    expect(calls).toBeGreaterThan(1);
  });
});
