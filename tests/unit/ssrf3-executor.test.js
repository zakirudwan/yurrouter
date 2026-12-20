// SSRF3 A: executor base connect-guard, metadata selalu blokir, body
// deadline/cap, cancel sebelum retry, log tanpa query/userinfo.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const fetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));
const { BaseExecutor } = await import("../../open-sse/executors/base.js");

function res(status, { location = null, body = null } = {}) {
  return {
    status,
    headers: { get: (n) => (n.toLowerCase() === "location" ? location : "") },
    body: body ?? { cancel: vi.fn(async () => {}) },
  };
}
function streamOf(chunks, onCancel) {
  let i = 0;
  return new ReadableStream({
    pull(c) { if (i < chunks.length) c.enqueue(chunks[i++]); else c.close(); },
    cancel() { onCancel?.(); },
  });
}
const ENV = ["YUR_ALLOW_PRIVATE_PROVIDER_HOSTNAMES", "EXECUTOR_BODY_DEADLINE_MS", "EXECUTOR_STREAM_MAX_BYTES"];
beforeEach(() => { fetchMock.mockReset(); for (const k of ENV) delete process.env[k]; });
afterEach(() => { for (const k of ENV) delete process.env[k]; vi.restoreAllMocks(); });

describe("SSRF3 executor hop awal guard", () => {
  it("hostname non-lokal: connectGuard public-only diteruskan ke proxyAwareFetch", async () => {
    const ex = new BaseExecutor("test", { baseUrl: "https://api.example.com/v1", retry: { 502: { attempts: 0 } } });
    fetchMock.mockResolvedValue(res(200));
    await ex.execute({ model: "m", body: {}, stream: false, credentials: { apiKey: "k" } });
    expect(fetchMock.mock.calls[0][1].connectGuard).toBe("public-only");
  });
  it.each([
    "http://localhost:11434/v1", "http://foo.local/v1", "http://foo.internal/v1",
    "http://foo.localhost/v1", "http://127.0.0.1:11434/v1", "http://192.168.1.5/v1",
    "https://93.184.216.34/v1",
  ])("lokal/literal privat non-metadata %s: connectGuard non-metadata", async (baseUrl) => {
    const ex = new BaseExecutor("test", { baseUrl, retry: { 502: { attempts: 0 } } });
    fetchMock.mockResolvedValue(res(200));
    await ex.execute({ model: "m", body: {}, stream: false, credentials: {} });
    expect(fetchMock.mock.calls[0][1].connectGuard).toBe("non-metadata");
  });
  it.each([
    "http://169.254.169.254/latest", "http://169.254.1.1/", "http://[fd00:ec2::254]/",
    "http://[::ffff:169.254.169.254]/", "http://metadata.google.internal/",
    "http://metadata.goog/", "http://metadata.google.internal./",
  ])("metadata %s selalu diblokir sebelum fetch, nonRetryable", async (baseUrl) => {
    const ex = new BaseExecutor("test", { baseUrl, retry: { 502: { attempts: 3, delayMs: 0 } } });
    fetchMock.mockResolvedValue(res(200));
    const err = await ex.execute({ model: "m", body: {}, stream: false, credentials: {} }).catch((e) => e);
    expect(err.message).toMatch(/Blocked URL/);
    expect(err.nonRetryable).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("metadata via proxy/relay tetap diblokir", async () => {
    const ex = new BaseExecutor("test", { baseUrl: "http://169.254.169.254/", retry: { 502: { attempts: 0 } } });
    await expect(ex.execute({
      model: "m", body: {}, stream: false, credentials: {},
      proxyOptions: { vercelRelayUrl: "https://relay.example.com/" },
    })).rejects.toThrow(/Blocked URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("userinfo + URL invalid = Blocked nonRetryable tanpa fetch", async () => {
    for (const baseUrl of ["https://user:pass@api.example.com/v1", "not a url", "ftp://api.example.com/"]) {
      const ex = new BaseExecutor("test", { baseUrl, retry: { 502: { attempts: 0 } } });
      const err = await ex.execute({ model: "m", body: {}, stream: false, credentials: {} }).catch((e) => e);
      expect(err.message).toMatch(/Blocked URL/);
      expect(err.nonRetryable).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("env opt-in menurunkan hostname operator ke non-metadata", async () => {
    process.env.YUR_ALLOW_PRIVATE_PROVIDER_HOSTNAMES = "1";
    const ex = new BaseExecutor("test", { baseUrl: "https://nas.example.com/v1", retry: { 502: { attempts: 0 } } });
    fetchMock.mockResolvedValue(res(200));
    await ex.execute({ model: "m", body: {}, stream: false, credentials: {} });
    expect(fetchMock.mock.calls[0][1].connectGuard).toBe("non-metadata");
  });
  it("redirect same-origin guard sama; cross-origin directFallback error", async () => {
    const ex = new BaseExecutor("test", { baseUrl: "https://api.example.com/v1", retry: { 502: { attempts: 0 } } });
    fetchMock.mockResolvedValueOnce(res(307, { location: "/v2" })).mockResolvedValueOnce(res(200));
    await ex.execute({ model: "m", body: {}, stream: false, credentials: { apiKey: "k" } });
    expect(fetchMock.mock.calls[1][1].connectGuard).toBe("public-only");

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(res(307, { location: "https://93.184.216.35/v2" })).mockResolvedValueOnce(res(200));
    await ex.execute({
      model: "m", body: {}, stream: false, credentials: { apiKey: "k" },
      proxyOptions: { connectionProxyEnabled: true, connectionProxyUrl: "http://127.0.0.1:7890" },
    });
    expect(fetchMock.mock.calls[0][1].directFallback).toBeUndefined();
    expect(fetchMock.mock.calls[1][1].directFallback).toBe("error");
    fetchMock.mock.calls[1][1].dispatcher?.close?.().catch?.(() => {});
  });
  it("Location malformed/userinfo = Blocked nonRetryable + body di-cancel", async () => {
    for (const location of ["http://[::1", "https://user:pass@93.184.216.35/v2", "http://169.254.169.254/"]) {
      fetchMock.mockReset();
      const cancel = vi.fn(async () => {});
      const ex = new BaseExecutor("test", { baseUrl: "https://93.184.216.34/v1", retry: { 502: { attempts: 0 } } });
      fetchMock.mockResolvedValue(res(307, { location, body: { cancel } }));
      const err = await ex.execute({ model: "m", body: {}, stream: false, credentials: {} }).catch((e) => e);
      expect(err.message).toMatch(/Blocked URL/);
      expect(err.nonRetryable).toBe(true);
      expect(cancel).toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });
  it("relay publik + hostname awal non-lokal: assertPublicUrlResolved (DNS gagal = blokir)", async () => {
    const ex = new BaseExecutor("test", { baseUrl: "https://nonexistent.invalid.example/v1", retry: { 502: { attempts: 0 } } });
    const err = await ex.execute({
      model: "m", body: {}, stream: false, credentials: {},
      proxyOptions: { vercelRelayUrl: "https://relay.example.com/" },
    }).catch((e) => e);
    expect(err.message).toMatch(/Blocked URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("body di-cancel sebelum retry status + sebelum fallback URL", async () => {
    const cancel = vi.fn(async () => {});
    const ex = new BaseExecutor("test", {
      baseUrl: "https://93.184.216.34/v1",
      retry: { 429: { attempts: 1, delayMs: 0 } },
    });
    fetchMock.mockResolvedValueOnce(res(429, { body: { cancel } })).mockResolvedValueOnce(res(200));
    await ex.execute({ model: "m", body: {}, stream: false, credentials: {} });
    expect(cancel).toHaveBeenCalled();
  });
  it("log FETCH tanpa query/userinfo", async () => {
    const logs = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.join(" ")));
    process.env.YUR_DEBUG = "1";
    try {
      const ex = new BaseExecutor("test", { baseUrl: "https://api.example.com/v1?api_key=SECRETQ", retry: { 502: { attempts: 0 } } });
      fetchMock.mockResolvedValue(res(200));
      await ex.execute({ model: "m", body: {}, stream: false, credentials: {} });
    } finally { delete process.env.YUR_DEBUG; spy.mockRestore(); }
    expect(logs.join("\n")).not.toContain("SECRETQ");
  });
});

describe("SSRF3 executor body deadline/cap", () => {
  it("non-stream: deadline total env -> RESPONSE_BODY_TIMEOUT + cancel", async () => {
    process.env.EXECUTOR_BODY_DEADLINE_MS = "30";
    let cancelled = false;
    const body = new ReadableStream({
      pull() { return new Promise(() => {}); },
      cancel() { cancelled = true; },
    });
    const ex = new BaseExecutor("test", { baseUrl: "https://93.184.216.34/v1", retry: { 502: { attempts: 0 } } });
    fetchMock.mockResolvedValue(new Response(body, { status: 200 }));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: {} });
    const err = await out.response.text().catch((e) => e);
    expect(err.code).toBe("RESPONSE_BODY_TIMEOUT");
    expect(cancelled).toBe(true);
  });
  it("stream: cap env -> RESPONSE_TOO_LARGE + cancel; 0 = mati", async () => {
    process.env.EXECUTOR_STREAM_MAX_BYTES = "4";
    let cancelled = false;
    const ex = new BaseExecutor("test", { baseUrl: "https://93.184.216.34/v1", retry: { 502: { attempts: 0 } } });
    fetchMock.mockResolvedValue(new Response(
      streamOf([new Uint8Array(3), new Uint8Array(3), new Uint8Array(3)], () => { cancelled = true; }),
      { status: 200 },
    ));
    const out = await ex.execute({ model: "m", body: {}, stream: true, credentials: {} });
    const err = await out.response.text().catch((e) => e);
    expect(err.code).toBe("RESPONSE_TOO_LARGE");
    expect(cancelled).toBe(true);

    process.env.EXECUTOR_STREAM_MAX_BYTES = "0";
    fetchMock.mockResolvedValue(new Response(streamOf([new Uint8Array(10)]), { status: 200 }));
    const out2 = await ex.execute({ model: "m", body: {}, stream: true, credentials: {} });
    expect((await out2.response.arrayBuffer()).byteLength).toBe(10);
  });
});

describe("SSRF3 revise executor", () => {
  it("P1-3 non-stream cap 32MiB kembali bersama deadline: >32MiB RESPONSE_TOO_LARGE + cancel", async () => {
    let cancelled = false;
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream({
      pull(c) { if (sent++ < 34) c.enqueue(chunk); else c.close(); },
      cancel() { cancelled = true; },
    });
    const ex = new BaseExecutor("test", { baseUrl: "https://93.184.216.34/v1", retry: { 502: { attempts: 0 } } });
    fetchMock.mockResolvedValue(new Response(body, { status: 200 }));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: {} });
    const err = await out.response.arrayBuffer().catch((e) => e);
    expect(err.code).toBe("RESPONSE_TOO_LARGE");
    expect(err.nonRetryable).toBe(true);
    expect(cancelled).toBe(true);
  }, 20000);
  it("P1-3 non-stream di bawah 32MiB utuh", async () => {
    const ex = new BaseExecutor("test", { baseUrl: "https://93.184.216.34/v1", retry: { 502: { attempts: 0 } } });
    fetchMock.mockResolvedValue(new Response("x".repeat(1024), { status: 200 }));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: {} });
    expect((await out.response.text()).length).toBe(1024);
  });
  it("P2-7 hop awal via connection-proxy publik: hostname non-lokal assertPublic (DNS gagal blokir, nol fetch)", async () => {
    const ex = new BaseExecutor("test", { baseUrl: "https://nonexistent.invalid.example/v1", retry: { 502: { attempts: 0 } } });
    const err = await ex.execute({
      model: "m", body: {}, stream: false, credentials: {},
      proxyOptions: { connectionProxyEnabled: true, connectionProxyUrl: "http://93.184.216.34:8080" },
    }).catch((e) => e);
    expect(err.message).toMatch(/Blocked URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("P2-7 proxy LAN (split-horizon) hop awal tidak assertPublic: fetch tetap jalan", async () => {
    const ex = new BaseExecutor("test", { baseUrl: "https://nonexistent.invalid.example/v1", retry: { 502: { attempts: 0 } } });
    fetchMock.mockResolvedValue(res(200));
    await ex.execute({
      model: "m", body: {}, stream: false, credentials: {},
      proxyOptions: { connectionProxyEnabled: true, connectionProxyUrl: "http://127.0.0.1:7890" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("P2-7 proxy publik tapi connectionNoProxy bypass hop awal: tidak assertPublic (direct ter-guard)", async () => {
    const ex = new BaseExecutor("test", { baseUrl: "https://nonexistent.invalid.example/v1", retry: { 502: { attempts: 0 } } });
    fetchMock.mockResolvedValue(res(200));
    await ex.execute({
      model: "m", body: {}, stream: false, credentials: {},
      proxyOptions: {
        connectionProxyEnabled: true, connectionProxyUrl: "http://93.184.216.34:8080",
        connectionNoProxy: "nonexistent.invalid.example",
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("P2-7 proxy publik + target lokal/literal: semantik lama (proxyFetch yang menolak literal privat)", async () => {
    const ex = new BaseExecutor("test", { baseUrl: "http://192.168.1.5/v1", retry: { 502: { attempts: 0 } } });
    fetchMock.mockResolvedValue(res(200));
    await ex.execute({
      model: "m", body: {}, stream: false, credentials: {},
      proxyOptions: { connectionProxyEnabled: true, connectionProxyUrl: "http://93.184.216.34:8080" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
