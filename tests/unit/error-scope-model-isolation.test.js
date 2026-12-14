// 9RouterX #269: model refusals must not lock sibling models on a shared
// key; account-wide refusals must lock every model.
import { describe, expect, it } from "vitest";
import { classifyErrorScope } from "../../open-sse/services/accountFallback.js";

describe("classifyErrorScope", () => {
  it("account signals lock the whole key", () => {
    expect(classifyErrorScope(401, '{"error":{"code":"invalid_api_key"}}', "gpt-x")).toBe("account");
    expect(classifyErrorScope(429, "Rate limit exceeded for this account", "gpt-x")).toBe("account");
    expect(classifyErrorScope(403, "quota exceeded for all models", "gpt-x")).toBe("account");
    expect(classifyErrorScope(401, "Incorrect API key provided", "gpt-x")).toBe("account");
    expect(classifyErrorScope(429, '{"error":{"scope":"api_key"}}', "gpt-x")).toBe("account");
  });

  it("model signals stay model-scoped even on 401/403/429", () => {
    expect(classifyErrorScope(403, '{"error":{"code":"model_not_in_plan"}}', "gpt-x")).toBe("model");
    expect(classifyErrorScope(429, "per-model rate limit reached", "gpt-x")).toBe("model");
    expect(classifyErrorScope(404, "model not found", "gpt-x")).toBe("model");
    expect(classifyErrorScope(429, "Slow down: gpt-x is at capacity", "gpt-x")).toBe("model");
    expect(classifyErrorScope(429, '{"error":{"model":"gpt-x","message":"slow down"}}', "gpt-x")).toBe("model");
  });

  it("whole-ID match: a limit naming model-abc says nothing about model-a", () => {
    expect(classifyErrorScope(429, "model-abc rate limited", "model-a")).toBe("model"); // default, not via name
    expect(classifyErrorScope(429, "account rate limit: model-abc", "model-a")).toBe("account");
  });

  it("generic errors keep previous model-scoped behaviour", () => {
    expect(classifyErrorScope(503, "upstream exploded", "gpt-x")).toBe("model");
    expect(classifyErrorScope(401, "unauthorized", "gpt-x")).toBe("model");
    expect(classifyErrorScope(429, "too many requests", "gpt-x")).toBe("model");
  });
});
