// Audit D3 — mode translate: klien OpenAI chat menunggu sentinel
// "data: [DONE]". Upstream yang EOF bersih tanpa sentinel (atau sentinel
// yang dikonsumsi transform) membuat klien menggantung; flush harus
// meng-emit [DONE] tepat sekali. Klien Claude tidak boleh menerimanya.
import { describe, expect, it } from "vitest";

import { FORMATS } from "../../open-sse/translator/formats.js";
import { createSSETransformStreamWithLogger } from "../../open-sse/utils/stream.js";

async function run(targetFormat, sourceFormat, sse) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(sse));
      controller.close();
    },
  });
  const output = stream.pipeThrough(
    createSSETransformStreamWithLogger(targetFormat, sourceFormat, "test", null, null, "m"),
  );
  const reader = output.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

const count = (s) => s.split("data: [DONE]").length - 1;

const CLAUDE_SSE = [
  `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_1", model: "m", usage: { input_tokens: 3, output_tokens: 0 } } })}`,
  `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}`,
  `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } })}`,
  `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}`,
  `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } })}`,
  `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}`,
].join("\n\n") + "\n\n";

describe("translate mode [DONE] sentinel (audit D3)", () => {
  it("clean EOF tanpa sentinel: klien OpenAI tetap dapat [DONE] sekali", async () => {
    const out = await run(FORMATS.CLAUDE, FORMATS.OPENAI, CLAUDE_SSE);
    expect(out).toContain('"content":"hi"');
    expect(count(out)).toBe(1);
    expect(out.endsWith("data: [DONE]\n\n")).toBe(true);
  });

  it("upstream kirim sentinel: tetap tepat satu [DONE]", async () => {
    const chunk = JSON.stringify({
      id: "chatcmpl-1", object: "chat.completion.chunk", created: 1700000000, model: "m",
      choices: [{ index: 0, delta: { content: "hi" }, finish_reason: "stop" }],
    });
    const out = await run(FORMATS.OPENAI, FORMATS.OPENAI, `data: ${chunk}\n\ndata: [DONE]\n\n`);
    expect(count(out)).toBe(1);
  });

  it("sentinel tanpa newline di ekor: tetap tepat satu [DONE] terbingkai", async () => {
    const chunk = JSON.stringify({
      id: "chatcmpl-1", object: "chat.completion.chunk", created: 1700000000, model: "m",
      choices: [{ index: 0, delta: { content: "hi" }, finish_reason: "stop" }],
    });
    const out = await run(FORMATS.OPENAI, FORMATS.OPENAI, `data: ${chunk}\n\ndata: [DONE]`);
    expect(count(out)).toBe(1);
    expect(out.endsWith("data: [DONE]\n\n")).toBe(true);
  });

  it("klien Claude tidak menerima [DONE]", async () => {
    const chunk = JSON.stringify({
      id: "chatcmpl-1", object: "chat.completion.chunk", created: 1700000000, model: "m",
      choices: [{ index: 0, delta: { content: "hi" }, finish_reason: "stop" }],
    });
    const out = await run(FORMATS.OPENAI, FORMATS.CLAUDE, `data: ${chunk}\n\n`);
    expect(count(out)).toBe(0);
  });
});
