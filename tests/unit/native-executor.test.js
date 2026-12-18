// Paritas executorNative (flag YUR_NATIVE_EXECUTOR + fallback JS hidup)
// vs executor asli open-sse, per format OpenAI/Claude/Gemini/Antigravity.
// Golden massal Rust-vs-JS ada di rust/yur-executor (224 kasus); di sini
// yang dibuktikan: flag mati/nyala, addon hilang, spesialis fallback,
// error JS diteruskan, dan jalur native tidak memutasi input.
//
//   cd tests && DATA_DIR=/tmp/yurrouter-test-executor \
//     npx vitest run unit/native-executor.test.js --config vitest.config.js
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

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

async function loadWrapper() {
  vi.resetModules();
  return import("../../src/lib/yur/executorNative.js");
}

async function loadFallback() {
  vi.stubEnv("YUR_NATIVE_EXECUTOR", "0");
  vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
  return loadWrapper();
}

async function loadNative() {
  vi.unstubAllEnvs();
  vi.stubEnv("YUR_NATIVE_EXECUTOR", "1");
  return loadWrapper();
}

async function jsPlan(args) {
  const { getExecutor } = await import("../../open-sse/executors/index.js");
  const executor = getExecutor(args.provider);
  const credentials = structuredClone(args.credentials);
  const body = structuredClone(args.body);
  const url = executor.buildUrl(args.model, args.stream, args.urlIndex || 0, credentials);
  const transformedBody = executor.transformRequest(args.model, body, args.stream, credentials);
  const headers = executor.buildHeaders(credentials, args.stream, url, args.model, transformedBody);
  return { url, headers, body: transformedBody };
}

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
    name: "antigravity standard",
    provider: "antigravity",
    model: "gemini-3-pro",
    stream: false,
    credentials: { accessToken: "ag-token", projectId: "proj-1" },
    body: {
      model: "gemini-3-pro",
      request: {
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        sessionId: "-123",
      },
      requestId: "agent/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/1766000000000/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/1",
    },
  },
];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("executorNative flag + fallback", { timeout: 180000 }, () => {
  it("flag mati = fallback JS, paritas per format", async () => {
    const mod = await loadFallback();
    expect(mod.isExecutorNative()).toBe(false);
    expect(mod.executorNativeLoadError()).toMatch(/YUR_NATIVE_EXECUTOR=1/);
    for (const args of CASES) {
      const got = mod.planExecutorRequest(structuredClone(args));
      expect(got, args.name).toEqual(await jsPlan(args));
    }
  });

  it("flag nyala tapi addon hilang = fallback JS", async () => {
    vi.stubEnv("YUR_NATIVE_EXECUTOR", "1");
    vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
    const mod = await loadWrapper();
    expect(mod.isExecutorNative()).toBe(false);
    expect(mod.executorNativeLoadError()).toBeTruthy();
    const args = CASES[0];
    expect(mod.planExecutorRequest(structuredClone(args))).toEqual(await jsPlan(args));
  });

  it.skipIf(!hasExecutorPlan)("flag nyala + addon = native, paritas per format, tanpa mutasi", async () => {
    const mod = await loadNative();
    expect(mod.isExecutorNative()).toBe(true);
    expect(mod.executorNativeLoadError()).toBeNull();
    for (const args of CASES) {
      const input = structuredClone(args);
      const before = structuredClone(input);
      const got = mod.planExecutorRequest(input);
      expect(got, args.name).toEqual(await jsPlan(args));
      expect(input, `${args.name} tidak dimutasi`).toEqual(before);
    }
  });

  it.skipIf(!hasExecutorPlan)("provider spesialis tetap fallback JS walau flag nyala", async () => {
    const mod = await loadNative();
    expect(mod.isExecutorNative()).toBe(true);
    // codex = executor spesialis; plan-nya harus persis JS spesialis,
    // bukan plan DefaultExecutor Rust.
    const args = {
      provider: "codex",
      model: "gpt-5-codex",
      stream: true,
      credentials: { accessToken: "at-codex" },
      body: { model: "gpt-5-codex", input: [{ role: "user", content: "hi" }] },
    };
    const got = mod.planExecutorRequest(structuredClone(args));
    const want = await jsPlan(args);
    // session_id codex acak per panggilan; bentuknya yang dikunci.
    expect(typeof got.headers.session_id).toBe("string");
    expect(got.headers.session_id).toBeTruthy();
    delete got.headers.session_id;
    delete want.headers.session_id;
    delete got.body.prompt_cache_key;
    delete want.body.prompt_cache_key;
    expect(got).toEqual(want);
  });

  it.skipIf(!hasExecutorPlan)("error accountId diteruskan dari JS (fallback fail-open batch #2)", async () => {
    const mod = await loadNative();
    expect(() =>
      mod.planExecutorRequest({
        provider: "cloudflare-ai",
        model: "@cf/meta/llama",
        stream: false,
        credentials: { apiKey: "sk-cf" },
        body: { messages: [{ role: "user", content: "hi" }] },
      }),
    ).toThrow("cloudflare-ai requires accountId in providerSpecificData");
  });

  it.skipIf(!hasExecutorPlan)("antigravity tanpa sesi deterministik jatuh ke JS", async () => {
    const mod = await loadNative();
    const got = mod.planExecutorRequest({
      provider: "antigravity",
      model: "gemini-3-pro",
      stream: false,
      credentials: { accessToken: "ag-token", projectId: "proj-1", connectionId: "conn-exec-test" },
      body: {
        model: "gemini-3-pro",
        request: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
      },
    });
    expect(got.body.request.sessionId).toBeTruthy();
    expect(got.body.project).toBe("proj-1");
  });

  it.skipIf(!hasExecutorPlan)("antigravity functionCall tanpa signature jatuh ke JS", async () => {
    const mod = await loadNative();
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
      requestId: "agent/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/1766000000000/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/1",
    };
    const got = mod.planExecutorRequest({
      provider: "antigravity",
      model: "gemini-3-pro",
      stream: false,
      credentials: { accessToken: "ag-token", projectId: "proj-1" },
      body,
    });
    expect(got.body.requestType).toBeUndefined();
    // Fallback JS memutasi body asal (delete requestType); native tidak.
    expect(body.requestType).toBeUndefined();
  });

  it("input tidak aman-JSON jatuh ke JS", async () => {
    const mod = await loadNative();
    const body = { messages: [{ role: "user", content: "hi" }], extra: undefined };
    const got = mod.planExecutorRequest({
      provider: "openai",
      model: "gpt-5",
      stream: false,
      credentials: { apiKey: "sk-1" },
      body,
    });
    expect(got.url).toContain("chat/completions");
  });
});
