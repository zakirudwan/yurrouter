// YurRouter Fase A (item 2) — palet manis, satu-satunya definisi.
//
// Dipakai sidebar (warna per item) + ubin Ringkasan (warna per ubin)
// supaya warna satu area SELALU sama di mana pun muncul. Jangan
// hardcode hex palet di komponen lain — impor dari sini.
//
// Palet (perintah user): pink #FFA8C5, lavender #C4B5FD, mint #7ED3A6,
// peach #FFB59E, butter #FFD166 + biru logo #2F6BFF.

export const SWEET_COLORS = {
  pink: "#FFA8C5",
  lavender: "#C4B5FD",
  mint: "#7ED3A6",
  peach: "#FFB59E",
  butter: "#FFD166",
  blue: "#2F6BFF",
};

/** Warna per halaman (kunci = awalan href). Siklus palet per urutan nav. */
export const NAV_COLORS = {
  "/dashboard/endpoint": SWEET_COLORS.blue,
  "/dashboard/providers": SWEET_COLORS.mint,
  "/dashboard/combos": SWEET_COLORS.peach,
  "/dashboard/usage": SWEET_COLORS.lavender,
  "/dashboard/quota": SWEET_COLORS.butter,
  "/dashboard/free-pool": SWEET_COLORS.pink,
  "/dashboard/basic-chat": SWEET_COLORS.blue,
  "/dashboard/scan": SWEET_COLORS.mint,
  "/dashboard/routing": SWEET_COLORS.peach,
  "/dashboard/token-saver": SWEET_COLORS.lavender,
  "/dashboard/cli-tools": SWEET_COLORS.butter,
  "/dashboard/media-providers": SWEET_COLORS.pink,
  "/dashboard/proxy-pools": SWEET_COLORS.pink,
  "/dashboard/skills": SWEET_COLORS.mint,
  "/dashboard/console-log": SWEET_COLORS.butter,
  "/dashboard/translator": SWEET_COLORS.peach,
  "/dashboard/profile": SWEET_COLORS.blue,
};

export const DEFAULT_NAV_COLOR = SWEET_COLORS.blue;

/** Warna satu href (cocok awalan terpanjang; default biru logo). */
export function navColor(href = "") {
  let best = null;
  for (const key of Object.keys(NAV_COLORS)) {
    if (String(href).startsWith(key) && (best === null || key.length > best.length)) best = key;
  }
  return best ? NAV_COLORS[best] : DEFAULT_NAV_COLOR;
}

/**
 * Hex 6-digit + alpha 0..1 -> hex 8-digit (#RRGGBBAA).
 * Dipakai untuk tint latar (ikon chip, baris aktif) supaya bekerja di
 * tema terang maupun gelap tanpa warna terpisah.
 */
export function withAlpha(hex, alpha) {
  const h = String(hex || "").replace("#", "");
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return hex;
  const a = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
    .toString(16)
    .padStart(2, "0");
  return `#${h}${a}`;
}
