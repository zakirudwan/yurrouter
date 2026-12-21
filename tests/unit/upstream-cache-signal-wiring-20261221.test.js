// Fix P2 reviewer upstream selektif: sinyal store-block respons
// upstream (Cache-Control no-store/private, Vary: *, Set-Cookie) harus
// SAMPAI ke chatPipeline.finish() lewat jalur produksi chatCore —
// helper responseCacheStoreBlocked + unit hijau saja tidak membuktikan
// apa-apa bila handler chatCore men-strip header upstream sebelum
// finish() melihatnya. Mock hanya boundary: executor upstream
// (getExecutor) + usageDb. chatCore, handler respons, pipeline, dan
// response cache semuanya kode produksi asli.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));

vi.mock("open-sse/executors/index.js", () => ({
  getExecutor: () => ({ execute: mocks.execute, noAuth: false }),
}));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: async () => {},
  saveRequestDetail: async () => {},
  saveRequestUsage: async () => {},
}));

const { handleChatCore } = await import("open-sse/handlers/chatCore.js");
const { createChatPipeline } = await import("../../src/lib/yur/chatPipeline.js");
const { createResponseCache } = await import("../../src/lib/yur/responseCache.js");
const { shouldRefreshCredentials } = await import(
  "../../open-sse/services/oauthCredentialManager.js"
);

const COMPLETION = {
  id: "chatcmpl-test",
  object: "chat.completion",
  created: 1,
  model: "deepseek-chat",
  choices: [{
    index: 0,
    message: { role: "assistant", content: "halo" },
    finish_reason: "stop",
  }],
  usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
};

const SSE_BODY = [
  `data: ${JSON.stringify({
    id: "chatcmpl-test", object: "chat.completion.chunk", created: 1,
    model: "gpt-4o-mini",
    choices: [{ index: 0, delta: { role: "assistant", content: "halo" }, finish_reason: null }],
  })}`,
  "",
  `data: ${JSON.stringify({
    id: "chatcmpl-test", object: "chat.completion.chunk", created: 1,
    model: "gpt-4o-mini",
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
  })}`,
  "",
  "data: [DONE]",
  "",
].join("\n");

function upstreamJson(headers = {}) {
  return {
    response: new Response(JSON.stringify(COMPLETION), {
      status: 200,
      headers: { "Content-Type": "application/json", ...headers },
    }),
    url: "https://upstream.example/v1/chat/completions",
    headers: {},
  };
}

function upstreamSse(headers = {}) {
  return {
    response: new Response(SSE_BODY, {
      status: 200,
      headers: { "Content-Type": "text/event-stream", ...headers },
    }),
    url: "https://upstream.example/v1/chat/completions",
    headers: {},
  };
}

const bodyOf = (extra = {}) => ({
  model: "combo-a",
  temperature: 0,
  stream: false,
  messages: [{ role: "user", content: "hai" }],
  ...extra,
});

// Satu request produksi: pipeline begin -> dispatch chatCore asli ->
// finish. Mengembalikan respons final client + apakah cache hit.
async function runRequest(pipeline, { provider = "deepseek", model = "deepseek-chat", body = bodyOf() } = {}) {
  const ctx = pipeline.begin({
    body,
    comboName: "combo-a",
    comboStrategies: { "combo-a": { pipeline: { cache: true } } },
    apiKey: "sk-test-1",
    stream: body.stream === true,
  });
  expect(ctx).not.toBeNull();
  if (ctx.cacheHit) return { cacheHit: true, response: ctx.cachedResponse() };
  const result = await ctx.tryTarget(
    { targetKey: `${provider}/${model}`, modelIds: ["combo-a"], body },
    (dispatchBody) => handleChatCore({
      body: { ...dispatchBody, model: `${provider}/${model}` },
      modelInfo: { provider, model },
      credentials: { apiKey: "upstream-key" },
      log: null,
      clientRawRequest: { endpoint: "/v1/chat/completions", headers: {}, body: dispatchBody },
      connectionId: "conn-1",
      apiKey: "sk-test-1",
    }),
  );
  expect(result.success).toBe(true);
  const response = await ctx.finish(result.response);
  return { cacheHit: false, response };
}

function makePipeline() {
  return createChatPipeline({
    flags: { responseCache: true },
    cache: createResponseCache({ enabled: true }),
  });
}

beforeEach(() => { vi.clearAllMocks(); });

describe("P2 wiring chatCore -> finish: direktif store-block upstream", { timeout: 20000 }, () => {
  it.each([
    ["Cache-Control no-store", { "Cache-Control": "no-store" }],
    ["Cache-Control private", { "Cache-Control": "private, max-age=60" }],
    ["Vary *", { Vary: "*" }],
    ["Set-Cookie", { "Set-Cookie": "session=upstream-secret; Path=/; HttpOnly" }],
  ])("non-streaming upstream %s -> TIDAK tersimpan, request kedua dispatch lagi", async (_label, headers) => {
    mocks.execute.mockImplementation(async () => upstreamJson(headers));
    const pipeline = makePipeline();

    const first = await runRequest(pipeline);
    expect(first.cacheHit).toBe(false);
    expect(first.response.status).toBe(200);
    // Set-Cookie upstream tidak pernah bocor ke client.
    expect(first.response.headers.get("set-cookie")).toBeNull();
    for (const [, value] of first.response.headers.entries()) {
      expect(value).not.toContain("upstream-secret");
    }

    const second = await runRequest(pipeline);
    expect(second.cacheHit).toBe(false);
    expect(mocks.execute).toHaveBeenCalledTimes(2);
  });

  it("non-streaming tanpa direktif -> tersimpan, request kedua hit tanpa dispatch", async () => {
    mocks.execute.mockImplementation(async () => upstreamJson());
    const pipeline = makePipeline();

    const first = await runRequest(pipeline);
    expect(first.cacheHit).toBe(false);

    const second = await runRequest(pipeline);
    expect(second.cacheHit).toBe(true);
    expect(second.response.headers.get("x-yur-cache")).toBe("hit");
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });

  it("Cache-Control/Vary upstream diteruskan ke client non-streaming", async () => {
    mocks.execute.mockImplementation(async () => upstreamJson({
      "Cache-Control": "no-store", Vary: "Authorization",
    }));
    const pipeline = makePipeline();
    const { response } = await runRequest(pipeline);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")).toContain("Authorization");
  });

  it.each([
    ["Cache-Control no-store", { "Cache-Control": "no-store" }],
    ["Set-Cookie", { "Set-Cookie": "session=upstream-secret; Path=/; HttpOnly" }],
  ])("SSE->JSON (forceStream) upstream %s -> TIDAK tersimpan, cookie tidak bocor", async (_label, headers) => {
    mocks.execute.mockImplementation(async () => upstreamSse(headers));
    const pipeline = makePipeline();
    const opts = { provider: "openai", model: "gpt-4o-mini" };

    const first = await runRequest(pipeline, opts);
    expect(first.cacheHit).toBe(false);
    expect(first.response.status).toBe(200);
    expect(first.response.headers.get("set-cookie")).toBeNull();
    for (const [, value] of first.response.headers.entries()) {
      expect(value).not.toContain("upstream-secret");
    }

    const second = await runRequest(pipeline, opts);
    expect(second.cacheHit).toBe(false);
    expect(mocks.execute).toHaveBeenCalledTimes(2);
  });

  it("streaming: Cache-Control/Vary diteruskan, Set-Cookie upstream tidak bocor", async () => {
    mocks.execute.mockImplementation(async () => upstreamSse({
      "Cache-Control": "no-store",
      Vary: "*",
      "Set-Cookie": "session=upstream-secret; Path=/; HttpOnly",
    }));
    const pipeline = makePipeline();
    const { response } = await runRequest(pipeline, { body: bodyOf({ stream: true }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")).toContain("*");
    expect(response.headers.get("set-cookie")).toBeNull();
    for (const [, value] of response.headers.entries()) {
      expect(value).not.toContain("upstream-secret");
    }
    await response.text();
  });
});

describe("P3-2 boolean expiry tanpa refreshToken tidak memicu refresh", () => {
  it.each([true, false])("expiresAt boolean %s + tanpa refreshToken -> false", (expiresAt) => {
    expect(shouldRefreshCredentials("github", { accessToken: "a", expiresAt })).toBe(false);
  });

  it("expiresAt boolean + refreshToken -> tetap true (fail-closed slice4)", () => {
    expect(shouldRefreshCredentials("github", {
      accessToken: "a", refreshToken: "r", expiresAt: true,
    })).toBe(true);
  });
});
