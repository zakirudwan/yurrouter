// Batch C1 OCR allowlist (20 Des 2026): handler OCR meneruskan
// enforcementModel=model asli ke getProviderCredentials (kunci lock
// tetap semu ocr:<provider>) dan clearAccountError(..., lockKey).
// Penolakan permanen 403 modelNotEnabled diteruskan apa adanya:
// nol upstream, nol lock (markAccountUnavailable tidak dipanggil).
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(),
  clearAccountError: vi.fn(),
  runOcr: vi.fn(),
}));

vi.mock("../../src/sse/services/auth.js", () => ({
  getProviderCredentials: mocks.getProviderCredentials,
  markAccountUnavailable: mocks.markAccountUnavailable,
  clearAccountError: mocks.clearAccountError,
  extractApiKey: () => null,
  resolveValidApiKey: vi.fn(async () => true),
}));
vi.mock("@/lib/yur/rateLimit.js", () => ({
  enforceV1RateLimit: vi.fn(async () => null),
}));
vi.mock("@/lib/yur/keyQuota.js", () => ({
  enforceV1KeyQuota: vi.fn(async () => null),
}));
vi.mock("@/lib/yur/connectionPin.js", () => ({
  resolvePinnedConnectionId: () => null,
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(async () => ({ requireApiKey: false })),
}));
vi.mock("open-sse/handlers/ocrCore.js", () => ({
  runOcr: mocks.runOcr,
  OCR_MAX_BYTES: 10 * 1024 * 1024,
}));
vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}));
vi.mock("../../src/sse/services/keyAccess.js", () => ({
  getKeyAccessContext: vi.fn(async () => null),
  enforceKeyAccessProvider: vi.fn(async () => null),
}));

const { handleOcr } = await import("../../src/sse/handlers/ocr.js");

const req = (model = "ocr-space/2") => new Request("http://localhost/v1/ocr", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ model, document: { url: "https://x/y.pdf" } }),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.clearAccountError.mockResolvedValue(undefined);
  mocks.markAccountUnavailable.mockResolvedValue({ shouldFallback: true });
  mocks.runOcr.mockResolvedValue({ pages: [{ markdown: "halo" }] });
});

describe("handler OCR enforcementModel", { timeout: 20000 }, () => {
  it("meneruskan enforcementModel=model + lockKey semu, clear pakai lockKey", async () => {
    const credentials = { connectionId: "oc1", apiKey: "k" };
    mocks.getProviderCredentials.mockResolvedValue(credentials);
    const res = await handleOcr(req());
    expect(res.status).toBe(200);
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(1);
    const [providerId, exclude, lockKey, options] =
      mocks.getProviderCredentials.mock.calls[0];
    expect(providerId).toBe("ocr-space");
    expect(exclude).toBeInstanceOf(Set);
    expect(lockKey).toBe("ocr:ocr-space");
    expect(options).toMatchObject({ enforcementModel: "2" });
    expect(mocks.clearAccountError).toHaveBeenCalledWith(
      "oc1", credentials, "ocr:ocr-space");
  });

  it("403 modelNotEnabled permanen: nol upstream, nol lock", async () => {
    mocks.getProviderCredentials.mockResolvedValue({
      allRateLimited: true,
      permanentDenied: {
        status: 403, code: "modelNotEnabled",
        message: "Model 2 is not enabled for provider ocr-space",
      },
      retryAfter: null,
    });
    const res = await handleOcr(req());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("modelNotEnabled");
    expect(mocks.runOcr).not.toHaveBeenCalled();
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
    expect(mocks.clearAccountError).not.toHaveBeenCalled();
  });
});
