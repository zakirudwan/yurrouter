// Guardrails outbound target "content" untuk Responses API + paritas native Rust.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGuardrails } from "@/lib/yur/guardrails";

const schema = {
  type: "object",
  required: ["answer"],
  additionalProperties: false,
  properties: { answer: { type: "string" } },
};

function makeG() {
  return createGuardrails({ enabled: true, outboundSchema: schema });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("guardrails outbound content — Responses API", () => {
  it("Chat Completions tetap seperti semula", () => {
    const g = makeG();
    expect(g.checkOutbound({ choices: [{ message: { content: '{"answer":"42"}' } }] }, { target: "content" }).valid).toBe(true);
    expect(g.checkOutbound({ choices: [{ message: { content: "bukan json" } }] }, { target: "content" })).toMatchObject({
      valid: false,
      errors: [{ path: "$.choices[0].message.content", message: "content bukan JSON valid" }],
    });
  });

  it("Responses API: output[].content[].text divalidasi dan path error tepat", () => {
    const g = makeG();
    expect(g.checkOutbound(
      { output: [{ type: "message", content: [{ type: "output_text", text: '{"answer":"42"}' }] }] },
      { target: "content" },
    ).valid).toBe(true);
    expect(g.checkOutbound(
      { output: [{ type: "message", content: [{ type: "output_text", text: '{"answer":1}' }] }] },
      { target: "content" },
    )).toMatchObject({
      valid: false,
      errors: [{ path: "$.answer" }],
    });
    expect(g.checkOutbound(
      { output: [{ type: "message", content: [{ type: "output_text", text: "bukan json" }] }] },
      { target: "content" },
    )).toMatchObject({
      valid: false,
      errors: [{ path: "$.output[0].content[0].text", message: "content bukan JSON valid" }],
    });
  });

  it("Responses API: output_text top-level dan output[].content string didukung", () => {
    const g = makeG();
    expect(g.checkOutbound({ output_text: '{"answer":"42"}' }, { target: "content" }).valid).toBe(true);
    expect(g.checkOutbound({ output: [{ type: "message", content: '{"answer":"42"}' }] }, { target: "content" }).valid).toBe(true);
  });

  it("Responses API tanpa teks output_text -> error yang jelas", () => {
    const g = makeG();
    expect(g.checkOutbound({ output: [] }, { target: "content" })).toMatchObject({
      valid: false,
      errors: [{ path: "$.output[0].content[0].text", message: "content tidak ada / bukan string" }],
    });
  });

  it("fallback JS dan native Rust identik untuk bentuk Responses API", async () => {
    const cases = [
      { output: [{ type: "message", content: [{ type: "output_text", text: '{"answer":"42"}' }] }] },
      { output: [{ type: "message", content: [{ type: "output_text", text: "bukan json" }] }] },
      { output: [{ type: "message", content: [{ type: "output_text", text: '{"answer":1}' }] }] },
      { output_text: '{"answer":"42"}' },
      { output: [{ type: "message", content: '{"answer":"42"}' }] },
      { output: [] },
      { choices: [{ message: { content: '{"answer":"42"}' } }] },
      { choices: [{ message: { content: "bukan json" } }] },
    ];
    const g = makeG();
    for (const native of [false, true]) {
      vi.resetModules();
      vi.unstubAllEnvs();
      if (native) {
        vi.stubEnv("YUR_NATIVE_CONFIG", "1");
      } else {
        vi.stubEnv("YUR_NATIVE_CONFIG", "0");
        vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
      }
      const { checkGuardrails } = await import("../../src/lib/yur/configFallbackNative.js");
      for (const body of cases) {
        expect(checkGuardrails("outbound", true, schema, body, "content"))
          .toEqual(g.checkOutbound(body, { target: "content" }));
      }
    }
  });
});
