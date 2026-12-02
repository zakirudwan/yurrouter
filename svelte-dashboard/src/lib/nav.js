// Adaptor navigasi v2 di atas sumber tunggal src/shared/navigation.js.
// Daftar menu TIDAK disalin di sini — diimpor langsung dari repo induk,
// sama seperti Sidebar React. Modul itu plain JS tanpa React/DOM memang
// disiapkan untuk ini (lihat komentar di navigation.js).
import { NAV_GROUPS, menuColorVar } from "../../../src/shared/navigation.js";

export { menuColorVar };

// Halaman yang sudah pindah ke v2: href legacy -> rute v2.
// Sisanya tetap menaut ke dashboard lama sampai halamannya dimigrasi.
const V2_ROUTES = {
  "/dashboard/endpoint": "/v2/endpoint/",
  "/dashboard/providers": "/v2/providers/",
  "/dashboard/usage": "/v2/usage/",
  "/dashboard/free-rankings": "/v2/free-rankings/",
  "/dashboard/scan": "/v2/scan/",
  "/dashboard/radar": "/v2/radar/",
  "/dashboard/routing": "/v2/routing/",
  "/dashboard/security-log": "/v2/security-log/",
  "/dashboard/profile": "/v2/profile/",
  "/dashboard/combos": "/v2/combos/",
  "/dashboard/quota": "/v2/quota/",
  "/dashboard/traffic": "/v2/traffic/",
  "/dashboard/evals": "/v2/evals/",
  "/dashboard/chat": "/v2/chat/",
  "/dashboard/translator": "/v2/translator/",
  "/dashboard/console-log": "/v2/console-log/",
  "/dashboard/cli-tools": "/v2/cli-tools/",
  "/dashboard/free-pool": "/v2/free-pool/",
  "/dashboard/gamifikasi": "/v2/gamifikasi/",
  "/dashboard/skills": "/v2/skills/",
  "/dashboard/mitm": "/v2/mitm/",
  "/dashboard/proxy-pools": "/v2/proxy-pools/",
  "/dashboard/pxpipe": "/v2/pxpipe/",
  "/dashboard/token-saver": "/v2/token-saver/",
  "/dashboard/settings/pricing": "/v2/pricing/",
};

export function v2Href(item) {
  return V2_ROUTES[item.href] || item.href;
}

export function isMigrated(item) {
  return item.href in V2_ROUTES;
}

// Grup siap render: core tanpa label, Utilitas di atas System
// (urutan dari NAV_GROUPS, tidak diubah di sini).
export const NAV = NAV_GROUPS.map((group) => ({
  ...group,
  items: group.items.map((item) => ({
    ...item,
    href: v2Href(item),
    legacyHref: item.href,
    migrated: isMigrated(item),
    badge: isMigrated(item) ? "v2" : null,
  })),
}));

/** Item aktif untuk pathname saat ini (rute v2 maupun legacy). */
export function isActive(item, pathname) {
  const path = pathname.endsWith("/") ? pathname : `${pathname}/`;
  // API Keys adalah sub-halaman Endpoint & Key di v2.
  if (item.legacyHref === "/dashboard/endpoint" && path.startsWith("/v2/api-keys/")) return true;
  return path === item.href || path.startsWith(item.href.endsWith("/") ? item.href : `${item.href}/`);
}
