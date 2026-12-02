import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {})
}));

const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { translateNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");

// An Ollama non-streaming body: message + done + eval counts.
const OLLAMA_BODY = {
  model: "gpt-oss:120b",
  created_at: "2026-08-25T00:00:00Z",
  message: { role: "assistant", content: "Fungsi tambah(a, b) mengembalikan jumlah keduanya." },
  done: true,
  done_reason: "stop",
  prompt_eval_count: 11,
  eval_count: 7
};

const OLLAMA_TOOLS_BODY = {
  model: "gpt-oss:120b",
  message: {
    role: "assistant",
    content: "",
    thinking: "Perlu cek cuaca dulu.",
    tool_calls: [{
      function: { name: "get_weather", arguments: { city: "Jakarta" } }
    }]
  },
  done: true,
  done_reason: "stop",
  prompt_eval_count: 20,
  eval_count: 9
};

describe("non-stream Ollama upstream for a Claude client (Fase 5 pattern, item 24)", () => {
  it("returns an Anthropic message, not a chat.completion body", () => {
    const out = translateNonStreamingResponse(structuredClone(OLLAMA_BODY), FORMATS.OLLAMA, FORMATS.CLAUDE);
    expect(out.type).toBe("message");
    expect(out).not.toHaveProperty("choices");
    expect(out.role).toBe("assistant");
    expect(out.model).toBe("gpt-oss:120b");
    expect(out.content).toEqual([
      { type: "text", text: "Fungsi tambah(a, b) mengembalikan jumlah keduanya." }
    ]);
    expect(out.stop_reason).toBe("end_turn");
    expect(out.usage).toEqual({ input_tokens: 11, output_tokens: 7 });
  });

  it("converts tool_calls to tool_use blocks and thinking to a thinking block", () => {
    const out = translateNonStreamingResponse(structuredClone(OLLAMA_TOOLS_BODY), FORMATS.OLLAMA, FORMATS.CLAUDE);
    expect(out.type).toBe("message");
    expect(out.stop_reason).toBe("tool_use");
    const thinking = out.content.find((b) => b.type === "thinking");
    expect(thinking).toBeTruthy();
    expect(thinking.thinking).toBe("Perlu cek cuaca dulu.");
    const toolUse = out.content.find((b) => b.type === "tool_use");
    expect(toolUse).toBeTruthy();
    expect(toolUse.name).toBe("get_weather");
    expect(toolUse.input).toEqual({ city: "Jakarta" });
  });

  it("converts to a Responses body for a Responses client", () => {
    const out = translateNonStreamingResponse(structuredClone(OLLAMA_BODY), FORMATS.OLLAMA, FORMATS.OPENAI_RESPONSES);
    expect(out.object).toBe("response");
    expect(out).not.toHaveProperty("choices");
    const msg = (out.output || []).find((o) => o.type === "message");
    expect(msg).toBeTruthy();
    expect(msg.content[0].text).toBe("Fungsi tambah(a, b) mengembalikan jumlah keduanya.");
  });

  it("keeps the OpenAI shape for an OpenAI client (regression guard)", () => {
    const out = translateNonStreamingResponse(structuredClone(OLLAMA_BODY), FORMATS.OLLAMA, FORMATS.OPENAI);
    expect(out.object).toBe("chat.completion");
    expect(out.choices[0].message.content).toBe("Fungsi tambah(a, b) mengembalikan jumlah keduanya.");
    expect(out.choices[0].finish_reason).toBe("stop");
    expect(out.usage).toEqual({ prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 });
  });
});
