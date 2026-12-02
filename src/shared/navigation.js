// Sumber navigasi TUNGGAL YurRouter (Fase 0+1).
//
// Modul data murni plain JS: tanpa React, Next, Zustand, atau akses DOM,
// sehingga definisi yang sama bisa diimpor Sidebar React sekarang dan
// dashboard SvelteKit nanti (adapter-static, ssr=false, satu origin).
// Jangan mendefinisikan ulang daftar menu di komponen/UI mana pun.
//
// Setiap item: { href, label, icon, colorToken, group }.
// `colorToken` adalah sufiks token CSS Fase 0: warna ikon memakai
// var(--yr-menu-<colorToken>) dan fill lembutnya
// var(--yr-menu-<colorToken>-soft).

import { MEDIA_PROVIDER_KINDS } from "./constants/providerMeta.js";

// Menu inti (bawaan 9Router) + Utilitas (fitur bikinan sendiri) dalam
// urutan historis NAV_ITEMS. CORE_NAV_ITEMS dan UTILITAS_NAV_ITEMS di
// bawah diturunkan dari daftar ini — bukan definisi kedua.
export const NAV_ITEMS = [
  { href: "/dashboard/endpoint", label: "Endpoint & Key", icon: "api", colorToken: "endpoint", group: "core" },
  { href: "/dashboard/providers", label: "Providers", icon: "dns", colorToken: "providers", group: "core" },
  { href: "/dashboard/combos", label: "Combo & Vision Adapter", icon: "layers", colorToken: "combo", group: "core" },
  { href: "/dashboard/usage", label: "Usage", icon: "bar_chart", colorToken: "usage", group: "core" },
  { href: "/dashboard/traffic", label: "Traffic Inspector", icon: "visibility", colorToken: "utilitas", group: "utilitas" },
  { href: "/dashboard/quota", label: "Quota Tracker", icon: "data_usage", colorToken: "quota", group: "core" },
  { href: "/dashboard/free-pool", label: "Free Pool", icon: "group", colorToken: "freepool", group: "utilitas" },
  { href: "/dashboard/free-rankings", label: "Peringkat Gratis", icon: "leaderboard", colorToken: "quota", group: "utilitas" },
  { href: "/dashboard/chat", label: "Chat", icon: "chat", colorToken: "chat", group: "utilitas" },
  // "scan_search" tidak ada di font Material Symbols terpasang; teks
  // ligature mentahnya dulu meluber keluar chip ikon (item 7).
  { href: "/dashboard/scan", label: "Scan", icon: "document_scanner", colorToken: "scan", group: "utilitas" },
  { href: "/dashboard/radar", label: "Radar", icon: "radar", colorToken: "scan", group: "utilitas" },
  { href: "/dashboard/evals", label: "Evals", icon: "assessment", colorToken: "combo", group: "utilitas" },
  { href: "/dashboard/gamifikasi", label: "Gamifikasi", icon: "emoji_events", colorToken: "settings", group: "utilitas" },
  { href: "/dashboard/routing", label: "Routing", icon: "route", colorToken: "routing", group: "utilitas" },
  { href: "/dashboard/token-saver", label: "Token Saver", icon: "savings", colorToken: "tokensaver", group: "core" },
  { href: "/dashboard/cli-tools", label: "CLI Tools", icon: "terminal", colorToken: "cli", group: "core" },
];

export const CORE_NAV_ITEMS = NAV_ITEMS.filter((item) => item.group === "core");
export const UTILITAS_NAV_ITEMS = NAV_ITEMS.filter((item) => item.group === "utilitas");

// SISTEM. Media Providers adalah accordion di Sidebar; sub-jenisnya tetap
// berasal dari providerMeta (sumber metadata provider), bukan disalin ke
// sini. SYSTEM_ITEMS/DEBUG_ITEMS dipertahankan sebagai potongan tampilan
// lama, sedangkan SYSTEM_NAV_ITEMS adalah daftar System utuh untuk UI baru.
export const MEDIA_PROVIDER_ITEM = {
  href: "/dashboard/media-providers",
  label: "Media Providers",
  icon: "perm_media",
  colorToken: "media",
  group: "system",
};

export const SYSTEM_ITEMS = [
  { href: "/dashboard/proxy-pools", label: "Proxy Pools", icon: "lan", colorToken: "proxy", group: "system" },
  { href: "/dashboard/skills", label: "Skills", icon: "extension", colorToken: "skills", group: "system" },
];

export const DEBUG_ITEMS = [
  { href: "/dashboard/console-log", label: "Console Log", icon: "terminal", colorToken: "console", group: "system" },
  { href: "/dashboard/translator", label: "Translator", icon: "translate", colorToken: "console", group: "system" },
];

export const SETTINGS_ITEM = {
  href: "/dashboard/profile",
  label: "Settings",
  icon: "settings",
  colorToken: "settings",
  group: "system",
};

export const SYSTEM_NAV_ITEMS = [
  MEDIA_PROVIDER_ITEM,
  ...SYSTEM_ITEMS,
  ...DEBUG_ITEMS,
  SETTINGS_ITEM,
];

// Grup siap render untuk React/Svelte. Urutan penting: Utilitas di atas
// System (item 14); menu inti tetap di luar grup collapsible.
export const NAV_GROUPS = [
  { id: "core", label: null, items: CORE_NAV_ITEMS },
  { id: "utilitas", label: "Utilitas", items: UTILITAS_NAV_ITEMS },
  { id: "system", label: "System", items: SYSTEM_NAV_ITEMS },
];

// Combined entry: webSearch + webFetch share one page at
// /dashboard/media-providers/web.
export const COMBINED_WEB_ITEM = {
  id: "web",
  label: "Web Fetch & Search",
  icon: "travel_explore",
  href: "/dashboard/media-providers/web",
  colorToken: "media",
  group: "system",
};

export const VISIBLE_MEDIA_KINDS = ["embedding", "image", "video", "tts", "stt", "systemone"];

// Perintah (bukan navigasi halaman): jalan pintas ke aksi yang sering dipakai.
export const COMMAND_ACTIONS = [
  { href: "/dashboard/providers/new", label: "Tambah Provider", icon: "add", colorToken: "providers", group: "command", section: "Perintah" },
  { href: "/dashboard/free-pool", label: "Tambah Model Gratis", icon: "add", colorToken: "freepool", group: "command", section: "Perintah" },
];

/** Nilai CSS var warna menu dari item atau nama colorToken. */
export function menuColorVar(itemOrToken, soft = false) {
  const token = typeof itemOrToken === "string" ? itemOrToken : itemOrToken?.colorToken;
  return `var(--yr-menu-${token || "utilitas"}${soft ? "-soft" : ""})`;
}

/** Semua tujuan palette: navigasi + media + sistem + perintah. */
export function buildCommandItems() {
  const items = [];
  for (const it of NAV_ITEMS) items.push({ ...it, section: "Navigasi" });
  for (const kind of MEDIA_PROVIDER_KINDS.filter((k) => VISIBLE_MEDIA_KINDS.includes(k.id))) {
    items.push({
      href: `/dashboard/media-providers/${kind.id}`,
      label: kind.label,
      icon: kind.icon,
      colorToken: "media",
      group: "system",
      section: "Media",
    });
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
