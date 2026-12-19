import { describe, it, expect, vi } from "vitest";
import { injectChatScript, injectSystemPrompt } from "../../open-sse/rtk/systemInject.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { normalizeChatScript, resolveScopedPersona, resolvePersonaStack } from "../../src/lib/yur/persona.js";
import { personaSettingsFromForm, normalizePersonaSettings, getPersonaBinding } from "../../src/lib/yur/pipelineSettings.js";

const turns = [
  { role: "user", content: "contoh tanya" },
  { role: "assistant", content: "contoh jawab" },
  { role: "user", content: "tanya lagi" },
  { role: "assistant", content: "jawab lagi" },
];

describe("chat-script preset normalize", () => {
  it("valid alternating user/assistant", () => {
    expect(normalizeChatScript(turns)).toEqual(turns);
  });
  it("rejects system/tool roles instead of coercing to user", () => {
    expect(normalizeChatScript([{ role: "system", content: "x" }, { role: "assistant", content: "y" }])).toEqual([]);
    expect(normalizeChatScript([{ role: "user", content: "x" }, { role: "tool", content: "y" }])).toEqual([]);
  });
  it("rejects non-string content, empty, non-alternating, >20 turns, >64k total", () => {
    expect(normalizeChatScript([{ role: "user", content: [{ type: "text", text: "x" }] }, { role: "assistant", content: "y" }])).toEqual([]);
    expect(normalizeChatScript([{ role: "user", content: " " }, { role: "assistant", content: "y" }])).toEqual([]);
    expect(normalizeChatScript([{ role: "user", content: "x" }, { role: "user", content: "y" }])).toEqual([]);
    // Preset lama >cap: potong-sekali + warn (bukan hilang diam-diam);
    // simpan-baru lewat form tetap ditolak eksplisit (tes di bawah).
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(normalizeChatScript(Array.from({ length: 22 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "x" })))).toHaveLength(20);
    const big = normalizeChatScript(Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "z".repeat(8000) })));
    expect(big.length).toBeLessThan(10);
    expect(big.reduce((a, t) => a + t.content.length, 0)).toBeLessThanOrEqual(64000);
    expect(big[big.length - 1].role).toBe("assistant");
    expect(normalizeChatScript([{ role: "user", content: "x".repeat(8001) }, { role: "assistant", content: "y" }])[0].content).toHaveLength(8000);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
  it("form rejects invalid script with explicit error, accepts valid", () => {
    const bad = personaSettingsFromForm({ presets: [{ id: "s", name: "s", mode: "chat-script", script: "[{ rusak" }], bindings: {} });
    expect(bad.value).toBeNull();
    expect(bad.error).toContain("script harus JSON array");
    const ok = personaSettingsFromForm({ presets: [{ id: "s", name: "s", mode: "chat-script", script: turns }], bindings: {}, chatScriptEnabled: true });
    expect(ok.error).toBeNull();
    expect(ok.value.presets[0].mode).toBe("chat-script");
    expect(ok.value.presets[0].script).toEqual(turns);
  });
});

describe("chat-script inject all formats", () => {
  it("openai/ollama/cursor messages[] after system, idempotent", () => {
    for (const format of [FORMATS.OPENAI, FORMATS.OLLAMA, FORMATS.CURSOR]) {
      const body = { messages: [{ role: "system", content: "SYS" }, { role: "user", content: "asli" }] };
      expect(injectChatScript(body, format, turns)).toBe(true);
      expect(body.messages.map(m => m.role)).toEqual(["system", "user", "assistant", "user", "assistant", "user"]);
      expect(injectChatScript(body, format, turns)).toBe(false);
      expect(body.messages).toHaveLength(6);
    }
  });
  it("claude blocks, gemini/vertex/antigravity contents model role", () => {
    const claude = { system: "SYS", messages: [{ role: "user", content: "asli" }] };
    expect(injectChatScript(claude, FORMATS.CLAUDE, turns)).toBe(true);
    expect(claude.messages[0]).toEqual({ role: "user", content: [{ type: "text", text: "contoh tanya" }] });
    expect(injectChatScript(claude, FORMATS.CLAUDE, turns)).toBe(false);

    for (const format of [FORMATS.GEMINI, FORMATS.GEMINI_CLI, FORMATS.VERTEX]) {
      const body = { contents: [{ role: "user", parts: [{ text: "asli" }] }] };
      expect(injectChatScript(body, format, turns)).toBe(true);
      expect(body.contents.map(c => c.role)).toEqual(["user", "model", "user", "model", "user"]);
      expect(injectChatScript(body, format, turns)).toBe(false);
    }
    const anti = { request: { contents: [{ role: "user", parts: [{ text: "asli" }] }] } };
    expect(injectChatScript(anti, FORMATS.ANTIGRAVITY, turns)).toBe(true);
    expect(anti.request.contents[1]).toEqual({ role: "model", parts: [{ text: "contoh jawab" }] });
  });
  it("responses/codex input[] after system/developer, input_text/output_text", () => {
    for (const format of [FORMATS.OPENAI_RESPONSES, FORMATS.CODEX]) {
      const body = { input: [
        { type: "message", role: "developer", content: [{ type: "input_text", text: "DEV" }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "asli" }] },
      ] };
      expect(injectChatScript(body, format, turns)).toBe(true);
      expect(body.input.map(i => i.role)).toEqual(["developer", "user", "assistant", "user", "assistant", "user"]);
      expect(body.input[1].content[0].type).toBe("input_text");
      expect(body.input[2].content[0].type).toBe("output_text");
      expect(injectChatScript(body, format, turns)).toBe(false);
    }
    const cont = { previous_response_id: "r1", input: [{ type: "message", role: "user", content: [] }] };
    expect(injectChatScript(cont, FORMATS.OPENAI_RESPONSES, turns)).toBe(false);
    expect(cont.input).toHaveLength(1);
  });
  it("kiro history pairs with modelId, idempotent, no systemPrompt field", () => {
    const body = { conversationState: {
      history: [{ userInputMessage: { content: "lama", modelId: "m1" } }, { assistantResponseMessage: { content: "balas" } }],
      currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
    } };
    expect(injectChatScript(body, FORMATS.KIRO, turns)).toBe(true);
    expect(body.conversationState.history).toHaveLength(6);
    expect(body.conversationState.history[0]).toEqual({ userInputMessage: { content: "contoh tanya", modelId: "m1" } });
    expect(body.conversationState.history[1]).toEqual({ assistantResponseMessage: { content: "contoh jawab" } });
    expect(body.systemPrompt).toBeUndefined();
    expect(injectChatScript(body, FORMATS.KIRO, turns)).toBe(false);
    const empty = { conversationState: { currentMessage: { userInputMessage: { content: "asli", modelId: "m2" } } } };
    expect(injectChatScript(empty, FORMATS.KIRO, turns)).toBe(true);
    expect(empty.conversationState.history).toHaveLength(4);
  });
  it("commandcode params.messages text blocks, idempotent", () => {
    const body = { params: { system: "SYS", messages: [{ role: "user", content: [{ type: "text", text: "asli" }] }] } };
    expect(injectChatScript(body, FORMATS.COMMANDCODE, turns)).toBe(true);
    expect(body.params.messages.map(m => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(body.params.messages[0].content).toEqual([{ type: "text", text: "contoh tanya" }]);
    expect(injectChatScript(body, FORMATS.COMMANDCODE, turns)).toBe(false);
  });
  it("refuses without mutation when real first turn is assistant/model/tool/function", () => {
    const cases = [
      [{ messages: [{ role: "assistant", content: "x" }] }, FORMATS.OPENAI],
      [{ messages: [{ role: "system", content: "s" }, { role: "tool", content: "x" }] }, FORMATS.OPENAI],
      [{ messages: [{ role: "assistant", content: "x" }] }, FORMATS.CLAUDE],
      [{ contents: [{ role: "model", parts: [{ text: "x" }] }] }, FORMATS.GEMINI],
      [{ input: [{ type: "function_call_output", call_id: "c", output: "x" }] }, FORMATS.OPENAI_RESPONSES],
      [{ input: [{ type: "message", role: "assistant", content: [] }] }, FORMATS.CODEX],
      [{ params: { messages: [{ role: "tool", content: [] }] } }, FORMATS.COMMANDCODE],
      [{ conversationState: { history: [{ assistantResponseMessage: { content: "x" } }], currentMessage: { userInputMessage: { content: "a" } } } }, FORMATS.KIRO],
    ];
    for (const [body, format] of cases) {
      const before = JSON.stringify(body);
      expect(injectChatScript(body, format, turns)).toBe(false);
      expect(JSON.stringify(body)).toBe(before);
    }
  });
  it("invalid turns and string input fail open", () => {
    const body = { messages: [{ role: "user", content: "asli" }] };
    expect(injectChatScript(body, FORMATS.OPENAI, [{ role: "system", content: "x" }, { role: "assistant", content: "y" }])).toBe(false);
    expect(body.messages).toHaveLength(1);
    expect(injectChatScript({ input: "halo" }, FORMATS.OPENAI_RESPONSES, turns)).toBe(false);
    expect(injectChatScript(null, FORMATS.OPENAI, turns)).toBe(false);
  });
});

describe("chat-script secure-review fixes", () => {
  it("P1-1 explicit format gate: no sniffing/fallthrough to foreign fields", () => {
    const cases = [
      [{ input: [{ type: "message", role: "user", content: [] }] }, FORMATS.OPENAI],
      [{ messages: [{ role: "user", content: "x" }] }, FORMATS.OPENAI_RESPONSES],
      [{ messages: [{ role: "user", content: "x" }] }, FORMATS.GEMINI],
      [{ contents: [{ role: "user", parts: [{ text: "x" }] }] }, FORMATS.CLAUDE],
      [{ messages: [{ role: "user", content: "x" }] }, FORMATS.COMMANDCODE],
      [{ params: { messages: [{ role: "user", content: [] }] } }, FORMATS.OPENAI],
      [{ conversationState: { history: [], currentMessage: { userInputMessage: { content: "x" } } } }, FORMATS.OPENAI],
      [{ messages: [{ role: "user", content: "x" }] }, FORMATS.KIRO],
      [{ contents: [{ role: "user", parts: [{ text: "x" }] }] }, FORMATS.ANTIGRAVITY],
      [{ messages: [{ role: "user", content: "x" }] }, "format-asing"],
      [{ messages: [{ role: "user", content: "x" }] }, null],
    ];
    for (const [body, format] of cases) {
      const before = JSON.stringify(body);
      expect(injectChatScript(body, format, turns)).toBe(false);
      expect(JSON.stringify(body)).toBe(before);
    }
  });
  it("P1-2 refuses first-turn tool_result/functionResponse without mutation", () => {
    const cases = [
      [{ messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "x" }] }] }, FORMATS.CLAUDE],
      [{ messages: [{ role: "user", content: [{ type: "tool_result", content: "x" }] }] }, FORMATS.OPENAI],
      [{ contents: [{ role: "user", parts: [{ functionResponse: { name: "f", response: {} } }] }] }, FORMATS.GEMINI],
      [{ request: { contents: [{ role: "user", parts: [{ functionResponse: { name: "f", response: {} } }] }] } }, FORMATS.ANTIGRAVITY],
      [{ params: { messages: [{ role: "user", content: [{ type: "tool-result", toolCallId: "t", output: "x" }] }] } }, FORMATS.COMMANDCODE],
      [{ params: { messages: [{ role: "tool", content: [{ type: "tool-result", toolCallId: "t", output: "x" }] }] } }, FORMATS.COMMANDCODE],
      [{ conversationState: { history: [{ userInputMessage: { content: "x", userInputMessageContext: { toolResults: [{ toolUseId: "t" }] } } }], currentMessage: { userInputMessage: { content: "a" } } } }, FORMATS.KIRO],
    ];
    for (const [body, format] of cases) {
      const before = JSON.stringify(body);
      expect(injectChatScript(body, format, turns)).toBe(false);
      expect(JSON.stringify(body)).toBe(before);
    }
  });
  it("P2-1 kiro history non-array is preserved, absent history created", () => {
    const bad = { conversationState: { history: "rusak", currentMessage: { userInputMessage: { content: "a" } } } };
    expect(injectChatScript(bad, FORMATS.KIRO, turns)).toBe(false);
    expect(bad.conversationState.history).toBe("rusak");
    const obj = { conversationState: { history: { x: 1 }, currentMessage: { userInputMessage: { content: "a" } } } };
    expect(injectChatScript(obj, FORMATS.KIRO, turns)).toBe(false);
    expect(obj.conversationState.history).toEqual({ x: 1 });
  });
  it("P2-2/P2-5 inject caps: >20 turns, >64k total, turn >8000 rejected", () => {
    const many = Array.from({ length: 22 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "x" }));
    const big = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "z".repeat(8000) }));
    for (const script of [many, big, [{ role: "user", content: "x".repeat(8001) }, { role: "assistant", content: "y" }]]) {
      const body = { messages: [{ role: "user", content: "asli" }] };
      expect(injectChatScript(body, FORMATS.OPENAI, script)).toBe(false);
      expect(body.messages).toHaveLength(1);
    }
  });
  it("P2-5 form rejects oversize script explicitly instead of truncating", () => {
    for (const script of [
      [{ role: "user", content: "x".repeat(8001) }, { role: "assistant", content: "y" }],
      Array.from({ length: 22 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "x" })),
      Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "z".repeat(8000) })),
    ]) {
      const r = personaSettingsFromForm({ presets: [{ id: "s", name: "s", mode: "chat-script", script }], bindings: {} });
      expect(r.value).toBeNull();
      expect(r.error).toContain("maks 20 turn");
    }
  });
  it("P1 responses shorthand role items without type are injected after system", () => {
    const body = { input: [
      { role: "system", content: "SYS" },
      { role: "user", content: [{ type: "input_text", text: "asli" }] },
    ] };
    expect(injectChatScript(body, FORMATS.OPENAI_RESPONSES, turns)).toBe(true);
    expect(body.input.map(i => i.role)).toEqual(["system", "user", "assistant", "user", "assistant", "user"]);
    expect(injectChatScript(body, FORMATS.OPENAI_RESPONSES, turns)).toBe(false);
    expect(body.input).toHaveLength(6);
    const bad = { input: [{ role: "assistant", content: "x" }] };
    expect(injectChatScript(bad, FORMATS.CODEX, turns)).toBe(false);
    expect(bad.input).toHaveLength(1);
  });
  it("P2 kiro idempotent when system prompt injection touches script turn", () => {
    const two = turns.slice(0, 2);
    const body = { conversationState: {
      history: [{ userInputMessage: { content: "lama", modelId: "m1" } }, { assistantResponseMessage: { content: "balas" } }],
      currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
    } };
    injectSystemPrompt(body, FORMATS.KIRO, "SYS-PROMPT");
    expect(injectChatScript(body, FORMATS.KIRO, two)).toBe(true);
    expect(body.conversationState.history).toHaveLength(4);
    // Retry: system injector now appends to script's first user turn.
    injectSystemPrompt(body, FORMATS.KIRO, "SYS-PROMPT");
    expect(injectChatScript(body, FORMATS.KIRO, two)).toBe(false);
    expect(body.conversationState.history).toHaveLength(4);
    injectSystemPrompt(body, FORMATS.KIRO, "SYS-PROMPT");
    expect(injectChatScript(body, FORMATS.KIRO, two)).toBe(false);
    expect(body.conversationState.history).toHaveLength(4);
  });
  it("P2-4 __proto__ binding key is own-property only, never prototype", () => {
    const presets = [{ id: "p", name: "p", prompt: "P" }];
    const none = resolveScopedPersona({ presets, bindings: { combo: {} }, comboName: "__proto__" });
    expect(none.decided).toBe(false);
    const stack = resolvePersonaStack({ presets, bindings: { combo: {} }, comboName: "__proto__", stacking: true });
    expect(stack.scopes).toEqual([]);
    const own = JSON.parse('{"combo":{"__proto__":{"enabled":true,"presetId":"p"}}}');
    expect(resolveScopedPersona({ presets, bindings: own, comboName: "__proto__" }).preset?.id).toBe("p");
    const norm = normalizePersonaSettings({ presets, bindings: own });
    expect(Object.prototype.hasOwnProperty.call(norm.value.bindings.combo, "__proto__")).toBe(true);
    expect(JSON.stringify(norm.value.bindings.combo)).toContain("__proto__");
    expect(getPersonaBinding({ presets, bindings: { combo: {} } }, "combo", "__proto__")).toBeNull();
    expect({}.polluted).toBeUndefined();
  });
});
