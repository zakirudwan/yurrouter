// Batch upstream2 21 Des 2026 — wiring chatCore/combo/fusion asli.
// Mock hanya boundary: executor upstream (getExecutor) + usageDb.
import { beforeEach, describe, expect, it, vi } from "vitest";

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

const { handleChatCore } = await import("open-sse/handlers/chatCore.js");
const { handleComboChat, handleFusionChat } = await import("../../open-sse/services/combo.js");
const { createChatPipeline } = await import("../../src/lib/yur/chatPipeline.js");
const { createResponseCache } = await import("../../src/lib/yur/responseCache.js");
const { buildErrorBody, errorResponse, writeStreamError, unavailableResponse } =
  await import("../../open-sse/utils/error.js");

const completion = (text = "halo") => ({
  id: "chatcmpl-test", object: "chat.completion", created: 1, model: "m",
  choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
  usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
});
const SSE_BODY = [
  `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "gpt-4o-mini", choices: [{ index: 0, delta: { role: "assistant", content: "halo" }, finish_reason: null }] })}`,
  "",
  `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "gpt-4o-mini", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })}`,
  "", "data: [DONE]", "",
].join("\n");
const bodyOf = (extra = {}) => ({
  model: "combo-a", temperature: 0, stream: false,
  messages: [{ role: "user", content: "hai" }], ...extra,
});
const upstreamJson = (headers = {}, text = "halo") => ({
  response: new Response(JSON.stringify(completion(text)), {
    status: 200, headers: { "Content-Type": "application/json", ...headers },
  }),
  url: "https://upstream.example/v1/chat/completions", headers: {},
});
const upstreamSse = (headers = {}) => ({
  response: new Response(SSE_BODY, {
    status: 200, headers: { "Content-Type": "text/event-stream", ...headers },
  }),
  url: "https://upstream.example/v1/chat/completions", headers: {},
});
function makePipeline() {
  return createChatPipeline({ flags: { responseCache: true }, cache: createResponseCache({ enabled: true }) });
}
async function runRequest(pipeline, { provider = "deepseek", model = "deepseek-chat", body = bodyOf(), piiUnmask = null } = {}) {
  const ctx = pipeline.begin({
    body, comboName: "combo-a",
    comboStrategies: { "combo-a": { pipeline: { cache: true } } },
    apiKey: "key-1", stream: body.stream === true,
  });
  expect(ctx).not.toBeNull();
  if (ctx.cacheHit) return { cacheHit: true, response: ctx.cachedResponse() };
  const result = await ctx.tryTarget(
    { targetKey: `${provider}/${model}`, modelIds: ["combo-a"], body },
    (dispatchBody) => handleChatCore({
      body: { ...dispatchBody, model: `${provider}/${model}` },
      modelInfo: { provider, model },
      credentials: { apiKey: "upstream-key" }, log: null,
      clientRawRequest: { endpoint: "/v1/chat/completions", headers: {}, body: dispatchBody },
      connectionId: "conn-1", apiKey: "key-1", piiUnmask,
    }),
  );
  const response = result.response ? await ctx.finish(result.response) : null;
  return { cacheHit: false, response, result };
}
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
beforeEach(() => { vi.clearAllMocks(); });

describe("slice1 Cache-Control public sanitasi wiring chatCore", { timeout: 20000 }, () => {
  it("non-stream public/s-maxage -> client private,no-store, retry/ratelimit utuh, tidak tersimpan", async () => {
    mocks.execute.mockImplementation(async () => upstreamJson({
      "Cache-Control": "public, s-maxage=60, max-age=60",
      "Retry-After": "7", "anthropic-ratelimit-requests-remaining": "9", Vary: "Authorization",
    }));
    const pipeline = makePipeline();
    const first = await runRequest(pipeline);
    expect(first.response.headers.get("cache-control")).toBe("private, no-store");
    expect(first.response.headers.get("retry-after")).toBe("7");
    expect(first.response.headers.get("anthropic-ratelimit-requests-remaining")).toBe("9");
    expect(first.response.headers.get("vary")).toContain("Authorization");
    const second = await runRequest(pipeline);
    expect(second.cacheHit).toBe(false);
    expect(mocks.execute).toHaveBeenCalledTimes(2);
  });

  it("sseToJson public -> private,no-store + tidak tersimpan", async () => {
    mocks.execute.mockImplementation(async () => upstreamSse({ "Cache-Control": "public, max-age=60" }));
    const pipeline = makePipeline();
    const opts = { provider: "openai", model: "gpt-4o-mini" };
    const first = await runRequest(pipeline, opts);
    expect(first.response.headers.get("cache-control")).toBe("private, no-store");
    expect((await runRequest(pipeline, opts)).cacheHit).toBe(false);
    expect(mocks.execute).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["public, max-age=60", "no-cache"],
    ["max-age=60", "no-cache"],
    ["no-store", "no-store"],
    ["private", "private"],
  ])("streaming upstream cc=%s -> client cc mengandung %s (lemah tak menimpa SSE)", async (cc, want) => {
    mocks.execute.mockImplementation(async () => upstreamSse({ "Cache-Control": cc, Vary: "*" }));
    const pipeline = makePipeline();
    const { response } = await runRequest(pipeline, { body: bodyOf({ stream: true }) });
    expect(response.headers.get("cache-control")).toContain(want);
    if (want === "no-cache") expect(response.headers.get("cache-control")).not.toContain("public");
    expect(response.headers.get("vary")).toContain("*");
    await response.text();
  });
});

describe("slice1 fusion sinyal store-block agregasi", { timeout: 20000 }, () => {
  const panelRes = (text, headers = {}) => new Response(JSON.stringify(completion(text)), {
    status: 200, headers: { "Content-Type": "application/json", ...headers },
  });
  async function fusionThenFinish(handleSingleModel, body = bodyOf()) {
    const pipeline = makePipeline();
    const ctx = pipeline.begin({
      body, comboName: "combo-a",
      comboStrategies: { "combo-a": { pipeline: { cache: true } } },
      apiKey: "key-1", stream: body.stream === true,
    });
    const res = await handleFusionChat({
      body, models: ["p/a", "p/b", "p/c"], handleSingleModel, log, comboName: "combo-a", judgeModel: "p/judge",
      tuning: { stragglerGraceMs: 1, panelHardTimeoutMs: 5000 },
    });
    const final = await ctx.finish(res);
    // Request kedua identik: hit hanya bila finish menyimpan.
    const ctx2 = pipeline.begin({
      body, comboName: "combo-a",
      comboStrategies: { "combo-a": { pipeline: { cache: true } } },
      apiKey: "key-1", stream: body.stream === true,
    });
    return { final, stored: !!ctx2.cacheHit };
  }

  it("panel no-store + judge bersih -> tidak masuk cache", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (b, m) => {
      calls.push(m);
      if (m === "p/a") return panelRes("jawaban a", { "Cache-Control": "no-store" });
      if (m === "p/b") return panelRes("jawaban b");
      if (m === "p/c") return panelRes("jawaban c");
      return panelRes("sintesis judge");
    });
    const { final, stored } = await fusionThenFinish(handleSingleModel);
    expect(final.status).toBe(200);
    expect(stored).toBe(false);
  });

  it("panel Set-Cookie (penanda internal) + judge bersih -> tidak masuk cache, cookie tak bocor", async () => {
    const { markUpstreamSetCookie } = await import("../../open-sse/utils/upstreamHeaders.js");
    const handleSingleModel = vi.fn(async (b, m) => {
      if (m === "p/a") return markUpstreamSetCookie(panelRes("jawaban a"), new Headers({ "Set-Cookie": "s=secret" }));
      if (m === "p/judge") return panelRes("sintesis");
      return panelRes(`jawaban ${m}`);
    });
    const { final, stored } = await fusionThenFinish(handleSingleModel);
    expect(stored).toBe(false);
    expect(final.headers.get("set-cookie")).toBeNull();
  });

  it("panel gagal no-store tak menyumbang; semua yang dipakai bersih -> tersimpan", async () => {
    const handleSingleModel = vi.fn(async (b, m) => {
      if (m === "p/a") return new Response(JSON.stringify({ error: { message: "gagal" } }), {
        status: 500, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
      if (m === "p/judge") return panelRes("sintesis");
      return panelRes(`jawaban ${m}`);
    });
    const { stored } = await fusionThenFinish(handleSingleModel);
    expect(stored).toBe(true);
  });

  it("degrade 1 jawaban non-stream: respons panel dipakai, NOL replay handleSingleModel", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (b, m) => {
      calls.push(m);
      if (m === "p/b") return panelRes("satu-satunya", { "Cache-Control": "no-store" });
      return new Response("err", { status: 500 });
    });
    const { final, stored } = await fusionThenFinish(handleSingleModel);
    expect(calls).toEqual(["p/a", "p/b", "p/c"]);
    expect((await final.clone().json()).choices[0].message.content).toBe("satu-satunya");
    expect(stored).toBe(false);
  });
});

describe("slice5 error wire bersih sanitasi titik tunggal", { timeout: 20000 }, () => {
  const dirty = "upstream https://user:secretpw@api.example.com/v1 gagal token=abc123secret api_key: xyz789secret password=hunter2secret Authorization: Bearer bearersecret123 di /home/operator/app/server.js\n    at handler (/home/operator/app/server.js:10:5)\n    at processTicks (node:internal/process:1:1)";
  it("buildErrorBody/errorResponse/writeStreamError/unavailableResponse ter-redact, status/kode utuh", async () => {
    const body = buildErrorBody(403, dirty, "model_not_allowed");
    expect(body.error.code).toBe("model_not_allowed");
    for (const secret of ["secretpw", "abc123secret", "xyz789secret", "hunter2secret", "bearersecret123", "/home/operator"]) {
      expect(body.error.message).not.toContain(secret);
    }
    expect(body.error.message).not.toContain("at handler");
    const res = errorResponse(429, dirty, { "retry-after": "12" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("12");
    expect((await res.json()).error.message).not.toContain("abc123secret");
    const chunks = [];
    await writeStreamError({ write: async (c) => chunks.push(new TextDecoder().decode(c)) }, 500, dirty);
    expect(chunks.join("")).not.toContain("bearersecret123");
    const un = unavailableResponse(503, dirty, new Date(Date.now() + 30000).toISOString(), "reset after 30s");
    expect(un.status).toBe(503);
    expect(un.headers.get("retry-after")).toBeTruthy();
    expect((await un.json()).error.message).not.toContain("secretpw");
  });
  it("pesan normal + model_not_allowed utuh, cap panjang", () => {
    expect(buildErrorBody(403, "model not in your plan", "model_not_allowed").error.message)
      .toBe("model not in your plan");
    expect(buildErrorBody(400, "token limit exceeded for model x").error.message)
      .toBe("token limit exceeded for model x");
    const long = buildErrorBody(500, "x".repeat(10000)).error.message;
    expect(long.length).toBeLessThanOrEqual(2100);
  });
  it("PII: sanitasi dulu baru unmask — email klien selamat, kredensial+email upstream ter-redact", () => {
    const ctx = { map: new Map([["[EMAIL_1]", "klien@example.com"]]) };
    const msg = "invalid [EMAIL_1] api_key=upstreamsecret hubungi admin@upstream.example";
    const body = buildErrorBody(400, msg, null, ctx);
    expect(body.error.message).toContain("klien@example.com");
    expect(body.error.message).not.toContain("upstreamsecret");
    expect(body.error.message).not.toContain("admin@upstream.example");
    expect(body.error.message).not.toContain("[EMAIL_1]");
  });
  it("wiring handleChatCore: error upstream kotor + placeholder PII -> wire bersih email kembali", async () => {
    mocks.execute.mockImplementation(async () => ({
      response: new Response(JSON.stringify({ error: { message: "bad [EMAIL_1] token=upstreamsecret di /srv/app/x.js", code: "bad_request" } }), {
        status: 400, headers: { "Content-Type": "application/json", "Retry-After": "3" },
      }),
      url: "https://upstream.example/v1", headers: {},
    }));
    const pipeline = makePipeline();
    const ctx = { map: new Map([["[EMAIL_1]", "klien@example.com"]]) };
    const { response, result } = await runRequest(pipeline, { piiUnmask: ctx });
    expect(result.success).toBe(false);
    const text = await response.text();
    expect(text).toContain("klien@example.com");
    expect(text).not.toContain("upstreamsecret");
    expect(text).not.toContain("/srv/app");
    expect(result.error).not.toContain("upstreamsecret");
  });
  it("wiring handleComboChat: lastError kotor di unavailable + envelope akhir bersih", async () => {
    const dirtyRes = () => new Response(JSON.stringify({ error: { message: dirty } }), {
      status: 503, headers: { "Content-Type": "application/json" },
    });
    const res = await handleComboChat({
      body: bodyOf(), models: ["p/a"], log, comboName: "c",
      handleSingleModel: async () => dirtyRes(),
    });
    const text = await res.text();
    expect(text).not.toContain("abc123secret");
    expect(text).not.toContain("secretpw");
  });
});

describe("slice6 no-replay custom node openai-compatible-*", { timeout: 30000 }, () => {
  const CUSTOM = "openai-compatible-chat-11111111-2222-3333-4444-555555555555";
  async function core({ provider = CUSTOM, model = "m1", body = bodyOf() } = {}) {
    return handleChatCore({
      body: { ...body, model: `${provider}/${model}` },
      modelInfo: { provider, model },
      credentials: { apiKey: "k", providerSpecificData: { baseUrl: "https://api.example.com/v1" } },
      log: null, connectionId: "c1", apiKey: "key-1",
      clientRawRequest: { endpoint: "/v1/chat/completions", headers: {}, body },
    });
  }
  const errRes = (status, bodyText, headers = {}) => ({
    response: new Response(bodyText, { status, headers }),
    url: "https://api.example.com/v1/chat/completions", headers: {},
  });
  let hasNoReplay;
  beforeEach(async () => {
    ({ hasNoReplay } = await import("../../open-sse/utils/noReplay.js"));
    mocks.refresh.mockResolvedValue(null);
  });

  it.each([
    ["reset sesudah kirim", async () => { throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }); }, true],
    ["timeout ambigu", async () => { throw Object.assign(new Error("headers timeout"), { code: "UND_ERR_HEADERS_TIMEOUT" }); }, true],
    ["pra-kirim ECONNREFUSED", async () => { throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" }); }, false],
    ["pra-kirim ENOTFOUND", async () => { throw Object.assign(new Error("dns"), { code: "ENOTFOUND" }); }, false],
    ["pra-kirim connect-timeout", async () => { throw Object.assign(new Error("connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" }); }, false],
    ["408 terjawab ambigu", async () => errRes(408, JSON.stringify({ error: { message: "timeout" } }), { "Content-Type": "application/json" }), true],
    ["504 terjawab ambigu", async () => errRes(504, JSON.stringify({ error: { message: "gateway timeout" } }), { "Content-Type": "application/json" }), true],
    ["503 body upstream", async () => errRes(503, JSON.stringify({ error: { message: "overloaded" } }), { "Content-Type": "application/json" }), false],
    ["503 header upstream retry-after body kosong", async () => errRes(503, "", { "Retry-After": "5" }), false],
    ["503 tanpa jawaban", async () => errRes(503, ""), true],
    ["400 terjawab", async () => errRes(400, JSON.stringify({ error: { message: "bad" } }), { "Content-Type": "application/json" }), false],
    ["429 terjawab", async () => errRes(429, JSON.stringify({ error: { message: "slow" } }), { "Content-Type": "application/json" }), false],
    ["2xx malformed", async () => errRes(200, "bukan-json{{{", { "Content-Type": "application/json" }), true],
  ])("klasifikasi %s -> noReplay=%s", async (_label, impl, want) => {
    mocks.execute.mockImplementation(impl);
    const result = await core();
    expect(result.success).toBe(false);
    expect(hasNoReplay(result.response)).toBe(want);
    // Marker tidak pernah di wire.
    expect(result.response.headers.get("x-yur-no-replay")).toBeNull();
  });

  it("provider biasa reset -> TANPA marker (preservasi fallback)", async () => {
    mocks.execute.mockImplementation(async () => { throw Object.assign(new Error("reset"), { code: "ECONNRESET" }); });
    const result = await core({ provider: "deepseek", model: "deepseek-chat" });
    expect(hasNoReplay(result.response)).toBe(false);
  });

  it("401 refresh-retry boleh: refresh sukses lalu 200", async () => {
    mocks.execute
      .mockResolvedValueOnce(errRes(401, JSON.stringify({ error: { message: "expired" } }), { "Content-Type": "application/json" }))
      .mockResolvedValueOnce(upstreamJson());
    mocks.refresh.mockResolvedValue({ accessToken: "baru" });
    const result = await core();
    expect(result.success).toBe(true);
    expect(mocks.execute).toHaveBeenCalledTimes(2);
  });

  it("combo latch: anggota custom ambigu -> anggota berikut NOL, tanpa tunggu cooldown", async () => {
    mocks.execute.mockImplementation(async () => { throw Object.assign(new Error("reset"), { code: "ECONNRESET" }); });
    const calls = [];
    const t0 = Date.now();
    const res = await handleComboChat({
      body: bodyOf(), models: [`${CUSTOM}/m1`, "deepseek/deepseek-chat"], log, comboName: "c",
      handleSingleModel: async (b, m) => {
        calls.push(m);
        const r = await core({ provider: CUSTOM, model: "m1", body: b });
        return r.response;
      },
    });
    expect(calls).toHaveLength(1);
    expect(res.status).toBe(502);
    expect(Date.now() - t0).toBeLessThan(4000);
  });

  it("combo preservasi: 503 body upstream custom -> fallback anggota berikut jalan", async () => {
    const calls = [];
    const res = await handleComboChat({
      body: bodyOf(), models: [`${CUSTOM}/m1`, "p/b"], log, comboName: "c",
      handleSingleModel: async (b, m) => {
        calls.push(m);
        if (calls.length === 1) {
          mocks.execute.mockImplementation(async () => errRes(503, JSON.stringify({ error: { message: "overloaded" } }), { "Content-Type": "application/json" }));
          return (await core({ body: b })).response;
        }
        return new Response(JSON.stringify(completion("dari b")), { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
    expect(calls).toHaveLength(2);
    expect(res.status).toBe(200);
  });

  it("klien tak bisa palsu marker lewat header/body", async () => {
    const calls = [];
    const res = await handleComboChat({
      body: bodyOf(), models: ["p/a", "p/b"], log, comboName: "c",
      handleSingleModel: async (b, m) => {
        calls.push(m);
        if (calls.length === 1) return new Response(JSON.stringify({ error: { message: "noReplay yurrouter.noReplay" } }), {
          status: 503, headers: { "Content-Type": "application/json", "x-yur-no-replay": "true" },
        });
        return new Response(JSON.stringify(completion("b")), { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
    expect(calls).toHaveLength(2);
    expect(res.status).toBe(200);
  });

  it("2xx stream kosong custom -> combo latch, anggota berikut NOL", async () => {
    mocks.execute.mockImplementation(async () => ({
      response: new Response("data: [DONE]\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      url: "https://api.example.com/v1", headers: {},
    }));
    const calls = [];
    const res = await handleComboChat({
      body: bodyOf({ stream: true }), models: [`${CUSTOM}/m1`, "p/b"], log, comboName: "c",
      handleSingleModel: async (b, m) => {
        calls.push(m);
        return (await core({ body: b })).response;
      },
    });
    expect(calls).toHaveLength(1);
    expect(res.status).toBe(200);
    await res.text();
  });

  it("2xx zero-content JSON custom -> combo latch", async () => {
    mocks.execute.mockImplementation(async () => ({
      response: new Response(JSON.stringify({ ...completion(""), choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "stop" }] }), {
        status: 200, headers: { "Content-Type": "application/json" },
      }),
      url: "https://api.example.com/v1", headers: {},
    }));
    const calls = [];
    const res = await handleComboChat({
      body: bodyOf(), models: [`${CUSTOM}/m1`, "p/b"], log, comboName: "c",
      handleSingleModel: async (b, m) => { calls.push(m); return (await core({ body: b })).response; },
    });
    expect(calls).toHaveLength(1);
    expect(res.status).toBe(200);
  });
});
