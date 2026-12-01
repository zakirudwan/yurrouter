// YurRouter Fase A (item 4) — helper nilai ModelPicker.
import { describe, expect, it } from "vitest";

import {
  humanize,
  parseModelValue,
  resolveProviderFromCatalog,
  resolveProviderDisplayName,
  filterModelsByConnection,
} from "../../src/shared/utils/modelValue.js";

describe("parseModelValue", () => {
  it("returns empty parts for empty values", () => {
    expect(parseModelValue("")).toEqual({ provider: null, model: "", label: "" });
    expect(parseModelValue(null)).toEqual({ provider: null, model: "", label: "" });
    expect(parseModelValue(undefined)).toEqual({ provider: null, model: "", label: "" });
  });

  it("treats a value without slash as a combo name", () => {
    expect(parseModelValue("smart-combo")).toEqual({ provider: null, model: "smart-combo", label: "smart-combo" });
  });

  it("splits alias/model-id", () => {
    expect(parseModelValue("anthropic/claude-sonnet-4")).toEqual({
      provider: "anthropic", model: "claude-sonnet-4", label: "claude-sonnet-4",
    });
  });

  it("keeps extra slashes in the model part", () => {
    expect(parseModelValue("a/b/c")).toEqual({ provider: "a", model: "b/c", label: "b/c" });
  });

  it("trims whitespace and rejects a leading slash", () => {
    expect(parseModelValue("  ag/gemini-2.5-flash  ")).toEqual({
      provider: "ag", model: "gemini-2.5-flash", label: "gemini-2.5-flash",
    });
    expect(parseModelValue("/model-only")).toEqual({ provider: null, model: "/model-only", label: "/model-only" });
  });
});

describe("resolveProviderFromCatalog", () => {
  const catalog = [
    { id: "anthropic", alias: "anthropic", name: "Anthropic" },
    { id: "antigravity", alias: "ag", name: "Antigravity" },
    { id: "gemini-cli", alias: "gemini-cli", name: "Gemini CLI" },
  ];

  it("matches by alias first", () => {
    expect(resolveProviderFromCatalog(catalog, "ag")).toMatchObject({ id: "antigravity" });
  });

  it("matches by id when alias differs or equals id", () => {
    expect(resolveProviderFromCatalog(catalog, "antigravity")).toMatchObject({ id: "antigravity" });
    expect(resolveProviderFromCatalog(catalog, "gemini-cli")).toMatchObject({ id: "gemini-cli" });
  });

  it("returns null on miss or bad input", () => {
    expect(resolveProviderFromCatalog(catalog, "nope")).toBeNull();
    expect(resolveProviderFromCatalog(catalog, "")).toBeNull();
    expect(resolveProviderFromCatalog([], "ag")).toBeNull();
    expect(resolveProviderFromCatalog(null, "ag")).toBeNull();
  });
});

describe("humanize", () => {
  it("title-cases dashed ids", () => {
    expect(humanize("gemini-cli")).toBe("Gemini Cli");
    expect(humanize("")).toBe("Unknown");
  });
});

describe("resolveProviderDisplayName", () => {
  const catalog = [
    { id: "antigravity", alias: "ag", name: "Antigravity" },
    { id: "anthropic", alias: "anthropic", name: "Anthropic" },
  ];

  it("prefers the registry name over the connection name", () => {
    expect(resolveProviderDisplayName(catalog, "antigravity", "user@example.com")).toBe("Antigravity");
    expect(resolveProviderDisplayName(catalog, "ag", "user@example.com")).toBe("Antigravity");
  });

  it("never shows an email when the provider is not in the catalog", () => {
    expect(resolveProviderDisplayName([], "some-node", "user@example.com")).toBe("Some Node");
    expect(resolveProviderDisplayName([], "some-node", "")).toBe("Some Node");
  });

  it("keeps a non-email custom connection label", () => {
    expect(resolveProviderDisplayName([], "my-ollama", "Ollama Rumah")).toBe("Ollama Rumah");
  });
});

describe("filterModelsByConnection", () => {
  const models = [
    { id: "a/m1", connectionIds: null },
    { id: "a/m2", connectionIds: ["c1"] },
    { id: "a/m3", connectionIds: ["c1", "c2"] },
    { id: "a/m4", connectionIds: ["c2"] },
  ];

  it("keeps static models and the account's live models", () => {
    expect(filterModelsByConnection(models, "c1").map((m) => m.id)).toEqual(["a/m1", "a/m2", "a/m3"]);
    expect(filterModelsByConnection(models, "c2").map((m) => m.id)).toEqual(["a/m1", "a/m3", "a/m4"]);
  });

  it("returns everything without a connection", () => {
    expect(filterModelsByConnection(models, "")).toHaveLength(4);
    expect(filterModelsByConnection(models, null)).toHaveLength(4);
    expect(filterModelsByConnection([], "c1")).toEqual([]);
  });
});
