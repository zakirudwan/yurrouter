// Batch C3 translator/send (20 Des 2026): kirim lewat
// getProviderCredentials(provider, null, model) — bukan koneksi
// pertama DB — jadi allowlist/disabled/lock/rotasi yang sama dengan
// chat berlaku. permanentDenied = 403 {success:false,
// code:modelNotEnabled}, executor tidak dipanggil; null = 400 bentuk
// lama; allRateLimited = 503 {success:false}. Alias provider
// diresolusi kanonik untuk executor; noAuth virtual diizinkan.
// translator/translate + combos/preview exempt (komentar route).
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderCredentials: vi.fn(),
  execute: vi.fn(),
  getExecutor: vi.fn(),
  refreshConnectionCredentials: vi.fn(),
}));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: mocks.getProviderCredentials,
}));
vi.mock("@/shared/constants/providers.js", () => ({
  resolveProviderId: (provider) => ({ cx: "codex" })[provider] || provider,
}));
vi.mock("open-sse/index.js", () => ({
  getExecutor: mocks.getExecutor,
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  refreshConnectionCredentials: mocks.refreshConnectionCredentials,
}));

const { POST } = await import("../../src/app/api/translator/send/route.js");

const req = (body) => new Request("http://x/api/translator/send", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const okCreds = {
  connectionId: "c2", apiKey: "k2", accessToken: "t2",
  providerSpecificData: { prefix: "myprefix" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getProviderCredentials.mockResolvedValue(okCreds);
  mocks.execute.mockResolvedValue({
    response: new Response("data: halo\n\n", { status: 200 }),
  });
  mocks.getExecutor.mockReturnValue({
    execute: mocks.execute,
    refreshCredentials: vi.fn(),
  });
  mocks.refreshConnectionCredentials.mockResolvedValue({ refreshed: false });
});

describe("translator/send lewat getProviderCredentials", { timeout: 20000 }, () => {
  it("alias kanonik: cx -> codex untuk credentials + executor, model diteruskan", async () => {
    const res = await POST(req({
      provider: "cx", model: "gpt-a", body: { messages: [] },
    }));
    expect(res.status).toBe(200);
    expect(mocks.getProviderCredentials).toHaveBeenCalledWith(
      "codex", null, "gpt-a");
    expect(mocks.getExecutor).toHaveBeenCalledWith("codex");
    expect(mocks.execute.mock.calls[0][0].credentials.connectionId).toBe("c2");
    expect(mocks.execute.mock.calls[0][0].model).toBe("gpt-a");
  });
  it("permanentDenied: 403 success:false code modelNotEnabled, executor nol", async () => {
    mocks.getProviderCredentials.mockResolvedValue({
      allRateLimited: true,
      permanentDenied: {
        status: 403, code: "modelNotEnabled",
        message: "Model gpt-b is not enabled for provider codex",
      },
    });
    const res = await POST(req({
      provider: "codex", model: "gpt-b", body: { messages: [] },
    }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.code).toBe("modelNotEnabled");
    expect(mocks.getExecutor).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("null: 400 bentuk lama No active connection", async () => {
    mocks.getProviderCredentials.mockResolvedValue(null);
    const res = await POST(req({
      provider: "codex", model: "gpt-a", body: { messages: [] },
    }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toEqual({
      success: false,
      error: "No active connection for provider: codex",
    });
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("allRateLimited: 503 success:false, executor nol", async () => {
    mocks.getProviderCredentials.mockResolvedValue({
      allRateLimited: true, lastError: "locked", retryAfter: null,
    });
    const res = await POST(req({
      provider: "codex", model: "gpt-a", body: { messages: [] },
    }));
    expect(res.status).toBe(503);
    expect((await res.json()).success).toBe(false);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("noAuth virtual diizinkan konsisten", async () => {
    mocks.getProviderCredentials.mockResolvedValue({
      id: "noauth", accessToken: "public", providerSpecificData: {},
    });
    const res = await POST(req({
      provider: "opencode", model: "model-a", body: { messages: [] },
    }));
    expect(res.status).toBe(200);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.execute.mock.calls[0][0].credentials.accessToken)
      .toBe("public");
  });
});
