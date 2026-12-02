// Audit D1 — non-streaming Kiro/Cursor: executor keduanya men-decode
// upstream biner menjadi body OpenAI, tapi targetFormat tetap
// "kiro"/"cursor" sehingga translateNonStreamingResponse mengembalikan
// chat.completion mentah ke klien Claude/Responses.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
}));

const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { translateNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");

const OPENAI_BODY = {
  id: "chatcmpl-abc",
  object: "chat.completion",
  created: 1700000000,
  model: "claude-sonnet",
  choices: [{
    index: 0,
    message: {
      role: "assistant",
      content: "halo",
      tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: "{\"city\":\"Jakarta\"}" } }],
    },
    finish_reason: "tool_calls",
  }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
};

describe.each([FORMATS.KIRO, FORMATS.CURSOR])("non-stream %s body OpenAI (audit D1)", (targetFormat) => {
  it("klien Claude menerima Anthropic message, bukan chat.completion", () => {
    const out = translateNonStreamingResponse(structuredClone(OPENAI_BODY), targetFormat, FORMATS.CLAUDE);
    expect(out.type).toBe("message");
    expect(out.choices).toBeUndefined();
    expect(out.content).toContainEqual(expect.objectContaining({ type: "text", text: "halo" }));
    expect(out.content).toContainEqual(expect.objectContaining({ type: "tool_use", name: "get_weather" }));
    expect(out.usage).toEqual(expect.objectContaining({ input_tokens: 10, output_tokens: 5 }));
  });

  it("klien Responses menerima object response dengan output items", () => {
    const out = translateNonStreamingResponse(structuredClone(OPENAI_BODY), targetFormat, FORMATS.OPENAI_RESPONSES);
    expect(out.object).toBe("response");
    expect(out.choices).toBeUndefined();
    expect(out.output).toContainEqual(expect.objectContaining({ type: "message" }));
    expect(out.output).toContainEqual(expect.objectContaining({ type: "function_call", name: "get_weather", call_id: "call_1" }));
    expect(out.usage).toEqual(expect.objectContaining({ input_tokens: 10, output_tokens: 5 }));
  });

  it("klien OpenAI menerima body apa adanya", () => {
    const body = structuredClone(OPENAI_BODY);
    expect(translateNonStreamingResponse(body, targetFormat, FORMATS.OPENAI)).toBe(body);
  });
});
