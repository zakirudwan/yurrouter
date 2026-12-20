import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Boundary: fetch handler lewat fetchConfiguredGuarded (SSRF guard),
// bukan fetch global — mock di boundary itu, Response asli.
const mocks = vi.hoisted(() => ({ fetchConfiguredGuarded: vi.fn() }));
vi.mock("../../src/shared/utils/ssrfGuard.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchConfiguredGuarded: mocks.fetchConfiguredGuarded,
}));
import { handleFetchCore } from "../../open-sse/handlers/fetch/index.js";

describe("Jina Reader fetch", () => {
  beforeEach(() => { mocks.fetchConfiguredGuarded.mockReset(); });
  afterEach(() => { mocks.fetchConfiguredGuarded.mockReset(); });

  it("uses Jina's JSON POST API instead of embedding the URL in the path", async () => {
    mocks.fetchConfiguredGuarded.mockResolvedValueOnce(new Response([
      "Title: Example page",
      "",
      "URL Source: https://example.com/article",
      "",
      "Markdown Content:",
      "Hello",
    ].join("\n")));

    const result = await handleFetchCore({
      url: "https://example.com/article",
      format: "markdown",
      provider: "jina-reader",
      providerConfig: { timeoutMs: 30000 },
      credentials: { apiKey: "jina-test-key" },
    });

    expect(result.success).toBe(true);
    expect(result.data.title).toBe("Example page");
    expect(mocks.fetchConfiguredGuarded).toHaveBeenCalledTimes(1);

    const [requestUrl, init, options] = mocks.fetchConfiguredGuarded.mock.calls[0];
    expect(options).toEqual({
      proxyOptions: { connectionProxyEnabled: false, connectionProxyUrl: "", connectionNoProxy: "", proxyPoolId: null, strictProxy: false, vercelRelayUrl: "" },
      maxBytes: 8 * 1024 * 1024, timeoutMs: 30000,
    });
    expect(requestUrl).toBe("https://r.jina.ai/");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "content-type": "application/json",
      "x-respond-with": "markdown",
      authorization: "Bearer jina-test-key",
    });
    expect(JSON.parse(init.body)).toEqual({ url: "https://example.com/article" });
  });

  it("returns the upstream status and error body", async () => {
    mocks.fetchConfiguredGuarded.mockResolvedValueOnce(new Response(
      JSON.stringify({ detail: "Payment required" }),
      { status: 402, headers: { "Content-Type": "application/json" } },
    ));

    const result = await handleFetchCore({
      url: "https://example.com/article",
      provider: "jina-reader",
      providerConfig: { timeoutMs: 30000 },
      credentials: { apiKey: "jina-test-key" },
    });

    expect(result).toMatchObject({
      success: false,
      status: 402,
    });
    expect(result.error).toContain("Payment required");
  });
});
