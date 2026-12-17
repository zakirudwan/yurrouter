import { describe, it, expect } from "vitest";

// Mirror the redaction logic from src/app/api/usage/request-details/route.js
// so we can test it in isolation.
function redactDetails(details) {
  return (details || []).map((d) => {
    const redacted = { ...d };
    for (const key of ["request", "providerRequest", "providerResponse", "response"]) {
      if (redacted[key] !== undefined) {
        redacted[key] = { redacted: true };
      }
    }
    return redacted;
  });
}

describe("request-details redaction", () => {
  it("removes conversation payloads but keeps metadata", () => {
    const details = [{
      id: "abc",
      provider: "opencode",
      model: "deepseek-v4-flash-free",
      timestamp: "2026-08-05T00:00:00Z",
      status: "success",
      tokens: { prompt_tokens: 10, completion_tokens: 5 },
      request: { messages: [{ role: "user", content: "secret prompt" }] },
      providerRequest: { messages: [{ role: "user", content: "secret prompt" }] },
      providerResponse: { choices: [{ message: { content: "secret answer" } }] },
      response: { content: "secret answer" },
    }];
    const out = redactDetails(details)[0];
    expect(out.id).toBe("abc");
    expect(out.provider).toBe("opencode");
    expect(out.model).toBe("deepseek-v4-flash-free");
    expect(out.tokens).toEqual({ prompt_tokens: 10, completion_tokens: 5 });
    expect(out.request).toEqual({ redacted: true });
    expect(out.providerRequest).toEqual({ redacted: true });
    expect(out.providerResponse).toEqual({ redacted: true });
    expect(out.response).toEqual({ redacted: true });
  });

  it("handles empty details", () => {
    expect(redactDetails([])).toEqual([]);
    expect(redactDetails(null)).toEqual([]);
  });

  it("keeps non-sensitive fields untouched", () => {
    const details = [{ id: "x", status: "error", latency: { total: 100 } }];
    const out = redactDetails(details)[0];
    expect(out.id).toBe("x");
    expect(out.status).toBe("error");
    expect(out.latency).toEqual({ total: 100 });
  });
});

import { redactImagePayloads } from "../../src/lib/db/repos/requestDetailsRepo.js";
describe("image payload redaction (OmniRoute metadata-only)", () => {
  it("redacts b64_json and data URLs, keeps normal URLs/text", () => {
    const big = "A".repeat(2000);
    const out = redactImagePayloads({ data: [{ b64_json: big }], img: `data:image/png;base64,${big}`, url: "https://example.com/a.png", text: "hello" });
    const s = JSON.stringify(out);
    expect(s).not.toContain(big);
    expect(out.data[0].b64_json).toContain("2000 b64 chars");
    expect(out.img).toContain("image/png");
    expect(out.url).toBe("https://example.com/a.png");
    expect(out.text).toBe("hello");
  });
});
describe("image redaction extra shapes", () => {
  it("redacts claude/gemini/images/partial/markdown", () => {
    const big = "B".repeat(2000);
    const out = redactImagePayloads({ source:{type:"base64",data:big}, inlineData:{data:big}, images:[big], partial_image_b64:big, md:`![x](data:image/png;base64,${big})` });
    expect(JSON.stringify(out)).not.toContain(big);
  });
});
