import path from "node:path";

/**
 * Petakan segmen URL /v2/... ke file di dalam build dir.
 * Rute SvelteKit di-prerender sebagai <rute>/index.html
 * (trailingSlash=always); aset _app/... apa adanya.
 * Mengembalikan null untuk path yang mencoba keluar dari build dir.
 */
export function resolveV2File(buildDir, segments) {
  const clean = (segments || []).filter((s) => s && s !== "." && s !== "..");
  if ((segments || []).some((s) => s === "..")) return null;
  const rel = clean.length ? path.join(...clean) : "index.html";
  const withIndex = path.extname(rel) ? rel : path.join(rel, "index.html");
  const absolute = path.resolve(buildDir, withIndex);
  if (absolute !== buildDir && !absolute.startsWith(buildDir + path.sep)) return null;
  return absolute;
}

