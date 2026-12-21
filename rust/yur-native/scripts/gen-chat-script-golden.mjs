// Generator golden chat-script: rekam perilaku JS HIDUP
// (injectChatScript flag mati) + proyeksi native untuk tiap kasus.
// Replay: tes Rust (plan + apply di harness tes) dan vitest
// differential flag on/off wajib 100%; mismatch = bug port.
// Privasi: proyeksi tidak boleh memuat isi turns (role enum +
// panjang saja) — diasert di sini untuk konten unik.
// Jalankan: node rust/yur-native/scripts/gen-chat-script-golden.mjs
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

delete process.env.YUR_NATIVE_CHAT_SCRIPT;
const { injectChatScript } = await import("../../../open-sse/rtk/systemInject.js");
const { projectChatScript } = await import("../../../open-sse/rtk/systemInjectNative.js");

const SEP = "\n\n";
const turns4 = [
  { role: "user", content: "contoh tanya unik" },
  { role: "assistant", content: "contoh jawab unik" },
  { role: "user", content: "tanya lagi unik" },
  { role: "assistant", content: "jawab lagi unik" },
];
const turns2 = turns4.slice(0, 2);
const cases = [];

function clone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

function add(name, body, format, turns = turns4) {
  const projection = projectChatScript(clone(body), format, clone(turns));
  if (!projection) throw new Error(`proyeksi tidak layak untuk kasus golden: ${name}`);
  const projJson = JSON.stringify(projection);
  if (Array.isArray(turns)) {
    for (const t of turns) {
      if (t && typeof t.content === "string" && t.content.length > 8
        && !/^(.)\1+$/.test(t.content) && projJson.includes(t.content)) {
        throw new Error(`isi turn menyeberang di proyeksi: ${name}`);
      }
    }
  }
  const expected = clone(body);
  const result = injectChatScript(expected, format, clone(turns));
  cases.push({
    name, format: format ?? null, turns: clone(turns),
    body: clone(body), projection, expected, result,
  });
}

/** Body yang sudah terinjeksi sekali oleh JS hidup (idempotensi). */
function addAlready(name, body, format, turns = turns4, mutate) {
  const injected = clone(body);
  injectChatScript(injected, format, clone(turns));
  if (mutate) mutate(injected);
  add(name, injected, format, turns);
}

// ── Dispatch: label format x bentuk body (gerbang eksplisit) ─────
const shapes = {
  openaiMsg: { messages: [{ role: "system", content: "SYS" }, { role: "user", content: "asli" }] },
  claudeMsg: { system: "SYS", messages: [{ role: "user", content: [{ type: "text", text: "asli" }] }] },
  geminiContents: { contents: [{ role: "user", parts: [{ text: "asli" }] }] },
  antiRequest: { request: { contents: [{ role: "user", parts: [{ text: "asli" }] }] } },
  responsesInput: { input: [{ type: "message", role: "developer", content: [{ type: "input_text", text: "DEV" }] }, { type: "message", role: "user", content: [{ type: "input_text", text: "asli" }] }] },
  kiroHistory: { conversationState: { history: [{ userInputMessage: { content: "lama", modelId: "m1" } }, { assistantResponseMessage: { content: "balas" } }], currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } } } },
  commandParams: { params: { system: "SYS", messages: [{ role: "user", content: [{ type: "text", text: "asli" }] }] } },
  kosong: {},
  assistantFirst: { messages: [{ role: "assistant", content: "x" }] },
  modelFirst: { contents: [{ role: "model", parts: [{ text: "x" }] }] },
  functionFirst: { input: [{ type: "function_call_output", call_id: "c", output: "x" }] },
  toolParams: { params: { messages: [{ role: "tool", content: [] }] } },
};
for (const format of ["openai", "ollama", "cursor", "claude", "gemini", "gemini-cli",
  "vertex", "antigravity", "commandcode", "openai-responses", "openai-response",
  "codex", "kiro", "format-asing", null]) {
  for (const [shape, body] of Object.entries(shapes)) {
    add(`dispatch/${format}/${shape}`, body, format);
  }
}

// ── OpenAI/Ollama/Cursor prefix + next ────────────────────────────
const openaiBodies = {
  "tanpa-prefix": [{ role: "user", content: "asli" }],
  "kosong": [],
  "sys-saja": [{ role: "system", content: "SYS" }],
  "sys-dev-user": [{ role: "system", content: "S" }, { role: "developer", content: "D" }, { role: "user", content: "asli" }],
  "dev-dev-kosong": [{ role: "developer", content: "D" }, { role: "developer", content: "D2" }],
  "next-assistant": [{ role: "system", content: "S" }, { role: "assistant", content: "x" }],
  "next-tool": [{ role: "system", content: "S" }, { role: "tool", content: "x" }],
  "next-null": [{ role: "system", content: "S" }, null, { role: "user", content: "asli" }],
  "first-null": [null, { role: "user", content: "asli" }],
  "first-string": ["bukan objek", { role: "user", content: "asli" }],
  "first-angka": [7, { role: "user", content: "asli" }],
  "user-tool-result-claude": [{ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "x" }] }],
  "user-tool-result-cc": [{ role: "user", content: [{ type: "tool-result", toolCallId: "t", output: "x" }] }],
  "user-function-response": [{ role: "user", content: [{ functionResponse: { name: "f", response: {} } }] }],
  "user-blok-teks": [{ role: "user", content: [{ type: "text", text: "asli" }] }],
  "user-blok-null-lalu-tool": [{ role: "user", content: [null, { type: "tool_result", content: "x" }] }],
  "user-content-null": [{ role: "user", content: null }],
  "tanpa-role": [{ content: "x" }],
  "role-angka": [{ role: 42, content: "x" }],
};
for (const [name, messages] of Object.entries(openaiBodies)) {
  add(`openai/${name}`, { messages }, "openai");
  add(`ollama/${name}`, { messages }, "ollama", turns2);
}
addAlready("openai/already", shapes.openaiMsg, "openai");
addAlready("openai/already-extra-key", shapes.openaiMsg, "openai", turns4,
  b => { b.messages[1].extra = "kunci liar"; });
addAlready("openai/already-key-order", shapes.openaiMsg, "openai", turns4,
  b => { b.messages[1] = { content: b.messages[1].content, role: "user" }; });
addAlready("openai/already-content-beda", shapes.openaiMsg, "openai", turns4,
  b => { b.messages[1].content = "beda"; });
add("openai/messages-bukan-array", { messages: "x" }, "openai");
add("openai/messages-null", { messages: null }, "openai");
add("cursor/sys-user", shapes.openaiMsg, "cursor", turns2);

// ── Claude / Gemini / CommandCode first-gate ──────────────────────
const firstCases = {
  "user": [{ role: "user", content: "asli" }],
  "kosong": [],
  "assistant": [{ role: "assistant", content: "x" }],
  "system": [{ role: "system", content: "x" }],
  "null": [null, { role: "user", content: "asli" }],
  "string": ["x"],
  "tool-result": [{ role: "user", content: [{ type: "tool_result", content: "x" }] }],
  "tool-result-cc": [{ role: "user", content: [{ type: "tool-result", output: "x" }] }],
  "function-response": [{ role: "user", content: [{ functionResponse: { name: "f" } }] }],
};
for (const [name, messages] of Object.entries(firstCases)) {
  add(`claude/${name}`, { messages }, "claude");
  add(`commandcode/${name}`, { params: { messages } }, "commandcode", turns2);
}
const geminiFirst = {
  "user": [{ role: "user", parts: [{ text: "asli" }] }],
  "kosong": [],
  "model": [{ role: "model", parts: [{ text: "x" }] }],
  "null": [null],
  "function-response": [{ role: "user", parts: [{ functionResponse: { name: "f", response: {} } }] }],
  "tool-result-part": [{ role: "user", parts: [{ type: "tool_result", content: "x" }] }],
  "parts-bukan-array": [{ role: "user", parts: "x" }],
};
for (const [name, contents] of Object.entries(geminiFirst)) {
  add(`gemini/${name}`, { contents }, "gemini");
  add(`vertex/${name}`, { contents }, "vertex", turns2);
  add(`antigravity/${name}`, { request: { contents } }, "antigravity");
}
addAlready("claude/already", shapes.claudeMsg, "claude");
addAlready("gemini/already", shapes.geminiContents, "gemini");
addAlready("antigravity/already", shapes.antiRequest, "antigravity");
addAlready("commandcode/already", shapes.commandParams, "commandcode");
add("claude/messages-absent", { system: "S" }, "claude");
add("gemini/contents-absent", { systemInstruction: { parts: [{ text: "g" }] } }, "gemini");
add("gemini-cli/user", shapes.geminiContents, "gemini-cli", turns2);
add("antigravity/request-absent", { contents: shapes.geminiContents.contents }, "antigravity");
add("antigravity/request-null", { request: null }, "antigravity");
add("antigravity/request-string", { request: "x" }, "antigravity");
add("antigravity/request-tanpa-contents", { request: {} }, "antigravity");
add("commandcode/params-absent", { messages: [] }, "commandcode");
add("commandcode/params-null", { params: null }, "commandcode");
add("commandcode/params-string", { params: "x" }, "commandcode");
add("commandcode/params-tanpa-messages", { params: {} }, "commandcode");
add("commandcode/messages-bukan-array", { params: { messages: "x" } }, "commandcode");

// ── Responses/Codex ───────────────────────────────────────────────
const respItem = (role, content = [{ type: "input_text", text: "x" }]) =>
  ({ type: "message", role, content });
const respBodies = {
  "user": [respItem("user")],
  "kosong": [],
  "sys-dev-user": [respItem("system"), respItem("developer"), respItem("user")],
  "sys-saja": [respItem("system")],
  "shorthand-sys-user": [{ role: "system", content: "SYS" }, { role: "user", content: "asli" }],
  "shorthand-user": [{ role: "user", content: "asli" }],
  "shorthand-assistant": [{ role: "assistant", content: "x" }],
  "type-asing": [{ type: "function_call", name: "f" }, respItem("user")],
  "function-output": [{ type: "function_call_output", call_id: "c", output: "x" }],
  "next-assistant": [respItem("system"), respItem("assistant")],
  "next-null": [respItem("system"), null, respItem("user")],
  "first-null": [null, respItem("user")],
  "first-string": ["x", respItem("user")],
  "user-tool-result": [respItem("user", [{ type: "tool_result", content: "x" }])],
  "user-function-response": [respItem("user", [{ functionResponse: { name: "f" } }])],
  "role-angka-type-message": [{ type: "message", role: 42, content: [] }],
  "tanpa-type-tanpa-role": [{ content: "x" }],
  "type-null-role-user": [{ type: null, role: "user", content: "x" }],
};
for (const [name, input] of Object.entries(respBodies)) {
  add(`responses/${name}`, { input }, "openai-responses");
  add(`codex/${name}`, { input }, "codex", turns2);
}
addAlready("responses/already", shapes.responsesInput, "openai-responses");
addAlready("codex/already-shorthand", { input: [{ role: "system", content: "S" }, { role: "user", content: "asli" }] }, "codex");
add("responses/prev-id", { previous_response_id: "r1", input: [respItem("user")] }, "openai-responses");
add("responses/conversation", { conversation: "c1", input: [respItem("user")] }, "openai-responses");
add("responses/conversation-obj", { conversation: { id: "c1" }, input: [respItem("user")] }, "codex");
add("responses/prev-kosong", { previous_response_id: "", conversation: null, input: [respItem("user")] }, "openai-response");
add("responses/input-string", { input: "halo" }, "openai-responses");
add("responses/input-absent-prev", { previous_response_id: "r1" }, "openai-responses");

// ── Kiro ──────────────────────────────────────────────────────────
const kiroBodies = {
  "history-user-model": shapes.kiroHistory,
  "history-kosong-current-model": { conversationState: { history: [], currentMessage: { userInputMessage: { content: "asli", modelId: "m2" } } } },
  "history-absent-current-model": { conversationState: { currentMessage: { userInputMessage: { content: "asli", modelId: "m2" } } } },
  "history-absent-tanpa-current": { conversationState: {} },
  "history-absent-current-tanpa-model": { conversationState: { currentMessage: { userInputMessage: { content: "asli" } } } },
  "model-dari-history-kedua": { conversationState: { history: [{ userInputMessage: { content: "lama" } }, { assistantResponseMessage: { content: "b" } }, { userInputMessage: { content: "lama2", modelId: "m3" } }], currentMessage: { userInputMessage: { content: "asli" } } } },
  "model-current-kosong-history": { conversationState: { history: [{ userInputMessage: { content: "lama", modelId: "m4" } }], currentMessage: { userInputMessage: { content: "asli", modelId: "" } } } },
  "tanpa-model": { conversationState: { history: [{ userInputMessage: { content: "lama" } }], currentMessage: { userInputMessage: { content: "asli" } } } },
  "assistant-first": { conversationState: { history: [{ assistantResponseMessage: { content: "x" } }], currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } } } },
  "tool-results": { conversationState: { history: [{ userInputMessage: { content: "x", userInputMessageContext: { toolResults: [{ toolUseId: "t" }] } } }], currentMessage: { userInputMessage: { content: "asli" } } } },
  "tool-results-kosong": { conversationState: { history: [{ userInputMessage: { content: "x", userInputMessageContext: { toolResults: [] } } }], currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } } } },
  "history-string": { conversationState: { history: "rusak", currentMessage: { userInputMessage: { content: "asli" } } } },
  "history-objek": { conversationState: { history: { x: 1 }, currentMessage: { userInputMessage: { content: "asli" } } } },
  "history-null": { conversationState: { history: null, currentMessage: { userInputMessage: { content: "asli" } } } },
  "cs-absent": { messages: [] },
  "cs-null": { conversationState: null },
  "cs-string": { conversationState: "x" },
  "first-null": { conversationState: { history: [null, { userInputMessage: { content: "lama", modelId: "m1" } }], currentMessage: { userInputMessage: { content: "asli" } } } },
  "first-user-string": { conversationState: { history: [{ userInputMessage: "bukan objek" }], currentMessage: { userInputMessage: { content: "asli" } } } },
};
for (const [name, body] of Object.entries(kiroBodies)) {
  add(`kiro/${name}`, body, "kiro");
  add(`kiro2/${name}`, body, "kiro", turns2);
}
addAlready("kiro/already", shapes.kiroHistory, "kiro");
addAlready("kiro/already-sep-suffix", shapes.kiroHistory, "kiro", turns4,
  b => { b.conversationState.history[0].userInputMessage.content += `${SEP}SYS-PROMPT`; });
addAlready("kiro/already-sep-prefix", shapes.kiroHistory, "kiro", turns4,
  b => { const u = b.conversationState.history[0].userInputMessage; u.content = `SYS-PROMPT${SEP}${u.content}`; });
addAlready("kiro/already-assistant-beda", shapes.kiroHistory, "kiro", turns4,
  b => { b.conversationState.history[1].assistantResponseMessage.content = "beda"; });

// ── Turns: cap, alternasi, bentuk ─────────────────────────────────
const alt = (n, len = 3) => Array.from({ length: n }, (_, i) => ({
  role: i % 2 ? "assistant" : "user", content: "x".repeat(len),
}));
const turnCases = {
  "dua": turns2,
  "dua-puluh": alt(20),
  "satu": alt(1),
  "nol": [],
  "dua-satu": alt(21),
  "mulai-assistant": [{ role: "assistant", content: "a" }, { role: "user", content: "b" }],
  "akhir-user": [...turns2, { role: "user", content: "c" }],
  "tidak-alternasi": [{ role: "user", content: "a" }, { role: "user", content: "b" }],
  "role-system": [{ role: "system", content: "a" }, { role: "assistant", content: "b" }],
  "content-kosong": [{ role: "user", content: "" }, { role: "assistant", content: "b" }],
  "content-angka": [{ role: "user", content: 42 }, { role: "assistant", content: "b" }],
  "content-null": [{ role: "user", content: null }, { role: "assistant", content: "b" }],
  "turn-null": [null, { role: "assistant", content: "b" }],
  "turn-string": ["x", { role: "assistant", content: "b" }],
  "len-8000": [{ role: "user", content: "a".repeat(8000) }, { role: "assistant", content: "b" }],
  "len-8001": [{ role: "user", content: "a".repeat(8001) }, { role: "assistant", content: "b" }],
  "total-64000": alt(8, 8000),
  "total-lewat": alt(10, 7000),
  "bukan-array-string": "halo",
  "bukan-array-null": null,
  "bukan-array-objek": { role: "user", content: "a" },
};
for (const [name, turns] of Object.entries(turnCases)) {
  add(`turns-openai/${name}`, shapes.openaiMsg, "openai", turns);
  add(`turns-kiro/${name}`, shapes.kiroHistory, "kiro", turns);
  add(`turns-asing/${name}`, shapes.openaiMsg, "format-asing", turns);
}

// ── Body bukan objek + unicode ────────────────────────────────────
for (const [name, body] of Object.entries({
  "null": null, "string": "halo", "angka": 42, "boolean": true,
})) {
  add(`body/${name}`, body, "openai");
  add(`body-kiro/${name}`, body, "kiro");
}
const unicodeTurns = [
  { role: "user", content: "tanya 😀🔥 cafe\u0301 مرحبا 你好" },
  { role: "assistant", content: "jawab\nbaris\tbaru 😀" },
];
for (const format of ["openai", "claude", "gemini", "antigravity", "commandcode",
  "openai-responses", "codex", "kiro"]) {
  const shape = {
    openai: shapes.openaiMsg, claude: shapes.claudeMsg, gemini: shapes.geminiContents,
    antigravity: shapes.antiRequest, commandcode: shapes.commandParams,
    "openai-responses": shapes.responsesInput, codex: shapes.responsesInput,
    kiro: shapes.kiroHistory,
  }[format];
  add(`unicode/${format}`, shape, format, unicodeTurns);
  addAlready(`unicode-already/${format}`, shape, format, unicodeTurns);
}
add("unicode/body-emoji", { messages: [{ role: "system", content: "SYS 😀" }, { role: "user", content: "asli 🔥" }] }, "openai", unicodeTurns);

const out = {
  generatedFrom: "open-sse/rtk/systemInject.js injectChatScript (flag mati, JS hidup)",
  count: cases.length,
  cases,
};
const here = dirname(fileURLToPath(import.meta.url));
const dest = join(here, "..", "fixtures", "chat-script-golden.json");
writeFileSync(dest, `${JSON.stringify(out, null, 1)}\n`);
console.log(`golden chat-script: ${cases.length} kasus -> ${dest}`);
