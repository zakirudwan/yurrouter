import { describe, it, expect } from "vitest";
import { openaiToOllamaRequest } from "../../open-sse/translator/request/openai-to-ollama.js";

function baseReq(overrides = {}) {
  return {
    messages: [{ role: "user", content: "Hi" }],
    ...overrides
  };
}

describe("openaiToOllamaRequest - sampling params must reach Ollama options", () => {
  it("forwards temperature, top_p and num_predict (pre-existing behavior)", () => {
    const out = openaiToOllamaRequest("m", baseReq({ temperature: 0.7, top_p: 0.9, max_tokens: 100 }), true);
    expect(out.options).toEqual({ temperature: 0.7, top_p: 0.9, num_predict: 100 });
  });

  it("forwards top_k (was silently dropped)", () => {
    const out = openaiToOllamaRequest("m", baseReq({ top_k: 40 }), true);
    expect(out.options.top_k).toBe(40);
  });

  it("forwards seed (was silently dropped)", () => {
    const out = openaiToOllamaRequest("m", baseReq({ seed: 42 }), true);
    expect(out.options.seed).toBe(42);
  });

  it("forwards stop sequences as an array (was silently dropped)", () => {
    const out = openaiToOllamaRequest("m", baseReq({ stop: ["\n\n", "END"] }), true);
    expect(out.options.stop).toEqual(["\n\n", "END"]);
  });

  it("normalizes a single stop string to an array", () => {
    const out = openaiToOllamaRequest("m", baseReq({ stop: "END" }), true);
    expect(out.options.stop).toEqual(["END"]);
  });

  it("maps max_completion_tokens to num_predict (was silently dropped)", () => {
    const out = openaiToOllamaRequest("m", baseReq({ max_completion_tokens: 250 }), true);
    expect(out.options.num_predict).toBe(250);
  });

  it("max_tokens wins when both max_tokens and max_completion_tokens are sent", () => {
    const out = openaiToOllamaRequest("m", baseReq({ max_tokens: 100, max_completion_tokens: 250 }), true);
    expect(out.options.num_predict).toBe(100);
  });

  it("leaves options unset when no sampling param is sent", () => {
    const out = openaiToOllamaRequest("m", baseReq(), true);
    expect(out.options).toBeUndefined();
  });
});
