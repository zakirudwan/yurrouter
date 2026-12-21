// finish_reason normalization: when a turn actually emitted tool calls but
// the upstream finish says "stop"/"end_turn", clients that key off the
// finish reason never run the tools. Normalize ONLY that case — length,
// content_filter and refusal finishes are never overwritten, and a turn
// without tool calls keeps "stop"/"end_turn".
import { describe, expect, it } from "vitest";
import { createPassthroughStreamWithLogger } from "../../open-sse/utils/stream.js";

async function runPassthrough(chunks) {
  const sse = chunks.map((c) => `data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`).join("")
    + "data: [DONE]\n\n";
  const stream = createPassthroughStreamWithLogger("openai", null, "m", "c1", null, null, null, null);
  const writer = stream.writable.getWriter();
  const readPromise = (async () => {
    const reader = stream.readable.getReader();
    const decoder = new TextDecoder();
    let out = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      out += decoder.decode(value, { stream: true });
    }
    return out;
  })();
  await writer.write(new TextEncoder().encode(sse));
  await writer.close();
  return readPromise;
}

const chunk = (choices, extra = {}) => ({
  id: "chatcmpl-x",
  object: "chat.completion.chunk",
  created: 1700000000,
  model: "m",
  choices,
  ...extra,
});
const toolDelta = (index = 0) => ({
  index,
  delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "Read", arguments: "{}" } }] },
  finish_reason: null,
});
const finishChunk = (finishReason, index = 0, extra = {}) => chunk(
  [{ index, delta: {}, finish_reason: finishReason }],
  { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }, ...extra },
);
const parsedChunks = (out) => out.split("\n")
  .filter((l) => l.startsWith("data: ") && l.slice(6).trim() !== "[DONE]")
  .map((l) => JSON.parse(l.slice(6)));
const finishes = (out) => parsedChunks(out)
  .flatMap((c) => (c.choices || []).filter((ch) => ch.finish_reason)
    .map((ch) => ({ index: ch.index ?? 0, finish_reason: ch.finish_reason })));

describe("passthrough finish_reason normalization", () => {
  it("tool delta in an earlier chunk, finish stop -> tool_calls", async () => {
    const out = await runPassthrough([chunk([toolDelta()]), finishChunk("stop")]);
    expect(finishes(out)).toEqual([{ index: 0, finish_reason: "tool_calls" }]);
    expect(out).toContain("data: [DONE]");
  });

  it("tool_calls and finish stop in the same chunk -> tool_calls", async () => {
    const same = chunk([{
      index: 0,
      delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "Read", arguments: "{}" } }] },
      finish_reason: "stop",
    }], { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } });
    const out = await runPassthrough([same]);
    expect(finishes(out)).toEqual([{ index: 0, finish_reason: "tool_calls" }]);
  });

  it("text only, finish stop stays stop and usage survives", async () => {
    const out = await runPassthrough([
      chunk([{ index: 0, delta: { role: "assistant", content: "hi" }, finish_reason: null }]),
      finishChunk("stop"),
    ]);
    expect(finishes(out)).toEqual([{ index: 0, finish_reason: "stop" }]);
    const last = parsedChunks(out).at(-1);
    expect(last.usage.prompt_tokens).toBeGreaterThan(0);
    expect(out).toContain("data: [DONE]");
  });

  it("tool calls with finish length stays length", async () => {
    const out = await runPassthrough([chunk([toolDelta()]), finishChunk("length")]);
    expect(finishes(out)).toEqual([{ index: 0, finish_reason: "length" }]);
  });

  it("tool calls with finish content_filter stays content_filter", async () => {
    const out = await runPassthrough([chunk([toolDelta()]), finishChunk("content_filter")]);
    expect(finishes(out)).toEqual([{ index: 0, finish_reason: "content_filter" }]);
  });

  it("empty tool_calls array with finish stop stays stop", async () => {
    const out = await runPassthrough([
      chunk([{ index: 0, delta: { content: "hi", tool_calls: [] }, finish_reason: null }]),
      finishChunk("stop"),
    ]);
    expect(finishes(out)).toEqual([{ index: 0, finish_reason: "stop" }]);
  });

  it("multi-choice: only the choice that emitted tools is normalized", async () => {
    const out = await runPassthrough([
      chunk([
        { index: 0, delta: { content: "hi" }, finish_reason: null },
        toolDelta(1),
      ]),
      chunk([
        { index: 0, delta: {}, finish_reason: "stop" },
        { index: 1, delta: {}, finish_reason: "stop" },
      ], { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }),
    ]);
    expect(finishes(out)).toEqual([
      { index: 0, finish_reason: "stop" },
      { index: 1, finish_reason: "tool_calls" },
    ]);
  });

  it("unchanged chunks are forwarded verbatim (no re-serialize)", async () => {
    const raw = '{"id":"chatcmpl-x","object":"chat.completion.chunk","created":1700000000,"model":"m","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":null}],"x_custom":  42}';
    const out = await runPassthrough([raw, finishChunk("stop")]);
    expect(out).toContain(`data: ${raw}\n`);
  });
});

import { initState } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { claudeToOpenAIResponse } from "../../open-sse/translator/response/claude-to-openai.js";
import { openaiToClaudeResponse } from "../../open-sse/translator/response/openai-to-claude.js";
import { commandCodeToOpenAIResponse } from "../../open-sse/translator/response/commandcode-to-openai.js";
import { parseSSEToOpenAIResponse } from "../../open-sse/handlers/chatCore/sseToJsonHandler.js";

function feedClaude(events) {
  const state = initState(FORMATS.CLAUDE);
  const out = [];
  for (const e of events) {
    const r = claudeToOpenAIResponse(e, state);
    if (r) out.push(...r);
  }
  return out;
}
const claudeStart = { type: "message_start", message: { id: "msg_1", model: "claude-x", usage: { input_tokens: 3 } } };
const claudeTool = {
  type: "content_block_start", index: 0,
  content_block: { type: "tool_use", id: "toolu_1", name: "Read", input: {} },
};
const claudeText = { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } };
const claudeDeltaText = { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } };
const claudeFinish = (stopReason) => ({
  type: "message_delta",
  delta: { stop_reason: stopReason },
  usage: { output_tokens: 2 },
});
const lastFinish = (chunks) => chunks.filter((c) => c.choices?.[0]?.finish_reason).at(-1)?.choices[0].finish_reason;

describe("claude-to-openai finish normalization", () => {
  it("tool_use block + end_turn -> tool_calls", () => {
    const out = feedClaude([claudeStart, claudeTool, claudeFinish("end_turn")]);
    expect(lastFinish(out)).toBe("tool_calls");
  });

  it("text only + end_turn -> stop", () => {
    const out = feedClaude([claudeStart, claudeText, claudeDeltaText, claudeFinish("end_turn")]);
    expect(lastFinish(out)).toBe("stop");
  });

  it("tool_use + max_tokens -> length (never overwritten)", () => {
    const out = feedClaude([claudeStart, claudeTool, claudeFinish("max_tokens")]);
    expect(lastFinish(out)).toBe("length");
  });

  it("tool_use + refusal -> content_filter (never overwritten)", () => {
    const out = feedClaude([claudeStart, claudeTool, claudeFinish("refusal")]);
    expect(lastFinish(out)).toBe("content_filter");
  });
});

function feedOpenAI(chunks) {
  const state = initState(FORMATS.OPENAI);
  const out = [];
  for (const c of chunks) {
    const r = openaiToClaudeResponse(c, state);
    if (r) out.push(...r);
  }
  return out;
}
const openaiChunk = (delta, finishReason = null) => ({
  id: "chatcmpl-x", model: "m",
  choices: [{ index: 0, delta, finish_reason: finishReason }],
});
const stopReasonOf = (events) => events.find((e) => e.type === "message_delta")?.delta?.stop_reason;

describe("openai-to-claude finish normalization", () => {
  it("tool_calls delta + finish stop -> tool_use", () => {
    const out = feedOpenAI([
      openaiChunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "Read", arguments: "{}" } }] }),
      openaiChunk({}, "stop"),
    ]);
    expect(stopReasonOf(out)).toBe("tool_use");
  });

  it("tool_calls and finish stop in the same chunk -> tool_use", () => {
    const out = feedOpenAI([
      openaiChunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "Read", arguments: "{}" } }] }, "stop"),
    ]);
    expect(stopReasonOf(out)).toBe("tool_use");
  });

  it("text only + finish stop -> end_turn", () => {
    const out = feedOpenAI([
      openaiChunk({ role: "assistant", content: "hi" }),
      openaiChunk({}, "stop"),
    ]);
    expect(stopReasonOf(out)).toBe("end_turn");
  });

  it("tool_calls + finish length -> max_tokens (never overwritten)", () => {
    const out = feedOpenAI([
      openaiChunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "Read", arguments: "{}" } }] }),
      openaiChunk({}, "length"),
    ]);
    expect(stopReasonOf(out)).toBe("max_tokens");
  });
});

function feedCommandCode(events) {
  const state = {};
  const out = [];
  for (const e of events) {
    const r = commandCodeToOpenAIResponse(JSON.stringify(e), state);
    if (r) out.push(...r);
  }
  return out;
}

describe("commandcode-to-openai finish normalization", () => {
  it("tool call + finish-step stop -> tool_calls", () => {
    const out = feedCommandCode([
      { type: "tool-input-start", id: "call_1", toolName: "Read" },
      { type: "tool-input-delta", id: "call_1", delta: "{}" },
      { type: "finish-step", finishReason: "stop", usage: { inputTokens: 3, outputTokens: 2 } },
      { type: "finish" },
    ]);
    expect(lastFinish(out)).toBe("tool_calls");
  });

  it("text only + finish-step stop -> stop", () => {
    const out = feedCommandCode([
      { type: "text-delta", text: "hi" },
      { type: "finish-step", finishReason: "stop", usage: { inputTokens: 3, outputTokens: 2 } },
      { type: "finish" },
    ]);
    expect(lastFinish(out)).toBe("stop");
  });

  it("tool call + finish-step length -> length (never overwritten)", () => {
    const out = feedCommandCode([
      { type: "tool-call", toolCallId: "call_1", toolName: "Read", input: {} },
      { type: "finish-step", finishReason: "length", usage: { inputTokens: 3, outputTokens: 2 } },
      { type: "finish" },
    ]);
    expect(lastFinish(out)).toBe("length");
  });

  // Multi-step: the tool belonged to an earlier step that already finished
  // as tool-calls (upstream executed it); the final text step must stay
  // "stop" or clients re-execute the old tool call.
  it("multi-step tool step then text step -> stop (no re-execution)", () => {
    const out = feedCommandCode([
      { type: "tool-input-start", id: "call_1", toolName: "Read" },
      { type: "tool-input-delta", id: "call_1", delta: "{}" },
      { type: "finish-step", finishReason: "tool-calls", usage: { inputTokens: 3, outputTokens: 2 } },
      { type: "text-delta", text: "done" },
      { type: "finish-step", finishReason: "stop", usage: { inputTokens: 5, outputTokens: 1 } },
      { type: "finish" },
    ]);
    expect(lastFinish(out)).toBe("stop");
  });

  it("tool emitted after the last finish-step + finish stop -> tool_calls", () => {
    const out = feedCommandCode([
      { type: "text-delta", text: "checking" },
      { type: "finish-step", finishReason: "stop", usage: { inputTokens: 3, outputTokens: 2 } },
      { type: "tool-call", toolCallId: "call_1", toolName: "Read", input: {} },
      { type: "finish", finishReason: "stop" },
    ]);
    expect(lastFinish(out)).toBe("tool_calls");
  });

  it("consolidated tool-call without any finish-step + finish stop -> tool_calls", () => {
    const out = feedCommandCode([
      { type: "tool-call", toolCallId: "call_1", toolName: "Read", input: {} },
      { type: "finish", finishReason: "stop" },
    ]);
    expect(lastFinish(out)).toBe("tool_calls");
  });

  it("multi-step tool step then text step length -> length", () => {
    const out = feedCommandCode([
      { type: "tool-call", toolCallId: "call_1", toolName: "Read", input: {} },
      { type: "finish-step", finishReason: "tool-calls", usage: { inputTokens: 3, outputTokens: 2 } },
      { type: "text-delta", text: "partial" },
      { type: "finish-step", finishReason: "length", usage: { inputTokens: 5, outputTokens: 9 } },
      { type: "finish" },
    ]);
    expect(lastFinish(out)).toBe("length");
  });
});

describe("sseToJson finish normalization", () => {
  const sseOf = (chunks) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";

  it("tool delta + finish stop -> JSON finish_reason tool_calls", () => {
    const parsed = parseSSEToOpenAIResponse(sseOf([
      chunk([toolDelta()]),
      finishChunk("stop"),
    ]), "m");
    expect(parsed.choices[0].finish_reason).toBe("tool_calls");
    expect(parsed.choices[0].message.tool_calls).toHaveLength(1);
  });

  it("text only + finish stop -> stop", () => {
    const parsed = parseSSEToOpenAIResponse(sseOf([
      chunk([{ index: 0, delta: { content: "hi" }, finish_reason: null }]),
      finishChunk("stop"),
    ]), "m");
    expect(parsed.choices[0].finish_reason).toBe("stop");
  });

  it("tool delta + finish length -> length (never overwritten)", () => {
    const parsed = parseSSEToOpenAIResponse(sseOf([
      chunk([toolDelta()]),
      finishChunk("length"),
    ]), "m");
    expect(parsed.choices[0].finish_reason).toBe("length");
  });
});
