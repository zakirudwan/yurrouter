// YurRouter — unit test resolveEvalDefaultModel (default halaman Evals).
// Run: cd tests && npx vitest run eval-default-model.test.js

import { describe, it, expect } from "vitest";
import { resolveEvalDefaultModel } from "@/lib/yur/evalDefaultModel.js";

// Alias -> id kanonis (cermin ALIAS_TO_ID untuk provider yang dipakai tes).
const resolveProviderId = (p) => ({ ag: "antigravity", gc: "gemini-cli" }[p] || p);

describe("resolveEvalDefaultModel", () => {
  it("model eval terakhir masih ada (riwayat id vs nilai alias) -> pakai itu", () => {
    const available = ["ag/gemini-4-hydrogen-low", "ag/gemini-2.5-flash", "gc/gemini-2.5-flash"];
    expect(
      resolveEvalDefaultModel({ provider: "antigravity", model: "gemini-2.5-flash" }, available, resolveProviderId)
    ).toBe("ag/gemini-2.5-flash");
  });

  it("model eval terakhir masih ada (riwayat alias vs nilai alias) -> pakai itu", () => {
    const available = ["ag/gemini-4-hydrogen-low", "gc/gemini-2.5-flash"];
    expect(
      resolveEvalDefaultModel({ provider: "gc", model: "gemini-2.5-flash" }, available, resolveProviderId)
    ).toBe("gc/gemini-2.5-flash");
  });

  it("model eval terakhir sudah tidak ada -> model pertama yang tersedia", () => {
    const available = ["ag/gemini-4-hydrogen-low", "gc/gemini-2.5-flash"];
    expect(
      resolveEvalDefaultModel({ provider: "antigravity", model: "claude-opus-4-6-thinking" }, available, resolveProviderId)
    ).toBe("ag/gemini-4-hydrogen-low");
  });

  it("tanpa riwayat -> model pertama yang tersedia", () => {
    expect(resolveEvalDefaultModel(null, ["gc/gemini-2.5-flash", "ag/gemini-4-hydrogen-low"], resolveProviderId)).toBe(
      "gc/gemini-2.5-flash"
    );
  });

  it("daftar kosong -> string kosong", () => {
    expect(resolveEvalDefaultModel({ provider: "ag", model: "x" }, [], resolveProviderId)).toBe("");
    expect(resolveEvalDefaultModel(null, [], resolveProviderId)).toBe("");
  });

  it("tanpa resolveProviderId, cocok persis apa adanya", () => {
    expect(resolveEvalDefaultModel({ provider: "ag", model: "m1" }, ["ag/m1", "ag/m2"])).toBe("ag/m1");
  });
});
