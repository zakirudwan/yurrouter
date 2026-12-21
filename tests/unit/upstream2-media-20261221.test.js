// Batch upstream2 slice3 media caps 32MiB streaming.
// Mock hanya boundary transport: grokTlsFetch, fetchPublic (ssrfGuard),
// rawFetch proxyFetch. Cap dihitung dari stream asli (Content-Length
// bohong tetap tertangkap), tepat 32MiB lulus, >cap RESPONSE_TOO_LARGE.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CAP = 32 * 1024 * 1024;
const mocks = vi.hoisted(() => ({ grokTlsFetch: vi.fn(), fetchPublic: vi.fn() }));

vi.mock("../../open-sse/services/grokTlsClient.js", () => ({
  GROK_TLS_USER_AGENT: "test-ua",
  GrokTlsUnavailableError: class extends Error {},
  grokTlsFetch: mocks.grokTlsFetch,
  isCloudflareChallenge: () => false,
}));
vi.mock("../../src/shared/utils/ssrfGuard.js", async (importOriginal) => {
  const orig = await importOriginal();
  return {
    ...orig,
    fetchPublic: mocks.fetchPublic,
    assertPublicUrlResolved: async () => {},
    fetchConfiguredTransport: async (url, init, { transport }) => transport(url, init),
  };
});

const { GrokWebExecutor } = await import("../../open-sse/executors/grok-web.js");
const { downloadUrl } = await import("../../open-sse/executors/chatgpt-web/imageGenHttp.js");
const { CursorExecutor } = await import("../../open-sse/executors/cursor.js");
const pf = await import("../../open-sse/utils/proxyFetch.js");

// Stream sebesar total byte dalam chunk 4MiB, content-length bisa bohong.
const CHUNK = new Uint8Array(4 * 1024 * 1024).fill(65);
function bigStream(total, { contentLength = null, onCancel = null } = {}) {
  let sent = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (sent >= total) { controller.close(); return; }
      const n = Math.min(4 * 1024 * 1024, total - sent);
      sent += n;
      controller.enqueue(n === CHUNK.length ? CHUNK : CHUNK.subarray(0, n));
    },
    cancel() { onCancel?.(); },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "application/octet-stream", ...(contentLength != null ? { "Content-Length": String(contentLength) } : {}) },
  });
}
const ndjson = (obj) => new Response(`${JSON.stringify(obj)}\n`, { status: 200, headers: { "Content-Type": "text/plain" } });

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { pf.setRawFetchForTests(null); vi.restoreAllMocks(); });

describe("slice3 grok-web caps", { timeout: 60000 }, () => {
  const creds = { apiKey: "sso=abc; sso-rw=def" };
  it("image asset >32MiB (content-length bohong kecil) -> RESPONSE_TOO_LARGE", async () => {
    mocks.grokTlsFetch
      .mockResolvedValueOnce(ndjson({ result: { response: { cardAttachment: { jsonData: JSON.stringify({ image_chunk: { progress: 100, imageUrl: "img/x.jpg", mimeType: "image/jpeg" } }) } } } }))
      .mockResolvedValueOnce(bigStream(CAP + 1, { contentLength: 10 }));
    const ex = new GrokWebExecutor();
    const err = await ex.generateMedia({ prompt: "kucing", kind: "image", credentials: creds, log: null }).catch((e) => e);
    expect(err.code).toBe("RESPONSE_TOO_LARGE");
  });
  it("video asset tepat 32MiB lulus", async () => {
    mocks.grokTlsFetch
      .mockResolvedValueOnce(ndjson({ result: { response: { videoUrl: "https://assets.grok.com/v/x.mp4" } } }))
      .mockResolvedValueOnce(bigStream(CAP));
    const ex = new GrokWebExecutor();
    const out = await ex.generateMedia({ prompt: "kucing", kind: "video", credentials: creds, log: null });
    expect(out).toHaveLength(1);
    expect(out[0].b64.length).toBe(Math.ceil(CAP / 3) * 4);
  });
  it("video asset >32MiB -> RESPONSE_TOO_LARGE", async () => {
    mocks.grokTlsFetch
      .mockResolvedValueOnce(ndjson({ result: { response: { videoUrl: "https://assets.grok.com/v/x.mp4" } } }))
      .mockResolvedValueOnce(bigStream(CAP + 1024));
    const ex = new GrokWebExecutor();
    const err = await ex.generateMedia({ prompt: "kucing", kind: "video", credentials: creds, log: null }).catch((e) => e);
    expect(err.code).toBe("RESPONSE_TOO_LARGE");
  });
  it("chat stream >32MiB -> error cap di stream, bukan buffer tanpa batas", async () => {
    mocks.grokTlsFetch.mockResolvedValueOnce(bigStream(CAP + 1));
    const ex = new GrokWebExecutor();
    const { response } = await ex.execute({
      model: "grok-4", stream: true, credentials: creds, log: null,
      body: { messages: [{ role: "user", content: "hai" }] },
    });
    const text = await response.text();
    // Stream error terpotong cap: tidak memuat 32MiB payload mentah.
    expect(text.length).toBeLessThan(1024 * 1024);
    expect(text).toMatch(/too large|exceeds cap|RESPONSE_TOO_LARGE|Stream error/i);
  });
});

describe("slice3 chatgpt-web downloadUrl cap", { timeout: 60000 }, () => {
  it("REVISE P3-2: >32MiB content-length bohong -> null per kandidat, kandidat berikut lanjut", async () => {
    mocks.fetchPublic.mockResolvedValueOnce(bigStream(CAP + 1, { contentLength: 5 }));
    expect(await downloadUrl("https://cdn.example.com/x.png")).toBeNull();
    // Kandidat berikutnya (loop downloadGeneratedImage lanjut saat null).
    mocks.fetchPublic.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]),
      { status: 200, headers: { "Content-Type": "image/png" } }));
    const media = await downloadUrl("https://cdn.example.com/y.png");
    expect(media.mime).toBe("image/png");
    expect(Buffer.from(media.b64, "base64")).toEqual(Buffer.from([1, 2, 3]));
  });
  it("tepat 32MiB lulus", async () => {
    mocks.fetchPublic.mockResolvedValueOnce(bigStream(CAP));
    const out = await downloadUrl("https://cdn.example.com/x.png");
    expect(out.b64.length).toBe(Math.ceil(CAP / 3) * 4);
  });
});

describe("slice3 cursor makeFetchRequest cap", { timeout: 60000 }, () => {
  it(">32MiB -> RESPONSE_TOO_LARGE; tepat 32MiB lulus", async () => {
    const ex = new CursorExecutor();
    pf.setRawFetchForTests(async () => bigStream(CAP + 1, { contentLength: 5 }));
    const err = await ex.makeFetchRequest("https://api.example.com/cursor", {}, "body", null, null).catch((e) => e);
    expect(err.code).toBe("RESPONSE_TOO_LARGE");
    pf.setRawFetchForTests(async () => bigStream(CAP));
    const out = await ex.makeFetchRequest("https://api.example.com/cursor", {}, "body", null, null);
    expect(out.body.length).toBe(CAP);
  });
});
