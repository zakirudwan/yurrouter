// YurRouter Fase A (item 26) — definisi navigasi bersama.
//
// SATU sumber daftar menu untuk Sidebar + Command Palette supaya keduanya
// tidak bisa beda. Dipindah dari Sidebar.js (data sama, tanpa perubahan
// perilaku). Modul ini MURNI (tanpa React/store) + berisi scorer
// pencarian palette dan helper pin — semuanya unit-testable.

import { MEDIA_PROVIDER_KINDS } from "./providerMeta.js";

// Combined entry: webSearch + webFetch share one page at /dashboard/media-providers/web
export const COMBINED_WEB_ITEM = { id: "web", label: "Web Fetch & Search", icon: "travel_explore", href: "/dashboard/media-providers/web" };

export const NAV_ITEMS = [
  { href: "/dashboard/endpoint", label: "Endpoint & Key", icon: "api" },
  { href: "/dashboard/providers", label: "Providers", icon: "dns" },
  { href: "/dashboard/combos", label: "Combo & Vision Adapter", icon: "layers" },
  { href: "/dashboard/usage", label: "Usage", icon: "bar_chart" },
  { href: "/dashboard/traffic", label: "Traffic Inspector", icon: "visibility" },
  { href: "/dashboard/quota", label: "Quota Tracker", icon: "data_usage" },
  { href: "/dashboard/free-pool", label: "Free Pool", icon: "group" },
  { href: "/dashboard/free-rankings", label: "Peringkat Gratis", icon: "leaderboard" },
  { href: "/dashboard/chat", label: "Chat", icon: "chat" },
  { href: "/dashboard/scan", label: "Scan", icon: "scan_search" },
  { href: "/dashboard/radar", label: "Radar", icon: "radar" },
  { href: "/dashboard/evals", label: "Evals", icon: "assessment" },
  { href: "/dashboard/gamifikasi", label: "Gamifikasi", icon: "emoji_events" },
  { href: "/dashboard/routing", label: "Routing", icon: "route" },
  { href: "/dashboard/token-saver", label: "Token Saver", icon: "savings" },
  { href: "/dashboard/cli-tools", label: "CLI Tools", icon: "terminal" },
];

export const SYSTEM_ITEMS = [
  { href: "/dashboard/proxy-pools", label: "Proxy Pools", icon: "lan" },
  { href: "/dashboard/skills", label: "Skills", icon: "extension" },
];

export const DEBUG_ITEMS = [
  { href: "/dashboard/console-log", label: "Console Log", icon: "terminal" },
  { href: "/dashboard/translator", label: "Translator", icon: "translate" },
];

export const SETTINGS_ITEM = { href: "/dashboard/profile", label: "Settings", icon: "settings" };

export const VISIBLE_MEDIA_KINDS = ["embedding", "image", "video", "tts", "stt", "systemone"];

// Perintah (bukan navigasi halaman): jalan pintas ke aksi yang sering dipakai.
export const COMMAND_ACTIONS = [
  { href: "/dashboard/providers/new", label: "Tambah Provider", icon: "add", section: "Perintah" },
  { href: "/dashboard/free-pool", label: "Tambah Model Gratis", icon: "add", section: "Perintah" },
];

/** Semua tujuan palette: navigasi + media + sistem + perintah. */
export function buildCommandItems() {
  const items = [];
  for (const it of NAV_ITEMS) items.push({ ...it, section: "Navigasi" });
  for (const kind of MEDIA_PROVIDER_KINDS.filter((k) => VISIBLE_MEDIA_KINDS.includes(k.id))) {
    items.push({ href: `/dashboard/media-providers/${kind.id}`, label: kind.label, icon: kind.icon, section: "Media" });
  }
  items.push({ ...COMBINED_WEB_ITEM, section: "Media" });
  for (const it of SYSTEM_ITEMS) items.push({ ...it, section: "Sistem" });
  for (const it of DEBUG_ITEMS) items.push({ ...it, section: "Sistem" });
  items.push({ ...SETTINGS_ITEM, section: "Sistem" });
  for (const a of COMMAND_ACTIONS) items.push({ ...a });
  return items;
}

/**
 * Skor kecocokan query terhadap satu item (0 = tidak cocok).
 * 100 label diawali query, 80 query di awal kata, 60 query di dalam
 * label, 40 query di dalam href, 20 subsequence (huruf berurutan).
 */
export function scoreCommandItem(query, item) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return 1;
  const label = String(item?.label || "").toLowerCase();
  const href = String(item?.href || "").toLowerCase();
  if (label.startsWith(q)) return 100;
  if (label.split(/[\s&/-]+/).some((w) => w.startsWith(q))) return 80;
  if (label.includes(q)) return 60;
  if (href.includes(q)) return 40;
  // Subsequence: huruf query muncul berurutan di label.
  let qi = 0;
  for (const ch of label) {
    if (ch === q[qi]) qi += 1;
    if (qi === q.length) return 20;
  }
  return 0;
}

/** Saring + urutkan item palette berdasarkan query (kosong = semua). */
export function filterCommandItems(query, items) {
  const q = String(query || "").trim();
  const scored = (items || [])
    .map((item) => ({ item, score: scoreCommandItem(q, item) }))
    .filter((s) => s.score > 0);
  scored.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label));
  return scored.map((s) => s.item);
}

/** Toggle satu href di daftar pin (murni — tanpa penyimpanan). */
export function togglePin(pins, href) {
  const list = Array.isArray(pins) ? pins : [];
  return list.includes(href) ? list.filter((h) => h !== href) : [...list, href];
}
