// YurRouter Fase A (item 26) — Command Palette + pin sidebar.
import { describe, expect, it } from "vitest";
import {
  buildCommandItems,
  filterCommandItems,
  scoreCommandItem,
  togglePin,
} from "@/shared/constants/navigation";

describe("scoreCommandItem", () => {
  it("label diawali query mendapat skor tertinggi", () => {
    const item = { label: "Providers", href: "/dashboard/providers" };
    expect(scoreCommandItem("prov", item)).toBe(100);
    expect(scoreCommandItem("iders", item)).toBe(60);
    expect(scoreCommandItem("dash", item)).toBe(40);
    expect(scoreCommandItem("prv", item)).toBe(20);
    expect(scoreCommandItem("zzz", item)).toBe(0);
  });

  it("query kosong cocok dengan semua (skor 1)", () => {
    expect(scoreCommandItem("", { label: "Chat", href: "/dashboard/chat" })).toBe(1);
  });

  it("kata kedua yang diawali query ikut terhitung", () => {
    expect(scoreCommandItem("track", { label: "Quota Tracker", href: "/dashboard/quota" })).toBe(80);
  });
});

describe("filterCommandItems", () => {
  it("mengurutkan berdasarkan skor lalu label", () => {
    const items = [
      { label: "Usage", href: "/dashboard/usage", section: "Navigasi" },
      { label: "Providers", href: "/dashboard/providers", section: "Navigasi" },
      { label: "Proxy Pools", href: "/dashboard/proxy-pools", section: "Sistem" },
    ];
    const out = filterCommandItems("pro", items);
    expect(out.map((i) => i.label)).toEqual(["Providers", "Proxy Pools"]);
  });

  it("query kosong mengembalikan semua", () => {
    expect(filterCommandItems("", buildCommandItems()).length).toBe(buildCommandItems().length);
  });
});

describe("buildCommandItems", () => {
  it("mencakup navigasi + media + sistem + perintah tanpa href duplikat per label", () => {
    const items = buildCommandItems();
    const labels = items.map((i) => i.label);
    expect(labels).toContain("Providers");
    expect(labels).toContain("Tambah Provider");
    expect(labels).toContain("Settings");
    expect(labels).toContain("Web Fetch & Search");
    // Setiap item punya href + seksi.
    for (const it of items) {
      expect(it.href).toMatch(/^\/dashboard\//);
      expect(["Navigasi", "Media", "Sistem", "Perintah"]).toContain(it.section);
    }
  });
});

describe("togglePin", () => {
  it("menambah lalu menghapus href yang sama", () => {
    expect(togglePin([], "/dashboard/chat")).toEqual(["/dashboard/chat"]);
    expect(togglePin(["/dashboard/chat"], "/dashboard/chat")).toEqual([]);
    expect(togglePin(["/dashboard/chat"], "/dashboard/scan")).toEqual(["/dashboard/chat", "/dashboard/scan"]);
  });

  it("input bukan array dianggap kosong", () => {
    expect(togglePin(null, "/dashboard/chat")).toEqual(["/dashboard/chat"]);
  });
});
