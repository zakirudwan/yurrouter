// Wiring diagnostik combo di handleChat: target yang dilewati sebelum dispatch
// (kesehatan model / karantina masking) muncul di body error terminal.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "combo-skip-diag-chat-"));

const mocks = vi.hoisted(() => ({
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(async () => ({ shouldFallback: true, cooldownMs: 0 })),
  handleChatCore: vi.fn(),
  filterUnhealthyModels: vi.fn(async (models) => models),
  combos: [],
  settings: { requireApiKey: false, comboStrategy: "fallback" },
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => mocks.settings,
  getModelAliases: async () => ({}),
  getComboByName: async (name) => mocks.combos.find((c) => c.name === name) || null,
  getCombos: async () => mocks.combos,
  getProviderNodes: async () => [],
  getProviderConnections: async () => [],
  getProviderConnectionById: async () => null,
  getCustomModels: async () => [],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => mocks.combos }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: async () => null }));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: vi.fn() }));
vi.mock("@/lib/yur/modelHealth.js", () => ({
  filterUnhealthyModels: mocks.filterUnhealthyModels,
  isRoutable: async () => true,
}));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: mocks.getProviderCredentials,
  markAccountUnavailable: mocks.markAccountUnavailable,
  clearAccountError: vi.fn(),
  extractApiKey: (request) => request.headers.get("Authorization")?.slice(7) || null,
  isValidApiKey: async () => true,
  resolveValidApiKey: async () => ({ key: "sk-test" }),
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_p, c) => c,
  updateProviderCredentials: vi.fn(),
  refreshConnectionCredentials: async (_p, c, opts) => {
    const r = await opts.refreshFn(c);
    return r?.accessToken || r?.copilotToken
      ? { refreshed: true, credentials: { ...c, ...r } }
      : { refreshed: false, credentials: c };
  },
}));
vi.mock("open-sse/handlers/chatCore.js", () => ({
  handleChatCore: mocks.handleChatCore,
}));

const { handleChat } = await import("../../src/sse/handlers/chat.js");
const yurRepo = await import("../../src/lib/db/repos/yurRepo.js");

const post = (body) => new Request("http://localhost/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer sk-test" },
  body: JSON.stringify({ stream: false, messages: [{ role: "user", content: "hi" }], ...body }),
});

const failCore = (status = 503, message = `HTTP ${status}`) => ({
  success: false,
  status,
  error: message,
  response: new Response(JSON.stringify({ error: { message } }),
    { status, headers: { "Content-Type": "application/json" } }),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.combos = [];
  mocks.settings = { requireApiKey: false, comboStrategy: "fallback" };
  mocks.filterUnhealthyModels.mockImplementation(async (models) => models);
  mocks.markAccountUnavailable.mockResolvedValue({ shouldFallback: true, cooldownMs: 0 });
  // Satu akun: setelah gagal dan di-exclude, tidak ada akun tersisa (cegah loop).
  mocks.getProviderCredentials.mockImplementation(async (_provider, excludeConnectionIds) => (
    excludeConnectionIds?.has?.("a1")
      ? { allRateLimited: true, retryAfter: null, retryAfterHuman: "", lastError: "habis" }
      : { connectionId: "a1", connectionName: "a1" }
  ));
  mocks.handleChatCore.mockResolvedValue(failCore(503));
});

describe("handleChat combo diagnostics", () => {
  it("anggota dilewati karena kesehatan lalu semua sisa gagal: skippedTargets availability ada di error terminal", async () => {
    mocks.filterUnhealthyModels.mockImplementation(async (models) => (
      models.filter((m) => m !== "provx/sick-1")
    ));
    mocks.combos = [{ name: "mixcombo", models: ["provx/sick-1", "provx/good-1"] }];

    const res = await handleChat(post({ model: "mixcombo" }));
    const body = await res.json();

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(body.diagnostics).toBeDefined();
    expect(body.diagnostics.comboName).toBe("mixcombo");
    expect(body.diagnostics.strategy).toBe("fallback");
    // poolSize = anggota yang sampai ke dispatcher combo (setelah filter pra-dispatch);
    // anggota yang dibuang terlihat di skippedTargets.
    expect(body.diagnostics.poolSize).toBe(1);
    expect(body.diagnostics.skippedTargets).toEqual([
      { reason: "availability", targets: ["provx/sick-1"] },
    ]);
    expect(body.diagnostics.terminalReason).not.toBe("all_targets_skipped");
    expect(body.diagnostics.attempted).toBeGreaterThanOrEqual(1);
    expect(body.diagnostics.attemptOrder[0].target).toBe("provx/good-1");
    // Upstream hanya dipanggil untuk anggota yang lolos filter kesehatan.
    expect(mocks.handleChatCore.mock.calls.every((c) => c[0].body.model === "provx/good-1")).toBe(true);
  });

  it("tanpa target dilewati: diagnostics tetap ada (terminal all_failed) tanpa skippedTargets", async () => {
    mocks.combos = [{ name: "plaincombo", models: ["provx/good-1", "provx/good-2"] }];

    const res = await handleChat(post({ model: "plaincombo" }));
    const body = await res.json();

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(body.diagnostics.comboName).toBe("plaincombo");
    expect(body.diagnostics.terminalReason).toBe("all_failed");
    expect(body.diagnostics.skippedTargets).toBeUndefined();
    expect(body.diagnostics.attemptOrder).toEqual([
      { target: "provx/good-1", status: 503 },
      { target: "provx/good-2", status: 503 },
    ]);
  });

  it("semua anggota terkarantina masking: 403 tetap, plus diagnostics all_targets_skipped", async () => {
    await yurRepo.upsertMaskingStatus({ provider: "provx", model: "fake-1", verdict: "palsu", score: 10 });
    await yurRepo.upsertMaskingStatus({ provider: "provx", model: "fake-2", verdict: "palsu", score: 10 });
    mocks.combos = [{ name: "allfake", models: ["provx/fake-1", "provx/fake-2"] }];

    const res = await handleChat(post({ model: "allfake" }));
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.error.code).toBe("model_masking_quarantine");
    expect(body.diagnostics.terminalReason).toBe("all_targets_skipped");
    expect(body.diagnostics.skippedTargets).toEqual([
      { reason: "masking_quarantine", targets: ["provx/fake-1", "provx/fake-2"] },
    ]);
    expect(body.diagnostics.attemptOrder).toEqual([]);
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });

  it("sebagian anggota terkarantina masking, sisanya gagal: alasan masking_quarantine ikut dilaporkan", async () => {
    await yurRepo.upsertMaskingStatus({ provider: "provx", model: "fake-1", verdict: "palsu", score: 10 });
    mocks.combos = [{ name: "mixcombo", models: ["provx/fake-1", "provx/good-1"] }];

    const res = await handleChat(post({ model: "mixcombo" }));
    const body = await res.json();

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(body.diagnostics.skippedTargets).toEqual([
      { reason: "masking_quarantine", targets: ["provx/fake-1"] },
    ]);
    expect(body.diagnostics.attempted).toBeGreaterThanOrEqual(1);
  });
});
