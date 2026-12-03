import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Sistem desain v2: komponen bersama (PageHeader/FilterBar/
// Skeleton/Toasts) + aksen per menu + density. Test ini menjaga
// komponen benar-benar dipakai di beberapa halaman (bukan berkas
// mati) dan rantai token aksen/density/reduced-motion utuh.
const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const accents = read("../src/lib/accents.css");
const appCss = read("../src/app.css");
const layout = read("../src/routes/+layout.svelte");

const route = (name) => read(`../src/routes/${name}/+page.svelte`);

test("aksen per menu memetakan token --yr-menu-* ke --yr-accent", () => {
  for (const menu of ["endpoint", "providers", "combo", "quota", "scan", "skills", "cli", "pricing"]) {
    assert.ok(
      accents.includes(`[data-accent="${menu}"] { --yr-accent: var(--yr-menu-${menu});`),
      `aksen ${menu} hilang dari accents.css`
    );
  }
  assert.ok(appCss.includes('@import "./lib/accents.css";'), "accents.css tidak diimpor app.css");
  assert.ok(accents.includes("--yr-accent-ink:"), "tinta aksen hilang");
});

test("density rapat + reduced-motion + gelap diatur di accents.css", () => {
  assert.ok(accents.includes(':root[data-density="compact"]'), "density compact hilang");
  assert.ok(accents.includes("--yr-density-panel-y:"), "token density panel hilang");
  assert.ok(
    accents.includes("@media (prefers-reduced-motion: reduce)"),
    "reduced-motion aksen hilang"
  );
  assert.ok(accents.includes(".dark [data-accent]"), "penyesuaian aksen gelap hilang");
  // Toggle density persisten di layout + dibaca sebelum paint.
  assert.ok(layout.includes("yr-v2-density"), "toggle density hilang dari layout");
  assert.ok(read("../src/app.html").includes("yr-v2-density"), "density awal hilang dari app.html");
});

test("PageHeader dipakai nyata dengan aksen berbeda per halaman", () => {
  const cases = {
    providers: "providers",
    endpoint: "endpoint",
    scan: "scan",
    skills: "skills",
    pricing: "pricing",
    combos: "combo",
  };
  for (const [name, accent] of Object.entries(cases)) {
    const src = route(name);
    assert.ok(src.includes("components/PageHeader.svelte"), `${name} tidak mengimpor PageHeader`);
    assert.ok(src.includes(`accent="${accent}"`), `${name} tidak memakai aksen ${accent}`);
  }
});

test("FilterBar dan Skeleton dipakai nyata di beberapa halaman", () => {
  for (const name of ["providers", "skills", "free-rankings", "pricing", "combos"]) {
    const src = route(name);
    assert.ok(src.includes("<FilterBar"), `${name} tidak memakai FilterBar`);
    assert.ok(src.includes("bind:value={"), `${name} FilterBar tanpa bind:value`);
  }
  for (const name of ["providers", "endpoint", "scan", "quota", "security-log"]) {
    assert.ok(route(name).includes("<Skeleton"), `${name} tidak memakai Skeleton`);
  }
  assert.ok(route("providers").includes('variant="cards"'), "varian cards Skeleton tidak dipakai");
  assert.ok(route("quota").includes('variant="rows"'), "varian rows Skeleton tidak dipakai");
});

test("toast terpasang di layout dan dipanggil dari halaman", () => {
  assert.ok(layout.includes("<Toasts />"), "Toasts tidak dipasang di layout");
  for (const name of ["skills", "endpoint", "combos"]) {
    assert.ok(route(name).includes("toast("), `${name} tidak memanggil toast()`);
  }
  const empty = read("../src/lib/components/EmptyState.svelte");
  assert.ok(empty.includes("accent"), "EmptyState tanpa aksen");
  assert.ok(empty.includes("compact"), "EmptyState tanpa compact");
});
