// CommandCode Provider API (GOAT/Pro/Max) wajib CommandCode-Session-Id
// stabil per percakapan mulai 23 Des 2026 00:00 UTC. Jalur alpha
// (x-session-id = threadId) tidak berubah; yang bocor adalah
// commandcode-goat + node custom openai/anthropic-compatible yang
// menunjuk api.commandcode.ai/provider/v1 lewat DefaultExecutor.
// Mock hanya di batas jaringan (proxyFetch/global fetch) + DB node;
// executor, route validate, dan route translator yang diuji asli.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

const {
  fetchMock, nodeMock, connectionsMock,
  savedConnectionMock, updateConnectionMock, resolveProxyMock, testProxyMock,
} = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  nodeMock: vi.fn(),
  connectionsMock: vi.fn(),
  savedConnectionMock: vi.fn(),
  updateConnectionMock: vi.fn(),
  resolveProxyMock: vi.fn(),
  testProxyMock: vi.fn(),
}));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: fetchMock,
}));
vi.mock("next/server", () => ({
  NextResponse: { json: (body, init = {}) => Response.json(body, init) },
}));
vi.mock("@/models", () => ({ getProviderNodeById: nodeMock }));
vi.mock("@/shared/utils/ssrfGuard.js", async (importOriginal) => {
  const actual = await importOriginal();
  const viaGlobalFetch = (url, options) => globalThis.fetch(url, options);
  return { ...actual, fetchPublic: viaGlobalFetch, fetchConfigured: viaGlobalFetch, fetchConfiguredGuarded: viaGlobalFetch };
});
vi.mock("@/lib/localDb.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getProviderConnections: connectionsMock,
    getProviderConnectionById: savedConnectionMock,
    updateProviderConnection: updateConnectionMock,
  };
});
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: resolveProxyMock,
}));
vi.mock("@/lib/network/proxyTest", () => ({
  testProxyUrl: testProxyMock,
}));

const shared = await import("../../open-sse/shared/commandCodeHeaders.js");
const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
const { BaseExecutor } = await import("../../open-sse/executors/base.js");
const { resolveCommandCodeModels } = await import("../../open-sse/services/commandcodeModels.js");
const { POST: validatePOST } = await import("../../src/app/api/providers/validate/route.js");
const { testSingleConnection } = await import("../../src/app/api/providers/[id]/test/testUtils.js");
const { POST: translatorPOST } = await import("../../src/app/api/translator/translate/route.js");

const HEADER = "CommandCode-Session-Id";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const GOAT_CHAT = "https://api.commandcode.ai/provider/v1/chat/completions";

function headerValue(headers, name = HEADER) {
  if (!headers || typeof headers !== "object") return undefined;
  // fetchConfiguredTransport menormalkan headers jadi instance Headers
  // sebelum transport; jalur executor/validate memberi plain object.
  if (typeof headers.get === "function") return headers.get(name) ?? undefined;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : undefined;
}

function headerKeys(headers, name = HEADER) {
  return Object.keys(headers || {}).filter((k) => k.toLowerCase() === name.toLowerCase());
}

function makeCredentials(overrides = {}) {
  return {
    apiKey: "test-key",
    connectionId: "connection-a",
    rawHeaders: {},
    ...overrides,
  };
}

async function runExecutor(executor, overrides = {}) {
  const result = await executor.execute({
    model: "some-model",
    body: { messages: [{ role: "user", content: "hello" }] },
    stream: false,
    credentials: makeCredentials(),
    providerSessionId: "conversation-a",
    clientTool: "claude",
    ...overrides,
  });
  const calls = fetchMock.mock.calls.map(([url, options]) => ({
    url,
    headers: options?.headers || {},
  }));
  return { result, calls };
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  }));
  nodeMock.mockReset();
  connectionsMock.mockReset();
  connectionsMock.mockResolvedValue([{ isActive: true, apiKey: "test-key" }]);
  savedConnectionMock.mockReset();
  updateConnectionMock.mockReset();
  updateConnectionMock.mockResolvedValue(undefined);
  resolveProxyMock.mockReset();
  resolveProxyMock.mockResolvedValue({});
  testProxyMock.mockReset();
  testProxyMock.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.YUR_NATIVE_EXECUTOR;
});

describe("isCommandCodeProviderApiUrl — predikat host+path persis", () => {
  it.each([
    "https://api.commandcode.ai/provider/v1",
    "https://api.commandcode.ai/provider/v1/",
    GOAT_CHAT,
    "https://api.commandcode.ai/provider/v1/responses",
    "https://api.commandcode.ai/provider/v1/messages",
    "https://api.commandcode.ai/provider/v1/models?view=client",
    "https://api.commandcode.ai./provider/v1/chat/completions",
    "https://API.COMMANDCODE.AI/provider/v1/chat/completions",
  ])("cocok: %s", (url) => {
    expect(shared.isCommandCodeProviderApiUrl?.(url)).toBe(true);
  });

  it.each([
    "https://api.commandcode.ai/alpha/generate",
    "https://api.commandcode.ai/provider",
    "https://api.commandcode.ai/provider/v10/chat/completions",
    "https://api.commandcode.ai/provider/v1beta/chat/completions",
    "https://api.commandcode.ai/v1/chat/completions",
    "https://sub.api.commandcode.ai/provider/v1/chat/completions",
    "https://api.commandcode.ai.evil.example/provider/v1/chat/completions",
    "https://evilapi.commandcode.ai/provider/v1/chat/completions",
    "https://api.commandcode.ai@evil.example/provider/v1/chat/completions",
    "https://api.openai.com/provider/v1/chat/completions",
    "https://api.commandcode.ai/provider%2Fv1/chat/completions",
    "not a url",
    "",
  ])("tidak cocok: %s", (url) => {
    expect(shared.isCommandCodeProviderApiUrl?.(url)).toBe(false);
  });

  it.each([null, undefined, 42, {}])("tidak cocok untuk non-string: %j", (url) => {
    expect(shared.isCommandCodeProviderApiUrl?.(url)).toBe(false);
  });
});

describe("CommandCode Provider API — header di wire (executor asli)", () => {
  it("commandcode-goat chat/completions membawa sesi UUID turunan", async () => {
    const { result, calls } = await runExecutor(new DefaultExecutor("commandcode-goat"));
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(GOAT_CHAT);
    expect(headerValue(calls[0].headers)).toMatch(UUID_RE);
    expect(headerValue(calls[0].headers)).not.toContain("conversation-a");
    expect(headerKeys(calls[0].headers)).toEqual([HEADER]);
    expect(headerValue(result.headers)).toBe(headerValue(calls[0].headers));
  });

  it("node custom openai-compatible chat + responses membawa sesi UUID", async () => {
    const chat = await runExecutor(new DefaultExecutor("openai-compatible-node1"), {
      credentials: makeCredentials({
        providerSpecificData: { baseUrl: "https://api.commandcode.ai/provider/v1" },
      }),
    });
    expect(chat.calls[0].url).toBe(GOAT_CHAT);
    expect(headerValue(chat.calls[0].headers)).toMatch(UUID_RE);

    fetchMock.mockClear();
    const responses = await runExecutor(new DefaultExecutor("openai-compatible-node1"), {
      body: { input: "hello" },
      credentials: makeCredentials({
        providerSpecificData: { baseUrl: "https://api.commandcode.ai/provider/v1", apiType: "responses" },
      }),
    });
    expect(responses.calls[0].url).toBe("https://api.commandcode.ai/provider/v1/responses");
    expect(headerValue(responses.calls[0].headers)).toMatch(UUID_RE);
    // Percakapan yang sama stabil lintas endpoint chat/responses.
    expect(headerValue(responses.calls[0].headers)).toBe(headerValue(chat.calls[0].headers));
  });

  it("node custom anthropic-compatible messages membawa sesi UUID", async () => {
    const { calls } = await runExecutor(new DefaultExecutor("anthropic-compatible-node1"), {
      credentials: makeCredentials({
        providerSpecificData: { baseUrl: "https://api.commandcode.ai/provider/v1" },
      }),
    });
    expect(calls[0].url).toBe("https://api.commandcode.ai/provider/v1/messages");
    expect(headerValue(calls[0].headers)).toMatch(UUID_RE);
  });

  it("header native klien diteruskan apa adanya (case key bebas, spasi tepi di-trim)", async () => {
    const { calls } = await runExecutor(new DefaultExecutor("commandcode-goat"), {
      credentials: makeCredentials({
        rawHeaders: { "cOmMaNdCoDe-SeSsIoN-iD": "  Native_Session-1  " },
      }),
    });
    expect(headerValue(calls[0].headers)).toBe("Native_Session-1");
    expect(headerKeys(calls[0].headers)).toEqual([HEADER]);
  });

  it("varian native pertama yang valid menang atas varian invalid sebelumnya", async () => {
    const { calls } = await runExecutor(new DefaultExecutor("commandcode-goat"), {
      credentials: makeCredentials({
        rawHeaders: {
          "CommandCode-Session-Id": "bad session",
          "commandcode-session-id": "second-valid",
        },
      }),
    });
    expect(headerValue(calls[0].headers)).toBe("second-valid");
  });

  it("native 256 karakter diterima apa adanya", async () => {
    const native = "n".repeat(256);
    const { calls } = await runExecutor(new DefaultExecutor("commandcode-goat"), {
      credentials: makeCredentials({ rawHeaders: { [HEADER]: native } }),
    });
    expect(headerValue(calls[0].headers)).toBe(native);
  });

  it.each([
    ["257 karakter", "x".repeat(257)],
    ["non-ASCII", "sesi-ü"],
    ["CRLF injeksi", "abc\r\nInjected: x"],
    ["spasi internal", "a b"],
    ["kosong sesudah trim", "   "],
    ["non-string angka", 12345],
    ["non-string array", ["abc"]],
    ["null", null],
  ])("native invalid (%s) jatuh ke sesi turunan UUID", async (_label, native) => {
    const { calls } = await runExecutor(new DefaultExecutor("commandcode-goat"), {
      credentials: makeCredentials({ rawHeaders: { [HEADER]: native } }),
    });
    expect(headerValue(calls[0].headers)).toMatch(UUID_RE);
    expect(calls[0].headers.Injected).toBeUndefined();
  });

  it("tanpa header native: stabil per percakapan, beda percakapan/tool, tanpa memuat id mentah", async () => {
    const run = async (overrides) => {
      fetchMock.mockClear();
      const { calls } = await runExecutor(new DefaultExecutor("commandcode-goat"), overrides);
      return headerValue(calls[0].headers);
    };
    const a1 = await run({});
    const a2 = await run({});
    const b = await run({ providerSessionId: "conversation-b" });
    const otherTool = await run({ clientTool: "codex" });
    expect(a1).toMatch(UUID_RE);
    expect(a2).toBe(a1);
    expect(b).not.toBe(a1);
    expect(otherTool).not.toBe(a1);
    expect(a1).not.toContain("conversation-a");
  });

  it("tanpa providerSessionId pun stabil lewat fallback koneksi dan tidak memuat connectionId mentah", async () => {
    const run = async () => {
      fetchMock.mockClear();
      const { calls } = await runExecutor(new DefaultExecutor("commandcode-goat"), {
        providerSessionId: null,
        clientTool: null,
      });
      return headerValue(calls[0].headers);
    };
    const first = await run();
    expect(first).toMatch(UUID_RE);
    expect(await run()).toBe(first);
    expect(first).not.toContain("connection-a");
  });

  it("prepareRequestCredentials idempoten, salinan baru, kredensial asli tidak dimutasi", () => {
    const executor = new DefaultExecutor("commandcode-goat");
    const credentials = makeCredentials();
    const prepared = executor.prepareRequestCredentials?.({
      model: "some-model",
      stream: false,
      body: { messages: [{ role: "user", content: "hello" }] },
      credentials,
      providerSessionId: "conversation-a",
      clientTool: "claude",
    });
    expect(prepared).not.toBe(credentials);
    expect(prepared?._commandCodeSession).toMatch(UUID_RE);
    expect(credentials).not.toHaveProperty("_commandCodeSession");

    const again = executor.prepareRequestCredentials({
      model: "some-model",
      stream: false,
      body: { messages: [{ role: "user", content: "hello" }] },
      credentials: prepared,
      providerSessionId: "conversation-b",
      clientTool: "codex",
    });
    expect(again._commandCodeSession).toBe(prepared._commandCodeSession);
  });

  it("tidak bocor ke provider lain, host spoof, atau jalur alpha", async () => {
    const openai = await runExecutor(new DefaultExecutor("openai"));
    expect(headerValue(openai.calls[0].headers)).toBeUndefined();

    fetchMock.mockClear();
    const spoof = await runExecutor(new DefaultExecutor("openai-compatible-node1"), {
      credentials: makeCredentials({
        providerSpecificData: { baseUrl: "https://api.commandcode.ai.evil.example/provider/v1" },
      }),
    });
    expect(headerValue(spoof.calls[0].headers)).toBeUndefined();

    fetchMock.mockClear();
    const alpha = await runExecutor(new DefaultExecutor("commandcode"));
    expect(alpha.calls[0].url).toBe("https://api.commandcode.ai/alpha/generate");
    expect(headerValue(alpha.calls[0].headers)).toBeUndefined();
  });

  it("override basi (providerOverrides + field basi) ditimpa sesi yang benar, satu key kanonik", async () => {
    const { calls } = await runExecutor(new DefaultExecutor("commandcode-goat"), {
      credentials: makeCredentials({
        _commandCodeSession: "stale-field-session",
        rawHeaders: { [HEADER]: "native-wins" },
      }),
      providerOverrides: {
        headers: { "commandcode-session-id": "stale-override", [HEADER]: "staler-override" },
      },
    });
    expect(headerValue(calls[0].headers)).toBe("native-wins");
    expect(headerKeys(calls[0].headers)).toEqual([HEADER]);
  });

  it("retry 502 -> 200 mengirim sesi yang identik", async () => {
    const executor = new DefaultExecutor("commandcode-goat");
    executor.config = { ...executor.config, retry: { 502: { attempts: 1, delayMs: 0 } } };
    fetchMock
      .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    const { result, calls } = await runExecutor(executor);
    expect(result.response.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(headerValue(calls[0].headers)).toMatch(UUID_RE);
    expect(headerValue(calls[1].headers)).toBe(headerValue(calls[0].headers));
  });

  it("fallback baseUrls di BaseExecutor tetap membawa sesi yang sama", async () => {
    const executor = new BaseExecutor("test-provider", {
      baseUrls: [GOAT_CHAT, "https://api.commandcode.ai/provider/v1/messages"],
      retry: { 429: { attempts: 0 } },
    });
    fetchMock
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    const { result, calls } = await runExecutor(executor, {
      providerOverrides: { headers: { [HEADER]: "stale-override" } },
    });
    expect(result.response.status).toBe(200);
    expect(calls.map((c) => c.url)).toEqual([
      GOAT_CHAT,
      "https://api.commandcode.ai/provider/v1/messages",
    ]);
    expect(headerValue(calls[0].headers)).toMatch(UUID_RE);
    expect(headerValue(calls[1].headers)).toBe(headerValue(calls[0].headers));
  });

  it("YUR_NATIVE_EXECUTOR=1 (plan Rust/fallback) tetap membawa header native", async () => {
    process.env.YUR_NATIVE_EXECUTOR = "1";
    const { calls } = await runExecutor(new DefaultExecutor("commandcode-goat"), {
      credentials: makeCredentials({ rawHeaders: { [HEADER]: "native-under-native-plan" } }),
    });
    expect(headerValue(calls[0].headers)).toBe("native-under-native-plan");
    expect(headerKeys(calls[0].headers)).toEqual([HEADER]);
  });

  it("buildHeaders preview dengan url eksplisit memasang header; url alpha tidak", () => {
    const executor = new DefaultExecutor("commandcode-goat");
    const credentials = makeCredentials({ rawHeaders: { [HEADER]: "preview-native" } });
    const headers = executor.buildHeaders(credentials, false, GOAT_CHAT, "some-model", {
      messages: [{ role: "user", content: "hello" }],
    });
    expect(headerValue(headers)).toBe("preview-native");

    const alphaHeaders = executor.buildHeaders(
      credentials, false, "https://api.commandcode.ai/alpha/generate", "some-model", {},
    );
    expect(headerValue(alphaHeaders)).toBeUndefined();
  });
});

describe("validate route — probe membawa sesi validate-<hash kunci>", () => {
  const apiKey = "validate-test-key";
  const expectedSession = `validate-${createHash("sha256").update(apiKey).digest("hex").slice(0, 16)}`;
  const request = (provider) => new Request("http://localhost/api/providers/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, apiKey }),
  });

  it("node custom openai-compatible ke Provider API: probe /models membawa header", async () => {
    nodeMock.mockResolvedValue({ baseUrl: "https://api.commandcode.ai/provider/v1" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ data: [] })));
    const res = await validatePOST(request("openai-compatible-node1"));
    expect(await res.json()).toEqual({ valid: true, error: null });
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://api.commandcode.ai/provider/v1/models");
    expect(headerValue(options.headers)).toBe(expectedSession);
  });

  it("node custom openai-compatible ke host lain: tanpa header", async () => {
    nodeMock.mockResolvedValue({ baseUrl: "https://example.com/v1" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ data: [] })));
    const res = await validatePOST(request("openai-compatible-node1"));
    expect(await res.json()).toEqual({ valid: true, error: null });
    expect(headerValue(fetch.mock.calls[0][1].headers)).toBeUndefined();
  });

  it("node custom anthropic-compatible ke Provider API: probe /messages membawa header", async () => {
    nodeMock.mockResolvedValue({ baseUrl: "https://api.commandcode.ai/provider", defaultModel: "claude-sonnet-5" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "msg_1" })));
    const res = await validatePOST(request("anthropic-compatible-node1"));
    expect((await res.json()).valid).toBe(true);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://api.commandcode.ai/provider/v1/messages");
    expect(headerValue(options.headers)).toBe(expectedSession);
  });

  it("commandcode-goat generik: probe /models dan fallback chat sama-sama membawa header", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response("boom", { status: 500 }))
      .mockResolvedValueOnce(Response.json({ id: "chatcmpl-1" })));
    const res = await validatePOST(request("commandcode-goat"));
    expect((await res.json()).valid).toBe(true);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://api.commandcode.ai/provider/v1/models",
      GOAT_CHAT,
    ]);
    for (const [, options] of fetch.mock.calls) {
      expect(headerValue(options.headers)).toBe(expectedSession);
    }
  });
});

// P2 reviewer 20 Des 2026: probe saved-connection (testUtils) node custom
// yang menunjuk Provider API tidak memasang header, jadi koneksi sehat
// dinyatakan invalid sesudah tenggat 23 Des walau chat jalan. Sesi probe
// sama dengan validate route: validate-<sha256(apiKey)[:16]>,
// predikat-gated per URL probe. commandcode-goat di testUtils tetap
// default "Provider test not supported" (pre-existing, di luar P2 ini).
describe("saved-connection testUtils — probe custom membawa sesi validate-<hash kunci>", () => {
  const apiKey = "saved-test-key";
  const expectedSession = `validate-${createHash("sha256").update(apiKey).digest("hex").slice(0, 16)}`;

  function savedConnection(provider, baseUrl) {
    savedConnectionMock.mockResolvedValue({
      id: "saved-connection-1",
      provider,
      authType: "apikey",
      apiKey,
      providerSpecificData: baseUrl ? { baseUrl } : {},
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ data: [] })));
  }

  it("node custom openai-compatible tersimpan ke Provider API: probe /models membawa header, status active", async () => {
    savedConnection("openai-compatible-node1", "https://api.commandcode.ai/provider/v1");
    const result = await testSingleConnection("saved-connection-1", { localCaller: true });
    expect(result.valid).toBe(true);
    expect(fetch.mock.calls).toHaveLength(1);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://api.commandcode.ai/provider/v1/models");
    expect(headerValue(options.headers)).toBe(expectedSession);
    expect(headerValue(options.headers, "Authorization")).toBe(`Bearer ${apiKey}`);
    expect(updateConnectionMock).toHaveBeenCalledWith(
      "saved-connection-1",
      expect.objectContaining({ testStatus: "active", lastError: null }),
    );
  });

  it.each([
    ["host lain", "https://example.com/v1"],
    ["host spoof mirip Provider API", "https://api.commandcode.ai.evil.example/provider/v1"],
    ["jalur alpha CommandCode", "https://api.commandcode.ai/alpha"],
  ])("node custom openai-compatible tersimpan ke %s: tanpa header", async (_label, baseUrl) => {
    savedConnection("openai-compatible-node1", baseUrl);
    const result = await testSingleConnection("saved-connection-1", { localCaller: true });
    expect(result.valid).toBe(true);
    expect(headerValue(fetch.mock.calls[0][1].headers)).toBeUndefined();
  });

  it("node custom anthropic-compatible tersimpan ke Provider API: probe /v1/messages membawa header", async () => {
    savedConnection("anthropic-compatible-node1", "https://api.commandcode.ai/provider");
    const result = await testSingleConnection("saved-connection-1", { localCaller: true });
    expect(result.valid).toBe(true);
    expect(fetch.mock.calls).toHaveLength(1);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://api.commandcode.ai/provider/v1/messages");
    expect(options.method).toBe("POST");
    expect(headerValue(options.headers)).toBe(expectedSession);
    expect(headerValue(options.headers, "x-api-key")).toBe(apiKey);
  });

  it("node custom anthropic-compatible tersimpan ke host lain: tanpa header", async () => {
    savedConnection("anthropic-compatible-node1", "https://example.com");
    const result = await testSingleConnection("saved-connection-1", { localCaller: true });
    expect(result.valid).toBe(true);
    expect(fetch.mock.calls[0][0]).toBe("https://example.com/v1/messages");
    expect(headerValue(fetch.mock.calls[0][1].headers)).toBeUndefined();
  });

  it("commandcode-goat tersimpan tetap default not supported, tanpa probe jaringan", async () => {
    savedConnection("commandcode-goat", null);
    const result = await testSingleConnection("saved-connection-1", { localCaller: true });
    expect(result.valid).toBe(false);
    expect(result.error).toBe("Provider test not supported");
    expect(fetch.mock.calls).toHaveLength(0);
  });
});

describe("katalog commandcodeModels — sesi UUID acak per fetch", () => {
  it("setiap fetch katalog membawa UUID baru", async () => {
    const seen = [];
    const fetchImpl = async (url, options) => {
      seen.push({ url, headers: options?.headers || {} });
      return Response.json({ data: [{ id: "model-a" }] });
    };
    await resolveCommandCodeModels(fetchImpl);
    await resolveCommandCodeModels(fetchImpl);
    expect(seen).toHaveLength(2);
    expect(seen[0].url).toBe("https://api.commandcode.ai/provider/v1/models?view=client");
    expect(headerValue(seen[0].headers)).toMatch(UUID_RE);
    expect(headerValue(seen[1].headers)).toMatch(UUID_RE);
    expect(headerValue(seen[1].headers)).not.toBe(headerValue(seen[0].headers));
  });
});

describe("translator translate route step 3 — preview header sesuai url/model/body final", () => {
  const request = (provider, model) => new Request("http://localhost/api/translator/translate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      step: 3,
      body: { provider, model, messages: [{ role: "user", content: "hello" }], stream: false },
    }),
  });

  it("commandcode-goat preview membawa CommandCode-Session-Id UUID", async () => {
    const res = await translatorPOST(request("commandcode-goat", "some-model"));
    const payload = await res.json();
    expect(payload.success).toBe(true);
    expect(payload.result.url).toBe(GOAT_CHAT);
    expect(headerValue(payload.result.headers)).toMatch(UUID_RE);
  });

  it("commandcode alpha preview tetap x-session-id = threadId, tanpa header Provider API", async () => {
    const res = await translatorPOST(request("commandcode", "some-model"));
    const payload = await res.json();
    expect(payload.success).toBe(true);
    expect(payload.result.url).toBe("https://api.commandcode.ai/alpha/generate");
    expect(headerValue(payload.result.headers)).toBeUndefined();
    expect(payload.result.headers["x-session-id"]).toBe(payload.result.body.threadId);
  });
});
