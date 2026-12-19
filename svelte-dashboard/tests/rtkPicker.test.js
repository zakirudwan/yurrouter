// RtkFilterPicker: dirty kesetaraan semantik (rtkDraft.js), simpan
// no-op tidak menyalakan RTK, banner flag global, sticky save bar,
// draft dimiliki parent combos (bertahan tutup/buka details), kontrol
// enabled/style/maxLines paritas legacy PipelineConfigCard.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";

const picker = fs.readFileSync(new URL("../src/lib/components/RtkFilterPicker.svelte", import.meta.url), "utf8");
const combos = fs.readFileSync(new URL("../src/routes/combos/+page.svelte", import.meta.url), "utf8");

test("dirty memakai kesetaraan semantik rtkDraft, bukan keberadaan draft", () => {
  assert.match(picker, /isRtkDraftDirty\(draft, pipeline, allIds\)/);
  assert.doesNotMatch(picker, /let draft = \$state/);
});

test("simpan no-op dijaga di picker dan parent (tidak menyalakan RTK)", () => {
  assert.match(picker, /if \(saving \|\| !dirty\) return;/);
  assert.match(combos, /if \(!isRtkDraftDirty\(draft, entry\.pipeline \|\| null, rtkAllIds\)\) return updated;/);
  assert.doesNotMatch(combos, /saveRtkFilters/);
});

test("draft diangkat ke parent per combo.id + chip status di summary", () => {
  assert.match(combos, /let rtkDrafts = \$state\(\{\}\)/);
  assert.match(combos, /draft=\{rtkDrafts\[combo\.id\] \?\? draftFromPipeline\(strat\.pipeline \|\| null\)\}/);
  assert.match(combos, /onDraft=\{\(next\) => setRtkDraft\(combo\.id, next\)\}/);
  assert.match(combos, /<summary>[\s\S]{0,300}rtkChipLabel\(/);
});

test("picker mengekspos enabled + style + maxLines + satu tombol Simpan RTK", () => {
  assert.match(picker, /draft\.enabled/);
  assert.match(picker, /RTK_STYLES/);
  assert.match(picker, /value=\{draft\.style \?\? ""\}/);
  assert.match(picker, /value=\{draft\.maxLines\}/);
  assert.match(picker, /Simpan RTK/);
  assert.match(picker, /disabled=\{saving \|\| !dirty\}/);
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

test("REVISE P1: selected dari effectiveRtkSelection (intersection), bukan snapshot draft", () => {
  assert.match(picker, /effectiveRtkSelection\(draft, pipeline, catalog\?\.filters \|\| \[\]\)/);
  assert.doesNotMatch(picker, /draft\.filtersTouched \|\| draft\.filters !== undefined/);
  assert.match(combos, /catalogFilters: rtkCatalog/);
});

test("REVISE P2-2/P2-3: cancel/tidak-dirty hapus draft, simpan konkuren dicegah, clear identik", () => {
  assert.match(picker, /function cancelDraft\(\) \{[^}]*onDraft\(null\)/);
  assert.match(picker, /isRtkDraftDirty\(next, pipeline, allIds\) \? next : null/);
  assert.match(combos, /next === null/);
  assert.match(combos, /rtkSaving/);
  assert.match(combos, /clearRtkDraftIfSame\(rtkDrafts, combo\.id, draft\)/);
  assert.match(combos, /pruneRtkDrafts\(/);
});

test("REVISE P2-5: maxLines oninput, bukan onchange", () => {
  assert.match(picker, /oninput=\{\(e\) => patch\(\{ maxLines:/);
  assert.doesNotMatch(picker, /onchange=\{\(e\) => patch\(\{ maxLines:/);
});
