/**
 * Tiga perbaikan legacy dashboard:
 * 1. Ikon Material Symbols tidak boleh diterjemahkan i18n runtime —
 *    nama ligature ("language"/"route"/"cancel") ada di kamus literal
 *    ("bahasa"/"rute"/"batal"), menerjemahkannya memecah ligature dan
 *    teks literalnya keluar layout menimpa judul (kartu Bahasa di
 *    Pengaturan, ikon Routing di sidebar).
 * 2. Tanda hasil tes model ber-TTL (expireModelTestResults).
 * 3. Persona inline: applyPersonaBinding mengubah satu binding di
 *    settings.persona existing tanpa menyentuh scope lain, prioritas
 *    resolusi tetap combo > provider > model.
 */
import { describe, it, expect } from "vitest";
import { hasIconAncestor } from "../../src/i18n/runtime.js";
import {
  MODEL_TEST_RESULT_TTL_MS,
  expireModelTestResults,
} from "../../src/app/(dashboard)/dashboard/providers/[id]/modelTestResults.js";
import {
  applyPersonaBinding,
  getPersonaBinding,
} from "../../src/lib/yur/pipelineSettings.js";
import { resolveScopedPersona } from "../../src/lib/yur/persona.js";

function fakeElement(classes, parentElement = null) {
  const set = new Set(classes);
  return {
    // Meniru DOMTokenList asli: iterable + contains (guard ikon i18n
    // mengiterasi classList untuk mencocokkan prefix class).
    classList: {
      contains: (cls) => set.has(cls),
      [Symbol.iterator]: () => set[Symbol.iterator](),
    },
    parentElement,
  };
}

describe("i18n runtime — teks ikon ligature dilewati", () => {
  it("span material-symbols-outlined terdeteksi sebagai ikon", () => {
    expect(hasIconAncestor(fakeElement(["material-symbols-outlined", "text-[20px]"]))).toBe(true);
    expect(hasIconAncestor(fakeElement(["material-symbols-rounded"]))).toBe(true);
    expect(hasIconAncestor(fakeElement(["material-icons"]))).toBe(true);
  });

  it("anak di dalam ikon ikut dilewati, teks biasa tidak", () => {
    const icon = fakeElement(["material-symbols-outlined"]);
    expect(hasIconAncestor(fakeElement([], icon))).toBe(true);
    expect(hasIconAncestor(fakeElement(["text-sm", "font-medium"]))).toBe(false);
    expect(hasIconAncestor(fakeElement([], fakeElement(["flex"])))).toBe(false);
    expect(hasIconAncestor(null)).toBe(false);
  });
});

describe("tanda hasil tes model — TTL", () => {
  it("TTL beberapa detik", () => {
    expect(MODEL_TEST_RESULT_TTL_MS).toBeGreaterThanOrEqual(3000);
    expect(MODEL_TEST_RESULT_TTL_MS).toBeLessThanOrEqual(15000);
  });

  it("expire membuang hanya model yang diminta, tanpa mutasi asal", () => {
    const results = { a: "ok", b: "error", c: "ok" };
    const next = expireModelTestResults(results, ["a", "c"]);
    expect(next).toEqual({ b: "error" });
    expect(results).toEqual({ a: "ok", b: "error", c: "ok" });
    expect(expireModelTestResults(results, "b")).toEqual({ a: "ok", c: "ok" });
  });

  it("tidak ada yang berubah = referensi sama (tanpa render sia-sia)", () => {
    const results = { a: "ok" };
    expect(expireModelTestResults(results, ["tidak-ada"])).toBe(results);
    expect(expireModelTestResults(results, [])).toBe(results);
    expect(expireModelTestResults(null, ["a"])).toEqual({});
  });
});

const BASE_PERSONA = {
  presets: [
    { id: "p-combo", name: "Combo", prompt: "PERSONA-COMBO" },
    { id: "p-provider", name: "Provider", prompt: "PERSONA-PROVIDER" },
    { id: "p-model", name: "Model", prompt: "PERSONA-MODEL" },
  ],
  bindings: { combo: {}, provider: {}, model: {} },
  globalExcludes: ["jangan-persona"],
};
const REQ = { comboName: "Hidrogen", providerId: "antigravity", modelId: "antigravity/gemini-x" };

function applyAll() {
  let persona = BASE_PERSONA;
  for (const [scope, key, presetId] of [
    ["model", "antigravity/gemini-x", "p-model"],
    ["provider", "antigravity", "p-provider"],
    ["combo", "Hidrogen", "p-combo"],
  ]) {
    const { value, error } = applyPersonaBinding(persona, scope, key, { presetId, enabled: true });
    expect(error).toBeNull();
    persona = value;
  }
  return persona;
}

describe("persona inline — applyPersonaBinding", () => {
  it("tempel per model/provider/combo: prioritas combo > provider > model tetap", () => {
    const persona = applyAll();
    expect(getPersonaBinding(persona, "model", "antigravity/gemini-x"))
      .toEqual({ enabled: true, presetId: "p-model" });
    const resolved = resolveScopedPersona({
      presets: persona.presets, bindings: persona.bindings,
      globalExcludes: persona.globalExcludes, ...REQ,
    });
    expect(resolved.preset?.id).toBe("p-combo");
    expect(resolved.scope).toBe("combo");
    // globalExcludes + preset lain dipertahankan apa adanya
    expect(persona.globalExcludes).toEqual([{ keyword: "jangan-persona", mode: "contains" }]);
    expect(persona.presets.map((p) => p.id)).toEqual(["p-combo", "p-provider", "p-model"]);
  });

  it("hapus binding combo: provider menang; binding provider mati = opt-out atas model", () => {
    let persona = applyAll();
    persona = applyPersonaBinding(persona, "combo", "Hidrogen", null).value;
    expect(getPersonaBinding(persona, "combo", "Hidrogen")).toBeNull();
    expect(resolveScopedPersona({
      presets: persona.presets, bindings: persona.bindings, ...REQ,
    }).preset?.id).toBe("p-provider");

    persona = applyPersonaBinding(persona, "provider", "antigravity",
      { presetId: "p-provider", enabled: false }).value;
    const resolved = resolveScopedPersona({
      presets: persona.presets, bindings: persona.bindings, ...REQ,
    });
    expect(resolved.preset).toBeNull();
    expect(resolved.scope).toBe("provider");
    expect(resolved.reason).toBe("binding-disabled");
    // binding model tidak ikut terhapus
    expect(getPersonaBinding(persona, "model", "antigravity/gemini-x")?.presetId).toBe("p-model");
  });

  it("preset baru dibuat sekalian lalu ditempel; id slug unik wajib", () => {
    const { value, error } = applyPersonaBinding(
      BASE_PERSONA, "provider", "openai", { presetId: "", enabled: true },
      { name: "Jawab Ringkas", prompt: "Jawab singkat." },
    );
    expect(error).toBeNull();
    expect(getPersonaBinding(value, "provider", "openai"))
      .toEqual({ enabled: true, presetId: "jawab-ringkas" });
    expect(value.presets.some((p) => p.id === "jawab-ringkas" && p.prompt === "Jawab singkat.")).toBe(true);

    const dupe = applyPersonaBinding(
      value, "model", "openai/x", { presetId: "", enabled: true },
      { name: "Jawab Ringkas", prompt: "Lain." },
    );
    expect(dupe.value).toBeNull();
    expect(dupe.error).toMatch(/sudah dipakai/);
  });

  it("kesalahan isian ditolak dengan pesan, bukan dibuang diam-diam", () => {
    expect(applyPersonaBinding(BASE_PERSONA, "model", "a/b",
      { presetId: "tidak-ada", enabled: true }).error).toMatch(/tidak ada/);
    expect(applyPersonaBinding(BASE_PERSONA, "aneh", "a",
      { presetId: "p-model", enabled: true }).error).toMatch(/tidak dikenal/);
    expect(applyPersonaBinding(BASE_PERSONA, "combo", "  ",
      { presetId: "p-combo", enabled: true }).error).toMatch(/kosong/);
    expect(applyPersonaBinding(BASE_PERSONA, "combo", "Hidrogen",
      { presetId: "", enabled: true }, { name: "Baru", prompt: " " }).error)
      .toMatch(/prompt/);
  });
});
