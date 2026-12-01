// YurRouter Fase A (item 4) — helper nilai ModelPicker.
import { describe, expect, it } from "vitest";

import {
  humanize,
  parseModelValue,
  resolveProviderFromCatalog,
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
