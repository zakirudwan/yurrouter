// Generator golden system-inject: rekam perilaku JS HIDUP
// (injectSystemPrompt flag mati) + proyeksi native untuk tiap kasus.
// Replay: tes Rust (plan + apply di harness tes) dan vitest
// differential flag on/off wajib 100%; mismatch = bug port.
// Jalankan: node rust/yur-native/scripts/gen-system-inject-golden.mjs
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

delete process.env.YUR_NATIVE_SYSTEM_INJECT;
const { injectSystemPrompt } = await import("../../../open-sse/rtk/systemInject.js");
const { projectSystemInject } = await import("../../../open-sse/rtk/systemInjectNative.js");
const { CLAUDE_SYSTEM_PROMPT } = await import("../../../open-sse/config/appConstants.js");

const P = "GOLDEN_PROMPT";
const SEP = "\n\n";
const cases = [];
function add(name, body, { format = "openai", prompt = P, position = "append", createInstructions = false } = {}) {
  const input = JSON.parse(JSON.stringify(body));
  const projection = projectSystemInject(
    JSON.parse(JSON.stringify(body)), format, prompt, position, createInstructions);
  if (!projection) throw new Error(`proyeksi tidak layak untuk kasus golden: ${name}`);
  const expected = JSON.parse(JSON.stringify(body));
  injectSystemPrompt(expected, format, prompt, { position, createInstructions });
  cases.push({ name, format, prompt, position, createInstructions, body: input, projection, expected });
}

const sysMsg = (content) => ({ role: "system", content });
const devMsg = (content) => ({ role: "developer", content });
const userMsg = (content = "hi") => ({ role: "user", content });
const toolMsg = () => ({ role: "tool", tool_call_id: "t1", content: "hasil tool" });

// ── Dispatch: label format x bentuk body ──────────────────────────
const shapes = {
  instructions: { instructions: "inst", messages: [sysMsg("m")], input: [{ type: "message", role: "system", content: "r" }] },
  messages: { messages: [sysMsg("m")], input: [{ type: "message", role: "system", content: "r" }] },
  inputArr: { input: [{ type: "message", role: "system", content: "r" }] },
  inputStr: { input: "halo" },
  empty: {},
  systemStr: { system: "sys", messages: [userMsg()] },
  systemArr: { system: [{ type: "text", text: "sys" }], messages: [userMsg()] },
  geminiCamel: { systemInstruction: { parts: [{ text: "g" }] }, contents: [] },
  geminiSnake: { system_instruction: { parts: [{ text: "g" }] }, contents: [] },
  geminiRequest: { request: { systemInstruction: { parts: [{ text: "g" }] } } },
  kiro: { conversationState: { history: [{ userInputMessage: { content: "hi" } }], currentMessage: { userInputMessage: { content: "now" } } }, messages: [sysMsg("m")] },
};
for (const format of ["openai", "claude", "gemini", "gemini-cli", "vertex", "antigravity", "kiro", "openai-responses", "codex", "commandcode", "asing", null]) {
  for (const [shape, body] of Object.entries(shapes)) {
    add(`dispatch/${format}/${shape}`, body, { format });
  }
}
// input string + createInstructions di beberapa label
for (const format of ["openai", "openai-responses", "asing", null]) {
  add(`dispatch-create/${format}`, { input: "halo" }, { format, createInstructions: true });
  add(`dispatch-create-off/${format}`, { input: "halo" }, { format, createInstructions: false });
}

// ── Chat messages[] ───────────────────────────────────────────────
const chatBodies = {
  "sys-string": [sysMsg("hello"), userMsg()],
  "sys-empty": [sysMsg(""), userMsg()],
  "sys-dedup-whole": [sysMsg(P), userMsg()],
  "sys-dedup-segmen": [sysMsg(`a${SEP}${P}${SEP}b`), userMsg()],
  "sys-substring": [sysMsg(`x${P}y`), userMsg()],
  "sys-sep-tunggal": [sysMsg(`a\n${P}`), userMsg()],
  "dev-string": [devMsg("dev"), userMsg()],
  "tanpa-sys": [userMsg(), { role: "assistant", content: "yo" }],
  "kosong": [],
  "sys-array": [sysMsg([{ type: "text", text: "hello" }]), userMsg()],
  "sys-array-dedup": [sysMsg([{ type: "text", text: P }]), userMsg()],
  "sys-array-segmen": [sysMsg([{ type: "text", text: `a${SEP}${P}` }]), userMsg()],
  "sys-array-kosong": [sysMsg([]), userMsg()],
  "sys-null": [sysMsg(null), userMsg()],
  "sys-angka": [sysMsg(42), userMsg()],
  "sys-objek": [sysMsg({ aneh: true }), userMsg()],
  "dev-kedua": [userMsg(), devMsg("dev2")],
  "sys-kedua-dev-pertama": [devMsg("d"), sysMsg("s")],
  "dedup-di-dev-kedua": [sysMsg("s"), devMsg(P)],
  "dedup-array-di-sys-kedua": [sysMsg("s"), sysMsg([{ type: "text", text: P }])],
  "item-null": [null, userMsg()],
  "item-string": ["bukan objek", userMsg()],
  "item-angka": [7, sysMsg("s")],
  "role-aneh": [{ role: 42, content: "x" }, userMsg()],
  "tanpa-role": [{ content: "x" }, userMsg()],
  "part-tanpa-text": [sysMsg([{ type: "image_url", image_url: { url: "u" } }]), userMsg()],
  "part-null": [sysMsg([null, { type: "text", text: "a" }]), userMsg()],
};
for (const [name, messages] of Object.entries(chatBodies)) {
  add(`chat/${name}`, { messages });
  add(`chat-prepend/${name}`, { messages }, { position: "prepend" });
}
// Urutan tool: system sesudah/sebelum tool tidak boleh menggeser tool.
add("chat/tool-sebelum-sys", { messages: [toolMsg(), sysMsg("s"), userMsg()] });
add("chat/tool-sesudah-sys", { messages: [sysMsg("s"), toolMsg(), userMsg()] });
add("chat/tool-tanpa-sys", { messages: [toolMsg(), userMsg()] });
add("chat/tool-result-block", { messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "x" }] }, sysMsg("s")] });
add("chat/assistant-tool-calls", { messages: [{ role: "assistant", content: null, tool_calls: [{ id: "c" }] }, userMsg()] });

// ── Responses input[] ─────────────────────────────────────────────
const respItem = (role, content) => ({ type: "message", role, content });
const respBodies = {
  "sys-string": [respItem("system", "hello"), respItem("user", "hi")],
  "sys-array": [respItem("system", [{ type: "input_text", text: "hello" }])],
  "sys-array-dedup": [respItem("system", [{ type: "input_text", text: P }])],
  "sys-null": [respItem("system", null)],
  "sys-kosong-str": [respItem("system", "")],
  "tanpa-sys": [respItem("user", "hi")],
  "kosong": [],
  "dev": [respItem("developer", "dev")],
  "dedup-segmen": [respItem("system", `a${SEP}${P}`)],
  "tanpa-type": [{ role: "system", content: "shorthand" }],
  "type-asing": [{ type: "function_call", role: "system", content: "x" }, respItem("user", "hi")],
  "item-null": [null, respItem("system", "s")],
  "function-output-dulu": [{ type: "function_call_output", call_id: "c", output: "x" }, respItem("system", "s")],
  "function-output-tanpa-sys": [{ type: "function_call_output", call_id: "c", output: "x" }, respItem("user", "hi")],
};
for (const [name, input] of Object.entries(respBodies)) {
  add(`responses/${name}`, { input }, { format: "openai-responses" });
  add(`responses-prepend/${name}`, { input }, { format: "openai-responses", position: "prepend" });
}
add("responses/instructions-menang", { instructions: "inst", input: [respItem("system", "s")] }, { format: "openai-responses" });
add("responses/instructions-kosong", { instructions: "", input: [respItem("user", "hi")] }, { format: "openai-responses" });
add("responses/instructions-dedup", { instructions: P, input: [] }, { format: "openai-responses" });

// ── Claude system ─────────────────────────────────────────────────
const claudeBodies = {
  "string": { system: "sys", messages: [userMsg()] },
  "string-kosong": { system: "", messages: [] },
  "string-dedup": { system: `a${SEP}${P}`, messages: [] },
  "absent": { messages: [userMsg()] },
  "null": { system: null, messages: [] },
  "angka": { system: 42, messages: [] },
  "array": { system: [{ type: "text", text: "a" }, { type: "text", text: "b" }], messages: [] },
  "array-kosong": { system: [], messages: [] },
  "array-dedup": { system: [{ type: "text", text: P }], messages: [] },
  "array-segmen-bukan-dedup": { system: [{ type: "text", text: `a${SEP}${P}` }], messages: [] },
  "cache-terakhir": { system: [{ type: "text", text: "a", cache_control: { type: "ephemeral" } }, { type: "text", text: "b" }], messages: [] },
  "cache-di-akhir": { system: [{ type: "text", text: "a" }, { type: "text", text: "b", cache_control: { type: "ephemeral" } }], messages: [] },
  "cache-dua": { system: [{ type: "text", text: "a", cache_control: 1 }, { type: "text", text: "b", cache_control: 1 }, { type: "text", text: "c" }], messages: [] },
  "cache-falsy": { system: [{ type: "text", text: "a", cache_control: null }], messages: [] },
  "identity-saja": { system: [{ type: "text", text: CLAUDE_SYSTEM_PROMPT }], messages: [] },
  "identity-cache": { system: [{ type: "text", text: CLAUDE_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }], messages: [] },
  "identity-plus": { system: [{ type: "text", text: `${CLAUDE_SYSTEM_PROMPT} extra` }, { type: "text", text: "b" }], messages: [] },
  "identity-kedua-cache": { system: [{ type: "text", text: "a" }, { type: "text", text: CLAUDE_SYSTEM_PROMPT, cache_control: 1 }], messages: [] },
  "blok-null": { system: [null, { type: "text", text: "a" }], messages: [] },
  "blok-tanpa-text": { system: [{ type: "image", source: {} }], messages: [] },
};
for (const [name, body] of Object.entries(claudeBodies)) {
  add(`claude/${name}`, body, { format: "claude" });
  add(`claude-prepend/${name}`, body, { format: "claude", position: "prepend" });
}

// ── Gemini ────────────────────────────────────────────────────────
const geminiBodies = {
  "camel-parts": { systemInstruction: { parts: [{ text: "g" }] }, contents: [] },
  "snake-parts": { system_instruction: { parts: [{ text: "g" }] }, contents: [] },
  "snake-menang-dua-duanya": { system_instruction: { parts: [{ text: "snake" }] }, systemInstruction: { parts: [{ text: "camel" }] }, contents: [] },
  "snake-null-camel-ada": { system_instruction: null, systemInstruction: { parts: [{ text: "camel" }] }, contents: [] },
  "absent": { contents: [] },
  "camel-null": { systemInstruction: null, contents: [] },
  "camel-string": { systemInstruction: "bukan objek", contents: [] },
  "parts-bukan-array": { systemInstruction: { parts: "x" }, contents: [] },
  "parts-kosong": { systemInstruction: { parts: [] }, contents: [] },
  "parts-dedup": { systemInstruction: { parts: [{ text: P }] }, contents: [] },
  "parts-segmen-bukan-dedup": { systemInstruction: { parts: [{ text: `a${SEP}${P}` }] }, contents: [] },
  "request-camel": { request: { systemInstruction: { parts: [{ text: "g" }] }, contents: [] } },
  "request-snake": { request: { system_instruction: { parts: [{ text: "g" }] } } },
  "request-absent-sys": { request: { contents: [] } },
  "request-null": { request: null, systemInstruction: { parts: [{ text: "g" }] } },
  "request-string": { request: "bukan objek", systemInstruction: { parts: [{ text: "g" }] } },
  "part-null": { systemInstruction: { parts: [null, { text: "a" }] }, contents: [] },
};
for (const [name, body] of Object.entries(geminiBodies)) {
  add(`gemini/${name}`, body, { format: "gemini" });
  add(`gemini-prepend/${name}`, body, { format: "antigravity", position: "prepend" });
}

// ── Kiro ──────────────────────────────────────────────────────────
const kiroBodies = {
  "history-user": { conversationState: { history: [{ userInputMessage: { content: "hi" } }], currentMessage: { userInputMessage: { content: "now" } } } },
  "history-assistant-dulu": { conversationState: { history: [{ assistantResponseMessage: { content: "a" } }, { userInputMessage: { content: "hi" } }] } },
  "current-saja": { conversationState: { history: [], currentMessage: { userInputMessage: { content: "now" } } } },
  "tanpa-history": { conversationState: { currentMessage: { userInputMessage: { content: "now" } } } },
  "history-bukan-array": { conversationState: { history: "x", currentMessage: { userInputMessage: { content: "now" } } } },
  "content-kosong": { conversationState: { history: [{ userInputMessage: { content: "" } }] } },
  "content-absent": { conversationState: { history: [{ userInputMessage: {} }] } },
  "content-angka": { conversationState: { history: [{ userInputMessage: { content: 42 } }] } },
  "dedup": { conversationState: { history: [{ userInputMessage: { content: `hi${SEP}${P}` } }] } },
  "tanpa-user": { conversationState: { history: [{ assistantResponseMessage: { content: "a" } }] } },
  "cs-kosong": { conversationState: {} },
  "item-null": { conversationState: { history: [null, { userInputMessage: { content: "hi" } }] } },
  "user-string": { conversationState: { history: [{ userInputMessage: "bukan objek" }] } },
};
for (const [name, body] of Object.entries(kiroBodies)) {
  add(`kiro/${name}`, body, { format: "kiro" });
  add(`kiro-label-openai/${name}`, body, { format: "openai" });
  add(`kiro-prepend/${name}`, body, { format: "kiro", position: "prepend" });
}

// ── Unicode, prompt aneh, posisi aneh ─────────────────────────────
const unicodePrompts = {
  emoji: "prompt 😀🔥 selesai",
  combining: "cafe\u0301 prompt",
  rtl: "مرحبا prompt",
  cjk: "你好世界 prompt",
  newline: "baris1\nbaris2",
  "sep-di-prompt": `awal${SEP}akhir`,
  tab: "a\tb",
  panjang: "x".repeat(5000),
};
for (const [name, prompt] of Object.entries(unicodePrompts)) {
  add(`unicode/chat-${name}`, { messages: [sysMsg("s 😀"), userMsg()] }, { prompt });
  add(`unicode/claude-${name}`, { system: [{ type: "text", text: "s" }], messages: [] }, { format: "claude", prompt });
  add(`unicode/dedup-${name}`, { messages: [sysMsg(`s${SEP}${prompt}`)] }, { prompt });
}
add("posisi/asing", { messages: [sysMsg("s")] }, { position: "tengah" });
add("posisi/null", { messages: [sysMsg("s")] }, { position: null });
add("prompt/kosong", { messages: [sysMsg("s")] }, { prompt: "" });
add("instructions/prepend", { instructions: "inst" }, { position: "prepend" });
add("instructions/kosong-prepend", { instructions: "" }, { position: "prepend" });
add("instructions/angka-lalu-messages", { instructions: 42, messages: [sysMsg("s")] });
add("messages/bukan-array-input-array", { messages: "x", input: [respItem("user", "hi")] });
add("input/angka", { input: 42 }, { createInstructions: true });

const out = {
  generatedFrom: "open-sse/rtk/systemInject.js injectSystemPrompt (flag mati, JS hidup)",
  count: cases.length,
  cases,
};
const here = dirname(fileURLToPath(import.meta.url));
const dest = join(here, "..", "fixtures", "system-inject-golden.json");
writeFileSync(dest, `${JSON.stringify(out, null, 1)}\n`);
console.log(`golden system-inject: ${cases.length} kasus -> ${dest}`);
