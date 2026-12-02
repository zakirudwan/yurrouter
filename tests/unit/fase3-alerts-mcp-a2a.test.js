// Fase 3 kandidat 8+9 — MCP 14 tools + A2A read-only (logika murni, deps inject).
import { describe, it, expect } from "vitest";
import {
  MCP14_TOOL_NAMES, mcp14ToolDefinitions, mcp14Authorize,
  executeMcp14Tool, handleMcp14Rpc,
} from "../../src/lib/yur/mcp14.js";
import {
  A2A_SKILLS, buildAgentCard, a2aGate, handleA2aRpc, createA2aTaskStore,
} from "../../src/lib/yur/a2a.js";

const deps = {
  getApiKeys: async () => [{ id: "k1", name: "utama", key: "sk-rahasia", isActive: true, createdAt: "2026-01-01" }],
  getCombos: async () => [{ id: "c1", name: "main", kind: "chat", models: ["a/b"] }],
  getCustomModels: async () => [{ id: "m1" }],
  getModelAliases: async () => ({ alias1: "a/b" }),
  getProviderConnections: async () => [{ id: "p1", provider: "openai", name: "akun", isActive: true, apiKey: "rahasia" }],
  getSettings: async () => ({ requireLogin: true, webhookEnabled: false, webhookSecret: "rahasia" }),
  getUsageStats: async () => ({
    totalRequests: 10, totalCost: 1.5,
    byProvider: { openai: { requests: 10 } },
    byApiKey: { x: { keyName: "utama", requests: 10, promptTokens: 5, completionTokens: 5, cost: 1.5, apiKeyKey: "sk-rahasia" } },
  }),
  listNotifications: async () => [{ id: 1, kind: "quota", title: "Kuota habis" }],
  countActiveNotifications: async () => 1,
  listModelHealth: async () => [{ status: "ok" }, { status: "dead" }, { status: "ok" }],
  listFreeQuotaStates: async () => [],
  createBackup: async () => ({ magic: "YURBACKUP", ciphertext: "abc" }),
  version: "1.1.2",
};

describe("MCP14", () => {
  it("tepat 14 tools sesuai daftar kandidat", () => {
    expect(MCP14_TOOL_NAMES).toHaveLength(14);
    expect(mcp14ToolDefinitions().map((t) => t.name)).toEqual(MCP14_TOOL_NAMES);
  });
  it("auth fail-closed: token kosong/salah ditolak", () => {
    expect(mcp14Authorize("", "apa pun")).toBe(false);
    expect(mcp14Authorize("token-benar", "")).toBe(false);
    expect(mcp14Authorize("token-benar", "token-salah")).toBe(false);
    expect(mcp14Authorize("token-benar", "token-benar")).toBe(true);
  });
  it("list_keys/list_providers/get_settings tidak membocorkan secret", async () => {
    for (const tool of ["list_keys", "list_providers", "get_settings", "team_usage", "usage_summary"]) {
      const out = await executeMcp14Tool(tool, {}, deps);
      expect(JSON.stringify(out), tool).not.toContain("rahasia");
    }
  });
  it("backup_create wajib passphrase", async () => {
    await expect(executeMcp14Tool("backup_create", {}, deps)).rejects.toThrow(/passphrase/);
    const ok = await executeMcp14Tool("backup_create", { passphrase: "panjang-sekali" }, deps);
    expect(ok.created).toBe(true);
  });
  it("cache_stats jujur belum aktif; resilience menghitung status", async () => {
    expect((await executeMcp14Tool("cache_stats", {}, deps)).enabled).toBe(false);
    expect((await executeMcp14Tool("resilience_status", {}, deps)).byStatus).toEqual({ ok: 2, dead: 1 });
  });
  it("JSON-RPC initialize/tools/list/tools/call + method asing", async () => {
    const init = await handleMcp14Rpc({ jsonrpc: "2.0", id: 1, method: "initialize" }, deps);
    expect(init.result.serverInfo.name).toBe("YurRouter");
    const list = await handleMcp14Rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, deps);
    expect(list.result.tools).toHaveLength(14);
    const call = await handleMcp14Rpc(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_health", arguments: {} } }, deps);
    expect(call.result.structuredContent.status).toBe("ok");
    const bad = await handleMcp14Rpc({ jsonrpc: "2.0", id: 4, method: "tidak/ada" }, deps);
    expect(bad.error.code).toBe(-32601);
    const badTool = await handleMcp14Rpc(
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "hapus_semua" } }, deps);
    expect(badTool.error).toBeTruthy();
  });
});

describe("A2A", () => {
  it("6 skill read-only + agent card", () => {
    expect(A2A_SKILLS).toHaveLength(6);
    const card = buildAgentCard("https://router.example", "1.1.2");
    expect(card.url).toBe("https://router.example/api/a2a");
    expect(card.skills.map((s) => s.id)).toContain("health-check");
    expect(JSON.stringify(card)).not.toContain("tool");
  });
  it("gate: off 503, nyala tanpa token 401, token salah 401, benar 200", () => {
    expect(a2aGate({ enabled: false, configuredToken: "", presentedToken: "" }).status).toBe(503);
    expect(a2aGate({ enabled: true, configuredToken: "", presentedToken: "x" }).status).toBe(401);
    expect(a2aGate({ enabled: true, configuredToken: "benar", presentedToken: "salah" }).status).toBe(401);
    expect(a2aGate({ enabled: true, configuredToken: "benar", presentedToken: "benar" }).status).toBe(200);
  });
  it("message/send menjalankan skill read-only + tasks/get/list/cancel", async () => {
    const store = createA2aTaskStore();
    const rpcDeps = { store, toolDeps: deps };
    const sent = await handleA2aRpc(
      { jsonrpc: "2.0", id: 1, method: "message/send", params: { skill: "health-check" } }, rpcDeps);
    expect(sent.result.status.state).toBe("completed");
    expect(sent.result.artifacts[0].parts[0].data.status).toBe("ok");
    const got = await handleA2aRpc(
      { jsonrpc: "2.0", id: 2, method: "tasks/get", params: { id: sent.result.id } }, rpcDeps);
    expect(got.result.id).toBe(sent.result.id);
    const list = await handleA2aRpc({ jsonrpc: "2.0", id: 3, method: "tasks/list", params: {} }, rpcDeps);
    expect(list.result.total).toBe(1);
    const stream = await handleA2aRpc(
      { jsonrpc: "2.0", id: 4, method: "message/stream", params: { skill: "list-combos" } }, rpcDeps);
    expect(stream.result.events).toHaveLength(3);
    expect(stream.result.events[2].final).toBe(true);
  });
  it("skill asing / tanpa skill ditolak", async () => {
    const store = createA2aTaskStore();
    const noSkill = await handleA2aRpc({ jsonrpc: "2.0", id: 1, method: "message/send", params: {} }, { store, toolDeps: deps });
    expect(noSkill.error.code).toBe(-32602);
    const badSkill = await handleA2aRpc(
      { jsonrpc: "2.0", id: 2, method: "message/send", params: { skill: "chat" } }, { store, toolDeps: deps });
    expect(badSkill.error.code).toBe(-32601);
  });
});
