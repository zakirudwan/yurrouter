// YurRouter — unit test resolveEvalDefaultModel (default halaman Evals).
// Run: cd tests && npx vitest run eval-default-model.test.js

import { describe, it, expect } from "vitest";
import { mergeModelValues, nextEvalPreselect, resolveEvalDefaultModel } from "@/lib/yur/evalDefaultModel.js";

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

describe("mergeModelValues (pemuatan bertahap statis -> +live)", () => {
  it("gabung tanpa duplikat, urut dipertahankan", () => {
    expect(mergeModelValues(["ag/a", "ag/b"], [["ag/b", "ag/c"], ["gc/x"]])).toEqual(["ag/a", "ag/b", "ag/c", "gc/x"]);
  });

  it("tahan null / kosong", () => {
    expect(mergeModelValues(null, null)).toEqual([]);
    expect(mergeModelValues(["ag/a"], [null, [], ["ag/a"]])).toEqual(["ag/a"]);
  });
});

describe("nextEvalPreselect (efek preselect, nilai manual tidak ditimpa)", () => {
  const last = { provider: "ag", model: "gemini-4-hydrogen-high" };

  it("kosong + daftar statis saja -> model eval terakhir (ada di statis)", () => {
    const out = nextEvalPreselect({
      modelValue: "", autoAppliedValue: null,
      availableModels: ["ag/gemini-4-hydrogen-high", "ag/gemini-4-hydrogen-low"],
      lastEval: last, resolveProviderId,
    });
    expect(out).toBe("ag/gemini-4-hydrogen-high");
  });

  it("nilai otomatis lama ditingkatkan saat model eval terakhir baru muncul di daftar", () => {
    const out = nextEvalPreselect({
      modelValue: "ag/gemini-4-hydrogen-low", autoAppliedValue: "ag/gemini-4-hydrogen-low",
      availableModels: ["ag/gemini-4-hydrogen-low", "ag/gemini-4-hydrogen-high"],
      lastEval: last, resolveProviderId,
    });
    expect(out).toBe("ag/gemini-4-hydrogen-high");
  });

  it("pilihan manual pengguna tidak pernah ditimpa", () => {
    const out = nextEvalPreselect({
      modelValue: "gc/gemini-2.5-flash", autoAppliedValue: "ag/gemini-4-hydrogen-low",
      availableModels: ["ag/gemini-4-hydrogen-low", "ag/gemini-4-hydrogen-high", "gc/gemini-2.5-flash"],
      lastEval: last, resolveProviderId,
    });
    expect(out).toBeNull();
  });

  it("nilai sudah sama dengan default -> null (tidak ada perubahan)", () => {
    const out = nextEvalPreselect({
      modelValue: "ag/gemini-4-hydrogen-high", autoAppliedValue: "ag/gemini-4-hydrogen-high",
      availableModels: ["ag/gemini-4-hydrogen-high", "ag/gemini-4-hydrogen-low"],
      lastEval: last, resolveProviderId,
    });
    expect(out).toBeNull();
  });

  it("daftar kosong -> null", () => {
    expect(nextEvalPreselect({
      modelValue: "", autoAppliedValue: null, availableModels: [], lastEval: last, resolveProviderId,
    })).toBeNull();
  });
});
