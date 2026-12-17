// Switch hot path pivot response Claude/Gemini/Antigravity ->
// OpenAI ke Rust di belakang YUR_NATIVE_TRANSLATOR=1 (batch pivot
// #2, spec docs/rust-translator-response-pivot-batch2-spec.md).
// Golden differential 82 kasus ada di rust/yur-native (fixtures/
// translator-response-pivot-golden.json); di sini dibuktikan level
// sekuens stream lawan JS hidup: hasil per chunk + state akhir +
// toolCalls Map + thought signature tersimpan sama flag mati vs
// nyala, saksi native benar-benar jalan (identitas entri toolCalls
// vs chunk hasil), dan fallback terbukti untuk input di luar
// kontrak + addon hilang.
//
//   cd tests && DATA_DIR=/tmp/yurrouter-test-response-pivot \
//     npx vitest run unit/native-translator-response-pivot.test.js --config vitest.config.js
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const { claudeToOpenAIResponse } = await import(
  "../../open-sse/translator/response/claude-to-openai.js"
);
const { geminiToOpenAIResponse } = await import(
  "../../open-sse/translator/response/gemini-to-openai.js"
);
const { getGeminiThoughtSignatureSync } = await import(
  "../../open-sse/services/thoughtSignatureStore.js"
);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const triple =
  process.platform === "linux"
    ? `linux-${process.arch}-gnu`
    : `${process.platform}-${process.arch}`;
const localBinary = path.join(repoRoot, "rust/yur-native", `yur-native.${triple}.node`);
let hasResponsePivot = false;
if (existsSync(localBinary)) {
  try {
    const require = createRequire(import.meta.url);
    const addon = require(localBinary);
    hasResponsePivot =
      typeof addon?.translatorClaudeToOpenaiResponse === "function" &&
      typeof addon?.translatorGeminiToOpenaiResponse === "function";
  } catch {
    hasResponsePivot = false;
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

function withFlag(value, fn) {
  if (value === null) vi.unstubAllEnvs();
  else vi.stubEnv("YUR_NATIVE_TRANSLATOR", value);
  try {
    return fn();
  } finally {
    vi.unstubAllEnvs();
  }
}

// created + id berbasis waktu dinormalisasi sebelum banding.
function normalize(value) {
  return JSON.parse(
    JSON.stringify(value, (key, v) => {
      if (key === "created") return 0;
      if (typeof v === "string") return v.replace(/msg_\d+/g, "msg_X");
      return v;
    }),
  );
}

function claudeState() {
  return {
    messageId: null,
    model: "claude-sonnet-4.5",
    textBlockStarted: false,
    thinkingBlockStarted: false,
    toolCalls: new Map(),
    streamToolCallIds: new Map(),
    finishReason: null,
    finishReasonSent: false,
    usage: null,
    provider: "claude",
    toolNameMap: new Map([["read_file_ide", "read_file"]]),
    sessionId: "sess-claude-test",
    targetFormat: "claude",
  };
}

const CLAUDE_STREAM = [
  { type: "message_start", message: { id: "msg_stream1", model: "claude-sonnet-4.5", usage: { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 5 } } },
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hmm" } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Let me " } },
  { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "check." } },
  { type: "content_block_stop", index: 1 },
  { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_stream", name: "read_file_ide", input: {} } },
  { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "{\"path\":" } },
  { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "\"x\"}" } },
  { type: "content_block_stop", index: 2 },
  { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 50 } },
  { type: "message_stop" },
];

function runClaudeStream(flag) {
  const state = claudeState();
  // Snapshot per chunk seperti stream.js menserialisasi SSE segera;
  // tanpa ini aliasing JS (entri toolCalls = objek chunk hasil)
  // membuat chunk lama ikut termutasi arguments berikutnya.
  const results = withFlag(flag, () =>
    CLAUDE_STREAM.map((chunk) =>
      normalize(claudeToOpenAIResponse(structuredClone(chunk), state)),
    ),
  );
  return { state, results };
}

function geminiState(sessionId) {
  return {
    messageId: null,
    model: "gemini-3-pro",
    toolCalls: new Map(),
    streamToolCallIds: new Map(),
    finishReason: null,
    finishReasonSent: false,
    usage: null,
    provider: "antigravity",
    toolNameMap: new Map([["read_file_ide", "read_file"]]),
    sessionId,
    targetFormat: "antigravity",
  };
}

function geminiStream(callId) {
  const wrap = (inner) => ({ response: inner });
  return [
    wrap({ responseId: "ag-stream", modelVersion: "gemini-3-pro", candidates: [{ content: { role: "model", parts: [{ thought: true, text: "planning" }] } }] }),
    wrap({ candidates: [{ content: { role: "model", parts: [{ thoughtSignature: "sig-stream" }] } }] }),
    wrap({ candidates: [{ content: { role: "model", parts: [{ functionCall: { id: callId, name: "read_file_ide", args: { path: "x" } } }] } }] }),
    wrap({ candidates: [{ content: { role: "model", parts: [{ text: "done" }, { inlineData: { mimeType: "image/png", data: "QUJD" } }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 40, thoughtsTokenCount: 10, totalTokenCount: 150 } }),
  ];
}

function runGeminiStream(flag, callId, sessionId) {
  const state = geminiState(sessionId);
  const results = withFlag(flag, () =>
    geminiStream(callId).map((chunk) => normalize(geminiToOpenAIResponse(chunk, state))),
  );
  return { state, results };
}

function relevantState(state) {
  const { toolCalls, streamToolCallIds, toolNameMap, ...rest } = state;
  return {
    ...normalize(rest),
    toolCalls: normalize([...toolCalls.entries()]),
  };
}

describe("pivot response native paritas sekuens stream", () => {
  it("claude stream utuh flag mati vs nyala", () => {
    const js = runClaudeStream("0");
    const native = runClaudeStream("1");
    expect(native.results).toEqual(js.results);
    expect(relevantState(native.state)).toEqual(relevantState(js.state));
    expect(native.state.provider).toBe("claude");
    expect(native.state.targetFormat).toBe("claude");
  });

  it("gemini/antigravity stream utuh + signature tersimpan kedua jalur", () => {
    const js = runGeminiStream("0", "call-stream-js", "sess-gemini-js");
    const native = runGeminiStream("1", "call-stream-native", "sess-gemini-native");
    const scrub = (results, callId) =>
      JSON.parse(JSON.stringify(normalize(results)).replaceAll(callId, "call-X"));
    expect(scrub(native.results, "call-stream-native")).toEqual(
      scrub(js.results, "call-stream-js"),
    );
    const jsState = relevantState(js.state);
    const nativeState = relevantState(native.state);
    delete jsState.sessionId;
    delete nativeState.sessionId;
    expect(nativeState).toEqual(jsState);
    expect(
      getGeminiThoughtSignatureSync("call-stream-js", "sess-gemini-js", "gemini-3-pro"),
    ).toBe("sig-stream");
    expect(
      getGeminiThoughtSignatureSync("call-stream-native", "sess-gemini-native", "gemini-3-pro"),
    ).toBe("sig-stream");
  });

  it.skipIf(!hasResponsePivot)("saksi native benar-benar jalan (identitas toolCalls)", () => {
    // JS: entri toolCalls adalah objek yang sama dengan tool_call
    // di chunk hasil; mutasi arguments berikutnya ikut mengubah
    // chunk lama. Jalur native: salinan hasil parse JSON, nilai
    // sama, identitas beda (perbedaan disengaja di spec).
    const start = {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "toolu_witness", name: "echo", input: {} },
    };
    const delta = {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: "{\"a\":1}" },
    };
    const jsState = claudeState();
    jsState.messageId = "msg_w";
    jsState.toolCallIndex = 0;
    const jsChunk = withFlag("0", () => claudeToOpenAIResponse(structuredClone(start), jsState));
    const jsEmitted = jsChunk[0].choices[0].delta.tool_calls[0];
    expect(jsState.toolCalls.get(0)).toBe(jsEmitted);
    withFlag("0", () => claudeToOpenAIResponse(structuredClone(delta), jsState));
    expect(jsEmitted.function.arguments).toBe("{\"a\":1}");

    const nativeState = claudeState();
    nativeState.messageId = "msg_w";
    nativeState.toolCallIndex = 0;
    const nativeChunk = withFlag("1", () =>
      claudeToOpenAIResponse(structuredClone(start), nativeState),
    );
    const nativeEmitted = nativeChunk[0].choices[0].delta.tool_calls[0];
    expect(nativeState.toolCalls.get(0)).toEqual(nativeEmitted);
    expect(nativeState.toolCalls.get(0)).not.toBe(nativeEmitted);
    withFlag("1", () => claudeToOpenAIResponse(structuredClone(delta), nativeState));
    expect(nativeState.toolCalls.get(0).function.arguments).toBe("{\"a\":1}");
    expect(nativeEmitted.function.arguments).toBe("");
  });

  it("chunk null = null kedua jalur", () => {
    expect(withFlag("0", () => claudeToOpenAIResponse(null, claudeState()))).toBeNull();
    expect(withFlag("1", () => claudeToOpenAIResponse(null, claudeState()))).toBeNull();
    expect(withFlag("1", () => geminiToOpenAIResponse(null, geminiState("s")))).toBeNull();
  });
});

describe("fallback JS terbukti", () => {
  it("flag bukan persis 1 = JS (identitas toolCalls sama)", () => {
    for (const value of ["0", "true", ""]) {
      const state = claudeState();
      state.messageId = "msg_f";
      const chunk = withFlag(value, () =>
        claudeToOpenAIResponse(
          { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t", name: "echo", input: {} } },
          state,
        ),
      );
      expect(state.toolCalls.get(0)).toBe(chunk[0].choices[0].delta.tool_calls[0]);
    }
  });

  it("chunk di luar kontrak jatuh ke JS dengan hasil JS persis", () => {
    const cases = [
      // lone surrogate di teks
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "bad \ud800" } },
      // -0
      { type: "content_block_delta", index: -0, delta: { type: "text_delta", text: "hi" } },
      // undefined di chunk
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi", extra: undefined } },
    ];
    for (const chunk of cases) {
      const jsState = claudeState();
      jsState.messageId = "msg_c";
      const nativeState = claudeState();
      nativeState.messageId = "msg_c";
      const js = withFlag("0", () => claudeToOpenAIResponse(chunk, jsState));
      const native = withFlag("1", () => claudeToOpenAIResponse(chunk, nativeState));
      expect(normalize(native)).toEqual(normalize(js));
      expect(relevantState(nativeState)).toEqual(relevantState(jsState));
    }
    // frozen chunk
    const frozen = Object.freeze({
      type: "content_block_delta",
      index: 0,
      delta: Object.freeze({ type: "text_delta", text: "frozen" }),
    });
    const frozenState = claudeState();
    frozenState.messageId = "msg_c";
    const frozenResult = withFlag("1", () => claudeToOpenAIResponse(frozen, frozenState));
    expect(frozenResult[0].choices[0].delta.content).toBe("frozen");
    // getter chunk: hanya JS yang memanggilnya, sekali per jalan
    let getterCalls = 0;
    const withGetter = { type: "content_block_delta", index: 0 };
    Object.defineProperty(withGetter, "delta", {
      enumerable: true,
      get() {
        getterCalls++;
        return { type: "text_delta", text: "via getter" };
      },
    });
    const getterState = claudeState();
    getterState.messageId = "msg_c";
    const getterResult = withFlag("1", () => claudeToOpenAIResponse(withGetter, getterState));
    expect(getterResult[0].choices[0].delta.content).toBe("via getter");
    expect(getterCalls).toBe(1);
  });

  it("state di luar kontrak: throw JS yang sama, tanpa mutasi native", () => {
    const start = {
      type: "message_start",
      message: { id: "msg_t", model: "claude-sonnet-4.5" },
    };
    for (const flag of ["0", "1"]) {
      const frozenState = Object.freeze(claudeState());
      expect(() =>
        withFlag(flag, () => claudeToOpenAIResponse(structuredClone(start), frozenState)),
      ).toThrow(TypeError);
    }
    // toolCalls bukan Map: JS melempar di .set, native tidak menyentuh
    for (const flag of ["0", "1"]) {
      const state = claudeState();
      state.messageId = "msg_t";
      state.toolCallIndex = 0;
      state.toolCalls = {};
      expect(() =>
        withFlag(flag, () =>
          claudeToOpenAIResponse(
            { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t", name: "echo", input: {} } },
            state,
          ),
        ),
      ).toThrow(TypeError);
      expect(state.toolCallIndex).toBe(1);
    }
    // getter di state.model: fallback, getter dipanggil JS saja
    let modelReads = 0;
    const getterState = claudeState();
    getterState.messageId = "msg_t";
    Object.defineProperty(getterState, "model", {
      enumerable: true,
      get() {
        modelReads++;
        return "claude-sonnet-4.5";
      },
    });
    const result = withFlag("1", () =>
      claudeToOpenAIResponse(
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
        getterState,
      ),
    );
    expect(result[0].model).toBe("claude-sonnet-4.5");
    expect(modelReads).toBe(1);
  });

  it("model undefined di hasil dilayani JS (kunci tetap ada)", () => {
    for (const flag of ["0", "1"]) {
      const state = geminiState("sess-undef");
      state.messageId = "resp-late";
      delete state.model;
      const result = withFlag(flag, () =>
        geminiToOpenAIResponse(
          { candidates: [{ content: { role: "model", parts: [{ text: "hi" }] } }] },
          state,
        ),
      );
      expect("model" in result[0]).toBe(true);
      expect(result[0].model).toBeUndefined();
    }
  });

  it("addon hilang = JS utuh", async () => {
    vi.resetModules();
    vi.stubEnv("YUR_NATIVE_TRANSLATOR", "1");
    vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
    try {
      const fresh = await import("../../open-sse/translator/response/claude-to-openai.js");
      const state = claudeState();
      const start = fresh.claudeToOpenAIResponse(
        { type: "message_start", message: { id: "msg_noaddon", model: "claude-sonnet-4.5" } },
        state,
      );
      expect(start[0].choices[0].delta.role).toBe("assistant");
      const text = fresh.claudeToOpenAIResponse(
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
        state,
      );
      expect(text[0].choices[0].delta.content).toBe("hi");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
