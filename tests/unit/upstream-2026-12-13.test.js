import { describe, it, expect } from "vitest";
import zlib from "node:zlib";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { decodeRequestBody } = require("../../src/mitm/logger.js");
import { transformToOllama } from "../../open-sse/utils/ollamaTransform.js";

describe("n9router v0.4.70 MITM decode", () => {
  it("decodes gzip body and fixes headers", () => {
    const body = zlib.gzipSync(JSON.stringify({ model: "x" }));
    const out = decodeRequestBody({ "content-encoding": "gzip", "content-length": String(body.length) }, body);
    expect(JSON.parse(out.bodyBuffer.toString()).model).toBe("x");
    expect(out.headers["content-encoding"]).toBeUndefined();
    expect(out.headers["content-length"]).toBe(String(out.bodyBuffer.length));
  });
  it("fail-open on plain body", () => {
    const buf = Buffer.from("{}");
    expect(decodeRequestBody({}, buf).bodyBuffer).toBe(buf);
  });
});

describe("9Router v0.6.2 ollama UTF-8", () => {
  it("keeps multi-byte char split across chunks", async () => {
    const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: "héllo😀" } }] })}\n`;
    const bytes = new TextEncoder().encode(payload);
    const cut = bytes.length - 3; // inside emoji / tail
    const src = new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, cut)); c.enqueue(bytes.slice(cut)); c.close(); } });
    const out = await transformToOllama(new Response(src), "m").text();
    expect(out).toContain("héllo😀");
    expect(out).not.toContain("�");
  });
});
