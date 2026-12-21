// Fix2 re-reviewer batch upstream2 — P2 deadline responseAnswered
// (503 drip whitespace custom tidak boleh hang) + P3 kunci hyphen
// error wire. Mock hanya boundary: executor upstream (getExecutor),
// usageDb, transport mentah (setRawFetchForTests).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn(), refresh: vi.fn(async () => null) }));
vi.mock("open-sse/executors/index.js", () => ({
  getExecutor: () => ({ execute: mocks.execute, refreshCredentials: mocks.refresh, noAuth: false }),
}));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: async () => {},
  saveRequestDetail: async () => {},
  saveRequestUsage: async () => {},
}));

const { BaseExecutor } = await import("../../open-sse/executors/base.js");
const pf = await import("../../open-sse/utils/proxyFetch.js");
const { buildErrorBody, sanitizeErrorMessage } =
  await import("../../open-sse/utils/error.js");
const { handleChatCore } = await import("open-sse/handlers/chatCore.js");
const { hasNoReplay, responseAnswered } = await import("../../open-sse/utils/noReplay.js");

const PROXY_VARS = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy",
  "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"];
let savedEnv;
beforeEach(() => {
  savedEnv = Object.fromEntries(PROXY_VARS.map((k) => [k, process.env[k]]));
  for (const k of PROXY_VARS) delete process.env[k];
  pf.resetDirectDispatchersForTests?.();
  vi.clearAllMocks();
  mocks.refresh.mockResolvedValue(null);
});
afterEach(() => {
  pf.setRawFetchForTests(null);
  for (const k of PROXY_VARS) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
  vi.restoreAllMocks();
});

/**
 * Body drip: whitespace tiap 100ms, lalu teks penutup sesudah
 * textAfterMs, lalu tutup. cancel() membersihkan timer.
 */
function dripResponse(status, textAfterMs, text = "overloaded") {
  const enc = new TextEncoder();
  let interval;
  let timeout;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode(" "));
      interval = setInterval(() => {
        try { controller.enqueue(enc.encode(" ")); } catch { clearInterval(interval); }
      }, 100);
      timeout = setTimeout(() => {
        clearInterval(interval);
        try {
          controller.enqueue(enc.encode(text));
          controller.close();
        } catch { /* sudah dibatalkan */ }
      }, textAfterMs);
    },
    cancel() {
      clearInterval(interval);
      clearTimeout(timeout);
    },
  });
  return new Response(stream, { status, headers: { "Content-Type": "text/plain" } });
}

describe("P2 responseAnswered deadline: drip whitespace tidak hang", { timeout: 20000 }, () => {
  it("unit: drip melewati deadline kecil -> tidak terjawab (fail-safe), selesai cepat", async () => {
    const t0 = Date.now();
    const answered = await responseAnswered(dripResponse(503, 3000), 250);
    expect(answered).toBe(false);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("preservasi unit: terjawab cepat (whitespace singkat lalu teks) -> true sebelum deadline", async () => {
    const t0 = Date.now();
    const answered = await responseAnswered(dripResponse(503, 150), 1500);
    expect(answered).toBe(true);
    expect(Date.now() - t0).toBeLessThan(1400);
    // Header bukti tetap instan walau body drip.
    const withHeader = dripResponse(503, 3000);
    const headed = new Response(withHeader.body,
      { status: 503, headers: { "Retry-After": "1" } });
    expect(await responseAnswered(headed, 250)).toBe(true);
    headed.body?.cancel().catch(() => {});
  });

  const retry = { 503: { attempts: 2, delayMs: 1 } };
  const creds = { apiKey: "k", providerSpecificData: { baseUrl: "https://api.example.com/v1" } };
  const mk = () => new BaseExecutor("openai-compatible-chat-uuid",
    { id: "openai-compatible-chat-uuid", retry });
  const run = (ex) => ex.execute({
    model: "m1", body: { messages: [] }, stream: false, credentials: creds, log: null,
  });

  it("wiring base: custom 503 drip whitespace -> selesai di deadline, tepat 1 panggilan", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => { calls++; return dripResponse(503, 4000); });
    const t0 = Date.now();
    const { response } = await run(mk());
    const elapsed = Date.now() - t0;
    expect(response.status).toBe(503);
    expect(calls).toBe(1);
    // Deadline 1-2s: tidak menunggu drip 4s, tidak instan pula.
    expect(elapsed).toBeLessThan(3200);
    response.body?.cancel().catch(() => {});
  });

  it("preservasi wiring base: custom 503 terjawab cepat -> retry internal", async () => {
    let calls = 0;
    pf.setRawFetchForTests(async () => { calls++; return dripResponse(503, 150); });
    const t0 = Date.now();
    await run(mk());
    expect(calls).toBeGreaterThan(1);
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  const body = { model: "x", stream: false, messages: [{ role: "user", content: "hai" }] };
  async function core() {
    return handleChatCore({
      body: { ...body, model: "openai-compatible-chat-uuid/m1" },
      modelInfo: { provider: "openai-compatible-chat-uuid", model: "m1" },
      credentials: creds, log: null, connectionId: "c1", apiKey: "key-1",
      clientRawRequest: { endpoint: "/v1/chat/completions", headers: {}, body },
    });
  }

  it("wiring chatCore: custom 503 drip (teks sesudah deadline) -> marker no-replay", async () => {
    mocks.execute.mockImplementation(async () => ({
      response: dripResponse(503, 2600),
      url: "https://api.example.com/v1", headers: {},
    }));
    const t0 = Date.now();
    const result = await core();
    expect(hasNoReplay(result.response)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(6000);
  });

  it("preservasi wiring chatCore: custom 503 terjawab cepat -> tanpa marker", async () => {
    mocks.execute.mockImplementation(async () => ({
      response: dripResponse(503, 150),
      url: "https://api.example.com/v1", headers: {},
    }));
    const result = await core();
    expect(hasNoReplay(result.response)).toBe(false);
  });
});

describe("P3 error wire kunci hyphen ter-redact [-_]", { timeout: 20000 }, () => {
  it("client-secret/access-token/refresh-token/auth-token: JSON berkutip + polos", () => {
    const msg = 'upstream {"client-secret": "hyphensecret1", "access-token":"hyphentok2",'
      + " 'refresh-token': 'hyphenref3', \"auth-token\": \"hyphenauth4\"}"
      + " client-secret=hyphensecret5 access-token: hyphentok6 gagal";
    const out = buildErrorBody(502, msg).error.message;
    for (const s of ["hyphensecret1", "hyphentok2", "hyphenref3",
      "hyphenauth4", "hyphensecret5", "hyphentok6"]) {
      expect(out).not.toContain(s);
    }
    // Nama kunci utuh (bukan mangled "client-[redacted]").
    expect(out).toContain("client-secret");
    expect(out).toContain("access-token");
  });

  it("preservasi: varian underscore tetap, token:8192 + pesan normal utuh", () => {
    const out = sanitizeErrorMessage(
      '{"client_secret": "undersecret1", "access_token": "undertok2"} token:8192 at capacity');
    expect(out).not.toContain("undersecret1");
    expect(out).not.toContain("undertok2");
    expect(out).toContain("token:8192");
    expect(out).toContain("at capacity");
  });
});
