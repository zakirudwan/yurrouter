// Fix REVISE reviewer batch upstream2 — P2-1/P2-2 + P3-1..P3-6.
// Mock hanya boundary: executor upstream (getExecutor), usageDb,
// transport mentah (setRawFetchForTests), adapter stealth.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn(), refresh: vi.fn(async () => null) }));
vi.mock("open-sse/executors/index.js", () => ({
  getExecutor: () => ({ execute: mocks.execute, refreshCredentials: mocks.refresh, noAuth: false }),
}));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: async () => {},
  saveRequestDetail: async () => {},
  saveRequestUsage: async () => {},
}));
vi.mock("../../src/lib/yur/tlsStealth.js", () => ({
  stealthFetch: async (url, options, { fallbackFetch }) => fallbackFetch(url, options),
}));

const { BaseExecutor } = await import("../../open-sse/executors/base.js");
const pf = await import("../../open-sse/utils/proxyFetch.js");
const { buildErrorBody, createErrorResult, sanitizeErrorMessage } =
  await import("../../open-sse/utils/error.js");
const { handleFusionChat } = await import("../../open-sse/services/combo.js");
const { absorbSetCookies, beginSession } = await import("../../src/lib/mimoLoginSession.js");
const { handleChatCore } = await import("open-sse/handlers/chatCore.js");
const { hasNoReplay } = await import("../../open-sse/utils/noReplay.js");

const PROXY_VARS = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy",
  "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
  "YUR_FEATURE_TLS_STEALTH", "NEXT_PUBLIC_YUR_FEATURE_TLS_STEALTH"];
let savedEnv;
beforeEach(() => {
  savedEnv = Object.fromEntries(PROXY_VARS.map((k) => [k, process.env[k]]));
  for (const k of PROXY_VARS) delete process.env[k];
  pf.resetDirectDispatchersForTests?.();
  vi.clearAllMocks();
  mocks.refresh.mockResolvedValue(null);
});
afterEach(() => {
  pf.setRawFetchForTests(null);
  for (const k of PROXY_VARS) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
  vi.restoreAllMocks();
});
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

describe("P2-1 BaseExecutor retry custom: 5xx kosong nol retry internal", { timeout: 20000 }, () => {
  const retry = { 500: { attempts: 2, delayMs: 1 }, 502: { attempts: 2, delayMs: 1 },
    503: { attempts: 2, delayMs: 1 }, 504: { attempts: 2, delayMs: 1 } };
  const mk = (provider = "openai-compatible-chat-uuid", extra = {}) =>
    new BaseExecutor(provider, { id: provider, retry, ...extra });
  const creds = { apiKey: "k", providerSpecificData: { baseUrl: "https://api.example.com/v1" } };
  const run = (ex) => ex.execute({ model: "m1", body: { messages: [] }, stream: false, credentials: creds, log: null });

  it.each([500, 502, 503])("custom %s body kosong -> tepat 1 panggilan", async (status) => {
    let calls = 0;
    pf.setRawFetchForTests(async () => { calls++; return new Response("", { status }); });
    expect((await run(mk())).response.status).toBe(status);
    expect(calls).toBe(1);
  });

  it("custom 503 kosong + x-request-id saja -> 1 panggilan (bukan bukti terjawab)", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => {
      calls++;
      return new Response("", { status: 503, headers: { "x-request-id": "req-123", "request-id": "req-456" } });
    });
    expect((await run(mk())).response.status).toBe(503);
    expect(calls).toBe(1);
  });

  it("preservasi: custom 503 kosong + retry-after -> retry; body terjawab -> retry", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => {
      calls++;
      return new Response("", { status: 503, headers: { "Retry-After": "1" } });
    });
    await run(mk());
    expect(calls).toBeGreaterThan(1);
    calls = 0;
    pf.setRawFetchForTests(async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: "overloaded" } }),
        { status: 503, headers: { "Content-Type": "application/json" } });
    });
    await run(mk());
    expect(calls).toBeGreaterThan(1);
  });

  it("preservasi: provider biasa 503 kosong -> retry internal lama", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => { calls++; return new Response("", { status: 503 }); });
    const ex = new BaseExecutor("deepseek", { id: "deepseek", baseUrl: "https://api.example.com/v1", retry });
    await ex.execute({ model: "m1", body: { messages: [] }, stream: false, credentials: creds, log: null });
    expect(calls).toBeGreaterThan(1);
  });

  it("clone answered cap: whitespace raksasa lalu teks di luar cap -> 1 panggilan", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => {
      calls++;
      return new Response(`${" ".repeat(200000)}x`, { status: 503 });
    });
    expect((await run(mk())).response.status).toBe(503);
    expect(calls).toBe(1);
  });

  it("connect-timeout timer header custom -> 1 panggilan; biasa retry; UND_ERR_CONNECT_TIMEOUT custom retry", async () => {
    const hangUntilAbort = (counter) => async (url, options) => {
      counter.n++;
      await new Promise((_, reject) => {
        options.signal.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
      });
    };
    const c1 = { n: 0 };
    pf.setRawFetchForTests(hangUntilAbort(c1));
    await expect(run(mk("openai-compatible-chat-uuid", { timeoutMs: 20 }))).rejects.toBeTruthy();
    expect(c1.n).toBe(1);

    const c2 = { n: 0 };
    pf.setRawFetchForTests(hangUntilAbort(c2));
    const plain = new BaseExecutor("deepseek",
      { id: "deepseek", baseUrl: "https://api.example.com/v1", retry, timeoutMs: 20 });
    await expect(plain.execute({ model: "m1", body: { messages: [] }, stream: false, credentials: creds, log: null }))
      .rejects.toBeTruthy();
    expect(c2.n).toBeGreaterThan(1);

    let calls = 0;
    pf.setRawFetchForTests(async () => {
      calls++;
      throw Object.assign(new Error("connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" });
    });
    await expect(run(mk())).rejects.toThrow(/connect timeout/);
    expect(calls).toBeGreaterThan(1);
  });

  it("P3-6 anthropic-compatible custom: 503 kosong 1 panggilan, body terjawab retry", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => { calls++; return new Response("", { status: 503 }); });
    expect((await run(mk("anthropic-compatible-chat-uuid"))).response.status).toBe(503);
    expect(calls).toBe(1);
    calls = 0;
    pf.setRawFetchForTests(async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: 503 });
    });
    await run(mk("anthropic-compatible-chat-uuid"));
    expect(calls).toBeGreaterThan(1);
  });
});

describe("P3-6 chatCore answered: x-request-id saja bukan terjawab, anthropic marker", { timeout: 20000 }, () => {
  const body = { model: "x", stream: false, messages: [{ role: "user", content: "hai" }] };
  async function core(provider) {
    return handleChatCore({
      body: { ...body, model: `${provider}/m1` },
      modelInfo: { provider, model: "m1" },
      credentials: { apiKey: "k", providerSpecificData: { baseUrl: "https://api.example.com/v1" } },
      log: null, connectionId: "c1", apiKey: "key-1",
      clientRawRequest: { endpoint: "/v1/chat/completions", headers: {}, body },
    });
  }
  it("custom 503 kosong + x-request-id -> marker no-replay", async () => {
    mocks.execute.mockImplementation(async () => ({
      response: new Response("", { status: 503, headers: { "x-request-id": "req-1" } }),
      url: "https://api.example.com/v1", headers: {},
    }));
    const result = await core("openai-compatible-chat-uuid");
    expect(hasNoReplay(result.response)).toBe(true);
  });
  it("anthropic-compatible reset -> marker; 503 body terjawab -> tanpa marker", async () => {
    mocks.execute.mockImplementation(async () => {
      throw Object.assign(new Error("reset"), { code: "ECONNRESET" });
    });
    expect(hasNoReplay((await core("anthropic-compatible-chat-uuid")).response)).toBe(true);
    mocks.execute.mockImplementation(async () => ({
      response: new Response(JSON.stringify({ error: { message: "overloaded" } }),
        { status: 503, headers: { "Content-Type": "application/json" } }),
      url: "https://api.example.com/v1", headers: {},
    }));
    expect(hasNoReplay((await core("anthropic-compatible-chat-uuid")).response)).toBe(false);
  });
});

describe("P2-2 error wire: assignment JSON berkutip, bare sk-, errorCode validasi", { timeout: 20000 }, () => {
  it("JSON berkutip: kunci+ nilai berkutip ter-redact semua", () => {
    const msg = 'upstream {"api_key": "jsonsecret123", "access_token":"toksecret456",'
      + ' \'password\': \'pwsecret789\', "authorization": "authsecret000"} gagal';
    const out = buildErrorBody(502, msg).error.message;
    for (const s of ["jsonsecret123", "toksecret456", "pwsecret789", "authsecret000"]) {
      expect(out).not.toContain(s);
    }
  });
  it("bare sk- pendek ter-redact", () => {
    expect(sanitizeErrorMessage("kunci sk-abc123 bocor")).not.toContain("sk-abc123");
    expect(sanitizeErrorMessage("kunci sk-xyz bocor")).not.toContain("sk-xyz");
  });
  it("errorCode hanya ^[A-Za-z0-9_.-]{1,64}$; selain itu generik, kode sah utuh", () => {
    expect(buildErrorBody(403, "x", "model_not_allowed").error.code).toBe("model_not_allowed");
    expect(buildErrorBody(403, "x", "rate-limit.v2_1").error.code).toBe("rate-limit.v2_1");
    for (const bad of ["sk-secretcode123", "kode dengan spasi", "a".repeat(65),
      "secret/token", "code\ninjection", ""]) {
      const code = buildErrorBody(502, "x", bad).error.code;
      expect(code).not.toBe(bad);
      expect(code).toBe("bad_gateway");
    }
    // sk- berbentuk kode sah secara pola tapi rahasia: tetap generik.
    expect(buildErrorBody(502, "x", "sk-abc123secret").error.code).toBe("bad_gateway");
    const res = createErrorResult(502, "x", undefined, null, "bad code secret");
    expect(res.errorCode).toBeNull();
  });
  it("P3-6 jangan over-redact aman: token:8192 + at capacity utuh, stack tetap dibuang", () => {
    expect(sanitizeErrorMessage("token limit token:8192 exceeded")).toContain("token:8192");
    expect(sanitizeErrorMessage("at capacity, try later")).toBe("at capacity, try later");
    const stacked = sanitizeErrorMessage(
      "boom\n    at handler (/home/operator/app/server.js:10:5)\nat capacity now");
    expect(stacked).not.toContain("at handler");
    expect(stacked).toContain("at capacity now");
    // Assignment rahasia sungguhan tetap ter-redact.
    expect(sanitizeErrorMessage("token=abc123secret")).not.toContain("abc123secret");
    expect(sanitizeErrorMessage("password:1234")).not.toContain("1234");
  });
});

describe("P3-1 fusion degrade body.tools -> replay body asli", { timeout: 20000 }, () => {
  const completion = (text) => ({
    id: "x", object: "chat.completion", created: 1, model: "m",
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
  });
  const panelRes = (text) => new Response(JSON.stringify(completion(text)),
    { status: 200, headers: { "Content-Type": "application/json" } });
  async function degrade(body) {
    const calls = [];
    const handleSingleModel = vi.fn(async (b, m) => {
      calls.push({ m, tools: b.tools, stream: b.stream });
      if (m === "p/b") return panelRes(calls.length > 3 ? "replay-tools" : "satu-satunya");
      return new Response("err", { status: 500 });
    });
    const res = await handleFusionChat({
      body, models: ["p/a", "p/b", "p/c"], handleSingleModel, log,
      comboName: "combo-a", judgeModel: "p/judge",
      tuning: { stragglerGraceMs: 1, panelHardTimeoutMs: 5000 },
    });
    return { res, calls };
  }
  const base = { model: "combo-a", stream: false, messages: [{ role: "user", content: "hai" }] };
  it("body.tools non-kosong: replay body asli ke model yang sama", async () => {
    const tools = [{ type: "function", function: { name: "cek_cuaca" } }];
    const { res, calls } = await degrade({ ...base, tools });
    expect(calls).toHaveLength(4);
    expect(calls[3].m).toBe("p/b");
    expect(calls[3].tools).toEqual(tools);
    expect((await res.json()).choices[0].message.content).toBe("replay-tools");
  });
  it("preservasi: tanpa tools / tools kosong -> respons panel langsung nol replay", async () => {
    for (const body of [base, { ...base, tools: [] }]) {
      const { res, calls } = await degrade(body);
      expect(calls).toHaveLength(3);
      expect((await res.json()).choices[0].message.content).toBe("satu-satunya");
    }
  });
});

describe("P3-3 mimo Domain public-suffix pendek ditolak", { timeout: 20000 }, () => {
  function absorb(raw, url) {
    const sess = beginSession("cn");
    absorbSetCookies(sess, { headers: { getSetCookie: () => [raw] } }, url);
    return [...sess.jar.values()][0];
  }
  it.each([
    ["a=1; Domain=co.uk", "https://www.example.co.uk/login", "www.example.co.uk"],
    ["a=1; Domain=example.co.uk", "https://www.example.co.uk/login", "example.co.uk"],
    ["a=1; Domain=github.io", "https://foo.github.io/login", "foo.github.io"],
    ["a=1; Domain=foo.github.io", "https://www.foo.github.io/login", "foo.github.io"],
    ["a=1; Domain=org.uk", "https://www.example.org.uk/login", "www.example.org.uk"],
    ["a=1; Domain=com.au", "https://www.example.com.au/login", "www.example.com.au"],
  ])("%s @ %s -> %s", (raw, url, want) => {
    expect(absorb(raw, url).domain).toBe(want);
  });
});

describe("P3-4/P3-5/P3-6 proxyFetch stealth mask, bare sk-, intended tak ter-resolve", { timeout: 20000 }, () => {
  const connProxy = (url, extra = {}) => ({ connectionProxyEnabled: true, connectionProxyUrl: url, ...extra });
  it("stealth strict: error proxy ter-mask (kredensial + bare sk-)", async () => {
    process.env.YUR_FEATURE_TLS_STEALTH = "1";
    pf.setRawFetchForTests(async () => {
      throw new Error("connect user:secretpw@127.0.0.1:7890 gagal sk-abc123secret");
    });
    const err = await pf.proxyAwareFetch("https://api.example.com/", {},
      connProxy("http://user:secretpw@127.0.0.1:7890", { strictProxy: true })).catch((e) => e);
    expect(err.message).toMatch(/strictProxy=true/);
    expect(err.message).not.toContain("secretpw");
    expect(err.message).not.toContain("sk-abc123secret");
  });
  it("maskProxyError bare sk- pin", () => {
    const out = pf.maskProxyError("http://user:secretpw@127.0.0.1:7890",
      new Error("gagal secretpw sk-xyz789secret"));
    expect(out).not.toContain("secretpw");
    expect(out).not.toContain("sk-xyz789secret");
  });
  it("intended tak ter-resolve non-strict -> throw nol egress (pool/enabled), env tak menolong", async () => {
    process.env.HTTPS_PROXY = "http://127.0.0.1:9999";
    const raw = vi.fn(async () => new Response("ok"));
    pf.setRawFetchForTests(raw);
    for (const opts of [
      { connectionProxyPoolId: "pool-1" },
      { proxyPoolId: "pool-1", strictProxy: false },
      { connectionProxyEnabled: true, connectionProxyUrl: "" },
    ]) {
      const err = await pf.proxyAwareFetch("https://api.example.com/", {}, opts).catch((e) => e);
      expect(err.nonRetryable).toBe(true);
    }
    expect(raw).not.toHaveBeenCalled();
  });
  it("preservasi: env-only fallback, connectionNoProxy direct, url tersimpan tapi disabled direct", async () => {
    process.env.HTTPS_PROXY = "http://127.0.0.1:7890";
    let calls = 0;
    pf.setRawFetchForTests(async () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
      return new Response("direct-ok");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await (await pf.proxyAwareFetch("https://api.example.com/", {})).text()).toBe("direct-ok");

    delete process.env.HTTPS_PROXY;
    calls = 0;
    pf.setRawFetchForTests(async () => { calls++; return new Response("ok"); });
    const bypass = await pf.proxyAwareFetch("https://api.example.com/", {},
      connProxy("http://127.0.0.1:7890", { connectionNoProxy: "api.example.com" }));
    expect(bypass.status).toBe(200);
    const disabled = await pf.proxyAwareFetch("https://api.example.com/", {},
      { connectionProxyEnabled: false, connectionProxyUrl: "http://127.0.0.1:7890" });
    expect(disabled.status).toBe(200);
    expect(calls).toBe(2);
  });
});
