import { describe, it, expect } from "vitest";
import { resolveProbeTarget, normalizeProbeBaseUrl } from "../../src/lib/yur/probeTarget.js";

describe("probe target dari connection tersimpan", () => {
  it("custom compatible: baseUrl+key dari connection, prefix model dilepas", () => {
    const out = resolveProbeTarget({
      connection: {
        provider: "openai-compatible-x", apiKey: "sk-test",
        providerSpecificData: { baseUrl: "https://api.inferway.ai/v1/", prefix: "inferway" },
        defaultModel: "qwen/qwen4-35b-a3b-uncensored",
      },
      model: "inferway/qwen/qwen4-35b-a3b-uncensored",
    });
    expect(out).toEqual({ baseUrl: "https://api.inferway.ai/v1", apiKey: "sk-test", model: "qwen/qwen4-35b-a3b-uncensored" });
  });
  it("provider bawaan OpenAI-compatible: /chat/completions dilepas", () => {
    const out = resolveProbeTarget({
      connection: { provider: "302ai", apiKey: "k" },
      registryEntry: { baseUrl: "https://api.302.ai/v1/chat/completions" },
      model: "gpt-4o",
    });
    expect(out.baseUrl).toBe("https://api.302.ai/v1");
  });
  it("provider format beda ditolak rapi", () => {
    const out = resolveProbeTarget({
      connection: { provider: "agentrouter", apiKey: "k" },
      registryEntry: { baseUrl: "https://agentrouter.org/v1/messages" },
      model: "x",
    });
    expect(out.error).toMatch(/bukan OpenAI-compatible/);
  });
  it("node custom anthropic/embedding/responses ditolak", () => {
    for (const connection of [
      { provider: "anthropic-compatible-x", apiKey: "k", providerSpecificData: { baseUrl: "https://r/v1" } },
      { provider: "custom-embedding-x", apiKey: "k", providerSpecificData: { baseUrl: "https://e/v1" } },
      { provider: "openai-compatible-x", apiKey: "k", providerSpecificData: { baseUrl: "https://r/v1", apiType: "responses" } },
    ]) {
      expect(resolveProbeTarget({ connection, model: "m" }).error).toMatch(/bukan OpenAI-compatible/);
    }
  });
  it("tanpa key / tanpa connection = error, key tidak bocor di error", () => {
    expect(resolveProbeTarget({ connection: null }).error).toBeTruthy();
    const out = resolveProbeTarget({
      connection: { provider: "openai-compatible-x", providerSpecificData: { baseUrl: "https://x/v1" } },
      model: "m",
    });
    expect(out.error).toMatch(/API key/);
    expect(JSON.stringify(out)).not.toContain("sk-");
  });
  it("normalize buang trailing slash + suffix chat", () => {
    expect(normalizeProbeBaseUrl("https://x/v1/chat/completions/")).toBe("https://x/v1");
    expect(normalizeProbeBaseUrl("")).toBe("");
  });
});
