// Adopted from 9Router dbbb5c5 (MIT, decolua), trimmed to the util + converter.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readResponsesJsonChunk, ResponsesJsonIdleTimeoutError } from "../../open-sse/utils/responsesJsonIdleTimeout.js";
import { convertResponsesStreamToJson } from "../../open-sse/transformer/streamToJsonConverter.js";

const IDLE_MS = 120_000;
const encoder = new TextEncoder();

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("responses json idle timeout", () => {
  it("rejects and cancels a stalled reader", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn(async () => {});
    const body = new ReadableStream({ start() {}, cancel });
    const reader = body.getReader();
    const pending = readResponsesJsonChunk(reader);
    const assertion = expect(pending).rejects.toBeInstanceOf(ResponsesJsonIdleTimeoutError);
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    await assertion;
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("passes chunks through before the deadline", async () => {
    const body = new ReadableStream({
      start(c) { c.enqueue(encoder.encode("x")); c.close(); },
    });
    const { done, value } = await readResponsesJsonChunk(body.getReader());
    expect(done).toBe(false);
    expect(new TextDecoder().decode(value)).toBe("x");
  });

  it("converter surfaces the timeout instead of hanging", async () => {
    vi.useFakeTimers();
    const body = new ReadableStream({
      start(c) {
        c.enqueue(encoder.encode('event: response.created\ndata: {"response":{"id":"resp_test"}}\n\n'));
      },
      cancel: vi.fn(async () => {}),
    });
    const pending = convertResponsesStreamToJson(body);
    const assertion = expect(pending).rejects.toBeInstanceOf(ResponsesJsonIdleTimeoutError);
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    await assertion;
  });
});
