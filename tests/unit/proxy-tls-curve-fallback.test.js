import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Fallback kurva TLS khusus api.anthropic.com saat ERR_SSL_WRONG_CURVE.
// Default global X25519 tidak diubah; retry sekali dengan
// X25519:prime256v1:secp384r1, dispatcher terpisah per kurva.
describe("ProxyFetch TLS wrong-curve fallback (api.anthropic.com)", () => {
  const savedEnv = { ...process.env };
  let reset;
  let setRaw;

  beforeEach(async () => {
    vi.resetModules();
    process.env = { ...savedEnv };
    delete process.env.YURROUTER_TLS_ECDH_CURVE;
    delete process.env.HTTPS_PROXY;
    delete process.env.https_proxy;
    delete process.env.HTTP_PROXY;
    delete process.env.http_proxy;
    delete process.env.ALL_PROXY;
    delete process.env.all_proxy;
    delete process.env.ALLOW_INSECURE_TLS_RETRY;
    delete process.env.STRICT_SSL;
    delete process.env.FETCH_FRESH_RETRY;
    const mod = await import("../../open-sse/utils/proxyFetch.js");
    reset = mod.resetDirectDispatchersForTests;
    setRaw = mod.setRawFetchForTests;
    reset();
  });

  afterEach(() => {
    setRaw(null);
    reset();
    process.env = { ...savedEnv };
  });

  const wrongCurve = () => Object.assign(new Error("fetch failed"), {
    cause: Object.assign(new Error("tls"), { code: "ERR_SSL_WRONG_CURVE" }),
  });

  it("mendeteksi ERR_SSL_WRONG_CURVE bersarang di cause", async () => {
    const { isWrongCurveError } = await import("../../open-sse/utils/proxyFetch.js");
    expect(isWrongCurveError(wrongCurve())).toBe(true);
    expect(isWrongCurveError({
      cause: { cause: { code: "ERR_SSL_WRONG_CURVE" } },
    })).toBe(true);
    expect(isWrongCurveError(Object.assign(new Error("x"), { cause: { code: "UND_ERR_SOCKET" } }))).toBe(false);
    expect(isWrongCurveError(null)).toBe(false);
    expect(isWrongCurveError(new Error("ERR_SSL_WRONG_CURVE"))).toBe(false);
  });

  it("retry sekali ke dispatcher kurva fallback untuk api.anthropic.com", async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(wrongCurve())
      .mockResolvedValueOnce({ status: 200, ok: true });
    setRaw(fetchMock);
    const {
      proxyAwareFetch,
      getDirectDispatcher,
    } = await import("../../open-sse/utils/proxyFetch.js");

    const res = await proxyAwareFetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-sonnet-4-5", max_tokens: 8 }),
    });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const first = fetchMock.mock.calls[0][1].dispatcher;
    const second = fetchMock.mock.calls[1][1].dispatcher;
    expect(first).not.toBe(second);
    expect(first).toBe(await getDirectDispatcher(false));
    expect(second).toBe(await getDirectDispatcher(false, null, "X25519:prime256v1:secp384r1"));
    // default eksplisit tetap X25519
    expect(first).toBe(await getDirectDispatcher(false, null, "X25519"));
    // body & header dipakai ulang apa adanya
    expect(fetchMock.mock.calls[1][1].body).toBe(fetchMock.mock.calls[0][1].body);
    expect(fetchMock.mock.calls[1][1].headers.get("content-type")).toBe("application/json");
  });

  it("tidak retry untuk host lain walau ERR_SSL_WRONG_CURVE", async () => {
    const fetchMock = vi.fn().mockRejectedValue(wrongCurve());
    setRaw(fetchMock);
    const { proxyAwareFetch } = await import("../../open-sse/utils/proxyFetch.js");

    await expect(
      proxyAwareFetch("https://api.openai.com/v1/responses", { method: "POST", body: "{}" })
    ).rejects.toThrow(/fetch failed/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("tidak retry lebih dari sekali bila kurva fallback juga gagal", async () => {
    const fetchMock = vi.fn().mockRejectedValue(wrongCurve());
    setRaw(fetchMock);
    const { proxyAwareFetch } = await import("../../open-sse/utils/proxyFetch.js");

    await expect(
      proxyAwareFetch("https://api.anthropic.com/v1/messages", { method: "POST", body: "{}" })
    ).rejects.toThrow(/fetch failed/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("tidak retry bila body stream sudah terkunci / tidak replayable", async () => {
    const fetchMock = vi.fn().mockRejectedValue(wrongCurve());
    setRaw(fetchMock);
    const { proxyAwareFetch } = await import("../../open-sse/utils/proxyFetch.js");
    const locked = { getReader: () => {}, locked: true };

    await expect(
      proxyAwareFetch("https://api.anthropic.com/v1/messages", { method: "POST", body: locked })
    ).rejects.toThrow(/fetch failed/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("tidak mengganti dispatcher eksplisit (pin SSRF)", async () => {
    const fetchMock = vi.fn().mockRejectedValue(wrongCurve());
    setRaw(fetchMock);
    const { proxyAwareFetch } = await import("../../open-sse/utils/proxyFetch.js");
    const pinned = { dispatch() {}, close() {} };

    await expect(
      proxyAwareFetch("https://api.anthropic.com/v1/messages", {
        method: "POST", body: "{}", dispatcher: pinned,
      })
    ).rejects.toThrow(/fetch failed/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].dispatcher).toBe(pinned);
  });

  it("menghormati env YURROUTER_TLS_ECDH_CURVE untuk percobaan pertama", async () => {
    process.env.YURROUTER_TLS_ECDH_CURVE = "X25519:secp384r1";
    vi.resetModules();
    const mod = await import("../../open-sse/utils/proxyFetch.js");
    mod.resetDirectDispatchersForTests();
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(wrongCurve())
      .mockResolvedValueOnce({ status: 200, ok: true });
    mod.setRawFetchForTests(fetchMock);

    const res = await mod.proxyAwareFetch("https://api.anthropic.com/v1/messages", {
      method: "POST", body: "{}",
    });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].dispatcher).toBe(
      await mod.getDirectDispatcher(false, null, "X25519:secp384r1"));
    expect(fetchMock.mock.calls[1][1].dispatcher).toBe(
      await mod.getDirectDispatcher(false, null, "X25519:prime256v1:secp384r1"));
  });
});
