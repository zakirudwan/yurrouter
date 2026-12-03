import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Token status/density: sumber tunggal globals.css, disalin
// scripts/sync-tokens.mjs ke tokens.css, dipakai page.css
// (yr-tag/StatusPill/notice/stat) + komponen StatusPill di route
// providers & free-pool. Test ini menjaga rantai itu tidak putus
// diam-diam (mis. token ditambah di globals tapi sync belum jalan,
// atau page.css kembali ke rgba salinan).
const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const globals = read("../../src/app/globals.css");
const tokens = read("../src/lib/tokens.css");
const pageCss = read("../src/lib/page.css");

const STATUS_TOKENS = [
  "--yr-status-ok-fg",
  "--yr-status-ok-bg",
  "--yr-status-ok-border",
  "--yr-status-warn-fg",
  "--yr-status-warn-bg",
  "--yr-status-warn-border",
  "--yr-status-bad-fg",
  "--yr-status-bad-bg",
  "--yr-status-bad-border",
  "--yr-status-info-fg",
  "--yr-status-info-bg",
  "--yr-status-info-border",
  "--yr-status-neutral-fg",
  "--yr-status-neutral-bg",
  "--yr-status-neutral-border",
  "--yr-density-cell-y",
  "--yr-density-cell-x",
  "--yr-density-row-y",
  "--yr-density-pill-y",
  "--yr-density-pill-x",
];

test("token status/density ada di globals.css dan tersinkron ke tokens.css", () => {
  for (const name of STATUS_TOKENS) {
    assert.ok(globals.includes(`${name}:`), `${name} hilang dari globals.css`);
    assert.ok(tokens.includes(`${name}:`), `${name} belum tersinkron ke tokens.css (jalankan sync-tokens)`);
  }
  // Override gelap untuk fg status ikut tersinkron.
  assert.ok(tokens.includes("--yr-status-ok-fg: #4ade80"), "fg ok gelap hilang");
  assert.ok(tokens.includes("--yr-status-warn-fg: #fbbf24"), "fg warn gelap hilang");
});

test("page.css memakai token status/density, bukan rgba salinan", () => {
  for (const ref of [
    "var(--yr-status-ok-bg)",
    "var(--yr-status-warn-fg)",
    "var(--yr-status-bad-border)",
    "var(--yr-status-info-bg)",
    "var(--yr-density-cell-y)",
    "var(--yr-density-pill-x)",
  ]) {
    assert.ok(pageCss.includes(ref), `page.css tidak memakai ${ref}`);
  }
  assert.ok(pageCss.includes(".yr-status-pill"), "gaya StatusPill hilang dari page.css");
  assert.ok(
    pageCss.includes("@media (prefers-reduced-motion: reduce)"),
    "reduced-motion untuk denyut pill hilang"
  );
});

test("StatusPill terpakai di route providers dan free-pool", () => {
  for (const route of ["../src/routes/providers/+page.svelte", "../src/routes/free-pool/+page.svelte"]) {
    const src = read(route);
    assert.ok(src.includes("components/StatusPill.svelte"), `${route} tidak mengimpor StatusPill`);
    assert.ok(src.includes("<StatusPill"), `${route} tidak memakai StatusPill`);
  }
});
