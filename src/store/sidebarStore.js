// YurRouter Fase A (item 26) — state Sidebar + Command Palette.
//
// Zustand store (pola yang sama seperti headerSearchStore): dibaca dua
// instans Sidebar (desktop + drawer mobile) + host Command Palette,
// supaya ketiganya selalu sepakat. Pin + mode rapat persisten di
// localStorage; paletteOpen hanya state sesi.

"use client";

import { create } from "zustand";
import { togglePin } from "@/shared/navigation";

const PINS_KEY = "yur-sidebar-pins";
const COMPACT_KEY = "yur-sidebar-compact";
const UTILITAS_KEY = "yur-sidebar-utilitas-open";
const SYSTEM_KEY = "yur-sidebar-system-open";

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

// Grup collapsible (item 14): default terbuka supaya tidak ada menu yang
// tiba-tiba hilang; pilihan user disimpan ("0" = dilipat).
function readGroupOpen(key) {
  try {
    return globalThis.localStorage.getItem(key) !== "0";
  } catch {
    return true;
  }
}

function writeFlag(key, value) {
  try {
    globalThis.localStorage.setItem(key, value ? "1" : "0");
  } catch { /* penyimpanan gagal = non-fatal */ }
}

export const useSidebarStore = create((set, get) => ({
  pinned: typeof window === "undefined" ? [] : readPins(),
  compact: typeof window === "undefined" ? false : readCompact(),
  utilitasOpen: typeof window === "undefined" ? true : readGroupOpen(UTILITAS_KEY),
  systemOpen: typeof window === "undefined" ? true : readGroupOpen(SYSTEM_KEY),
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

  setUtilitasOpen: (open) => {
    writeFlag(UTILITAS_KEY, !!open);
    set({ utilitasOpen: !!open });
  },
  toggleUtilitas: () => get().setUtilitasOpen(!get().utilitasOpen),

  setSystemOpen: (open) => {
    writeFlag(SYSTEM_KEY, !!open);
    set({ systemOpen: !!open });
  },
  toggleSystem: () => get().setSystemOpen(!get().systemOpen),

  setPaletteOpen: (open) => set({ paletteOpen: !!open }),
  togglePalette: () => set((s) => ({ paletteOpen: !s.paletteOpen })),
}));
