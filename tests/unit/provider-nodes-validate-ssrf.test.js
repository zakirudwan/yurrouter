/**
 * SSRF guard on POST /api/provider-nodes/validate.
 *
 * Remote callers: http/https only, DNS-resolved host check, and redirect hops
 * re-validated via fetchPublic instead of auto-followed to internal targets.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body, init) =>
      new Response(JSON.stringify(body), {
        status: init?.status ?? 200,
        headers: { "content-type": "application/json" },
      }),
  },
}));

const { POST } = await import(
  "../../src/app/api/provider-nodes/validate/route.js"
);

function remoteRequest(baseUrl) {
  return new Request("http://gateway.example.com/api/provider-nodes/validate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseUrl, apiKey: "test-key" }),
  });
}

describe("provider-nodes/validate SSRF guard", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects non-http(s) schemes without fetching", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await POST(remoteRequest("file:///etc/passwd"));
    expect(res.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects internal base URLs from remote callers without fetching", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await POST(remoteRequest("http://127.0.0.1:11434/v1"));
    expect(res.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not follow a redirect from a public URL to an internal target", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 302, headers: { Location: "http://169.254.169.254/latest/meta-data/" } })
    );
    const res = await POST(remoteRequest("https://8.8.8.8/v1"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ valid: false, error: "URL not allowed" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
