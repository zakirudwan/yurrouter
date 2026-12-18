import { describe, expect, it, vi } from "vitest";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { BaseExecutor } from "../../open-sse/executors/base.js";

function streamFromText(text) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
}

function streamFromChunks(chunks) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe("Codex fast tier and capacity handling", () => {
  it("maps Codex fast tier to priority and max reasoning to xhigh", () => {
    const executor = new CodexExecutor();
    const body = executor.transformRequest("gpt-reserve", {
      model: "gpt-reserve",
      input: "hi",
      reasoning_effort: "max",
      service_tier: "fast",
    }, true, {});

    expect(body.service_tier).toBe("priority");
    expect(body.reasoning.effort).toBe("xhigh");
  });

  it("uses ChatGPT workspace header fallback", () => {
    const executor = new CodexExecutor();
    const headers = executor.buildHeaders({
      accessToken: "token",
      connectionId: "conn_1",
      providerSpecificData: { chatgptAccountId: "acct_1" },
    });

    expect(headers["ChatGPT-Account-ID"]).toBe("acct_1");
  });

  it("classifies 200-SSE model capacity as account fallback", async () => {
    const executor = new CodexExecutor();
    const response = new Response(streamFromText([
      "event: error",
      'data: {"error":{"message":"Selected model is at capacity. Please try a different model."}}',
      "",
    ].join("\n")), {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });

    const peek = await executor._peekSseTransientError(response);
    expect(peek.accountFallback).toBe(true);
    expect(peek.message).toBe("Selected model is at capacity. Please try a different model.");
  });

  it.each([
    ["server_is_overloaded", false],
    ["Selected model is at capacity. Please try a different model.", true],
  ])("holds queued keepalive/metadata past the peek cap until %s", async (marker, accountFallback) => {
    const executor = new CodexExecutor();
    const queued = [
      ": keepalive\n\n".repeat(30000),
      "event: response.metadata\n" + 'data: {"type":"response.metadata","sequence_number":0}\n\n',
      ": heartbeat\r\n\r\n".repeat(1000),
      "event: error\n" + `data: {"error":{"code":"${marker}","message":"${marker}"}}\n\n`,
    ];
    const response = new Response(streamFromChunks(queued), {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });

    const peek = await executor._peekSseTransientError(response);
    expect(peek.matched).toBeTruthy();
    expect(peek.accountFallback).toBe(accountFallback);
    expect(peek.replacementBody).toBeNull();
  });

  it("replays metadata and output after a long queued keepalive", async () => {
    const executor = new CodexExecutor();
    const text = [
      ": keepalive\n\n".repeat(30000),
      "event: response.metadata\n" + 'data: {"type":"response.metadata","sequence_number":0}\n\n',
      "event: response.output_text.delta\n" + 'data: {"type":"response.output_text.delta","delta":"OK"}\n\n',
    ];
    const response = new Response(streamFromChunks(text), {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });

    const peek = await executor._peekSseTransientError(response);
    expect(peek.matched).toBeNull();
    const replay = await new Response(peek.replacementBody).text();
    expect(replay).not.toContain(": keepalive");
    expect(replay).toContain("response.metadata");
    expect(replay).toContain('"delta":"OK"');
  });

  // Regression: held frames (metadata/heartbeat) don't consume the meaningful
  // peek budget, so without their own ceiling an endless repeat of them held
  // the peek forever and retained every chunk. The peek must fail open at the
  // held-frame ceiling instead of consuming the stream without bound.
  it.each([
    ["metadata", () => [
      "event: response.metadata\n" + `data: {"type":"response.metadata","pad":"${"x".repeat(4096)}"}\n\n`,
    ]],
    // Heartbeat split across chunks bypasses the pure-heartbeat chunk drop,
    // so these chunks are retained for replay while held.
    ["split heartbeat", () => [`: ${"x".repeat(4096)}\n`, "\n"]],
  ])("releases the peek at the held-frame ceiling on endless %s frames", async (_name, frameChunks) => {
    const encoder = new TextEncoder();
    let enqueued = 0;
    const endless = new ReadableStream({
      pull(controller) {
        for (const chunk of frameChunks()) {
          enqueued += chunk.length;
          controller.enqueue(encoder.encode(chunk));
        }
      },
    });
    const executor = new CodexExecutor();
    const peek = await executor._peekSseTransientError(new Response(endless, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }));
    expect(peek.matched).toBeNull();
    expect(peek.replacementBody).not.toBeNull();
    // Bounded: ceiling is 4 MiB held; allow one frame of overshoot, and the
    // peek must actually have held a long queue before giving up.
    expect(enqueued).toBeGreaterThan(4 * 1024 * 1024);
    expect(enqueued).toBeLessThan(4 * 1024 * 1024 + 64 * 1024);
    await peek.replacementBody.cancel();
  });

  it("releases the peek at its deadline on a slow held-frame drip, without dropping the pending chunk", async () => {
    const encoder = new TextEncoder();
    let controller;
    const drip = new ReadableStream({ start(c) { controller = c; } });
    controller.enqueue(encoder.encode(
      "event: response.metadata\n" + 'data: {"type":"response.metadata"}\n\n'
    ));
    const executor = new CodexExecutor();
    const peek = await executor._peekSseTransientError(new Response(drip, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }), false, 25);
    expect(peek.matched).toBeNull();
    expect(peek.replacementBody).not.toBeNull();
    // The read pending at the deadline resumes in the replacement body: the
    // output arriving after release is replayed after the held metadata.
    controller.enqueue(encoder.encode(
      "event: response.output_text.delta\n" + 'data: {"type":"response.output_text.delta","delta":"OK"}\n\n'
    ));
    controller.close();
    const replay = await new Response(peek.replacementBody).text();
    expect(replay).toContain("response.metadata");
    expect(replay).toContain('"delta":"OK"');
  });

  it("turns queued capacity into 503 so the next account is tried", async () => {
    const queuedCapacity = streamFromChunks([
      ": keepalive\n\n".repeat(30000),
      "event: response.metadata\n" + 'data: {"type":"response.metadata"}\n\n',
      "event: error\n" + 'data: {"error":{"message":"Selected model is at capacity. Please try a different model."}}\n\n',
    ]);
    const ok = streamFromText(
      "event: response.output_text.delta\n" + 'data: {"type":"response.output_text.delta","delta":"OK"}\n\n'
    );
    const upstream = vi.spyOn(BaseExecutor.prototype, "execute")
      .mockResolvedValueOnce({ response: new Response(queuedCapacity, { status: 200, headers: { "Content-Type": "text/event-stream" } }) })
      .mockResolvedValueOnce({ response: new Response(ok, { status: 200, headers: { "Content-Type": "text/event-stream" } }) });
    try {
      const executor = new CodexExecutor();
      const tried = [];
      let result = null;
      for (const connectionId of ["acct-1", "acct-2"]) {
        tried.push(connectionId);
        result = await executor.execute({
          model: "gpt-x", body: { input: "hi" }, stream: true,
          credentials: { connectionId }, log: { warn() {}, debug() {} },
        });
        if (result.response.ok) break;
        expect(result.response.status).toBe(503);
      }
      expect(tried).toEqual(["acct-1", "acct-2"]);
      expect(result.response.status).toBe(200);
      await expect(result.response.text()).resolves.toContain('"delta":"OK"');
    } finally {
      upstream.mockRestore();
    }
  });

  it("reassembles normal SSE after peeking", async () => {
    const executor = new CodexExecutor();
    const text = [
      "event: response.output_text.delta",
      'data: {"type":"response.output_text.delta","delta":"OK"}',
      "",
    ].join("\n");
    const response = new Response(streamFromText(text), {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });

    const peek = await executor._peekSseTransientError(response);
    expect(peek.matched).toBeNull();
    await expect(new Response(peek.replacementBody).text()).resolves.toBe(text);
  });
});

describe("Codex reasoning normalization", () => {
  it.each([
    ["gpt-5.6-sol", "max", "max"],
    ["gpt-5.6-sol", "ultra", "ultra"],
    ["gpt-5.6-terra", "max", "max"],
    ["gpt-5.6-terra", "ultra", "ultra"],
    ["gpt-5.6-luna", "max", "max"],
    ["gpt-5.6-luna", "ultra", "max"],
  ])("normalizes %s effort %s to %s", (model, effort, expected) => {
    const body = new CodexExecutor().transformRequest(model, {
      model,
      input: "hi",
      reasoning: { effort },
    }, true, {});

    expect(body.reasoning.effort).toBe(expected);
  });

  it("resolves review models before applying the reasoning matrix", () => {
    const body = new CodexExecutor().transformRequest("gpt-5.6-terra-review", {
      model: "gpt-5.6-terra-review",
      input: "hi",
      reasoning_effort: "ultra",
    }, true, {});

    expect(body.model).toBe("gpt-5.6-terra");
    expect(body.reasoning.effort).toBe("ultra");
  });
});
