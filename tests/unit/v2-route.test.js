// Bug /v2 blank: aset relatif ./_app/... dari URL tanpa trailing slash
// ter-resolve ke /_app/... (404). Fix: paths.relative=false di
// svelte-dashboard (aset absolut /v2/_app/...). Redirect kanonis
// trailing slash DICABUT: Next 308 /v2/ -> /v2, handler 307 balik
// = loop. /v2 dan /v2/api-keys disajikan langsung.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { resolveV2File } from "@/app/v2/resolve";

const REPO = fileURLToPath(new URL("../..", import.meta.url));

describe("tanpa redirect kanonis trailing slash (anti loop)", () => {
  it("route handler tidak mengarahkan /v2 ke /v2/", () => {
    const src = readFileSync(
      path.join(REPO, "src/app/v2/[[...path]]/route.js"),
      "utf8"
    );
    // Next trailingSlash=false: /v2/ -> 308 /v2. Handler yang
    // mengarahkan balik ke /v2/ = ERR_TOO_MANY_REDIRECTS.
    expect(src).not.toContain("v2CanonicalPath");
    expect(src).not.toMatch(/relativeRedirect\(`?\$\{?pathname\}?\//);
  });
});

describe("resolveV2File", () => {
  const buildDir = path.join(REPO, "svelte-dashboard", "build");

  it("memetakan rute dan aset ke file build", () => {
    expect(resolveV2File(buildDir, undefined)).toBe(path.join(buildDir, "index.html"));
    expect(resolveV2File(buildDir, ["api-keys"])).toBe(
      path.join(buildDir, "api-keys", "index.html")
    );
    expect(resolveV2File(buildDir, ["_app", "immutable", "entry", "start.js"])).toBe(
      path.join(buildDir, "_app", "immutable", "entry", "start.js")
    );
  });

  it("menolak path keluar build dir", () => {
    expect(resolveV2File(buildDir, ["..", "secret"])).toBeNull();
  });
});

describe("aset build v2 absolut", () => {
  it("vite.config ter-anchor paths base /v2 relative false", () => {
    // Pin config ter-track, BUKAN artifact build/index.html (gitignored,
    // absen di CI advisory -> ENOENT). Output HTML sungguhan di-assert
    // job dashboard-build ci.yml sesudah build:v2. Tanpa skip-if-absent:
    // config hilang/berubah = merah.
    const cfg = readFileSync(
      path.join(REPO, "svelte-dashboard", "vite.config.js"),
      "utf8"
    );
    expect(cfg).toMatch(/paths:\s*\{\s*base:\s*"\/v2",\s*relative:\s*false\s*\}/);
  });
});

describe("redirect v2 relatif (anti bocor localhost)", () => {
  it("route v2 memakai Location path saja, bukan URL dari request.url", () => {
    const src = readFileSync(
      path.join(REPO, "src/app/v2/[[...path]]/route.js"),
      "utf8"
    );
    expect(src).toContain("headers: { location }");
    expect(src).not.toContain("Response.redirect");
    expect(src).not.toMatch(/new URL\("\/[^"]*", request\.url\)/);
  });

  it("dashboardGuard redirect memakai origin publik, bukan request.url", () => {
    const src = readFileSync(path.join(REPO, "src/dashboardGuard.js"), "utf8");
    expect(src).toContain("x-forwarded-host");
    expect(src).not.toMatch(/NextResponse\.redirect\(new URL\("[^"]+", request\.url\)\)/);
  });
});
