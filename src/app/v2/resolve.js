import path from "node:path";

/**
 * Petakan segmen URL /v2/... ke file di dalam build dir.
 * Rute SvelteKit di-prerender sebagai <rute>/index.html
 * (trailingSlash=always); aset _app/... apa adanya.
 * Mengembalikan null untuk path yang mencoba keluar dari build dir.
 */
/**
 * Path kanonis /v2: rute halaman (tanpa ekstensi) wajib trailing slash
 * karena prerender trailingSlash=always — /v2 → /v2/,
 * /v2/api-keys → /v2/api-keys/. Aset ber-ekstensi tidak disentuh.
 * Mengembalikan null bila sudah kanonis/bukan rute v2.
 */
export function v2CanonicalPath(pathname) {
  if (pathname !== "/v2" && !pathname.startsWith("/v2/")) return null;
  if (pathname.endsWith("/")) return null;
  const last = pathname.split("/").pop() || "";
  if (last.includes(".")) return null;
  return `${pathname}/`;
}

export function resolveV2File(buildDir, segments) {
  const clean = (segments || []).filter((s) => s && s !== "." && s !== "..");
  if ((segments || []).some((s) => s === "..")) return null;
  const rel = clean.length ? path.join(...clean) : "index.html";
  const withIndex = path.extname(rel) ? rel : path.join(rel, "index.html");
  const absolute = path.resolve(buildDir, withIndex);
  if (absolute !== buildDir && !absolute.startsWith(buildDir + path.sep)) return null;
  return absolute;
}

