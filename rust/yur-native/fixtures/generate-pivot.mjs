// Golden fixture generator pivot translator: menjalankan fungsi pivot
// JS HIDUP (open-sse, flag native mati) dan merekam hasilnya.
// Rust (translator.rs pivot) harus mereproduksi `expected` persis,
// urutan kunci ikut. Entropi (project/request/session acak) dan
// state (ceiling, system prompt, signature, cached signature)
// dinormalisasi/ditangkap ke `input` persis seperti wrapper
// tryNativePivot* memasoknya di produksi.
// Regenerate: node rust/yur-native/fixtures/generate-pivot.mjs
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

process.env.DATA_DIR = process.env.DATA_DIR || "/tmp/yurrouter-pivot-golden";
delete process.env.YUR_NATIVE_TRANSLATOR;
register("../../yur-executor/fixtures/loader.mjs", import.meta.url);

const { openaiToClaudeRequest } = await import(
  "../../../open-sse/translator/request/openai-to-claude.js"
);
const geminiMod = await import(
  "../../../open-sse/translator/request/openai-to-gemini.js"
);
const { CLAUDE_SYSTEM_PROMPT } = await import(
  "../../../open-sse/config/appConstants.js"
);
const sig = await import("../../../open-sse/config/defaultThinkingSignature.js");
const { getCapabilitiesForModel, isGemini4Model } = await import(
  "../../../open-sse/providers/capabilities.js"
);
const { toNumericSessionId } = await import(
  "../../../open-sse/utils/sessionManager.js"
);
const { storeGeminiThoughtSignature } = await import(
  "../../../open-sse/services/thoughtSignatureStore.js"
);

const HERE = dirname(fileURLToPath(import.meta.url));
const REQ_PLACEHOLDER = "agent-00000000-0000-4000-8000-000000000000";
const PROJ_PLACEHOLDER = "proj-placeholder";
const SESSION_PLACEHOLDER = "-999999";

const cases = [];
function add(target, name, spec) {
  cases.push({ target, name, ...spec });
}
const U = (content) => ({ role: "user", content });
const A = (content, extra = {}) => ({ role: "assistant", content, ...extra });
const S = (content) => ({ role: "system", content });
const FN = (name, parameters, description = "d") => ({
  type: "function",
  function: { name, description, parameters },
});
const TC = (id, name, args) => ({
  id,
  type: "function",
  function: { name, arguments: args },
});
const DIRTY_SCHEMA = {
  type: "object",
  title: "T",
  additionalProperties: false,
  properties: {
    path: { type: "string", minLength: 1 },
    mode: { const: "fast" },
    level: { enum: [1, 2, true] },
    pair: { type: ["string", "null"] },
    nested: {
      type: "object",
      properties: { x: { type: "array", items: { type: "number" } } },
      required: ["x", "missing"],
    },
  },
  required: ["path"],
};
const AG_CRED = { projectId: "proj-1", _clientSessionId: "-12345" };

// ---------- Claude ----------
add("claude", "basic-user", { model: "claude-sonnet-4.5", stream: true, body: { messages: [U("hi")] } });
add("claude", "system-temp-maxtokens", { model: "claude-sonnet-4.5", stream: false, body: { temperature: 0.5, max_tokens: 1000, messages: [S("Be terse."), U("hi")] } });
add("claude", "system-array-billing-strip", { model: "claude-sonnet-4.5", stream: true, body: { messages: [S([{ type: "text", text: "x-anthropic-billing-header: abc\nReal system" }, { type: "text", text: "second" }, { type: "image", source: {} }]), U("hi")] } });
add("claude", "multi-system-join", { model: "claude-sonnet-4.5", stream: true, body: { messages: [S("one"), S(""), S("two"), U("hi")] } });
add("claude", "merge-consecutive-roles", { model: "claude-sonnet-4.5", stream: true, body: { messages: [U("a"), U("b"), A("c"), A("d"), U("e")] } });
add("claude", "tool-call-and-result", { model: "claude-sonnet-4.5", stream: true, body: { messages: [U("go"), A(null, { tool_calls: [TC("t1", "read_file", '{"path":"x"}')] }), { role: "tool", tool_call_id: "t1", content: "file body" }, U("thanks")] } });
add("claude", "tool-result-array-content", { model: "claude-sonnet-4.5", stream: true, body: { messages: [A(null, { tool_calls: [TC("t1", "shot", "{}")] }), { role: "tool", tool_call_id: "t1", content: [{ type: "text", text: "see" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }, { type: "image_url", image_url: { url: "https://example.com/a.jpg" } }, { type: "image", source: { type: "base64", media_type: "image/gif", data: "BBB" } }, { type: "text", text: "" }] }] } });
add("claude", "tool-result-is-error", { model: "claude-sonnet-4.5", stream: true, body: { messages: [{ role: "tool", tool_call_id: "t1", content: "boom", status: "error" }, { role: "tool", tool_call_id: "t2", content: "bad", is_error: true }, { role: "tool", tool_call_id: "t3", content: "ok", is_error: false }] } });
add("claude", "user-media-parts", { model: "claude-sonnet-4.5", stream: true, body: { messages: [U([{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/webp;base64,AAA" } }, { type: "image_url", image_url: { url: "http://example.com/b.png" } }, { type: "image_url", image_url: { url: "ftp://example.com/c.png" } }, { type: "file", file: { file_data: "data:application/pdf;base64,PDF" } }, { type: "file", file: { file_data: "data:text/plain;base64,TXT" } }])] } });
add("claude", "assistant-array-blocks", { model: "claude-sonnet-4.5", stream: true, body: { messages: [U("q"), A([{ type: "thinking", thinking: "hmm", signature: "sig", cache_control: { type: "ephemeral" } }, { type: "text", text: "answer" }, { type: "tool_use", id: "t9", name: "echo", input: { x: 1 } }])] } });
add("claude", "assistant-nonstring-content", { model: "claude-sonnet-4.5", stream: true, body: { messages: [A(42), U("next")] } });
add("claude", "tools-mixed-shapes", { model: "claude-sonnet-4.5", stream: true, body: { messages: [U("hi")], tools: [FN("read_file", DIRTY_SCHEMA), { function: { name: "bare_fn" } }, { type: "web_search_20250305", name: "web_search" }], tool_choice: "required" } });
add("claude", "tools-empty-choice-auto", { model: "claude-sonnet-4.5", stream: false, body: { messages: [U("hi")], tools: [], tool_choice: "auto" } });
add("claude", "tool-choice-function", { model: "claude-sonnet-4.5", stream: true, body: { messages: [U("hi")], tool_choice: { type: "function", function: { name: "echo" } } } });
add("claude", "tool-choice-native-any", { model: "claude-sonnet-4.5", stream: true, body: { messages: [U("hi")], tool_choice: { type: "any", disable_parallel_tool_use: true } } });
add("claude", "tool-choice-bogus-and-none", { model: "claude-sonnet-4.5", stream: true, body: { messages: [U("hi")], tool_choice: { type: "bogus" } } });
add("claude", "response-format-json-schema", { model: "claude-sonnet-4.5", stream: false, body: { messages: [S("sys"), U("hi")], response_format: { type: "json_schema", json_schema: { name: "s", schema: { type: "object", properties: { a: { type: "string" }, b: { type: "array", items: { type: "number" } } }, required: ["a"] } } } } });
add("claude", "response-format-json-object", { model: "claude-sonnet-4.5", stream: false, body: { messages: [U("hi")], response_format: { type: "json_object" } } });
add("claude", "maxtokens-tools-and-thinking-budget", { model: "claude-sonnet-4.5", stream: true, body: { max_tokens: 8000, thinking: { type: "enabled", budget_tokens: 8000 }, messages: [U("hi")], tools: [FN("echo", { type: "object", properties: {} })] } });
add("claude", "ceiling-model", { model: "claude-opus-4.8", stream: true, body: { max_tokens: 200000, messages: [U("hi")] } });
add("claude", "no-messages", { model: "claude-sonnet-4.5", stream: true, body: {} });
add("claude", "system-only", { model: "claude-sonnet-4.5", stream: true, body: { messages: [S("only system")] } });
add("claude", "developer-and-unknown-role", { model: "claude-sonnet-4.5", stream: true, body: { messages: [{ role: "developer", content: "dev note" }, U("hi"), { role: "function", content: "fn out" }] } });
add("claude", "empty-contents", { model: "claude-sonnet-4.5", stream: true, body: { messages: [U(""), A(""), U("real")] } });
add("claude", "user-tool-result-mixed", { model: "claude-sonnet-4.5", stream: true, body: { messages: [U([{ type: "tool_result", tool_use_id: "t1", content: "res" }, { type: "text", text: "and this" }])] } });
add("claude", "cache-on-last-assistant-text", { model: "claude-sonnet-4.5", stream: true, body: { messages: [U("q"), A([{ type: "text", text: "ans" }, { type: "thinking", thinking: "tail", signature: "s" }]), U("next")] } });
add("claude", "temperature-zero-stream-false", { model: "claude-haiku-4.5", stream: false, body: { temperature: 0, messages: [U("hi")] } });
add("claude", "unicode-and-numbers", { model: "claude-sonnet-4.5", stream: true, body: { temperature: 0.30000000000000004, messages: [U("héllo 😀 \"quote\" \\ slash\nline2")] } });
add("claude", "cache-break-thinking-only-last-assistant", { model: "claude-sonnet-4.5", stream: true, body: { messages: [A("early answer"), U("q"), A([{ type: "thinking", thinking: "only", signature: "s" }])] } });
add("claude", "response-format-empty-nested", { model: "claude-sonnet-4.5", stream: false, body: { messages: [U("hi")], response_format: { type: "json_schema", json_schema: { schema: { type: "object", properties: {}, required: [], examples: [[]] } } } } });
add("claude", "fallback-tool-name-missing", { model: "claude-sonnet-4.5", stream: true, fallback: true, body: { messages: [U("hi")], tools: [{ type: "function", function: { description: "no name" } }] } });
add("claude", "fallback-image-url-missing", { model: "claude-sonnet-4.5", stream: true, fallback: true, body: { messages: [U([{ type: "image_url" }])] } });
add("claude", "fallback-message-null", { model: "claude-sonnet-4.5", stream: true, fallback: true, body: { messages: [null] } });

// ---------- Gemini ----------
add("gemini", "basic-generation-config", { model: "gemini-3-pro", stream: true, body: { temperature: 0.5, top_p: 0.9, top_k: 40, max_tokens: 2048, messages: [U("hi")] } });
add("gemini", "system-multi", { model: "gemini-3-pro", stream: true, body: { messages: [S("Be terse."), U("hi"), A("hello"), U("again")] } });
add("gemini", "system-single-only", { model: "gemini-3-pro", stream: true, body: { messages: [S("only")] } });
add("gemini", "system-array-content", { model: "gemini-3-pro", stream: true, body: { messages: [S([{ type: "text", text: "part1" }, { type: "text", text: "part2" }]), U("hi")] } });
add("gemini", "user-media-parts", { model: "gemini-3-pro", stream: true, body: { messages: [U([{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }, { type: "image_url", image_url: { url: "https://example.com/pic.webp?x=1" } }, { type: "input_audio", input_audio: { data: "AUD", format: "mp3" } }, { type: "file", file: { file_data: "data:application/pdf;base64,PDF" } }])] } });
add("gemini", "assistant-reasoning", { model: "gemini-3-pro", stream: true, body: { messages: [U("q"), A("answer", { reasoning_content: "thinking..." }), U("next")] } });
add("gemini", "tool-call-and-response-json", { model: "gemini-3-pro", stream: true, body: { messages: [U("go"), A(null, { tool_calls: [TC("call-1", "read_file", '{"path":"x"}')] }), { role: "tool", tool_call_id: "call-1", content: '{"ok":true,"n":2}' }, U("thanks")] } });
add("gemini", "parallel-tool-calls", { model: "gemini-3-pro", stream: true, body: { messages: [U("go"), A(null, { tool_calls: [TC("c1", "a_tool", "{}"), TC("c2", "b_tool", '{"x":1}')] }), { role: "tool", tool_call_id: "c1", content: "one" }, { role: "tool", tool_call_id: "c2", content: "two" }] } });
add("gemini", "duplicate-tool-call-id", { model: "gemini-3-pro", stream: true, body: { messages: [U("go"), A(null, { tool_calls: [TC("dup", "echo", '{"v":1}')] }), { role: "tool", tool_call_id: "dup", content: "first" }, A(null, { tool_calls: [TC("dup", "echo", '{"v":2}')] }), { role: "tool", tool_call_id: "dup", content: "second" }, U("done")] } });
add("gemini", "tool-response-missing-intermediate", { model: "gemini-3-pro", stream: true, body: { messages: [U("go"), A(null, { tool_calls: [TC("c1", "echo", "{}")] }), U("never mind")] } });
add("gemini", "tool-call-last-turn", { model: "gemini-3-pro", stream: true, body: { messages: [U("go"), A(null, { tool_calls: [TC("c1", "echo", "{}")] })] } });
add("gemini", "tool-response-shapes", { model: "gemini-3-pro", stream: true, body: { messages: [A(null, { tool_calls: [TC("c1", "a", "{}"), TC("c2", "b", "{}"), TC("c3", "c", "{}"), TC("c4", "d", "{}")] }), { role: "tool", tool_call_id: "c1", content: "42" }, { role: "tool", tool_call_id: "c2", content: "[1,2]" }, { role: "tool", tool_call_id: "c3", content: "null" }, { role: "tool", tool_call_id: "c4", content: "not json {" }] } });
add("gemini", "tools-dirty-schema", { model: "gemini-3-pro", stream: true, body: { messages: [U("hi")], tools: [FN("read_file", DIRTY_SCHEMA), { name: "claude_tool", description: "ct", input_schema: { type: "object", properties: { q: { type: "string" } } } }, { type: "web_search" }] } });
add("gemini", "tools-empty", { model: "gemini-3-pro", stream: true, body: { messages: [U("hi")], tools: [] } });
add("gemini", "gemini4-sampling-dropped", { model: "gemini-4-hydrogen", stream: true, body: { temperature: 0.5, top_p: 0.9, top_k: 10, max_tokens: 100, messages: [U("hi")] } });
add("gemini", "cached-signature-hit", { model: "gemini-3-pro", stream: true, credentials: { _clientSessionId: "sess-g1" }, cached: { "call-cached-g1": "cached-sig-g1" }, body: { messages: [U("go"), A(null, { tool_calls: [TC("call-cached-g1", "echo", "{}"), TC("call-other-g1", "echo2", "{}")] }), { role: "tool", tool_call_id: "call-cached-g1", content: "x" }, { role: "tool", tool_call_id: "call-other-g1", content: "y" }] } });
add("gemini", "assistant-array-content", { model: "gemini-3-pro", stream: true, body: { messages: [A([{ type: "text", text: "part1" }, { type: "text", text: "part2" }]), U("next")] } });
add("gemini", "function-name-sanitize", { model: "gemini-3-pro", stream: true, body: { messages: [U("hi")], tools: [FN("read file!", { type: "object", properties: {} }), FN("9lives", { type: "object", properties: {} }), FN("a".repeat(80), { type: "object", properties: {} }), FN("héllo😀tool", { type: "object", properties: {} })] } });
add("gemini", "no-messages", { model: "gemini-3-pro", stream: true, body: {} });
add("gemini", "tool-args-shapes", { model: "gemini-3-pro", stream: true, body: { messages: [A(null, { tool_calls: [TC("c1", "a", "not json"), TC("c2", "b", { already: "object" }), { id: "c3", type: "function", function: { name: "c" } }] }), { role: "tool", tool_call_id: "c1", content: "x" }, { role: "tool", tool_call_id: "c2", content: "y" }, { role: "tool", tool_call_id: "c3", content: "z" }] } });
add("gemini", "tool-name-missing-id-split", { model: "gemini-3-pro", stream: true, body: { messages: [A(null, { tool_calls: [{ id: "my-tool-12-34", type: "function", function: { arguments: "{}" } }] }), { role: "tool", tool_call_id: "my-tool-12-34", content: "x" }] } });
add("gemini", "uniquifier-collision-existing-suffix", { model: "gemini-3-pro", stream: true, body: { messages: [A(null, { tool_calls: [TC("dup", "a", "{}"), TC("dup-2", "b", "{}"), TC("dup", "c", "{}")] }), { role: "tool", tool_call_id: "dup", content: "first" }, { role: "tool", tool_call_id: "dup-2", content: "second" }, { role: "tool", tool_call_id: "dup", content: "third" }] } });
add("gemini", "tool-response-object-content", { model: "gemini-3-pro", stream: true, body: { messages: [A(null, { tool_calls: [TC("c1", "echo", "{}")] }), { role: "tool", tool_call_id: "c1", content: { ok: true, $ref: "x" } }] } });
add("gemini", "integer-like-schema-keys", { model: "gemini-3-pro", stream: true, body: { messages: [U("hi")], tools: [FN("echo", { type: "object", properties: { 2: { type: "string" }, 1: { type: "number" }, b: { type: "boolean" } } })] } });
add("gemini", "fallback-tool-function-missing", { model: "gemini-3-pro", stream: true, fallback: true, body: { messages: [A(null, { tool_calls: [{ id: "c1", type: "function" }] })] } });
add("gemini", "normalize-merge-and-continue", { model: "gemini-3-pro", stream: true, body: { messages: [A("first"), U("a"), U("b"), A("last")] } });
add("gemini", "reasoning-only-assistant", { model: "gemini-3-pro", stream: true, body: { messages: [U("q"), A(null, { reasoning_content: "only thinking" })] } });

// ---------- Gemini CLI base ----------
add("gemini-cli-base", "basic-tools", { model: "gemini-3-pro", stream: true, body: { messages: [S("sys"), U("hi")], tools: [FN("read_file", DIRTY_SCHEMA)] } });
add("gemini-cli-base", "tool-call", { model: "gemini-3-flash", stream: false, credentials: { _clientSessionId: "sess-cli1" }, cached: { "call-cli1": "cached-sig-cli1" }, body: { messages: [A(null, { tool_calls: [TC("call-cli1", "echo", "{}")] }), { role: "tool", tool_call_id: "call-cli1", content: "x" }] } });

// ---------- Gemini CLI envelope ----------
add("gemini-cli", "envelope-tools-system", { model: "gemini-3-pro", stream: true, credentials: AG_CRED, body: { messages: [S("sys"), U("hi")], tools: [FN("echo", { type: "object", properties: {} })] } });
add("gemini-cli", "envelope-no-tools-no-system", { model: "gemini-3-pro", stream: true, credentials: AG_CRED, body: { messages: [U("hi")] } });
add("gemini-cli", "envelope-entropy-generated", { model: "gemini-3-pro", stream: true, credentials: {}, body: { messages: [U("hi")] } });

// ---------- Antigravity Gemini ----------
add("antigravity", "gemini-basic-tools", { model: "gemini-3-pro", stream: true, credentials: AG_CRED, body: { temperature: 0.7, messages: [S("sys"), U("hi")], tools: [FN("read_file", DIRTY_SCHEMA)] } });
add("antigravity", "gemini-tool-call-response", { model: "gemini-3-pro", stream: true, credentials: AG_CRED, body: { messages: [U("go"), A(null, { tool_calls: [TC("c1", "echo", '{"x":1}')] }), { role: "tool", tool_call_id: "c1", content: '{"ok":true}' }] } });
add("antigravity", "gemini-no-tools-no-system", { model: "gemini-3-flash", stream: false, credentials: AG_CRED, body: { messages: [U("hi")] } });
add("antigravity", "gemini4-sampling-dropped", { model: "gemini-4-hydrogen", stream: true, credentials: AG_CRED, body: { temperature: 0.5, max_tokens: 100, messages: [U("hi")] } });
add("antigravity", "gemini-cached-signature", { model: "gemini-3-pro", stream: true, credentials: AG_CRED, cached: { "call-ag-g1": "cached-sig-ag-g1" }, body: { messages: [A(null, { tool_calls: [TC("call-ag-g1", "echo", "{}")] }), { role: "tool", tool_call_id: "call-ag-g1", content: "x" }] } });
add("antigravity", "gemini-entropy-generated", { model: "gemini-3-pro", stream: true, credentials: { connectionId: "conn-golden-1" }, body: { messages: [U("hi")] } });
add("antigravity", "gemini-reasoning-duplicate-id", { model: "gemini-3-pro", stream: true, credentials: AG_CRED, body: { messages: [A("a1", { reasoning_content: "think", tool_calls: [TC("dup", "echo", "{}")] }), { role: "tool", tool_call_id: "dup", content: "first" }, A(null, { tool_calls: [TC("dup", "echo", "{}")] }), { role: "tool", tool_call_id: "dup", content: "second" }] } });

// ---------- Antigravity Claude ----------
add("antigravity", "claude-basic-system-filtered", { model: "claude-sonnet-4.5", stream: true, credentials: AG_CRED, body: { messages: [S("Be terse."), U("hi")] } });
add("antigravity", "claude-no-system", { model: "claude-opus-4.6", stream: false, credentials: AG_CRED, body: { messages: [U("hi")] } });
add("antigravity", "claude-tools", { model: "claude-sonnet-4.5", stream: true, credentials: AG_CRED, body: { messages: [U("hi")], tools: [FN("read_file", DIRTY_SCHEMA), { type: "web_search_20250305", name: "web_search" }] } });
add("antigravity", "claude-tool-use-result", { model: "claude-sonnet-4.5", stream: true, credentials: AG_CRED, body: { messages: [U("go"), A(null, { tool_calls: [TC("t1", "read_file", '{"path":"x"}')] }), { role: "tool", tool_call_id: "t1", content: "body text" }, U("thanks")] } });
add("antigravity", "claude-tool-result-array", { model: "claude-sonnet-4.5", stream: true, credentials: AG_CRED, body: { messages: [A(null, { tool_calls: [TC("t1", "shot", "{}")] }), { role: "tool", tool_call_id: "t1", content: [{ type: "text", text: "line1" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }] }] } });
add("antigravity", "claude-temperature-maxtokens", { model: "claude-sonnet-4.5", stream: true, credentials: AG_CRED, body: { temperature: 0.2, max_tokens: 777, messages: [U("hi")] } });
add("antigravity", "claude-cached-signature", { model: "claude-sonnet-4.5", stream: true, credentials: { projectId: "proj-1", _clientSessionId: "sess-ag-c1" }, cached: { "t-ag-c1": "cached-sig-ag-c1" }, body: { messages: [A(null, { tool_calls: [TC("t-ag-c1", "echo", "{}"), TC("t-ag-c2", "echo2", "{}")] }), { role: "tool", tool_call_id: "t-ag-c1", content: "x" }, { role: "tool", tool_call_id: "t-ag-c2", content: "y" }] } });
add("antigravity", "claude-response-format", { model: "claude-sonnet-4.5", stream: false, credentials: AG_CRED, body: { messages: [U("hi")], response_format: { type: "json_object" } } });
add("antigravity", "claude-assistant-blocks-dropped", { model: "claude-sonnet-4.5", stream: true, credentials: AG_CRED, body: { messages: [U([{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }]), A([{ type: "thinking", thinking: "hmm", signature: "s" }, { type: "text", text: "ans" }])] } });
add("antigravity", "claude-tool-result-number-content", { model: "claude-sonnet-4.5", stream: true, credentials: AG_CRED, body: { messages: [A(null, { tool_calls: [TC("t1", "calc", "{}")] }), { role: "tool", tool_call_id: "t1", content: 42 }] } });
add("antigravity", "claude-empty-messages", { model: "claude-sonnet-4.5", stream: true, credentials: AG_CRED, body: { messages: [] } });

// ---------- Jalankan JS hidup, bangun input Rust ----------
function normalizeEntropy(value, spec) {
  const text = JSON.stringify(value);
  const replaced = text.replace(/agent-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, REQ_PLACEHOLDER);
  const out = JSON.parse(replaced);
  if (out && typeof out === "object" && "project" in out && !spec.credentials?.projectId) {
    out.project = PROJ_PLACEHOLDER;
  }
  if (out?.request && !spec.credentials?._clientSessionId) {
    out.request.sessionId = SESSION_PLACEHOLDER;
  }
  return out;
}

function entropyInput(spec) {
  return {
    project: spec.credentials?.projectId || PROJ_PLACEHOLDER,
    requestId: REQ_PLACEHOLDER,
    sessionId: spec.credentials?._clientSessionId
      ? toNumericSessionId(spec.credentials._clientSessionId)
      : SESSION_PLACEHOLDER,
  };
}

const outCases = [];
for (const spec of cases) {
  const { target, name, model, body, stream, credentials, cached, fallback } = spec;
  // Seed cached signature dengan sesi persis jalur JS target ini.
  const cachedSession =
    target === "gemini" || target === "gemini-cli-base"
      ? credentials?._clientSessionId ?? null
      : target === "antigravity" && model.toLowerCase().includes("claude")
        ? credentials?._clientSessionId ?? null
        : null;
  if (cached) {
    for (const [id, value] of Object.entries(cached)) {
      storeGeminiThoughtSignature(id, value, cachedSession, model);
    }
  }
  const ceiling = getCapabilitiesForModel(null, model).maxOutput || undefined;
  const base = {
    model,
    body,
    hasStream: stream !== undefined,
    stream: stream ?? null,
    hasCeiling: ceiling !== undefined,
    ceiling: ceiling ?? null,
    systemPrompt: CLAUDE_SYSTEM_PROMPT,
  };
  let input;
  let run;
  if (target === "claude") {
    input = base;
    run = () => openaiToClaudeRequest(model, structuredClone(body), stream);
  } else if (target === "gemini" || target === "gemini-cli-base") {
    const cli = target === "gemini-cli-base";
    input = {
      model,
      body,
      signature: cli ? sig.DEFAULT_THINKING_GEMINI_CLI_SIGNATURE : sig.DEFAULT_THINKING_AG_SIGNATURE,
      cachedSignatures: cached || {},
      allowSampling: !isGemini4Model(model),
      cli,
    };
    run = () =>
      cli
        ? geminiMod.openaiToGeminiCLIRequest(model, structuredClone(body), stream, credentials ?? null)
        : geminiMod.openaiToGeminiRequest(model, structuredClone(body), stream, credentials ?? null);
  } else if (target === "gemini-cli" || target === "antigravity") {
    input = {
      ...base,
      signatureAg: sig.DEFAULT_THINKING_AG_SIGNATURE,
      signatureCli: sig.DEFAULT_THINKING_GEMINI_CLI_SIGNATURE,
      cachedSignatures: cached || {},
      allowSampling: !isGemini4Model(model),
      antigravity: target === "antigravity",
      entropy: entropyInput(spec),
    };
    run = () =>
      target === "antigravity"
        ? geminiMod.openaiToAntigravityRequest(model, structuredClone(body), stream, credentials ?? null)
        : geminiMod.openaiToGeminiCliEnvelopeRequest(model, structuredClone(body), stream, credentials ?? null);
  } else {
    throw new Error(`target tidak dikenal: ${target}`);
  }

  let expected;
  try {
    const result = run();
    if (target === "claude") {
      const pairs = result._toolNameMap ? [...result._toolNameMap.entries()] : [];
      const { _toolNameMap, ...rest } = result;
      expected = { result: JSON.parse(JSON.stringify(rest)), toolNameMap: pairs };
    } else {
      expected = { result: normalizeEntropy(result, spec) };
    }
  } catch (error) {
    expected = { error: `${error?.constructor?.name || "Error"}: ${error?.message || error}` };
    if (!fallback) throw new Error(`${target}/${name} JS melempar tapi bukan kasus fallback: ${expected.error}`);
  }
  outCases.push({ target, name, ...(fallback ? { fallback: true } : {}), input, expected });
}

const counts = {};
for (const c of outCases) counts[c.target] = (counts[c.target] || 0) + 1;
const doc = {
  generatedBy: "rust/yur-native/fixtures/generate-pivot.mjs (JS hidup, flag native mati)",
  counts,
  cases: outCases,
};
writeFileSync(join(HERE, "translator-pivot-golden.json"), JSON.stringify(doc, null, 2) + "\n");
console.log(`golden pivot: ${outCases.length} kasus`, counts);
