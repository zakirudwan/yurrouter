/**
 * Guard ikon i18n runtime berbasis prefix class.
 *
 * Teks di dalam ikon Material Symbols/Icons adalah nama ligature
 * ("language", "route"), bukan teks tampilan — menerjemahkannya memecah
 * ligature dan teks literalnya keluar layout. Guard lama mencocokkan
 * daftar class persis (outlined/rounded/sharp/material-icons), jadi
 * varian class lain yang sah (material-icons-outlined/-round/-two-tone,
 * class dasar material-symbols) lolos dan ikut diterjemahkan.
 *
 * Kontrak baru: class ikon = "material-symbols"/"material-icons" persis
 * atau diawali prefix itu + "-". Class lain yang kebetulan mengandung
 * kata itu di tengah (my-material-symbols-outlined) atau tanpa batas
 * (material-symbolsx) bukan ikon dan teksnya tetap diterjemahkan.
 */
import { describe, expect, it } from "vitest";
import { hasIconAncestor } from "../../src/i18n/runtime.js";

// Fake meniru DOMTokenList asli: iterable + contains.
function fakeElement(classes, parentElement = null) {
  const set = new Set(classes);
  return {
    classList: {
      contains: (cls) => set.has(cls),
      [Symbol.iterator]: () => set[Symbol.iterator](),
    },
    parentElement,
  };
}

describe("i18n runtime — guard ikon prefix class", () => {
  it("varian material-symbols dan material-icons terdeteksi sebagai ikon", () => {
    for (const cls of [
      "material-symbols",
      "material-symbols-outlined",
      "material-symbols-rounded",
      "material-symbols-sharp",
      "material-icons",
      "material-icons-outlined",
      "material-icons-round",
      "material-icons-sharp",
      "material-icons-two-tone",
    ]) {
      expect(hasIconAncestor(fakeElement([cls, "text-[20px]"])), cls).toBe(true);
    }
  });

  it("anak di dalam ikon ikut dilewati", () => {
    const icon = fakeElement(["material-icons-outlined"]);
    expect(hasIconAncestor(fakeElement([], icon))).toBe(true);
    expect(hasIconAncestor(fakeElement(["text-sm"], fakeElement([], icon)))).toBe(true);
  });

  it("class bukan ikon tidak ikut dilewati", () => {
    for (const cls of [
      "material",
      "material-symbolsx",
      "material-iconsx",
      "my-material-symbols-outlined",
      "text-sm",
    ]) {
      expect(hasIconAncestor(fakeElement([cls])), cls).toBe(false);
    }
    expect(hasIconAncestor(fakeElement([], fakeElement(["flex"])))).toBe(false);
    expect(hasIconAncestor(null)).toBe(false);
  });
});
