// RtkFilterPicker: dirty kesetaraan semantik, simpan no-op tidak
// menyalakan RTK, banner flag global, sticky save bar.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";

const picker = fs.readFileSync(new URL("../src/lib/components/RtkFilterPicker.svelte", import.meta.url), "utf8");
const combos = fs.readFileSync(new URL("../src/routes/combos/+page.svelte", import.meta.url), "utf8");

test("dirty memakai kesetaraan seleksi, bukan keberadaan draft", () => {
  assert.match(picker, /sameSelection/);
  assert.match(picker, /!sameSelection\(draftAll \? null : draft, savedSelected\)/);
  assert.doesNotMatch(picker, /const dirty = \$derived\(draftAll \|\| draft !== null\)/);
});

test("simpan no-op dijaga di picker dan parent (tidak menyalakan RTK)", () => {
  assert.match(picker, /if \(!dirty\) return;/);
  assert.match(combos, /filters === undefined && rtk\.filters === undefined && rtk\.categories === undefined && rtk\.enabled === undefined\) return updated;/);
});

test("banner flag global RTK dari settings.featureFlagsEffective", () => {
  assert.match(picker, /globalRtkEnabled === false/);
  assert.match(picker, /Flag global RTK per combo sedang mati/);
  assert.match(combos, /settings\.featureFlagsEffective\?\.rtk/);
  assert.match(combos, /\{globalRtkEnabled\}/);
});

test("save bar sticky di bawah picker", () => {
  assert.match(picker, /\.rtk-actions \{[^}]*position: sticky; bottom: 0;/);
});
