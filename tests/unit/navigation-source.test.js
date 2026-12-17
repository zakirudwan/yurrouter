// Fase 0+1 — src/shared/navigation.js adalah sumber navigasi tunggal
// plain JS (siap diimpor Svelte), Sidebar React mengonsumsinya.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CORE_NAV_ITEMS,
  NAV_GROUPS,
  NAV_ITEMS,
  SYSTEM_NAV_ITEMS,
  UTILITAS_NAV_ITEMS,
  menuColorVar,
} from "@/shared/navigation";
import { NAV_ITEMS as LEGACY_NAV_ITEMS } from "@/shared/constants/navigation";

describe("sumber navigasi tunggal", () => {
  it("menu inti bawaan tetap di luar Utilitas; fitur sendiri masuk Utilitas", () => {
    expect(CORE_NAV_ITEMS.map((i) => i.href)).toEqual([
      "/dashboard/endpoint",
      "/dashboard/providers",
      "/dashboard/combos",
      "/dashboard/usage",
      "/dashboard/quota",
      "/dashboard/token-saver",
      "/dashboard/cli-tools",
    ]);
    expect(UTILITAS_NAV_ITEMS.map((i) => i.href)).toEqual([
      "/dashboard/traffic",
      "/dashboard/free-pool",
      "/dashboard/free-rankings",
      "/dashboard/chat",
      "/dashboard/basic-chat",
      "/dashboard/scan",
      "/dashboard/radar",
      "/dashboard/evals",
      "/dashboard/gamifikasi",
      "/dashboard/routing",
    ]);
    expect(NAV_ITEMS).toHaveLength(CORE_NAV_ITEMS.length + UTILITAS_NAV_ITEMS.length);
  });

  it("grup berurutan inti -> Utilitas -> System dan href unik", () => {
    expect(NAV_GROUPS.map((g) => g.id)).toEqual(["core", "utilitas", "system"]);
    expect(NAV_GROUPS[2].items).toBe(SYSTEM_NAV_ITEMS);
    const hrefs = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href));
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("setiap item punya href/label/icon/colorToken dan token CSS-nya ada", () => {
    const css = readFileSync(new URL("../../src/app/globals.css", import.meta.url), "utf8");
    for (const item of NAV_GROUPS.flatMap((g) => g.items)) {
      expect(item.href).toMatch(/^\/dashboard\//);
      expect(item.label).toBeTruthy();
      expect(item.icon).toBeTruthy();
      expect(item.colorToken).toBeTruthy();
      expect(css).toContain(`--yr-menu-${item.colorToken}:`);
      expect(css).toContain(`--yr-menu-${item.colorToken}-soft:`);
    }
    expect(menuColorVar(NAV_ITEMS[0])).toBe("var(--yr-menu-endpoint)");
    expect(menuColorVar("scan", true)).toBe("var(--yr-menu-scan-soft)");
  });

  it("ikon Scan memakai ligature yang ada di font (item 7)", () => {
    expect(NAV_ITEMS.find((i) => i.href === "/dashboard/scan")?.icon).toBe("document_scanner");
  });

  it("path lama hanya re-export definisi yang sama, bukan salinan", () => {
    expect(LEGACY_NAV_ITEMS).toBe(NAV_ITEMS);
  });

  it("modul kanonis tidak bergantung React/Next/Zustand/DOM", () => {
    const source = readFileSync(new URL("../../src/shared/navigation.js", import.meta.url), "utf8");
    expect(source).not.toMatch(/from\s+["'](?:react|next|zustand)/);
    expect(source).not.toMatch(/\b(?:window|document|localStorage)\b/);
  });
});
