import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {})
}));

const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { translateNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");

// A Gemini/Antigravity non-streaming body: candidates + usageMetadata.
const GEMINI_BODY = {
  responseId: "resp-1",
  modelVersion: "gemini-2.5-flash",
  createTime: "2026-12-01T00:00:00.000Z",
  candidates: [{
    content: { parts: [{ text: "Fungsi tambah(a, b) mengembalikan jumlah keduanya." }] },
    finishReason: "STOP"
  }],
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }
};

describe("non-stream Gemini/Antigravity upstream for a Claude client", () => {
  it("returns an Anthropic message, not a chat.completion body", () => {
    const out = translateNonStreamingResponse(structuredClone(GEMINI_BODY), FORMATS.GEMINI, FORMATS.CLAUDE);
    expect(out.type).toBe("message");
    expect(out).not.toHaveProperty("choices");
    expect(out.role).toBe("assistant");
    expect(out.model).toBe("gemini-2.5-flash");
    expect(out.content).toEqual([
      { type: "text", text: "Fungsi tambah(a, b) mengembalikan jumlah keduanya." }
    ]);
    expect(out.stop_reason).toBe("end_turn");
    expect(out.usage).toEqual({ input_tokens: 10, output_tokens: 5 });
  });

  it("same conversion for the Antigravity target format (live /v1/messages path)", () => {
    const out = translateNonStreamingResponse(structuredClone(GEMINI_BODY), FORMATS.ANTIGRAVITY, FORMATS.CLAUDE);
    expect(out.type).toBe("message");
    expect(out).not.toHaveProperty("choices");
    expect(out.stop_reason).toBe("end_turn");
  });

  it("converts to a Responses body for a Responses client", () => {
    const out = translateNonStreamingResponse(structuredClone(GEMINI_BODY), FORMATS.GEMINI, FORMATS.OPENAI_RESPONSES);
    expect(out.object).toBe("response");
    expect(out).not.toHaveProperty("choices");
    const msg = (out.output || []).find((o) => o.type === "message");
    expect(msg).toBeTruthy();
    expect(msg.content[0].text).toBe("Fungsi tambah(a, b) mengembalikan jumlah keduanya.");
  });

  it("keeps the OpenAI shape for an OpenAI client (regression guard)", () => {
    const out = translateNonStreamingResponse(structuredClone(GEMINI_BODY), FORMATS.GEMINI, FORMATS.OPENAI);
    expect(out.object).toBe("chat.completion");
    expect(out.choices[0].message.content).toBe("Fungsi tambah(a, b) mengembalikan jumlah keduanya.");
    expect(out.choices[0].finish_reason).toBe("stop");
  });
});
