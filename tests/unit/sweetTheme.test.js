// YurRouter Fase A (item 2) — helper palet manis.
import { describe, expect, it } from "vitest";

import { SWEET_COLORS, NAV_COLORS, navColor, withAlpha, DEFAULT_NAV_COLOR } from "../../src/shared/constants/sweetTheme.js";

describe("SWEET_COLORS", () => {
  it("holds the six user-ordered colors", () => {
    expect(SWEET_COLORS).toEqual({
      pink: "#FFA8C5",
      lavender: "#C4B5FD",
      mint: "#7ED3A6",
      peach: "#FFB59E",
      butter: "#FFD166",
      blue: "#2F6BFF",
    });
    for (const c of Object.values(SWEET_COLORS)) expect(c).toMatch(/^#[0-9A-F]{6}$/);
  });

  it("covers every main nav href", () => {
    for (const href of [
      "/dashboard/endpoint", "/dashboard/providers", "/dashboard/combos",
      "/dashboard/usage", "/dashboard/quota", "/dashboard/free-pool",
      "/dashboard/basic-chat", "/dashboard/scan", "/dashboard/routing",
      "/dashboard/token-saver", "/dashboard/cli-tools",
    ]) {
      expect(NAV_COLORS[href]).toMatch(/^#[0-9A-F]{6}$/);
    }
  });
});

describe("navColor", () => {
  it("matches the longest prefix", () => {
    expect(navColor("/dashboard/providers")).toBe(SWEET_COLORS.mint);
    expect(navColor("/dashboard/providers/abc")).toBe(SWEET_COLORS.mint);
    expect(navColor("/dashboard/media-providers/tts")).toBe(SWEET_COLORS.pink);
    expect(navColor("/dashboard/profile")).toBe(SWEET_COLORS.blue);
  });

  it("falls back to logo blue for unknown paths", () => {
    expect(navColor("/dashboard/nope")).toBe(DEFAULT_NAV_COLOR);
    expect(navColor("")).toBe(DEFAULT_NAV_COLOR);
  });
});

describe("withAlpha", () => {
  it("appends a two-digit alpha hex", () => {
    expect(withAlpha("#FFA8C5", 0.12)).toBe("#FFA8C51f");
    expect(withAlpha("#2F6BFF", 1)).toBe("#2F6BFFff");
    expect(withAlpha("#2F6BFF", 0)).toBe("#2F6BFF00");
  });

  it("clamps alpha and passes bad hex through", () => {
    expect(withAlpha("#2F6BFF", 2)).toBe("#2F6BFFff");
    expect(withAlpha("#2F6BFF", -1)).toBe("#2F6BFF00");
    expect(withAlpha("red", 0.5)).toBe("red");
    expect(withAlpha("#FFF", 0.5)).toBe("#FFF");
  });
});
