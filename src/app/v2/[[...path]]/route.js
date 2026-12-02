// Penyaji dashboard Svelte v2 di /v2 (Fase 4+5, S1).
//
// Hasil build statis svelte-dashboard/ (adapter-static, ssr=false,
// paths.base=/v2) disajikan dari sini supaya:
// - satu origin dengan dashboard lama: cookie sesi auth_token dan
//   fetch /api/... bekerja tanpa CORS/proxy tambahan;
// - gerbang auth sama dengan /dashboard. File statis di public/
//   TIDAK melewati dashboardGuard (guard hanya melindungi /dashboard
//   dan /api), jadi menaruh build di public/v2 akan membuka shell
//   tanpa login. Route handler ini memeriksa sesi lebih dulu.
//
// Direktori build dicari berurutan: $YURROUTER_V2_DIR,
// <cwd>/svelte-dashboard/build (repo/dev), <cwd>/../svelte-dashboard/build,
// dan <cwd>/v2 (standalone: koordinator menyalin build ke sebelah
// server.js — lihat laporan S1).
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { isAuthenticated } from "@/dashboardGuard";
import { resolveV2File } from "../resolve.js";

export const dynamic = "force-dynamic";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

function buildDirCandidates() {
  const cwd = process.cwd();
  return [
    process.env.YURROUTER_V2_DIR,
    path.join(cwd, "svelte-dashboard", "build"),
    path.join(cwd, "..", "svelte-dashboard", "build"),
    path.join(cwd, "v2"),
  ].filter(Boolean);
}

async function resolveBuildDir() {
  for (const dir of buildDirCandidates()) {
    try {
      if ((await stat(path.join(dir, "index.html"))).isFile()) return dir;
    } catch {
      // kandidat berikutnya
    }
  }
  return null;
}

// Redirect HARUS Location relatif (path saja): di belakang tunnel/proxy
// request.url memakai host internal (localhost:20129), jadi URL absolut
// dari request.url membocorkan host itu ke browser publik.
function relativeRedirect(location) {
  return new Response(null, { status: 307, headers: { location } });
}

export async function GET(request, { params }) {
  const { pathname, searchParams } = new URL(request.url);

  // Rollback eksplisit: /v2?ui=legacy (dan sub-rutenya) ke dashboard lama,
  // per halaman bila padanannya dikenal.
  if (searchParams.get("ui") === "legacy") {
    const LEGACY_FOR = [
      ["/v2/api-keys", "/dashboard/endpoint"],
      ["/v2/endpoint", "/dashboard/endpoint"],
      ["/v2/providers", "/dashboard/providers"],
      ["/v2/usage", "/dashboard/usage"],
      ["/v2/free-rankings", "/dashboard/free-rankings"],
      ["/v2/scan", "/dashboard/scan"],
      ["/v2/radar", "/dashboard/radar"],
      ["/v2/routing", "/dashboard/routing"],
      ["/v2/security-log", "/dashboard/security-log"],
      ["/v2/settings", "/dashboard/profile"],
      ["/v2/combos", "/dashboard/combos"],
      ["/v2/quota", "/dashboard/quota"],
      ["/v2/traffic", "/dashboard/traffic"],
      ["/v2/evals", "/dashboard/evals"],
      ["/v2/chat", "/dashboard/chat"],
      ["/v2/translator", "/dashboard/translator"],
      ["/v2/console-log", "/dashboard/console-log"],
      ["/v2/cli-tools", "/dashboard/cli-tools"],
      ["/v2/free-pool", "/dashboard/free-pool"],
      ["/v2/gamifikasi", "/dashboard/gamifikasi"],
      ["/v2/skills", "/dashboard/skills"],
      ["/v2/mitm", "/dashboard/mitm"],
      ["/v2/proxy-pools", "/dashboard/proxy-pools"],
      ["/v2/pxpipe", "/dashboard/pxpipe"],
      ["/v2/token-saver", "/dashboard/token-saver"],
      ["/v2/profile", "/dashboard/profile"],
      ["/v2/pricing", "/dashboard/settings/pricing"],
    ];
    const target = LEGACY_FOR.find(([prefix]) => pathname.startsWith(prefix))?.[1] || "/dashboard";
    return relativeRedirect(target);
  }

  // TANPA redirect kanonis trailing slash: Next (trailingSlash=false)
  // menjawab /v2/ dengan 308 ke /v2, jadi handler yang mengarahkan
  // /v2 → /v2/ membuat loop ERR_TOO_MANY_REDIRECTS. Aset build sudah
  // absolut /v2/_app/... (paths.relative=false), jadi /v2 dan
  // /v2/api-keys aman disajikan langsung tanpa slash.

  // Gerbang yang sama dengan /dashboard: sesi penuh, atau requireLogin mati.
  if (!(await isAuthenticated(request))) {
    return relativeRedirect("/login");
  }

  const buildDir = await resolveBuildDir();
  if (!buildDir) {
    return Response.json(
      { error: "Dashboard v2 belum dibangun. Jalankan: npm --prefix svelte-dashboard run build" },
      { status: 503 }
    );
  }

  const { path: segments } = await params;
  const file = resolveV2File(buildDir, segments);
  if (!file) return Response.json({ error: "Not found" }, { status: 404 });

  let body;
  try {
    body = await readFile(file);
  } catch {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  const ext = path.extname(file).toLowerCase();
  const isHashedAsset = file.includes(`${path.sep}_app${path.sep}immutable${path.sep}`);
  return new Response(body, {
    headers: {
      "content-type": MIME[ext] || "application/octet-stream",
      // Aset ber-hash boleh di-cache lama; HTML selalu segar supaya
      // build baru langsung terpakai setelah restart.
      "cache-control": isHashedAsset
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    },
  });
}
