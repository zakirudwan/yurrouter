// Batch C3 case/pin (20 Des 2026): perbandingan allowlist/disabled
// case-insensitive (normalisasi lowercase sesudah strip
// [1m]/(level)/prefix; strip prefix case-insensitive; sisa kandidat
// verbatim; kunci disabled case-insensitive; isAllowlistProvider
// lower; dedupe kandidat case-insensitive verbatim pertama).
// Resolusi provider global TIDAK diubah. Pin tidak override
// disabled/enabled: non-strict fallback karena allowlist dicatat
// log warn; strict allowlist/disabled = 409 + log warn alasan.
// disabledGateModel auth: hanya disabled, enabled exempt, termasuk
// provider noAuth (gate sebelum koneksi virtual).
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ connections: [], disabled: {} }));
const dbMocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
  validateApiKey: vi.fn(),
  getSettings: vi.fn(),
  getProxyPools: vi.fn(),
  getDisabledModels: vi.fn(),
}));
vi.mock("@/lib/localDb", () => dbMocks);
vi.mock("@/lib/network/connectionProxy", () => ({
  pickProxyPoolId: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
}));
vi.mock("@/shared/constants/providers.js", () => ({
  FREE_PROVIDERS: { searxng: { noAuth: true } },
  resolveProviderId: (provider) => ({ cx: "codex" })[provider] || provider,
}));
vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}));

const { getProviderCredentials } = await import("../../src/sse/services/auth.js");
const log = await import("../../src/sse/utils/logger.js");
const {
  normalizeModelIdForAllowlist, stripKnownModelPrefix,
  disabledSetFor, explicitEnabledCandidates,
} = await import("../../src/shared/utils/modelAllowlist.js");

const conn = (id, provider, psd = {}) => ({
  id, provider, name: id, isActive: true, apiKey: `key-${id}`,
  providerSpecificData: psd,
});

beforeEach(() => {
  vi.clearAllMocks();
  state.connections = [];
  state.disabled = {};
  dbMocks.getProviderConnections.mockImplementation(async ({ provider } = {}) =>
    state.connections.filter((c) => !provider || c.provider === provider));
  dbMocks.updateProviderConnection.mockResolvedValue(null);
  dbMocks.getSettings.mockResolvedValue({});
  dbMocks.getProxyPools.mockResolvedValue([]);
  dbMocks.getDisabledModels.mockImplementation(async () => state.disabled);
});

describe("helper case-insensitive", { timeout: 20000 }, () => {
  it("normalize: lowercase sesudah strip suffix + prefix case-insensitive", () => {
    expect(normalizeModelIdForAllowlist("MyPrefix/Model-A[1M](High)", ["myprefix"]))
      .toBe("model-a");
    expect(normalizeModelIdForAllowlist("MODEL-A", [])).toBe("model-a");
    expect(normalizeModelIdForAllowlist("Vendor/Model-A", ["myprefix"]))
      .toBe("vendor/model-a");
  });
  it("stripKnownModelPrefix: prefix case-insensitive, sisa verbatim", () => {
    expect(stripKnownModelPrefix("MyPrefix/Model-A[1m]", ["myprefix"]))
      .toBe("Model-A[1m]");
    expect(stripKnownModelPrefix("Vendor/Model-A", ["myprefix"]))
      .toBe("Vendor/Model-A");
  });
  it("disabledSetFor: kunci case-insensitive", () => {
    const set = disabledSetFor(
      { CoDeX: ["GPT-A"], CX: ["cx/GPT-B"], lain: ["gpt-c"] },
      ["codex", "cx"]);
    expect([...set].sort()).toEqual(["gpt-a", "gpt-b"]);
  });
  it("dedupe kandidat case-insensitive, verbatim pertama dipertahankan", () => {
    const conns = [
      conn("a", "codex", { enabledModels: ["Model-A", "model-a"] }),
      conn("b", "codex", { enabledModels: ["MODEL-A", "Model-B"] }),
    ];
    expect(explicitEnabledCandidates(conns, ["codex", "cx"]))
      .toEqual(["Model-A", "Model-B"]);
  });
});

describe("routing case-insensitive", { timeout: 20000 }, () => {
  it("enabled beda case/suffix/prefix tetap melayani", async () => {
    state.connections = [conn("oc1", "openai-compatible-abc", {
      prefix: "myprefix",
      enabledModels: ["Model-A", "MyPrefix/Model-B", "model-c"],
    })];
    for (const model of ["model-a", "MODEL-A[1M](HIGH)", "model-b",
      "MYPREFIX/Model-C"]) {
      const ok = await getProviderCredentials(
        "openai-compatible-abc", null, model);
      expect(ok.connectionId).toBe("oc1");
    }
    const denied = await getProviderCredentials(
      "openai-compatible-abc", null, "Model-D");
    expect(denied.permanentDenied).toMatchObject({ status: 403 });
  });
  it("disabled kunci+entri beda case tetap memblokir", async () => {
    state.connections = [conn("cx1", "codex", {})];
    state.disabled = { CoDeX: ["GPT-A"], CX: ["cx/GPT-B"] };
    for (const model of ["gpt-a", "GPT-B"]) {
      const denied = await getProviderCredentials("codex", null, model);
      expect(denied.permanentDenied).toMatchObject({
        status: 403, code: "modelNotEnabled",
      });
    }
    expect((await getProviderCredentials("codex", null, "gpt-c"))
      .connectionId).toBe("cx1");
  });
  it("isAllowlistProvider lower: provider id kapital tetap ditegakkan", async () => {
    state.connections = [conn("oc1", "OpenAI-Compatible-ABC", {
      enabledModels: ["model-a"],
    })];
    const denied = await getProviderCredentials(
      "OpenAI-Compatible-ABC", null, "model-b");
    expect(denied.permanentDenied).toMatchObject({ status: 403 });
  });
});

describe("disabledGateModel di auth", { timeout: 20000 }, () => {
  it("dedicated: enabled exempt, disabled 'search' memblokir (case-insensitive)", async () => {
    state.connections = [conn("tv1", "tavily", { enabledModels: ["lain"] })];
    const ok = await getProviderCredentials(
      "tavily", null, "websearch:tavily", { disabledGateModel: "search" });
    expect(ok.connectionId).toBe("tv1");
    state.disabled = { TAVILY: ["SEARCH"] };
    const denied = await getProviderCredentials(
      "tavily", null, "websearch:tavily", { disabledGateModel: "search" });
    expect(denied.permanentDenied).toMatchObject({
      status: 403, code: "modelNotEnabled",
    });
  });
  it("noAuth: gate disabled sebelum koneksi virtual", async () => {
    state.disabled = { searxng: ["search"] };
    const denied = await getProviderCredentials(
      "searxng", null, "websearch:searxng", { disabledGateModel: "search" });
    expect(denied.permanentDenied).toMatchObject({ status: 403 });
    state.disabled = {};
    const ok = await getProviderCredentials(
      "searxng", null, "websearch:searxng", { disabledGateModel: "search" });
    expect(ok.id).toBe("noauth");
  });
  it("tanpa disabledGateModel kunci semu tetap exempt disabled", async () => {
    state.connections = [conn("tv1", "tavily", {})];
    state.disabled = { tavily: ["search"] };
    const ok = await getProviderCredentials("tavily", null, "websearch:tavily");
    expect(ok.connectionId).toBe("tv1");
  });
});

describe("pin vs allowlist/disabled", { timeout: 20000 }, () => {
  const seedTwo = () => {
    state.connections = [
      conn("pin1", "openai-compatible-abc", {
        prefix: "myprefix", enabledModels: ["model-a"],
      }),
      conn("other1", "openai-compatible-abc", {
        prefix: "myprefix", enabledModels: ["model-b"],
      }),
    ];
  };
  it("non-strict: pin allowlist-denied fallback ke koneksi lain + log warn", async () => {
    seedTwo();
    const ok = await getProviderCredentials(
      "openai-compatible-abc", null, "model-b",
      { preferredConnectionId: "pin1" });
    expect(ok.connectionId).toBe("other1");
    expect(log.warn.mock.calls.flat().join(" ")).toMatch(/pin/i);
    expect(log.warn.mock.calls.flat().join(" ")).toMatch(/allowlist/i);
  });
  it("non-strict: pin tidak override disabled", async () => {
    seedTwo();
    state.disabled = { "openai-compatible-abc": ["model-b"] };
    const denied = await getProviderCredentials(
      "openai-compatible-abc", null, "model-b",
      { preferredConnectionId: "other1" });
    expect(denied.permanentDenied).toMatchObject({ status: 403 });
  });
  it("strict allowlist: 409 + log warn alasan, nol rotasi", async () => {
    seedTwo();
    const denied = await getProviderCredentials(
      "openai-compatible-abc", null, "model-b",
      { strictPreferredConnectionId: "pin1" });
    expect(denied.pinnedUnavailable).toMatchObject({ status: 409 });
    expect(denied.connectionId).toBeUndefined();
    const warnings = log.warn.mock.calls.flat().join(" ");
    expect(warnings).toMatch(/409|pinned/i);
    expect(warnings).toMatch(/allowlist/i);
  });
  it("strict disabled: 409 + log warn alasan (bukan senyap)", async () => {
    seedTwo();
    state.disabled = { "openai-compatible-abc": ["model-b"] };
    const denied = await getProviderCredentials(
      "openai-compatible-abc", null, "model-b",
      { strictPreferredConnectionId: "other1" });
    expect(denied.pinnedUnavailable).toMatchObject({ status: 409 });
    const warnings = log.warn.mock.calls.flat().join(" ");
    expect(warnings).toMatch(/409|pinned/i);
    expect(warnings).toMatch(/disabled/i);
  });
});
