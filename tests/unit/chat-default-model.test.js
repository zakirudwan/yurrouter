// YurRouter — unit test pickDefaultModel (default BasicChat).
// Run: cd tests && npx vitest run chat-default-model.test.js

import { describe, it, expect } from "vitest";
import { pickDefaultModel, PREFERRED_DEFAULT_MODELS } from "@/lib/yur/chatDefaultModel.js";

const live = (id) => ({ id, name: id, source: "live" });
const stat = (id) => ({ id, name: id, source: "static" });

describe("pickDefaultModel", () => {
  it("Antigravity: pilih gemini-4-hydrogen-low bila ada (bentuk id statis)", () => {
    const models = [
      stat("antigravity/claude-opus-4-6-thinking"),
      stat("antigravity/gemini-4-hydrogen-low"),
      live("gemini-3-flash"),
    ];
    expect(pickDefaultModel("antigravity", models)).toEqual(models[1]);
  });

  it("Antigravity: pilih gemini-4-hydrogen-low bila hanya ada bentuk id live", () => {
    const models = [live("gemini-3-flash"), live("gemini-4-hydrogen-low")];
    expect(pickDefaultModel("antigravity", models)).toEqual(models[1]);
  });

  it("Antigravity: model preferensi tidak ada di daftar -> model live pertama", () => {
    const models = [stat("antigravity/claude-opus-4-6-thinking"), live("gemini-3-flash"), live("gemini-4-hydrogen-high")];
    expect(pickDefaultModel("antigravity", models)).toEqual(models[1]);
  });

  it("tanpa model live, pilih model pertama (perilaku lama)", () => {
    const models = [stat("x/a-model"), stat("x/b-model")];
    expect(pickDefaultModel("x", models)).toEqual(models[0]);
  });

  it("daftar kosong -> null", () => {
    expect(pickDefaultModel("antigravity", [])).toBeNull();
    expect(pickDefaultModel("antigravity", null)).toBeNull();
  });

  it("map preferensi memuat model yang terbukti hidup", () => {
    expect(PREFERRED_DEFAULT_MODELS.antigravity).toBe("gemini-4-hydrogen-low");
  });
});
