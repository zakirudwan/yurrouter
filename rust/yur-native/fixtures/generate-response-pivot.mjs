// Golden fixture generator pivot response: menjalankan fungsi
// response JS HIDUP (open-sse, flag native mati, Date.now dipin)
// dan merekam result + state sesudah + isi toolCalls Map sesudah
// + effects signature (diverifikasi lewat
// getGeminiThoughtSignatureSync, session unik per kasus). Rust
// (translator.rs pivot response) harus mereproduksi semuanya
// persis, urutan kunci ikut. Input envelope dibangun meniru
// proyeksi wrapper tryNativeResponse* di translatorNative.js;
// paritas wrapper produksi dibuktikan vitest sekuens stream.
// Regenerate: node rust/yur-native/fixtures/generate-response-pivot.mjs
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

process.env.DATA_DIR = process.env.DATA_DIR || "/tmp/yurrouter-response-pivot-golden";
delete process.env.YUR_NATIVE_TRANSLATOR;
register("../../yur-executor/fixtures/loader.mjs", import.meta.url);

const { claudeToOpenAIResponse } = await import(
  "../../../open-sse/translator/response/claude-to-openai.js"
);
const { geminiToOpenAIResponse } = await import(
  "../../../open-sse/translator/response/gemini-to-openai.js"
);
const { getGeminiThoughtSignatureSync } = await import(
  "../../../open-sse/services/thoughtSignatureStore.js"
);

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = 1700000000123;

const CLAUDE_READ = [
  "messageId", "model", "toolCallIndex", "serverToolBlockIndex",
  "finishReason", "finishReasonSent", "usage",
];
const CLAUDE_WRITE = [...CLAUDE_READ, "textBlockStarted", "thinkingBlockStarted"];
const GEMINI_READ = [
  "messageId", "model", "functionIndex", "geminiToolCallCount",
  "pendingThoughtSignature", "usage",
];
const GEMINI_WRITE = [...GEMINI_READ, "finishReason"];

const cases = [];
function add(target, name, spec) {
  cases.push({ target, name, ...spec });
}
const C0 = () => ({
  messageId: "msg_1",
  model: "claude-sonnet-4.5",
  toolCallIndex: 0,
  finishReasonSent: false,
  usage: null,
});
const G0 = () => ({
  messageId: "resp-1",
  model: "gemini-3-pro",
  functionIndex: 0,
  geminiToolCallCount: 0,
  pendingThoughtSignature: null,
  usage: null,
});
const CAND = (parts, extra = {}) => ({
  candidates: [{ content: { role: "model", parts }, ...extra }],
});
const TOOL_ENTRY = (index, id, name, args) => ({
  index,
  id,
  type: "function",
  function: { name, arguments: args },
});

// ---------- Claude ----------
add("claude", "message-start-basic", {
  state: { messageId: null, model: "preset-model" },
  chunk: { type: "message_start", message: { id: "msg_abc", model: "claude-opus-4.8", usage: { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 1 } } },
});
add("claude", "message-start-no-id-no-usage", {
  state: { messageId: null, model: "preset-model" },
  chunk: { type: "message_start", message: { model: "claude-haiku-4.5" } },
});
add("claude", "message-start-usage-zero-cache", {
  state: { messageId: null, model: null },
  chunk: { type: "message_start", message: { id: "m2", model: "claude-sonnet-4.5", usage: { input_tokens: 10, cache_read_input_tokens: 0, output_tokens: 5 } } },
});
add("claude", "message-start-usage-array", {
  state: { messageId: null, model: null },
  chunk: { type: "message_start", message: { id: "m3", model: "claude-sonnet-4.5", usage: [] } },
});
add("claude", "fallback-message-start-no-model", {
  fallback: true,
  state: { messageId: null, model: "preset-model" },
  chunk: { type: "message_start", message: { id: "m4" } },
});
add("claude", "text-block-start", {
  state: { ...C0(), textBlockStarted: false },
  chunk: { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
});
add("claude", "tool-use-start-renamed", {
  state: { ...C0(), toolCallIndex: 2 },
  toolNameMap: [["read_file_ide", "read_file"]],
  chunk: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "read_file_ide", input: {} } },
});
add("claude", "tool-use-start-no-map", {
  state: C0(),
  toolNameMap: null,
  chunk: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_2", name: "echo", input: {} } },
});
add("claude", "tool-use-undefined-index-key", {
  state: C0(),
  chunk: { type: "content_block_start", content_block: { type: "tool_use", id: "toolu_3", name: "echo", input: {} } },
});
add("claude", "server-tool-use-start", {
  state: C0(),
  chunk: { type: "content_block_start", index: 3, content_block: { type: "server_tool_use", id: "srv_1", name: "web_search" } },
});
add("claude", "unknown-block-start", {
  state: C0(),
  chunk: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
});
add("claude", "fallback-tool-use-name-missing", {
  fallback: true,
  state: C0(),
  chunk: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_4", input: {} } },
});
add("claude", "fallback-tool-use-id-missing", {
  fallback: true,
  state: C0(),
  chunk: { type: "content_block_start", index: 0, content_block: { type: "tool_use", name: "echo", input: {} } },
});
add("claude", "text-delta", {
  state: C0(),
  chunk: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "héllo 😀" } },
});
add("claude", "thinking-delta", {
  state: C0(),
  chunk: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hmm…" } },
});
add("claude", "delta-empty-text", {
  state: C0(),
  chunk: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "" } },
});
add("claude", "delta-text-number", {
  state: C0(),
  chunk: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: 42 } },
});
add("claude", "delta-unknown-type", {
  state: C0(),
  chunk: { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
});
add("claude", "input-json-delta", {
  state: { ...C0(), toolCallIndex: 1 },
  toolCalls: [[1, TOOL_ENTRY(0, "toolu_1", "read_file", "{\"path\":")]],
  chunk: { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "\"x\"}" } },
});
add("claude", "input-json-delta-no-entry", {
  state: C0(),
  chunk: { type: "content_block_delta", index: 9, delta: { type: "input_json_delta", partial_json: "{}" } },
});
add("claude", "input-json-undefined-key", {
  state: { ...C0(), toolCallIndex: 1 },
  toolCalls: [[{ $undefined: true }, TOOL_ENTRY(0, "toolu_3", "echo", "{")]],
  chunk: { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: "}" } },
});
add("claude", "delta-server-tool-skip", {
  state: { ...C0(), serverToolBlockIndex: 2 },
  chunk: { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "searching" } },
});
add("claude", "delta-index-type-mismatch-not-skipped", {
  state: { ...C0(), serverToolBlockIndex: "2" },
  chunk: { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "real" } },
});
add("claude", "fallback-input-json-bad-entry", {
  fallback: true,
  state: C0(),
  toolCalls: [[0, "string-entry"]],
  chunk: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{}" } },
});
add("claude", "content-block-stop", {
  state: { ...C0(), textBlockStarted: true, thinkingBlockStarted: true },
  chunk: { type: "content_block_stop", index: 0 },
});
add("claude", "content-block-stop-server", {
  state: { ...C0(), serverToolBlockIndex: 3, textBlockStarted: true },
  chunk: { type: "content_block_stop", index: 3 },
});
add("claude", "message-delta-usage-finish", {
  state: { ...C0(), usage: { prompt_tokens: 125, completion_tokens: 0, total_tokens: 125, input_tokens: 100, output_tokens: 0, cache_read_input_tokens: 20, cache_creation_input_tokens: 5 } },
  chunk: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 50 } },
});
add("claude", "message-delta-tool-use-stop", {
  state: { ...C0(), usage: { prompt_tokens: 10, completion_tokens: 0, total_tokens: 10, input_tokens: 10, output_tokens: 0 } },
  chunk: { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { input_tokens: 10, output_tokens: 30 } },
});
add("claude", "message-delta-refusal", {
  state: C0(),
  chunk: { type: "message_delta", delta: { stop_reason: "refusal", stop_details: { explanation: "Blocked by policy." } }, usage: { input_tokens: 5, output_tokens: 0 } },
});
add("claude", "message-delta-max-tokens-no-state-usage", {
  state: C0(),
  chunk: { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { input_tokens: 7, output_tokens: 4096, cache_read_input_tokens: 3 } },
});
add("claude", "message-delta-usage-only-no-stop", {
  state: C0(),
  chunk: { type: "message_delta", delta: {}, usage: { input_tokens: 7, output_tokens: 9 } },
});
add("claude", "message-delta-usage-string-prev", {
  state: { ...C0(), usage: { input_tokens: "5", cache_read_input_tokens: 2 } },
  chunk: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } },
});
add("claude", "message-stop-with-tools", {
  state: { ...C0(), usage: { input_tokens: 100, output_tokens: 50 } },
  toolCalls: [[0, TOOL_ENTRY(0, "toolu_1", "echo", "{}")]],
  chunk: { type: "message_stop" },
});
add("claude", "message-stop-already-sent", {
  state: { ...C0(), finishReasonSent: true, finishReason: "stop" },
  chunk: { type: "message_stop" },
});
add("claude", "message-stop-finish-preset", {
  state: { ...C0(), finishReason: "length" },
  chunk: { type: "message_stop" },
});
add("claude", "message-stop-usage-array-state", {
  state: { ...C0(), usage: [] },
  chunk: { type: "message_stop" },
});
add("claude", "unknown-event-ping", {
  state: C0(),
  chunk: { type: "ping" },
});
add("claude", "chunk-no-type", {
  state: C0(),
  chunk: {},
});

add("claude", "message-delta-no-delta-field", {
  state: C0(),
  chunk: { type: "message_delta", usage: { input_tokens: 7, output_tokens: 9 } },
});
add("claude", "delta-null", {
  state: C0(),
  chunk: { type: "content_block_delta", index: 0, delta: null },
});
add("claude", "tool-use-index-string-counter", {
  state: { ...C0(), toolCallIndex: "2" },
  chunk: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_str", name: "echo", input: {} } },
});

// ---------- Gemini ----------
add("gemini", "init-text", {
  state: { messageId: null, model: "preset-model" },
  chunk: { responseId: "resp-9", modelVersion: "gemini-3-pro", ...CAND([{ text: "hello" }]) },
});
add("gemini", "init-no-ids", {
  state: { messageId: null, model: null },
  chunk: CAND([{ text: "hi" }]),
});
add("gemini", "antigravity-wrapper-finish-usage", {
  state: { messageId: null, model: "gemini-3-pro" },
  chunk: { response: { responseId: "ag-1", modelVersion: "gemini-3-pro", candidates: [{ content: { role: "model", parts: [{ text: "wrapped" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } } },
});
add("gemini", "thought-part", {
  state: G0(),
  chunk: CAND([{ thought: true, text: "thinking…" }, { text: "answer" }]),
});
add("gemini", "thought-signature-standalone", {
  state: G0(),
  chunk: CAND([{ thoughtSignature: "sig-standalone" }]),
});
add("gemini", "signature-with-text", {
  state: G0(),
  chunk: CAND([{ text: "signed text", thoughtSignature: "sig-text" }]),
});
add("gemini", "signature-with-function-call", {
  state: G0(),
  effects: [["call-sig-fc", "sig-fc"]],
  chunk: CAND([{ functionCall: { id: "call-sig-fc", name: "read_file", args: { path: "x" } }, thoughtSignature: "sig-fc" }]),
});
add("gemini", "pending-signature-function-call", {
  state: { ...G0(), pendingThoughtSignature: "sig-pending" },
  effects: [["call-pending", "sig-pending"]],
  chunk: CAND([{ functionCall: { id: "call-pending", name: "echo", args: {} } }]),
});
add("gemini", "function-call-no-id-no-args", {
  state: G0(),
  chunk: CAND([{ functionCall: { name: "echo" } }]),
});
add("gemini", "function-call-args-nested-renamed", {
  state: { ...G0(), functionIndex: 3, geminiToolCallCount: 3 },
  toolNameMap: [["read_file_ide", "read_file"]],
  chunk: CAND([{ functionCall: { id: "call-args", name: "read_file_ide", args: { z: 1, a: { nested: [true, null] } } } }]),
});
add("gemini", "inline-image", {
  state: G0(),
  chunk: CAND([{ inlineData: { mimeType: "image/jpeg", data: "QUJD" } }]),
});
add("gemini", "inline-image-snake-default-mime", {
  state: G0(),
  chunk: CAND([{ inline_data: { data: "REVG" } }]),
});
add("gemini", "usage-and-finish-stop", {
  state: G0(),
  chunk: { ...CAND([{ text: "done" }], { finishReason: "STOP" }), usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 40, thoughtsTokenCount: 10, cachedContentTokenCount: 25, totalTokenCount: 150 } },
});
add("gemini", "finish-max-tokens", {
  state: G0(),
  chunk: CAND([], { finishReason: "MAX_TOKENS" }),
});
add("gemini", "finish-safety", {
  state: G0(),
  chunk: CAND([], { finishReason: "SAFETY" }),
});
add("gemini", "finish-stop-with-tool-count", {
  state: { ...G0(), geminiToolCallCount: 2 },
  chunk: CAND([], { finishReason: "STOP" }),
});
add("gemini", "usage-candidates-derived", {
  state: G0(),
  chunk: { ...CAND([], { finishReason: "STOP" }), usageMetadata: { promptTokenCount: 100, thoughtsTokenCount: 10, totalTokenCount: 150 } },
});
add("gemini", "candidates-empty", {
  state: G0(),
  chunk: { candidates: [] },
});
add("gemini", "candidates-missing", {
  state: G0(),
  chunk: {},
});
add("gemini", "response-falsy-uses-chunk", {
  state: G0(),
  chunk: { response: null, ...CAND([{ text: "bare" }]) },
});
add("gemini", "multi-part-mix", {
  state: G0(),
  chunk: CAND([
    { text: "first" },
    { functionCall: { id: "call-mix", name: "echo", args: { n: 1 } } },
    { inlineData: { mimeType: "image/png", data: "R0lH" } },
    { text: "last" },
  ], { finishReason: "STOP" }),
});
add("gemini", "part-empty-and-null-text", {
  state: G0(),
  chunk: CAND([{ text: "" }, { text: null }]),
});
add("gemini", "fallback-part-null", {
  fallback: true,
  state: G0(),
  chunk: CAND([null]),
});
add("gemini", "fallback-function-name-missing", {
  fallback: true,
  state: G0(),
  chunk: CAND([{ functionCall: { args: {} } }]),
});
add("gemini", "finish-reason-lowercase", {
  state: G0(),
  chunk: CAND([], { finishReason: "stop" }),
});
add("gemini", "usage-metadata-array", {
  state: G0(),
  chunk: { ...CAND([], { finishReason: "STOP" }), usageMetadata: [] },
});
add("gemini", "thought-signature-snake", {
  state: G0(),
  effects: [["call-snake", "sig-snake"]],
  chunk: CAND([{ functionCall: { id: "call-snake", name: "echo", args: {} }, thought_signature: "sig-snake" }]),
});
add("gemini", "signature-nonstring-with-text", {
  state: G0(),
  chunk: CAND([{ text: "number sig", thoughtSignature: 42 }]),
});
add("gemini", "function-call-id-number-with-signature", {
  state: G0(),
  chunk: CAND([{ functionCall: { id: 42, name: "echo", args: {} }, thoughtSignature: "sig-num-id" }]),
});
add("gemini", "init-model-version-number", {
  state: { messageId: null, model: null },
  chunk: { responseId: "resp-num", modelVersion: 42, ...CAND([{ text: "hi" }]) },
});
add("gemini", "candidate-string", {
  state: G0(),
  chunk: { candidates: ["x"] },
});
add("gemini", "parts-string-noop", {
  state: G0(),
  chunk: { candidates: [{ content: { role: "model", parts: "ab" } }] },
});
add("gemini", "fallback-parts-object", {
  fallback: true,
  state: G0(),
  chunk: { candidates: [{ content: { role: "model", parts: {} } }] },
});
add("gemini", "fallback-model-undefined-late", {
  fallback: true,
  state: { messageId: "resp-late" },
  chunk: CAND([{ text: "hi" }]),
});

add("gemini", "chunk-usage-with-wrapper", {
  state: G0(),
  chunk: { response: { candidates: [{ content: { role: "model", parts: [{ text: "x" }] }, finishReason: "STOP" }] }, usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 } },
});
add("gemini", "init-empty-candidates-no-init", {
  state: { messageId: null, model: null },
  chunk: { candidates: [] },
});
add("gemini", "function-call-plus-inline-same-part", {
  state: G0(),
  chunk: CAND([{ functionCall: { id: "call-inline", name: "echo", args: {} }, inlineData: { mimeType: "image/png", data: "QUJD" } }]),
});
add("gemini", "usage-string-state-finish", {
  state: { ...G0(), usage: "foreign" },
  chunk: CAND([], { finishReason: "STOP" }),
});
add("gemini", "multi-effects-one-chunk", {
  state: G0(),
  effects: [["call-multi-1", "sig-multi-1"], ["call-multi-2", "sig-multi-2"]],
  chunk: CAND([
    { functionCall: { id: "call-multi-1", name: "echo", args: {} }, thoughtSignature: "sig-multi-1" },
    { functionCall: { id: "call-multi-2", name: "echo2", args: {} }, thoughtSignature: "sig-multi-2" },
  ]),
});
add("gemini", "pending-signature-overwritten", {
  state: G0(),
  effects: [["call-pending-2", "sig-second"]],
  chunk: CAND([
    { thoughtSignature: "sig-first" },
    { thoughtSignature: "sig-second" },
    { functionCall: { id: "call-pending-2", name: "echo", args: {} } },
  ]),
});
add("gemini", "function-index-and-count-string", {
  state: { ...G0(), functionIndex: "2", geminiToolCallCount: "2" },
  chunk: CAND([{ functionCall: { id: "call-str-idx", name: "echo", args: {} } }], { finishReason: "STOP" }),
});

// ---------- Jalankan JS hidup, bangun input Rust ----------
function decodeKey(key) {
  if (key && typeof key === "object" && key.$undefined === true) return undefined;
  return key;
}
function encodeKey(key) {
  return key === undefined ? { $undefined: true } : key;
}
function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function projectEntry(seedPairs, chunk) {
  const index = chunk.index;
  if (index !== null && typeof index === "object") return null;
  const pair = seedPairs.find(([key]) => decodeKey(key) === index);
  if (!pair) return null;
  const entry = pair[1];
  const bad = { bad: true };
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return bad;
  if (!entry.function || typeof entry.function !== "object" || Array.isArray(entry.function)) {
    return bad;
  }
  const field = (obj, key) =>
    obj[key] === undefined ? { has: false, value: null } : { has: true, value: clone(obj[key]) };
  const entryIndex = field(entry, "index");
  const entryId = field(entry, "id");
  const entryArguments = field(entry.function, "arguments");
  return {
    hasIndex: entryIndex.has,
    index: entryIndex.value,
    hasId: entryId.has,
    id: entryId.value,
    hasArguments: entryArguments.has,
    arguments: null,
  };
}

function extractNames(target, chunk) {
  if (target === "claude") {
    const name = chunk.content_block?.name;
    return typeof name === "string" ? [name] : [];
  }
  const names = [];
  const response = chunk.response || chunk;
  const parts = response?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    for (const part of parts) {
      const name = part?.functionCall?.name;
      if (typeof name === "string") names.push(name);
    }
  }
  return names;
}

const outCases = [];
for (const [caseIndex, spec] of cases.entries()) {
  const { target, name, chunk, fallback } = spec;
  const seedState = spec.state || {};
  const seedToolCalls = spec.toolCalls || [];
  const seedToolNameMap = spec.toolNameMap === undefined ? [] : spec.toolNameMap;
  const sessionId = `golden-resp-${caseIndex}-${name}`;
  const readFields = target === "claude" ? CLAUDE_READ : GEMINI_READ;
  const writeFields = target === "claude" ? CLAUDE_WRITE : GEMINI_WRITE;

  const state = {
    ...clone(seedState),
    toolCalls: new Map(seedToolCalls.map(([k, v]) => [decodeKey(k), clone(v)])),
    toolNameMap: seedToolNameMap === null ? null : new Map(clone(seedToolNameMap)),
    sessionId,
  };

  // Input envelope meniru proyeksi wrapper produksi.
  const projectedState = {};
  for (const field of readFields) {
    if (seedState[field] !== undefined) projectedState[field] = clone(seedState[field]);
  }
  const toolNames = Object.create(null);
  for (const toolName of extractNames(target, chunk)) {
    const mapped = state.toolNameMap?.get(toolName);
    toolNames[toolName] = mapped || null;
  }
  const input = {
    chunk: clone(chunk),
    state: projectedState,
    toolNames,
    ...(target === "claude"
      ? {
          toolCallsSize: seedToolCalls.length,
          toolCallEntry: projectEntry(seedToolCalls, chunk),
        }
      : {}),
    nowMs: NOW,
  };

  const realNow = Date.now;
  Date.now = () => NOW;
  let result;
  let error = null;
  try {
    result =
      target === "claude"
        ? claudeToOpenAIResponse(clone(chunk), state)
        : geminiToOpenAIResponse(clone(chunk), state);
  } catch (e) {
    error = `${e?.constructor?.name || "Error"}: ${e?.message || e}`;
  }
  // Verifikasi effects tetap di dalam pin: expiresAt store dihitung
  // dari NOW, di luar pin entri langsung terlihat kedaluwarsa.
  if (error && !fallback) {
    throw new Error(`${target}/${name} JS melempar tapi bukan kasus fallback: ${error}`);
  }

  const stateAfter = Object.keys(state)
    .filter((key) => writeFields.includes(key))
    .map((key) => [
      key,
      state[key] !== undefined,
      state[key] === undefined ? null : clone(state[key]),
    ]);
  const toolCallsAfter = [...state.toolCalls.entries()].map(([k, v]) => [
    encodeKey(k),
    clone(v),
  ]);

  // Effects: deklarasi kasus diverifikasi ke store asli; tool call
  // hasil yang tidak dideklarasikan tidak boleh menyimpan apa pun.
  const effects = spec.effects || [];
  if (!error) {
    for (const [callId, signature] of effects) {
      const stored = getGeminiThoughtSignatureSync(callId, sessionId, state.model);
      if (stored !== signature) {
        throw new Error(
          `${target}/${name} effect ${callId}: store=${stored} deklarasi=${signature}`,
        );
      }
    }
    const declared = new Set(effects.map(([id]) => id));
    for (const chunkOut of result || []) {
      for (const toolCall of chunkOut?.choices?.[0]?.delta?.tool_calls || []) {
        if (typeof toolCall.id === "string" && !declared.has(toolCall.id)) {
          const stored = getGeminiThoughtSignatureSync(toolCall.id, sessionId, state.model);
          if (stored !== null && stored !== undefined) {
            throw new Error(
              `${target}/${name} signature tersimpan tanpa deklarasi: ${toolCall.id}=${stored}`,
            );
          }
        }
      }
    }
  }

  Date.now = realNow;

  const expected = error
    ? { error }
    : {
        result: result === null ? null : clone(result),
        stateAfter,
        toolCallsAfter,
        effects,
      };
  outCases.push({
    target,
    name,
    ...(fallback ? { fallback: true } : {}),
    seed: {
      state: clone(seedState),
      toolCalls: clone(seedToolCalls),
    },
    input,
    expected,
  });
}

const counts = {};
for (const c of outCases) counts[c.target] = (counts[c.target] || 0) + 1;
const doc = {
  generatedBy:
    "rust/yur-native/fixtures/generate-response-pivot.mjs (JS hidup, flag native mati, Date.now dipin)",
  counts,
  cases: outCases,
};
writeFileSync(
  join(HERE, "translator-response-pivot-golden.json"),
  JSON.stringify(doc, null, 2) + "\n",
);
console.log(`golden response pivot: ${outCases.length} kasus`, counts);
