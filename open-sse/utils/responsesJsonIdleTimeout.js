// Adopted from 9Router dbbb5c5 (MIT, decolua): bound idle reads when buffering
// upstream Responses SSE into JSON; on timeout cancel the reader and surface a
// routable 504 so combos fall back to the next member.
import { RESPONSES_JSON_IDLE_TIMEOUT_MS } from "../config/runtimeConfig.js";

export class ResponsesJsonIdleTimeoutError extends Error {
  constructor() {
    super("Upstream Responses stream stalled while preparing JSON");
    this.name = "ResponsesJsonIdleTimeoutError";
  }
}

export async function readResponsesJsonChunk(reader) {
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new ResponsesJsonIdleTimeoutError();
        reject(error);
        // Cancellation settles the pending read. Underlying cancellation may itself stall.
        reader.cancel(error).catch(() => {});
      }, RESPONSES_JSON_IDLE_TIMEOUT_MS);
    });
    return await Promise.race([reader.read(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
