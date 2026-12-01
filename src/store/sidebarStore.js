// YurRouter Fase A (item 26) — state Sidebar + Command Palette.
//
// Zustand store (pola yang sama seperti headerSearchStore): dibaca dua
// instans Sidebar (desktop + drawer mobile) + host Command Palette,
// supaya ketiganya selalu sepakat. Pin + mode rapat persisten di
// localStorage; paletteOpen hanya state sesi.

"use client";

import { create } from "zustand";
import { togglePin } from "@/shared/constants/navigation";

const PINS_KEY = "yur-sidebar-pins";
const COMPACT_KEY = "yur-sidebar-compact";

function readPins() {
  try {
    const raw = globalThis.localStorage.getItem(PINS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((h) => typeof h === "string") : [];
  } catch {
    return [];
  }
}

function readCompact() {
  try {
    return globalThis.localStorage.getItem(COMPACT_KEY) === "1";
  } catch {
    return false;
  }
}

export const useSidebarStore = create((set, get) => ({
  pinned: typeof window === "undefined" ? [] : readPins(),
  compact: typeof window === "undefined" ? false : readCompact(),
  paletteOpen: false,

  togglePin: (href) => {
    const next = togglePin(get().pinned, href);
    try {
      globalThis.localStorage.setItem(PINS_KEY, JSON.stringify(next));
    } catch { /* penyimpanan gagal = non-fatal */ }
    set({ pinned: next });
  },

  setCompact: (compact) => {
    try {
      globalThis.localStorage.setItem(COMPACT_KEY, compact ? "1" : "0");
    } catch { /* penyimpanan gagal = non-fatal */ }
    set({ compact: !!compact });
  },

  toggleCompact: () => get().setCompact(!get().compact),

  setPaletteOpen: (open) => set({ paletteOpen: !!open }),
  togglePalette: () => set((s) => ({ paletteOpen: !s.paletteOpen })),
}));
