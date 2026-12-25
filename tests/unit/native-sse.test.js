// R6: port framing/parsing SSE ke Rust (rust/yur-native/src/sse.rs)
// dengan fallback JS identik src/lib/yur/sseNative.js.
//
// Ter-wire tahap 1 (17 Des 2026): streamHelpers.formatSSE ->
// sseNative.formatSse, parseSseText terdelegasi native; gerbang
// YUR_NATIVE_SSE=0 / native throw -> fallback dibuktikan di
// describe wiring bawah. Tes ini membuktikan fallback lawan
// implementasi asli open-sse
// (streamHelpers, sse, sseConstants, responsesStreamHelpers,
// qoder, emptyFailover, reasoning) dan korpus yang sama dengan
// tes Rust di sse.rs. Bila binary .node sudah memuat fungsi SSE
// (sesudah wiring `pub mod sse;`), kaki native di bawah ikut
// membandingkan korpus inti; sebelum itu kaki native di-skip
// secara eksplisit, bukan dianggap lolos.
//
//   npx vitest run unit/native-sse.test.js \
//     --config vitest.config.js --root tests
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as sse from "../../src/lib/yur/sseNative.js";
import {
  parseSSELine,
  formatSSE,
  hasValuableContent,
  fixInvalidId,
  ensureStreamToolCallIds,
  buildStreamErrorBytes,
} from "../../open-sse/utils/streamHelpers.js";
import { sseChunk, chatChunkSse } from "../../open-sse/utils/sse.js";
import {
  SSE_DONE,
  SSE_HEADERS,
  SSE_HEADERS_NO_BUFFER,
  SSE_HEADERS_CORS,
} from "../../open-sse/utils/sseConstants.js";
import {
  getOpenAIResponsesEventName,
  isOpenAIResponsesTerminalEvent,
} from "../../open-sse/utils/responsesStreamHelpers.js";
import {
  canonicalizeQoderUsage,
  createQoderSseCoalescer,
} from "../../open-sse/shared/qoder/sse.js";
import {
  deltaHasClientContent,
  inspectSSELine,
  scanSSEBuffer,
  isNoRetryFinish,
} from "../../open-sse/services/emptyFailover.js";
import {
  extractReasoningText,
  liftReasoningAliases,
} from "../../open-sse/translator/concerns/reasoning.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const triple =
  process.platform === "linux"
    ? `linux-${process.arch}-gnu`
    : `${process.platform}-${process.arch}`;
const localBinary = path.join(repoRoot, "rust/yur-native", `yur-native.${triple}.node`);
let addon = null;
if (existsSync(localBinary)) {
  try {
    const require = createRequire(import.meta.url);
    const loaded = require(localBinary);
    if (typeof loaded.feedSseChunkJson === "function") addon = loaded;
  } catch {
    addon = null;
  }
}

describe("sseNative: konstanta & framing lawan asli", () => {
  it("SSE_DONE dan header identik", () => {
    expect(sse.SSE_DONE).toBe(SSE_DONE);
    expect(sse.sseHeaders("default")).toEqual(SSE_HEADERS);
    expect(sse.sseHeaders("noBuffer")).toEqual(SSE_HEADERS_NO_BUFFER);
    expect(sse.sseHeaders("cors")).toEqual(SSE_HEADERS_CORS);
    expect(Object.keys(sse.sseHeaders("cors"))).toEqual(Object.keys(SSE_HEADERS_CORS));
  });

  it("sseChunk/chatChunkSse identik", () => {
    for (const data of [{ a: 1 }, [1, 2], "teks", 42, null, { "2": "b", "1": "a" }]) {
      expect(sse.sseChunk(data)).toBe(sseChunk(data));
    }
    const args = {
      id: "chatcmpl-1",
      created: 123,
      model: "m",
      delta: { content: "hi" },
      finishReason: null,
    };
    expect(sse.chatChunkSse(args)).toBe(chatChunkSse(args));
    expect(sse.chatChunkSse({ ...args, finishReason: "stop" })).toBe(
      chatChunkSse({ ...args, finishReason: "stop" }),
    );
  });

  it("serializer spec: event/id/retry/komentar/data multi-line", () => {
    expect(
      sse.frameSseEvent({
        event: "update",
        data: "line1\nline2",
        id: "42",
        retryMs: 3000,
        comments: ["ping"],
      }),
    ).toBe(": ping\nevent: update\nid: 42\nretry: 3000\ndata: line1\ndata: line2\n\n");
    expect(sse.frameSseEvent({ data: "" })).toBe("data:\n\n");
    expect(sse.frameSseEvent({ event: "message", data: "x\n" })).toBe("data: x\ndata:\n\n");
    expect(sse.frameSseEvent({ event: "a\r\nb\0c", data: "x", id: "" })).toBe(
      "event: abc\nid: \ndata: x\n\n",
    );
    expect(sse.frameComment("a\n\nb")).toBe(": a\n:\n: b\n");
    expect(sse.frameHeartbeat("ping")).toBe(": ping\n\n");
    expect(sse.frameRetry(1500.9)).toBe("retry: 1500\n\n");
    expect(sse.frameRetry(-1)).toBe("");
    expect(sse.normalizeDataPrefix("data:{}")).toBe("data: {}");
    expect(sse.normalizeDataPrefix("data: {}")).toBe("data: {}");
    expect(sse.stripFrameNewlines("a\r\nb\nc\rd")).toBe("abc\rd");
  });
});

describe("sseNative: parseSseLine lawan parseSSELine asli", () => {
  const lines = [
    "",
    "event: x",
    ": ping",
    "data: [DONE]",
    "data:[DONE]",
    'data: {"a":1}',
    'datax{"a":1}',
    'delta: {"a":1}',
    "data:",
    "data: ",
    "data: rusak",
    "data: [1,2]",
    'data: "teks"',
    "data: 42",
    "data: null",
  ];
  it("klasifikasi sama untuk format standar", () => {
    for (const line of lines) {
      const expected = parseSSELine(line);
      const actual = sse.parseSseLine(line);
      if (expected === null && line === "data: null") {
        // JSON.parse("null") === null: asli tidak bisa membedakan
        // dari gagal parse; klasifikasi kita lebih presisi.
        expect(actual).toEqual({ kind: "json", value: null });
      } else if (expected === null) {
        expect(actual.kind, line).toBe("null");
      } else if (expected.done) {
        expect(actual.kind, line).toBe("done");
      } else {
        expect(actual.kind, line).toBe("json");
        expect(actual.value, line).toEqual(expected);
      }
    }
    expect(sse.parseSseLine("data: rusak").warn).toBe(true);
    expect(sse.parseSseLine(`data: ${"x".repeat(1000)}`).warn).toBe(false);
    expect(sse.parseSseLine(`data: ${"x".repeat(999)}`).warn).toBe(true);
  });

  it("format ollama NDJSON sama", () => {
    for (const line of ['{"done":true}', 'data: {"a":1}', "[DONE]", "{rusak", ""]) {
      const expected = parseSSELine(line, "ollama");
      const actual = sse.parseSseLine(line, "ollama");
      if (expected === null) expect(actual.kind, line).toBe("null");
      else expect(actual.value, line).toEqual(expected);
    }
  });

  it("field line & deteksi DONE", () => {
    expect(sse.parseSseFieldLine("")).toEqual({ kind: "blank" });
    expect(sse.parseSseFieldLine(": ping")).toEqual({ kind: "comment", comment: "ping" });
    expect(sse.parseSseFieldLine("data:  x")).toEqual({
      kind: "field",
      field: "data",
      value: " x",
    });
    expect(sse.parseSseFieldLine("data")).toEqual({ kind: "field", field: "data", value: "" });
    expect(sse.isDoneDataLine("data: [DONE]")).toBe(true);
    expect(sse.isDoneDataLine("data: [DONE] extra")).toBe(false);
    expect(sse.isExactDoneLine("data: [DONE]")).toBe(true);
    expect(sse.isExactDoneLine("data:[DONE]")).toBe(false);
  });
});

describe("sseNative: parser spec WHATWG", () => {
  it("dispatch, id persisten, data multi-line", () => {
    expect(sse.parseSseText("id: 1\ndata: hello\n\ndata: world\n\n")).toEqual([
      { kind: "id", id: "1" },
      { kind: "event", event: "message", data: "hello", id: "1", retryMs: null },
      { kind: "event", event: "message", data: "world", id: "1", retryMs: null },
    ]);
    expect(sse.parseSseText("event: upd\ndata: a\ndata: b\ndata:\n\n")).toEqual([
      { kind: "event", event: "upd", data: "a\nb\n", id: "", retryMs: null },
    ]);
    expect(sse.parseSseText("data:\n\n")).toHaveLength(1);
    expect(sse.parseSseText("event: x\n\n")).toHaveLength(0);
    expect(sse.parseSseText(": ping\nfoo: bar\ndata: x\n\n")).toEqual([
      { kind: "comment", comment: "ping" },
      { kind: "unknown", field: "foo", value: "bar" },
      { kind: "event", event: "message", data: "x", id: "", retryMs: null },
    ]);
    expect(sse.parseSseText("id: a\0b\nretry: 12x\nretry: 2500\ndata: x\n\n")).toEqual([
      { kind: "retry", retryMs: 2500 },
      { kind: "event", event: "message", data: "x", id: "", retryMs: 2500 },
    ]);
  });

  it("CRLF/CR/BOM dan chunk terbelah di semua posisi", () => {
    expect(sse.parseSseText("data: a\r\n\r\n")).toHaveLength(1);
    expect(sse.parseSseText("data: a\r\r")).toHaveLength(1);
    expect(sse.parseSseText("\uFEFFdata: x\n\n")).toHaveLength(1);
    const whole = "event: upd\r\ndata: {\"a\":1}\r\n\r\ndata: [DONE]\n\n";
    const expected = sse.parseSseText(whole);
    for (let split = 0; split <= whole.length; split += 1) {
      const fed = sse.feedSseChunk(sse.createSseParserState(), whole.slice(0, split));
      const fed2 = sse.feedSseChunk(fed.state, whole.slice(split));
      const flushed = sse.flushSseParser(fed2.state);
      expect([...fed.records, ...fed2.records, ...flushed.records], `split ${split}`).toEqual(
        expected,
      );
    }
    const fed = sse.feedSseChunk(sse.createSseParserState(), "data: x\r");
    const flushed = sse.flushSseParser(fed.state);
    expect(flushed.records).toHaveLength(0);
    expect(flushed.discardedData).toBe("x\n");
  });

  it("round-trip frame serializer", () => {
    const frame = sse.frameSseEvent({
      event: "update",
      data: "{\"a\":1}\nbaris kedua",
      id: "7",
      retryMs: 1000,
      comments: ["ping"],
    });
    expect(sse.parseSseText(frame)).toEqual([
      { kind: "comment", comment: "ping" },
      { kind: "id", id: "7" },
      { kind: "retry", retryMs: 1000 },
      {
        kind: "event",
        event: "update",
        data: "{\"a\":1}\nbaris kedua",
        id: "7",
        retryMs: 1000,
      },
    ]);
  });
});

describe("sseNative: mode repo/trae/perplexity/blok", () => {
  it("split buffer parsial gaya repo", () => {
    expect(sse.splitCompleteLines("a\nb\npar")).toEqual({ lines: ["a", "b"], rest: "par" });
    expect(sse.splitCompleteLines("a\r\nb\r\n")).toEqual({ lines: ["a\r", "b\r"], rest: "" });
    expect(sse.splitCompleteBlocks("a\n\nb\n\npar")).toEqual({
      blocks: ["a", "b"],
      rest: "par",
    });
    expect(sse.splitCompleteBlocks("a\r\n\r\nb")).toEqual({ blocks: [], rest: "a\r\n\r\nb" });
  });

  it("mode baris repo: capture event, done, hitungan", () => {
    const { state, records } = sse.feedRepoChunk(
      sse.createRepoLineState(),
      "event: response.created\ndata: {\"type\":\"response.created\"}\n\ndata: [DONE]\npar",
      "openai-responses",
    );
    expect(records.map((r) => r.kind)).toEqual(["event", "data", "blank", "done"]);
    expect(records[1].eventName).toBe("response.created");
    expect(state.doneSent).toBe(true);
    expect(state.buffer).toBe("par");
    expect(state.eventCounts).toEqual([["response.created", 1]]);
  });

  it("trae: _raw dan event dibersihkan baris kosong", () => {
    const { records } = sse.feedTraeChunk(
      sse.createTraeState(),
      "event: msg\ndata: {\"a\":1}\ndata: mentah\n\ndata: {\"b\":2}\npar",
    );
    expect(records).toEqual([
      { event: "msg", data: { a: 1 } },
      { event: "msg", data: { _raw: "mentah" } },
      { event: null, data: { b: 2 } },
    ]);
  });

  it("perplexity: multi-line, DONE, end_of_stream, flush", () => {
    const fed = sse.feedPerplexityChunk(
      sse.createPerplexityState(),
      "data: {\"a\":\ndata: 1}\n\ndata: [DONE]\n\n",
    );
    expect(fed.yielded).toEqual([{ a: 1 }]);
    expect(fed.ended).toBe(true);
    const fed2 = sse.feedPerplexityChunk(
      sse.createPerplexityState(),
      "data: {\"a\":1}\n\nevent: end_of_stream\n",
    );
    expect(fed2.ended).toBe(true);
    const fed3 = sse.feedPerplexityChunk(sse.createPerplexityState(), "data: {\"a\":1}");
    expect(sse.flushPerplexity(fed3.state).yielded).toEqual([{ a: 1 }]);
  });

  it("regex blok termasuk \\s* melintasi baris", () => {
    expect(
      sse.parseBlockEventData("event: response.created\ndata: {\"a\":1}\ndata: {\"b\":2}"),
    ).toEqual({ event: "response.created", data: { a: 1 } });
    expect(sse.parseBlockEventData("data: {\"a\":1}")).toBeNull();
    expect(sse.matchBlockField("data:\n{\"a\":1}", "data")).toBe("{\"a\":1}");
    expect(sse.matchBlockField("event:\ndata: {}", "event")).toBe("data: {}");
    expect(sse.matchBlockField("data:  ", "data")).toBe(" ");
    expect(sse.matchBlockField("data:\n\n", "data")).toBeNull();
    // Lawan regex asli untuk korpus yang sama.
    for (const block of [
      "event: x\r\ndata: {}\r\n",
      "data:\r\n{\"a\":1}",
      "data: \n{\"a\":1}",
      "event:\ndata: {}",
      "data:  ",
      "x\ndata: {\"a\":1}",
    ]) {
      for (const field of ["event", "data"]) {
        const expected = block.match(new RegExp(`^${field}:\\s*(.+)$`, "m"))?.[1] ?? null;
        expect(sse.matchBlockField(block, field), `${field} ${JSON.stringify(block)}`).toBe(
          expected,
        );
      }
    }
    expect(sse.parseCodexImageBlock("event: a\ndata: {\"x\":\ndata: 1}\nevent: b")).toEqual({
      event: "b",
      dataText: "{\"x\":1}",
    });
  });
});

describe("sseNative: formatSse lawan formatSSE asli", () => {
  const cases = [
    [null, null],
    [undefined, null],
    [{ done: true }, null],
    [{ done: 0, a: 1 }, null],
    [
      { event: "response.completed", data: { type: "response.completed", usage: null } },
      "openai-responses",
    ],
    [{ type: "message_stop" }, "claude"],
    [{ type: "message_stop" }, "openai"],
    [{ usage: { prompt_tokens: 1, perf_metrics: null }, response: { usage: null, id: "r" } }, null],
    [{ usage: { perf_metrics: { x: 1 } } }, null],
    [[1, 2], null],
    ["teks", null],
    [{ choices: [{ delta: { content: "hi" } }] }, "openai"],
  ];
  it("frame identik", () => {
    for (const [data, format] of cases) {
      expect(sse.formatSse(data, format), JSON.stringify(data)).toBe(formatSSE(data, format));
    }
  });

  it("cleanUsagePayload shallow: payload function tidak throw, identitas terjaga", () => {
    const fn = () => 1;
    // structuredClone melempar DataCloneError untuk function; jalur
    // lama shallow membiarkannya dan JSON.stringify membuangnya.
    const payload = { id: "x", fn, usage: { prompt_tokens: 1, perf_metrics: null } };
    expect(() => sse.formatSse(payload)).not.toThrow();
    expect(sse.formatSse(payload)).toBe('data: {"id":"x","usage":{"prompt_tokens":1}}\n\n');
    expect(sse.formatSse({ fn, usage: null })).toBe("data: {}\n\n");
    expect(sse.formatSse({ event: "response.completed", data: { fn, usage: null } }))
      .toBe("event: response.completed\ndata: {}\n\n");
    // Tanpa perubahan: objek yang sama dikembalikan (bukan clone).
    const untouched = { choices: [{ delta: { content: "hi" } }], fn };
    expect(sse.cleanUsagePayload(untouched)).toBe(untouched);
    const nested = { response: { id: "r", fn } };
    expect(sse.cleanUsagePayload(nested)).toBe(nested);
    // Berubah: salinan dangkal, input tidak dimutasi, fn tetap ada.
    const cleaned = sse.cleanUsagePayload(payload);
    expect(cleaned).not.toBe(payload);
    expect(cleaned.fn).toBe(fn);
    expect(payload.usage.perf_metrics).toBeNull();
  });

  it("frame error identik byte buildStreamErrorBytes", () => {
    const decoder = new TextDecoder();
    for (const [status, message, format] of [
      [500, "boom", "claude"],
      [500, "boom", "openai"],
      [429, null, "openai"],
      [418, "", "openai"],
    ]) {
      expect(sse.buildStreamErrorFrame(status, message, format)).toBe(
        decoder.decode(buildStreamErrorBytes(status, message, format)),
      );
    }
  });

  it("responses helpers lawan asli", () => {
    const chunks = [
      { type: "response.completed" },
      { type: "response.created", response: { status: "in_progress" } },
      { response: { status: "failed" } },
      {},
    ];
    for (const chunk of chunks) {
      for (const eventName of [null, "", "response.created"]) {
        expect(sse.responsesEventName(eventName, chunk)).toBe(
          getOpenAIResponsesEventName(eventName, chunk),
        );
        expect(sse.isResponsesTerminalEvent(eventName, chunk)).toBe(
          isOpenAIResponsesTerminalEvent(eventName, chunk),
        );
      }
    }
    expect(sse.formatIncompleteResponsesFailure(1700000000000)).toContain(
      '"id":"resp_1700000000000"',
    );
  });
});

describe("sseNative: inspeksi chunk lawan asli", () => {
  it("hasValuableContent", () => {
    const cases = [
      [{ choices: [{ delta: { content: "hi" } }] }, "openai"],
      [{ choices: [{ delta: { content: "" } }] }, "openai"],
      [{ choices: [{ delta: {}, finish_reason: "stop" }] }, "openai"],
      [{ choices: [{ delta: { role: "assistant" } }] }, "openai"],
      [{}, "openai"],
      [{ type: "content_block_delta", delta: { type: "text_delta", text: "" } }, "claude"],
      [{ type: "content_block_delta", delta: { type: "text_delta", text: "hi" } }, "claude"],
      [{ type: "message_start" }, "claude"],
      [{}, "gemini"],
    ];
    for (const [chunk, format] of cases) {
      expect(sse.hasValuableContent(chunk, format)).toBe(
        Boolean(hasValuableContent(chunk, format)),
      );
    }
  });

  it("fixInvalidId (now sebagai parameter)", () => {
    const now = 1700000000000;
    for (const chunk of [
      { id: "chat" },
      { id: "abc", extend_fields: { traceId: "t-1" } },
      { id: "chatcmpl-123456" },
      { id: 12345 },
      {},
    ]) {
      const expected = structuredClone(chunk);
      const expectedChanged = fixInvalidId(expected, now);
      // Asli memakai Date.now() untuk fallback tanpa extend_fields;
      // hanya kasus itu yang dibandingkan bentuknya, bukan nilainya.
      const actual = sse.fixInvalidId(chunk, now);
      expect(actual.changed).toBe(expectedChanged);
      if (chunk.extend_fields || !expectedChanged) {
        expect(actual.chunk).toEqual(expected);
      } else {
        expect(actual.chunk.id).toBe(`chatcmpl-${now.toString(36)}`);
      }
    }
  });

  it("ensureStreamToolCallIds mint/ingat/pakai ulang", () => {
    const chunk = {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, function: { name: "f" } },
              { index: 1, id: "call_x" },
            ],
          },
        },
      ],
    };
    const actual = sse.ensureStreamToolCallIds(chunk, {}, 99);
    expect(actual.changed).toBe(true);
    expect(actual.chunk.choices[0].delta.tool_calls[0].id).toBe("call_0_99");
    expect(actual.seenToolCallIds).toEqual({ 0: "call_0_99", 1: "call_x" });
    const again = sse.ensureStreamToolCallIds(
      { choices: [{ delta: { tool_calls: [{ index: 0 }] } }] },
      actual.seenToolCallIds,
      100,
    );
    expect(again.chunk.choices[0].delta.tool_calls[0].id).toBe("call_0_99");
    // Bentuk sama dengan asli (selain nilai Date.now() di id mint).
    const expectedChunk = structuredClone(chunk);
    const seen = new Map();
    expect(ensureStreamToolCallIds(expectedChunk, seen)).toBe(true);
    expect(expectedChunk.choices[0].delta.tool_calls[1].id).toBe("call_x");
    expect(seen.get(1)).toBe("call_x");
  });

  it("reasoning extract/lift lawan asli", () => {
    const deltas = [
      { reasoning_content: "a", reasoning: "b" },
      { reasoning: "b" },
      { reasoning_details: [{ text: "x" }, { content: "y" }, "z", {}] },
      { content: [{ type: "thinking", thinking: "t1" }, { type: "text", text: "hi" }] },
      {},
      null,
    ];
    for (const delta of deltas) {
      expect(sse.extractReasoningText(delta)).toBe(extractReasoningText(delta));
      const expected = liftReasoningAliases(structuredClone(delta));
      const actual = sse.liftReasoningAliases(delta);
      expect(actual.delta).toEqual(expected);
      expect(actual.changed).toBe(expected !== delta && JSON.stringify(expected) !== JSON.stringify(delta));
    }
  });
});

describe("sseNative: emptyFailover lawan asli", () => {
  it("deltaHasClientContent & inspectSSELine & scanSSEBuffer", () => {
    const deltas = [
      { content: "hi" },
      { content: [{ type: "text" }] },
      { tool_calls: [{}] },
      { role: "assistant" },
      { reasoning_content: "think" },
      null,
    ];
    for (const delta of deltas) {
      expect(sse.deltaHasClientContent(delta)).toBe(deltaHasClientContent(delta));
    }
    const lines = [
      'data: {"choices":[{"delta":{"content":"hi"}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"content_filter"}]}',
      "data: [DONE]",
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}',
      'data: {"type":"message_delta","delta":{"stop_reason":"refusal"}}',
      'data: {"type":"response.output_text.delta","delta":"hi"}',
      'data: {"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}',
      'data: {"type":"response.completed"}',
      "event: ping",
      "",
    ];
    for (const line of lines) {
      expect(sse.inspectSseLine(line), line).toEqual(inspectSSELine(line));
    }
    const text =
      'data: {"choices":[{"delta":{}}]}\ndata: {"choices":[{"delta":{"content":"hi"}}]}';
    const expected = scanSSEBuffer(text, { sawContent: false, finishReason: null });
    const actual = sse.scanSseBuffer(text, sse.createScanSseState());
    expect(actual.sawContent).toBe(expected.sawContent);
    expect(actual.finishReason).toBe(expected.finishReason);
    expect(actual.pending).toBe(expected.pending);
    expect(sse.isNoRetryFinish("Content_Filter")).toBe(isNoRetryFinish("Content_Filter"));
    expect(sse.isNoRetryFinish("stop")).toBe(isNoRetryFinish("stop"));
    expect(sse.isNoRetryFinish(null)).toBe(isNoRetryFinish(null));
  });
});

describe("sseNative: qoder lawan asli", () => {
  it("canonicalizeQoderUsage", () => {
    const usages = [
      { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3 },
      {},
      null,
      { input_tokens: null },
      { prompt_tokens: "12", completion_tokens: 2, total_tokens: 99 },
      {
        prompt_tokens: 1,
        completion_tokens: 1,
        prompt_tokens_details: { cached_tokens: 4, lain: true },
        completion_tokens_details: { reasoning_tokens: 7 },
      },
    ];
    for (const usage of usages) {
      expect(sse.canonicalizeQoderUsage(usage)).toEqual(canonicalizeQoderUsage(usage));
    }
  });

  it("coalescer: konten -> finish kosong -> usage-only -> DONE", () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const frames = [];
    const controller = {
      enqueue(bytes) {
        frames.push(decoder.decode(bytes));
      },
    };
    const coalescer = createQoderSseCoalescer({
      model: "qoder-model",
      encoder,
      sseDone: SSE_DONE,
    });
    const inners = [
      '{"id":"q1","created":10,"model":"qm","choices":[{"delta":{"content":"hi"}}]}',
      '{"choices":[{"delta":{},"finish_reason":"stop"}]}',
      '{"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}',
    ];
    let state = sse.createQoderCoalescerState("qoder-model");
    const actualFrames = [];
    for (const inner of inners) {
      coalescer.handleInner(inner, controller);
      const step = sse.qoderHandleInner(state, inner, 1700000000000);
      state = step.state;
      actualFrames.push(...step.frames);
    }
    expect(actualFrames).toEqual(frames);
    expect(state.doneEmitted).toBe(true);
    // Raw/kosong/flush.
    const raw = sse.qoderHandleInner(sse.createQoderCoalescerState("m"), "mentah\nteks", 0);
    expect(raw.frames).toEqual(["data: mentahteks\n\n"]);
    expect(sse.qoderFlush(sse.createQoderCoalescerState("m"), 0).frames).toEqual([SSE_DONE]);
  });
});

describe("sseNative: passthrough & keputusan DONE", () => {
  const options = { nowSec: 1700000000, nowMs: 1700000000000 };
  it("baris bersih, normalisasi, injeksi, skip", () => {
    const line =
      'data: {"id":"chatcmpl-123456","object":"chat.completion.chunk","created":1,"choices":[{"delta":{"content":"hi"}}]}';
    const clean = sse.passthroughLine(line, {}, options);
    expect(clean.action).toBe("forward");
    expect(clean.rewritten).toBe(false);
    expect(clean.output).toBe(line + "\n");
    expect(clean.content).toBe("hi");

    const injected = sse.passthroughLine(
      'data: {"id":"chatcmpl-123456","prompt_filter_results":[],"choices":[{"delta":{"content":"hi","tool_calls":[]},"content_filter_results":[]}]}',
      {},
      options,
    );
    expect(injected.output).toBe(
      'data: {"id":"chatcmpl-123456","choices":[{"delta":{"content":"hi"}}],"object":"chat.completion.chunk","created":1700000000}\n',
    );
    expect(
      sse.passthroughLine('data: {"choices":[{"delta":{"content":""}}]}', {}, options).action,
    ).toBe("skip");
    expect(sse.passthroughLine("data: <html>error</html>", {}, options).action).toBe("skip");
    const done = sse.passthroughLine("data: [DONE]", {}, options);
    expect(done.doneSent).toBe(true);
    expect(done.output).toBe("data: [DONE]\n");
  });

  it("finish + estimasi usage dan lift alias", () => {
    const result = sse.passthroughLine(
      'data: {"id":"chatcmpl-123456","object":"x","created":1,"choices":[{"delta":{},"finish_reason":"stop"}]}',
      {},
      { ...options, estimatedUsage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } },
    );
    expect(result.rewritten).toBe(true);
    expect(result.output).toContain('"usage":{"prompt_tokens":1');
    const lifted = sse.passthroughLine(
      'data: {"id":"chatcmpl-123456","object":"x","created":1,"choices":[{"delta":{"reasoning":"think"}}]}',
      {},
      { ...options, liftAliases: true },
    );
    expect(lifted.reasoning).toBe("think");
    expect(lifted.output).toContain("reasoning_content");
  });

  it("flush tail dan keluarga Gemini", () => {
    expect(sse.passthroughFlush("data: [DONE]", false, "openai").outputs).toEqual([SSE_DONE]);
    expect(sse.passthroughFlush('data:{"a":1}', false, "gemini")).toEqual({
      outputs: ['data: {"a":1}'],
      doneSent: false,
    });
    expect(sse.passthroughFlush("", true, "openai").outputs).toEqual([]);
    expect(sse.shouldReemitDone("openai", "claude", false)).toBe(true);
    expect(sse.shouldReemitDone("claude", "openai", false)).toBe(false);
    expect(sse.shouldFlushDone("openai-responses", "openai-responses", false, true)).toBe(false);
    expect(sse.isDoneSentinelLine("data: [DONE]", "openai")).toBe(true);
    expect(sse.isDoneSentinelLine('data: {"done":true}', "ollama")).toBe(false);
  });
});

describe("sseNative: agregasi SSE -> JSON", () => {
  it("parseSseToOpenaiResponse menggabung content/tool/usage", () => {
    const raw = [
      'data: {"id":"chatcmpl-1","created":10,"model":"m","choices":[{"delta":{"role":"assistant","reasoning":"th"}}]}',
      'data: {"choices":[{"delta":{"content":"Hel"}}]}',
      'data: {"choices":[{"delta":{"content":"lo","tool_calls":[{"index":0,"id":"call_1","function":{"name":"f","arguments":"{\\"a\\":"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":3}}',
      "data: [DONE]",
      "",
    ].join("\n\n");
    expect(sse.parseSseToOpenaiResponse(raw, "fallback", 99000)).toEqual({
      id: "chatcmpl-1",
      object: "chat.completion",
      created: 10,
      model: "m",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "Hello",
            reasoning_content: "th",
            tool_calls: [
              { id: "call_1", type: "function", function: { name: "f", arguments: '{"a":1}' } },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
      usage: { prompt_tokens: 3 },
    });
    expect(
      sse.parseSseToOpenaiResponse('data: {"error":{"message":"boom"}}\n', null, 0),
    ).toEqual({ error: { message: "boom" } });
    expect(sse.parseSseToOpenaiResponse("data: [DONE]\n", null, 0)).toBeNull();
  });

  it("Responses stream -> JSON state", () => {
    let state = sse.createResponsesToJsonState(1700000000);
    state = sse.processResponsesBlock(
      state,
      'event: response.created\ndata: {"response":{"id":"resp_1","created_at":42}}',
    );
    state = sse.processResponsesBlock(
      state,
      'event: response.output_item.done\ndata: {"output_index":1,"item":{"type":"message","content":[]}}',
    );
    state = sse.processResponsesBlock(
      state,
      'event: response.completed\ndata: {"response":{"usage":{"input_tokens":3,"output_tokens":2,"total_tokens":5}}}',
    );
    expect(sse.finalizeResponsesToJson(state, 99, "abc")).toEqual({
      id: "resp_1",
      object: "response",
      created_at: 42,
      status: "completed",
      output: [
        { type: "message", content: [], role: "assistant" },
        { type: "message", content: [] },
      ],
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    });
  });
});

describe("sseNative: decoder UTF-8 lawan TextDecoder", () => {
  it("split di semua posisi byte dan urutan invalid", () => {
    const bytes = new TextEncoder().encode("héllo 😀 dunia");
    for (let split = 0; split <= bytes.length; split += 1) {
      const decoder = new TextDecoder("utf-8", { fatal: false });
      const expected =
        decoder.decode(bytes.slice(0, split), { stream: true }) +
        decoder.decode(bytes.slice(split), { stream: true }) +
        decoder.decode();
      const first = sse.feedUtf8Chunk(sse.createUtf8DecoderState(), bytes.slice(0, split));
      const second = sse.feedUtf8Chunk(first.state, bytes.slice(split));
      const tail = sse.flushUtf8Decoder(second.state);
      expect(first.text + second.text + tail.text, `split ${split}`).toBe(expected);
    }
    for (const invalid of [
      [0xff, 0x61],
      [0xc0, 0xaf],
      [0xed, 0xa0, 0x80],
      [0xe0, 0x80, 0x80],
      [0xf4, 0x90, 0x80, 0x80],
      [0xe2, 0x82],
    ]) {
      const decoder = new TextDecoder("utf-8", { fatal: false });
      const expected =
        decoder.decode(Uint8Array.from(invalid), { stream: true }) + decoder.decode();
      const fed = sse.feedUtf8Chunk(sse.createUtf8DecoderState(), invalid);
      const tail = sse.flushUtf8Decoder(fed.state);
      expect(fed.text + tail.text, invalid.join(",")).toBe(expected);
    }
  });

  it("canonicalJson urutan kunci integer dan duplikat", () => {
    expect(
      sse.canonicalJson('{"b":1,"2":2,"a":3,"10":4,"01":5,"4294967295":6,"4294967294":7,"2":8}'),
    ).toBe('{"2":8,"10":4,"4294967294":7,"b":1,"a":3,"01":5,"4294967295":6}');
    expect(sse.canonicalJson("{rusak")).toBeNull();
  });
});

// Kaki native: hanya jalan bila binary .node sudah memuat fungsi
// SSE (sesudah wiring lib.rs). Sebelum itu skip eksplisit.
describe.skipIf(!addon)("sseNative: paritas native Rust", () => {
  it("feedSseChunkJson sama dengan fallback", () => {
    const text = "event: upd\r\ndata: {\"a\":1}\r\n\r\ndata: [DONE]\n\n";
    const native = JSON.parse(
      addon.feedSseChunkJson(JSON.stringify(sse.createSseParserState()), text),
    );
    const fallback = sse.feedSseChunk(sse.createSseParserState(), text);
    expect(native.records).toEqual(fallback.records);
    expect(native.state).toEqual(fallback.state);
  });

  it("parseSseLineJson dan formatSseJson sama dengan fallback", () => {
    expect(JSON.parse(addon.parseSseLineJson('data: {"a":1}', null))).toEqual(
      sse.parseSseLine('data: {"a":1}'),
    );
    expect(addon.formatSseJson('{"type":"message_stop"}', "claude")).toBe(
      sse.formatSse({ type: "message_stop" }, "claude"),
    );
    expect(addon.canonicalSseJson('{"b":1,"2":2}')).toBe(sse.canonicalJson('{"b":1,"2":2}'));
  });
});

// ─── Wiring tahap 1: flag, throw, caller asli ────────────────────────────
// Addon palsu lewat YUR_NATIVE_PATH (eksklusif di loader) membuktikan
// delegasi parseSseText benar-benar lewat native untuk teks besar
// (>= SSE_NATIVE_MIN_BYTES), flag mematikannya, dan throw native
// jatuh ke fallback — tanpa hook tes di kode produksi. Teks kecil
// dan formatSse sengaja tetap JS (bench native kalah, lihat header
// sseNative.js); caller formatSSE dibuktikan hasil identiknya.
describe("sseNative wiring: YUR_NATIVE_SSE + throw + caller", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const bigText = `data: ${"x".repeat(70000)}\n\n`;

  function fakeAddon(name, body) {
    const file = path.join(tmpdir(), `yur-sse-fake-${name}-${process.pid}.cjs`);
    writeFileSync(
      file,
      `module.exports = { hello: () => "hello from yur-native", ${body} };\n`,
    );
    vi.stubEnv("YUR_NATIVE_PATH", file);
    vi.resetModules();
  }

  it("delegasi native teks besar terbukti; teks kecil + flag=0 fallback", async () => {
    fakeAddon(
      "sentinel",
      `parseSseTextJson: () => JSON.stringify([{ kind: "sentinel" }])`,
    );
    vi.stubEnv("YUR_NATIVE_SSE", "1");
    const mod = await import("../../src/lib/yur/sseNative.js");
    const helpers = await import("../../open-sse/utils/streamHelpers.js");
    expect(mod.isSseNative()).toBe(true);
    expect(bigText.length).toBeGreaterThanOrEqual(mod.SSE_NATIVE_MIN_BYTES);
    expect(mod.parseSseText(bigText)).toEqual([{ kind: "sentinel" }]);
    // Di bawah ambang: JS, sentinel tidak tersentuh.
    expect(mod.parseSseText("data: x\n\n")).toEqual(mod.parseSseTextJs("data: x\n\n"));
    // Caller asli open-sse lewat sseNative.formatSse (jalur JS).
    expect(helpers.formatSSE({ type: "message_stop" }, "claude")).toBe(
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    );

    vi.stubEnv("YUR_NATIVE_SSE", "0");
    // isSseNative menghormati opt-in: nilai selain "1" = fallback.
    expect(mod.isSseNative()).toBe(false);
    expect(mod.sseNativeLoadError()).toMatch(/YUR_NATIVE_SSE=1/);
    expect(mod.parseSseText(bigText)).toEqual(mod.parseSseTextJs(bigText));
    expect(helpers.formatSSE({ a: 1 }, "openai")).toBe('data: {"a":1}\n\n');

    // Flag dicabut: default TETAP fallback (opt-in persis; ambang 64 KiB
    // tetap berlaku hanya bila di-opt-in lewat YUR_NATIVE_SSE=1).
    delete process.env.YUR_NATIVE_SSE;
    expect(mod.SSE_NATIVE_MIN_BYTES).toBe(65536);
    expect(mod.isSseNative()).toBe(false);
    expect(mod.parseSseText(bigText)).toEqual(mod.parseSseTextJs(bigText));
  });

  it("native throw -> fallback JS, hasil identik, tidak bocor", async () => {
    fakeAddon(
      "throw",
      `parseSseTextJson: () => { throw new Error("native meledak"); }`,
    );
    const mod = await import("../../src/lib/yur/sseNative.js");
    const helpers = await import("../../open-sse/utils/streamHelpers.js");
    expect(mod.parseSseText(bigText)).toEqual(mod.parseSseTextJs(bigText));
    expect(helpers.formatSSE({ usage: null, a: 1 }, "openai")).toBe('data: {"a":1}\n\n');
    expect(helpers.formatSSE(null)).toBe("data: null\n\n");
    expect(helpers.formatSSE({ done: true })).toBe("data: [DONE]\n\n");
  });

  it("addon tidak ada -> fallback; surrogate tunggal tidak menyeberang", async () => {
    vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
    vi.resetModules();
    const mod = await import("../../src/lib/yur/sseNative.js");
    expect(mod.isSseNative()).toBe(false);
    expect(mod.sseNativeLoadError()).toContain("/nonexistent/yur-native.node");
    expect(mod.parseSseText(bigText)).toEqual(mod.parseSseTextJs(bigText));
    expect(mod.formatSse({ a: "\uD800" })).toBe(mod.formatSseJs({ a: "\uD800" }));
  });
});
