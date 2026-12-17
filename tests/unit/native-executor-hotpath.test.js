// Switch hot path BaseExecutor.execute ke plan Rust di belakang
// YUR_NATIVE_EXECUTOR (batch executor #2, spec
// docs/rust-executor-batch2-spec.md). Golden plan 224/224 ada di
// rust/yur-executor; di sini yang dibuktikan execute-level lawan JS
// hidup: paritas flag mati vs nyala per format (url/header/string
// body terkirim/transformedBody persis), saksi native benar-benar
// jalan (metode JS di-patch melempar + body pemanggil tidak
// dimutasi), retry/fallback/abort/override/long-decode/
// prompt-rejection tetap JS, dan fallback terbukti untuk kelas
// spesialis + input di luar kontrak plan.
//
//   cd tests && DATA_DIR=/tmp/yurrouter-test-executor \
//     npx vitest run unit/native-executor-hotpath.test.js --config vitest.config.js
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const { getExecutor } = await import("../../open-sse/executors/index.js");
const { BaseExecutor } = await import("../../open-sse/executors/base.js");
const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
const { AntigravityExecutor } = await import("../../open-sse/executors/antigravity.js");
const { isExecutorNative } = await import("../../open-sse/executors/nativePlan.js");

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const triple =
  process.platform === "linux"
    ? `linux-${process.arch}-gnu`
    : `${process.platform}-${process.arch}`;
const localBinary = path.join(repoRoot, "rust/yur-native", `yur-native.${triple}.node`);
let hasExecutorPlan = false;
if (existsSync(localBinary)) {
  try {
    const require = createRequire(import.meta.url);
    hasExecutorPlan = typeof require(localBinary)?.executorPlan === "function";
  } catch {
    hasExecutorPlan = false;
  }
}

const res = (status) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: () => "" },
});

const AG_REQUEST_ID =
  "agent/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/1766000000000/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/1";
const agBody = () => ({
  model: "gemini-3-pro",
  requestType: "agent",
  request: {
    contents: [{ role: "user", parts: [{ text: "hi" }] }],
    sessionId: "-123",
  },
  requestId: AG_REQUEST_ID,
});
const agCreds = () => ({ accessToken: "ag-token", projectId: "proj-1" });

const CASES = [
  {
    name: "openai stream",
    provider: "openai",
    model: "gpt-5",
    stream: true,
    credentials: { apiKey: "sk-1" },
    body: { model: "m", messages: [{ role: "user", content: "hi" }], max_tokens: 100 },
  },
  {
    name: "deepseek reasoning inject",
    provider: "deepseek",
    model: "deepseek-chat",
    stream: false,
    credentials: { apiKey: "sk-d" },
    body: { messages: [{ role: "assistant", content: "a" }, { role: "user", content: "q" }] },
  },
  {
    name: "claude oauth beta",
    provider: "claude",
    model: "claude-opus-4.6",
    stream: true,
    credentials: { accessToken: "sk-ant-oat-x" },
    body: {
      model: "claude-opus-4.6",
      max_tokens: 1024,
      messages: [{ role: "user", content: "hi" }],
      metadata: { user_id: "claude:sess-456" },
    },
  },
  {
    name: "anthropic compatible thirdparty",
    provider: "anthropic-compatible-abc",
    model: "glm-5",
    stream: false,
    credentials: { apiKey: "sk-ac", providerSpecificData: { baseUrl: "https://gw.example.com/v1/" } },
    body: { model: "glm-5", max_tokens: 10, messages: [{ role: "user", content: "hi" }] },
  },
  {
    name: "gemini stream",
    provider: "gemini",
    model: "gemini-3-pro",
    stream: true,
    credentials: { apiKey: "AIza-key" },
    body: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
  },
  {
    name: "cerebras drop client_metadata",
    provider: "cerebras",
    model: "llama-3.3-70b",
    stream: false,
    credentials: { apiKey: "sk-c" },
    body: {
      model: "llama-3.3-70b",
      messages: [{ role: "user", content: "hi" }],
      client_metadata: { x: 1 },
    },
  },
  {
    name: "antigravity standard",
    provider: "antigravity",
    model: "gemini-3-pro",
    stream: false,
    credentials: agCreds(),
    body: agBody(),
  },
  {
    name: "agy alias",
    provider: "agy",
    model: "gemini-3-pro",
    stream: false,
    credentials: agCreds(),
    body: agBody(),
  },
  {
    name: "volcengine-ark clamp maxOutput",
    provider: "volcengine-ark",
    model: "glm-5",
    stream: false,
    credentials: { apiKey: "sk-v" },
    body: {
      model: "glm-5",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 999999999,
    },
  },
];

async function runOnce(args) {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(res(200));
  const executor = getExecutor(args.provider);
  const body = structuredClone(args.body);
  const result = await executor.execute({
    model: args.model,
    body,
    stream: args.stream,
    credentials: structuredClone(args.credentials),
  });
  const [url, opts] = fetchMock.mock.calls[0];
  return { url, headers: opts.headers, sentBody: opts.body, result, body };
}

beforeEach(() => fetchMock.mockReset());
afterEach(() => vi.unstubAllEnvs());

describe("hot path flag mati = JS persis", { timeout: 60000 }, () => {
  it("execute cerebras memutasi body seperti JS asli", async () => {
    vi.stubEnv("YUR_NATIVE_EXECUTOR", "0");
    const args = CASES.find((c) => c.provider === "cerebras");
    const { body, sentBody } = await runOnce(args);
    expect(body.client_metadata).toBeUndefined();
    expect(JSON.parse(sentBody).client_metadata).toBeUndefined();
  });
});

describe.skipIf(!hasExecutorPlan)("hot path flag nyala + addon", { timeout: 60000 }, () => {
  beforeEach(() => vi.stubEnv("YUR_NATIVE_EXECUTOR", "1"));

  it("isExecutorNative true dan paritas execute per format", async () => {
    expect(isExecutorNative()).toBe(true);
    for (const args of CASES) {
      vi.stubEnv("YUR_NATIVE_EXECUTOR", "0");
      const js = await runOnce(args);
      vi.stubEnv("YUR_NATIVE_EXECUTOR", "1");
      const native = await runOnce(args);
      expect(native.url, args.name).toBe(js.url);
      expect(native.headers, args.name).toEqual(js.headers);
      expect(native.sentBody, args.name).toBe(js.sentBody);
      expect(native.result.transformedBody, args.name).toEqual(js.result.transformedBody);
      expect(native.result.url, args.name).toBe(js.result.url);
      // Jalur native tidak memutasi body pemanggil.
      expect(native.body, `${args.name} body utuh`).toEqual(args.body);
    }
  });

  it("saksi native: metode plan JS melempar pun execute jalan", async () => {
    for (const args of CASES) {
      const executor =
        args.provider === "antigravity" || args.provider === "agy"
          ? new AntigravityExecutor()
          : new DefaultExecutor(args.provider);
      const boom = () => {
        throw new Error("JS plan tidak boleh dipanggil jalur native");
      };
      executor.buildUrl = boom;
      executor.transformRequest = boom;
      executor.buildHeaders = boom;
      fetchMock.mockReset();
      fetchMock.mockResolvedValue(res(200));
      const result = await executor.execute({
        model: args.model,
        body: structuredClone(args.body),
        stream: args.stream,
        credentials: structuredClone(args.credentials),
      });
      expect(result.response.status, args.name).toBe(200);
      expect(fetchMock, args.name).toHaveBeenCalledTimes(1);
      if (executor instanceof AntigravityExecutor) {
        expect(executor._lastSessionId, args.name).toBe("-123");
      }
    }
  });

  it("kredensial bentuk produksi (undefined + _connection) tetap native", async () => {
    // Bentuk getProviderCredentials: field undefined di mana-mana dan
    // _connection utuh yang berbagi referensi bersarang dengan
    // providerSpecificData. Proyeksi planner harus membuangnya;
    // saksi native = metode plan JS melempar pun execute jalan.
    const executor = new DefaultExecutor("cerebras");
    const boom = () => {
      throw new Error("JS plan tidak boleh dipanggil jalur native");
    };
    executor.buildUrl = boom;
    executor.transformRequest = boom;
    executor.buildHeaders = boom;
    const shared = { enabledModels: ["llama-3.3-70b"] };
    const credentials = {
      authType: "apikey",
      apiKey: "sk-prod",
      accessToken: undefined,
      refreshToken: undefined,
      idToken: undefined,
      expiresAt: undefined,
      expiresIn: undefined,
      projectId: undefined,
      connectionName: "conn",
      copilotToken: undefined,
      providerSpecificData: { ...shared, connectionProxyEnabled: false, strictProxy: false },
      connectionId: "conn-1",
      testStatus: undefined,
      lastError: undefined,
      rawHeaders: { "x-session-id": "s-1", "anthropic-beta": undefined },
      _connection: { id: "conn-1", providerSpecificData: shared },
    };
    fetchMock.mockResolvedValue(res(200));
    const body = {
      model: "llama-3.3-70b",
      messages: [{ role: "user", content: "hi" }],
      client_metadata: { x: 1 },
    };
    const result = await executor.execute({
      model: "llama-3.3-70b",
      body,
      stream: false,
      credentials,
    });
    expect(result.response.status).toBe(200);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer sk-prod");
    expect(body.client_metadata).toEqual({ x: 1 });
  });

  it("runtimeTransport menimpa url/header/auth lewat plan native", async () => {
    const args = {
      model: "gpt-5",
      stream: false,
      credentials: {
        apiKey: "sk-rt",
        runtimeTransport: {
          baseUrl: "https://rt.example.com/v1/chat/completions",
          urlSuffix: "?beta=true",
          headers: { "X-Rt": "1" },
          auth: { combined: true, header: "Authorization", scheme: "bearer" },
        },
      },
      body: { messages: [{ role: "user", content: "hi" }] },
    };
    vi.stubEnv("YUR_NATIVE_EXECUTOR", "0");
    fetchMock.mockResolvedValue(res(200));
    await new DefaultExecutor("openai").execute(structuredClone(args));
    const jsCall = fetchMock.mock.calls[0];
    vi.stubEnv("YUR_NATIVE_EXECUTOR", "1");
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(res(200));
    const executor = new DefaultExecutor("openai");
    const boom = () => {
      throw new Error("JS plan tidak boleh dipanggil jalur native");
    };
    executor.buildUrl = boom;
    executor.transformRequest = boom;
    executor.buildHeaders = boom;
    await executor.execute(structuredClone(args));
    expect(fetchMock.mock.calls[0][0]).toBe(jsCall[0]);
    expect(fetchMock.mock.calls[0][1].headers).toEqual(jsCall[1].headers);
    expect(fetchMock.mock.calls[0][1].body).toBe(jsCall[1].body);
  });

  it("retry 502: plan dihitung ulang, body terkirim identik, body asal utuh", async () => {
    const executor = new DefaultExecutor("cerebras");
    executor.config = { ...executor.config, retry: { 502: { attempts: 1, delayMs: 0 } } };
    fetchMock.mockResolvedValueOnce(res(502)).mockResolvedValueOnce(res(200));
    const body = {
      model: "llama-3.3-70b",
      messages: [{ role: "user", content: "hi" }],
      client_metadata: { x: 1 },
    };
    const result = await executor.execute({
      model: "llama-3.3-70b",
      body,
      stream: false,
      credentials: { apiKey: "sk-c" },
    });
    expect(result.response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].body).toBe(fetchMock.mock.calls[0][1].body);
    expect(body.client_metadata).toEqual({ x: 1 });
    expect(result.transformedBody.client_metadata).toBeUndefined();
  });

  it("network error: retry 502 config + forceFreshSocket diteruskan", async () => {
    const executor = new DefaultExecutor("openai");
    executor.config = { ...executor.config, retry: { 502: { attempts: 1, delayMs: 0 } } };
    fetchMock
      .mockImplementationOnce(async () => {
        throw new Error("ECONNRESET");
      })
      .mockResolvedValueOnce(res(200));
    const result = await executor.execute({
      model: "gpt-5",
      body: { messages: [{ role: "user", content: "hi" }] },
      stream: false,
      credentials: { apiKey: "sk-1" },
      proxyOptions: { connectionProxyEnabled: true },
    });
    expect(result.response.status).toBe(200);
    expect(fetchMock.mock.calls[1][2]).toEqual({
      connectionProxyEnabled: true,
      forceFreshSocket: true,
    });
  });

  it("fallback URL 429 antigravity: urlIndex naik, plan per attempt", async () => {
    const executor = new AntigravityExecutor();
    executor.config = {
      ...executor.config,
      baseUrls: ["https://a.example", "https://b.example"],
      retry: { 429: { attempts: 0, delayMs: 0 } },
    };
    fetchMock.mockResolvedValueOnce(res(429)).mockResolvedValueOnce(res(200));
    const body = agBody();
    const result = await executor.execute({
      model: "gemini-3-pro",
      body,
      stream: false,
      credentials: agCreds(),
    });
    expect(result.response.status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe("https://a.example/v1internal:generateContent");
    expect(fetchMock.mock.calls[1][0]).toBe("https://b.example/v1internal:generateContent");
    expect(body.requestType).toBe("agent");
    expect(executor._lastSessionId).toBe("-123");
  });

  it("abort diteruskan, providerOverrides menang, directFetch diteruskan", async () => {
    const executor = new DefaultExecutor("openai");
    const directFetch = async () => res(200);
    fetchMock.mockResolvedValueOnce(res(200));
    await executor.execute({
      model: "gpt-5",
      body: { messages: [{ role: "user", content: "hi" }] },
      stream: false,
      credentials: { apiKey: "sk-1" },
      providerOverrides: { headers: { Authorization: "Bearer override", "X-Override": "1" } },
      directFetch,
    });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer override");
    expect(fetchMock.mock.calls[0][1].headers["X-Override"]).toBe("1");
    expect(fetchMock.mock.calls[0][1].directFetch).toBe(directFetch);

    fetchMock.mockReset();
    fetchMock.mockImplementationOnce(async () => {
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    });
    await expect(
      executor.execute({
        model: "gpt-5",
        body: { messages: [{ role: "user", content: "hi" }] },
        stream: false,
        credentials: { apiKey: "sk-1" },
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("aborted");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("re-execute body sama sesudah kredensial berganti (pola refresh)", async () => {
    const executor = new DefaultExecutor("cerebras");
    const body = {
      model: "llama-3.3-70b",
      messages: [{ role: "user", content: "hi" }],
      client_metadata: { x: 1 },
    };
    fetchMock.mockResolvedValueOnce(res(401)).mockResolvedValueOnce(res(200));
    const first = await executor.execute({
      model: "llama-3.3-70b",
      body,
      stream: false,
      credentials: { apiKey: "sk-old" },
    });
    expect(first.response.status).toBe(401);
    const second = await executor.execute({
      model: "llama-3.3-70b",
      body,
      stream: false,
      credentials: { apiKey: "sk-new" },
    });
    expect(second.response.status).toBe(200);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer sk-old");
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("Bearer sk-new");
    expect(fetchMock.mock.calls[1][1].body).toBe(fetchMock.mock.calls[0][1].body);
    expect(body.client_metadata).toEqual({ x: 1 });
  });

  it("long-decode gemini 2 hop tetap jalan di atas plan native", async () => {
    const executor = new DefaultExecutor("gemini");
    const json = (obj) =>
      new Response(JSON.stringify(obj), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const cand = (parts, extra = {}) => ({ content: { role: "model", parts }, ...extra });
    fetchMock
      .mockResolvedValueOnce(
        json({
          candidates: [
            cand([{ text: "part1 " }], { finishReason: "CONTINUATION", continuationToken: "tok1" }),
          ],
          usageMetadata: { promptTokenCount: 10, totalTokenCount: 15 },
        }),
      )
      .mockResolvedValueOnce(
        json({
          candidates: [cand([{ text: "part2" }], { finishReason: "STOP" })],
          usageMetadata: { promptTokenCount: 20, totalTokenCount: 27 },
        }),
      );
    const body = {
      contents: [{ role: "user", parts: [{ text: "prove it" }] }],
      generationConfig: { maxOutputTokens: 262144 },
    };
    const { response } = await executor.execute({
      model: "gemini-4-hydrogen",
      body,
      stream: false,
      credentials: { apiKey: "k" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).continuationToken).toBe("tok1");
    expect(body.continuationToken).toBeUndefined();
    const joined = await response.json();
    expect(joined.candidates[0].content.parts).toEqual([{ text: "part1 " }, { text: "part2" }]);
  });

  it("antigravity long-decode: cap output tidak dipotong 64000 di plan native", async () => {
    const executor = new AntigravityExecutor();
    const boom = () => {
      throw new Error("JS plan tidak boleh dipanggil jalur native");
    };
    executor.buildUrl = boom;
    executor.transformRequest = boom;
    executor.buildHeaders = boom;
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          response: {
            candidates: [{ content: { role: "model", parts: [{ text: "hi" }] }, finishReason: "STOP" }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const result = await executor.execute({
      model: "gemini-4-hydrogen-xhigh",
      body: {
        model: "gemini-4-hydrogen-xhigh",
        request: {
          contents: [{ role: "user", parts: [{ text: "hi" }] }],
          generationConfig: { maxOutputTokens: 262144 },
          sessionId: "-123",
        },
        requestId: AG_REQUEST_ID,
      },
      stream: false,
      credentials: agCreds(),
    });
    expect(result.response.status).toBe(200);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.request.generationConfig.maxOutputTokens).toBe(262144);
  });

  it("prompt-rejection antigravity: retry system dipindah ke user turn", async () => {
    const executor = new AntigravityExecutor();
    const bare = JSON.stringify({
      error: { code: 429, message: "Resource has been exhausted (e.g. check quota).", status: "RESOURCE_EXHAUSTED" },
    });
    fetchMock
      .mockResolvedValueOnce(
        new Response(bare, { status: 429, headers: { "content-type": "application/json" } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ response: { candidates: [] } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    const body = {
      model: "gemini-3-pro",
      requestType: "agent",
      request: {
        systemInstruction: { role: "user", parts: [{ text: "Follow the house rules." }] },
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        sessionId: "-123",
      },
      requestId: AG_REQUEST_ID,
    };
    const result = await executor.execute({
      model: "gemini-3-pro",
      body,
      stream: false,
      credentials: agCreds(),
    });
    expect(result.response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = JSON.parse(fetchMock.mock.calls[1][1].body);
    // systemInstruction hasil transform hanya identitas Antigravity;
    // teks system pemanggil pindah ke user turn pertama.
    const systemText = (second.request.systemInstruction?.parts || [])
      .map((p) => p.text || "")
      .join("\n");
    expect(systemText).not.toContain("Follow the house rules.");
    expect(second.request.contents[0].parts[0].text).toContain("Follow the house rules.");
    expect(body.requestType).toBe("agent");
    expect(body.request.systemInstruction.parts[0].text).toBe("Follow the house rules.");
  });
});

describe("fallback JS terbukti walau flag nyala", { timeout: 60000 }, () => {
  beforeEach(() => vi.stubEnv("YUR_NATIVE_EXECUTOR", "1"));

  it("subkelas Default/Antigravity/Base memakai override JS mereka", async () => {
    class SubDefault extends DefaultExecutor {
      transformRequest(model, body) {
        return { ...body, marker: "sub-default" };
      }
    }
    class SubAntigravity extends AntigravityExecutor {
      transformRequest(model, body) {
        return { ...body, marker: "sub-antigravity" };
      }
    }
    class SubBase extends BaseExecutor {
      transformRequest(model, body) {
        return { ...body, marker: "sub-base" };
      }
    }
    const runs = [
      [new SubDefault("openai"), "gpt-5", { messages: [] }, { apiKey: "k" }, "sub-default"],
      [new SubAntigravity(), "gemini-3-pro", agBody(), agCreds(), "sub-antigravity"],
      [
        new SubBase("test", { baseUrl: "https://x.example/api" }),
        "m",
        { messages: [] },
        { apiKey: "k" },
        "sub-base",
      ],
    ];
    for (const [executor, model, body, credentials, marker] of runs) {
      fetchMock.mockReset();
      fetchMock.mockResolvedValue(res(200));
      await executor.execute({ model, body, stream: false, credentials });
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).marker).toBe(marker);
    }
  });

  it("provider spesialis codex tetap plan JS spesialis", async () => {
    fetchMock.mockResolvedValue(res(200));
    await getExecutor("codex").execute({
      model: "gpt-5-codex",
      body: { model: "gpt-5-codex", input: [{ role: "user", content: "hi" }] },
      stream: true,
      credentials: { accessToken: "at-codex" },
    });
    const [url, opts] = fetchMock.mock.calls[0];
    expect(typeof opts.headers.session_id).toBe("string");
    expect(JSON.parse(opts.body).prompt_cache_key).toBeTruthy();
    expect(url).toBeTruthy();
  });

  // Saksi fallback: transform JS cerebras menghapus client_metadata
  // dari body pemanggil; jalur native tidak akan memutasi.
  const cerebrasBody = (extra = {}) => ({
    model: "llama-3.3-70b",
    messages: [{ role: "user", content: "hi" }],
    client_metadata: { x: 1 },
    ...extra,
  });
  const runCerebras = (body) =>
    new DefaultExecutor("cerebras").execute({
      model: "llama-3.3-70b",
      body,
      stream: false,
      credentials: { apiKey: "sk-c" },
    });

  it.each([
    ["undefined field", () => cerebrasBody({ extra: undefined })],
    ["lone surrogate", () => cerebrasBody({ messages: [{ role: "user", content: "hi \ud800" }] })],
    ["-0", () => cerebrasBody({ temperature: -0 })],
    [
      "aliasing referensi berulang",
      () => {
        const shared = { role: "user", content: "hi" };
        return cerebrasBody({ messages: [shared, shared] });
      },
    ],
    [
      "getter",
      () => {
        const body = cerebrasBody();
        Object.defineProperty(body, "messages", {
          enumerable: true,
          get: () => [{ role: "user", content: "hi" }],
        });
        return body;
      },
    ],
  ])("input %s jatuh ke JS", async (_name, makeBody) => {
    fetchMock.mockResolvedValue(res(200));
    const body = makeBody();
    const result = await runCerebras(body);
    expect(result.response.status).toBe(200);
    expect(body.client_metadata).toBeUndefined();
    if ("temperature" in body) {
      expect(Object.is(result.transformedBody.temperature, -0)).toBe(true);
    }
  });

  it("getter kredensial jatuh ke JS", async () => {
    fetchMock.mockResolvedValue(res(200));
    const credentials = {};
    Object.defineProperty(credentials, "apiKey", {
      enumerable: true,
      get: () => "sk-getter",
    });
    const body = cerebrasBody();
    const result = await new DefaultExecutor("cerebras").execute({
      model: "llama-3.3-70b",
      body,
      stream: false,
      credentials,
    });
    expect(result.response.status).toBe(200);
    expect(body.client_metadata).toBeUndefined();
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer sk-getter");
  });

  it("body frozen: throw JS asli diteruskan, fetch tidak jalan", async () => {
    const body = Object.freeze(cerebrasBody());
    await expect(runCerebras(body)).rejects.toThrow(TypeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accountId hilang: error JS diteruskan, fetch tidak jalan", async () => {
    await expect(
      new DefaultExecutor("cloudflare-ai").execute({
        model: "@cf/meta/llama",
        body: { messages: [{ role: "user", content: "hi" }] },
        stream: false,
        credentials: { apiKey: "sk-cf" },
      }),
    ).rejects.toThrow("cloudflare-ai requires accountId in providerSpecificData");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("antigravity functionCall tanpa signature jatuh ke JS (signature diisi)", async () => {
    fetchMock.mockResolvedValue(res(200));
    const body = {
      model: "gemini-3-pro",
      requestType: "agent",
      request: {
        contents: [
          { role: "user", parts: [{ text: "go" }] },
          { role: "model", parts: [{ functionCall: { name: "read_file", args: {} } }] },
        ],
        sessionId: "-123",
      },
      requestId: AG_REQUEST_ID,
    };
    await new AntigravityExecutor().execute({
      model: "gemini-3-pro",
      body,
      stream: false,
      credentials: agCreds(),
    });
    expect(body.requestType).toBeUndefined();
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    const part = sent.request.contents
      .flatMap((c) => c.parts || [])
      .find((p) => p.functionCall);
    expect(part.thoughtSignature).toBeTruthy();
  });

  it("antigravity sesi nondeterministik jatuh ke JS", async () => {
    fetchMock.mockResolvedValue(res(200));
    const body = {
      model: "gemini-3-pro",
      requestType: "agent",
      request: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
    };
    await new AntigravityExecutor().execute({
      model: "gemini-3-pro",
      body,
      stream: false,
      credentials: { ...agCreds(), connectionId: "conn-hotpath-test" },
    });
    expect(body.requestType).toBeUndefined();
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.request.sessionId).toBeTruthy();
  });

  // Terakhir: reset modul supaya planner memuat ulang dengan path rusak.
  it("addon hilang: execute tetap jalan lewat JS", async () => {
    vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
    vi.resetModules();
    const { DefaultExecutor: FreshDefault } = await import(
      "../../open-sse/executors/default.js"
    );
    fetchMock.mockResolvedValue(res(200));
    const body = cerebrasBody();
    const result = await new FreshDefault("cerebras").execute({
      model: "llama-3.3-70b",
      body,
      stream: false,
      credentials: { apiKey: "sk-c" },
    });
    expect(result.response.status).toBe(200);
    expect(body.client_metadata).toBeUndefined();
  });
});
