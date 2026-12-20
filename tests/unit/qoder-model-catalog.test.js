import { afterEach, describe, expect, it, vi } from "vitest";

// Boundary: katalog Qoder lewat fetchOAuth (SSRF guard), bukan
// proxyAwareFetch — mock di boundary itu, Response asli.
const mocks = vi.hoisted(() => ({ fetchOAuth: vi.fn() }));
vi.mock("../../src/shared/utils/ssrfGuard.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchOAuth: mocks.fetchOAuth,
}));
import { clearQoderCatalog, resolveQoderModels } from "../../open-sse/services/qoderModels.js";

afterEach(() => {
  clearQoderCatalog();
  vi.resetAllMocks();
});

describe("Qoder model catalog", () => {
  it("keeps disabled models and their current upstream names", async () => {
    const latest = {
      key: "qmodel_latest",
      display_name: "Qwen4-Max-Preview",
      enable: false,
      max_input_tokens: 200000,
    };
    mocks.fetchOAuth.mockResolvedValue(new Response(JSON.stringify({
      chat: [latest, { key: "qfmodel", display_name: "Qwen3.8-Flash", enable: true }],
    }), { status: 200 }));

    const catalog = await resolveQoderModels({
      provider: "qoder",
      accessToken: "test-token",
      providerSpecificData: { userId: "test-user" },
    }, { forceRefresh: true });

    expect(catalog.models.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: "qmodel_latest", name: "Qwen4-Max-Preview" },
      { id: "qfmodel", name: "Qwen3.8-Flash" },
    ]);
    expect(catalog.rawConfigs.get("qmodel_latest")).toEqual(latest);
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(1);
    const [url, init, options] = mocks.fetchOAuth.mock.calls[0];
    expect(String(url)).toContain("/algo/api/v2/model/list");
    expect(init.method).toBe("GET");
    // Header COSY ada (jangan pin nilai tanda tangan).
    expect(Object.keys(init.headers).some((k) => /cosy/i.test(k))).toBe(true);
    expect(options).toEqual({ proxyOptions: null, maxBytes: 8 * 1024 * 1024, timeoutMs: 15000 });
  });
});
