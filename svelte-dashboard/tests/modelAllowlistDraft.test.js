// Draft allowlist per koneksi v2 (Batch D): pola RTK — draft di
// parent per conn.id, logika murni di lib. Mutasi yang harus
// terbunuh: kosong jadi [] passthrough, payload membawa kunci PSD
// lain, prune membuang draft dirty, clear draft yang sudah diganti,
// kunci disabled lain ikut terhapus.
import assert from "node:assert/strict";
import test from "node:test";
import {
  draftFromConnection,
  isAllowlistDraftDirty,
  buildAllowlistPayload,
  allowlistChipLabel,
  clearAllowlistDraftIfSame,
  pruneAllowlistDrafts,
  disabledStorageAlias,
  otherDisabledKeys,
  disabledPanelRows,
  disabledPanelLoadError,
  panelCatalogModelIds,
  snapshotDisabledEntries,
} from "../src/lib/modelAllowlistDraft.js";

const conn = (enabledModels, extra = {}) => ({
  id: "c1",
  provider: "codex",
  providerSpecificData: enabledModels === undefined ? {} : { enabledModels },
  ...extra,
});

test("draft awal: explicit = mode only + teks; absen/[] = mode all", () => {
  assert.deepEqual(draftFromConnection(conn(["a", "b"])), { mode: "only", text: "a\nb" });
  assert.deepEqual(draftFromConnection(conn(undefined)), { mode: "all", text: "" });
  assert.deepEqual(draftFromConnection(conn([])), { mode: "all", text: "" });
  // Warisan invalid: mode only, teks hanya entri valid (warning di UI).
  assert.deepEqual(draftFromConnection(conn(["a", ""])), { mode: "only", text: "a" });
  // Non-array = passthrough backend: draft mode all, bukan only kosong.
  assert.deepEqual(draftFromConnection(conn("rusak")), { mode: "all", text: "" });
  assert.equal(isAllowlistDraftDirty({ mode: "all", text: "" }, conn("rusak")), true);
  assert.deepEqual(
    buildAllowlistPayload({ mode: "all", text: "" }, conn("rusak")),
    { ok: true, payload: { providerSpecificData: { enabledModels: null } } },
  );
  assert.match(allowlistChipLabel(conn("rusak"), null), /passthrough/i);
  assert.match(allowlistChipLabel(conn("rusak"), null), /rusak|tidak valid/i);
  assert.doesNotMatch(allowlistChipLabel(conn("rusak"), null), /0 model/);
});

test("dirty semantik: teks sama persis tidak dirty, urutan/koma beda dirty", () => {
  const c = conn(["a", "b"]);
  assert.equal(isAllowlistDraftDirty({ mode: "only", text: "a\nb" }, c), false);
  assert.equal(isAllowlistDraftDirty({ mode: "only", text: "b\na" }, c), true);
  assert.equal(isAllowlistDraftDirty({ mode: "all", text: "a\nb" }, c), true);
  assert.equal(isAllowlistDraftDirty({ mode: "all", text: "" }, conn(undefined)), false);
  assert.equal(isAllowlistDraftDirty(null, c), false);
});

test("payload hanya {providerSpecificData:{enabledModels}}; kosong blokir", () => {
  assert.deepEqual(
    buildAllowlistPayload({ mode: "only", text: "a, c" }, conn(["a"])),
    { ok: true, payload: { providerSpecificData: { enabledModels: ["a", "c"] } } },
  );
  assert.deepEqual(
    buildAllowlistPayload({ mode: "all", text: "" }, conn(["a"])),
    { ok: true, payload: { providerSpecificData: { enabledModels: null } } },
  );
  const empty = buildAllowlistPayload({ mode: "only", text: " " }, conn(["a"]));
  assert.equal(empty.ok, false);
  assert.match(empty.error, /kosong/i);
  // Tidak berubah = omit, payload null (tidak ada yang dikirim).
  assert.deepEqual(
    buildAllowlistPayload({ mode: "only", text: "a" }, conn(["a"])),
    { ok: true, omit: true, payload: null },
  );
});

test("chip label per koneksi + draft belum tersimpan", () => {
  assert.match(allowlistChipLabel(conn(["a", "b"]), null), /2 model/);
  assert.match(allowlistChipLabel(conn(undefined), null), /passthrough|semua/i);
  assert.match(
    allowlistChipLabel(conn(["a"]), { mode: "only", text: "a\nb" }),
    /belum tersimpan/,
  );
});

test("clear hanya bila identik; prune buang tidak-dirty + koneksi hilang", () => {
  const draft = { mode: "only", text: "x" };
  const drafts = { c1: draft, c2: { mode: "all", text: "" } };
  assert.equal(clearAllowlistDraftIfSame(drafts, "c1", { mode: "only", text: "y" }), drafts);
  assert.deepEqual(clearAllowlistDraftIfSame(drafts, "c1", draft), { c2: drafts.c2 });
  const pruned = pruneAllowlistDrafts(
    { c1: { mode: "only", text: "a" }, c2: { mode: "only", text: "z" }, hilang: draft },
    { c1: conn(["a"]), c2: { ...conn(["a"]), id: "c2" } },
  );
  assert.deepEqual(Object.keys(pruned), ["c2"]);
});

test("storage alias: compatible = providerId, lain = alias", () => {
  assert.equal(
    disabledStorageAlias({ providerId: "openai-compatible-1", alias: "node", isCompatible: true }),
    "openai-compatible-1",
  );
  assert.equal(disabledStorageAlias({ providerId: "codex", alias: "cx" }), "cx");
  assert.equal(disabledStorageAlias({ providerId: "codex" }), "codex");
});

test("kunci lain read-only: hanya kunci dikenal selain storage yang ber-entri", () => {
  const disabled = { cx: ["a"], Codex: ["b"], "node-prefix": ["c"], lain: ["d"], kosong: [] };
  const others = otherDisabledKeys(disabled, ["codex", "cx", "node-prefix"], "cx");
  assert.deepEqual(others.map((o) => o.key).sort(), ["Codex", "node-prefix"]);
  assert.deepEqual(others.find((o) => o.key === "Codex").ids, ["b"]);
});

test("panel rows: katalog + orphan + search/fetch kanonik, disabled ternormalisasi", () => {
  const rows = disabledPanelRows({
    modelIds: ["gpt-5", "o3"],
    disabledByAlias: { cx: ["GPT-5[1m]", "yatim", "search"] },
    keys: ["codex", "cx"],
  });
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId["gpt-5"].disabled, true);
  assert.equal(byId["o3"].disabled, false);
  assert.equal(byId["yatim"].orphan, true);
  assert.equal(byId["yatim"].disabled, true);
  assert.equal(byId["search"].searchFetch, true);
});

test("load disabled/static gagal: pesan panel tidak andal, bukan diam", () => {
  assert.equal(disabledPanelLoadError([]), "");
  assert.match(
    disabledPanelLoadError(["gagal disabled"]),
    /tidak andal.*gagal disabled/i,
  );
  assert.match(
    disabledPanelLoadError(["a", "b"]),
    /tidak andal.*a.*b/i,
  );
});

test("katalog panel: hanya kind llm/absen, live yang dimuat ikut, dedupe ternormalisasi", () => {
  const ids = panelCatalogModelIds({
    staticModels: [
      { provider: "cx", model: "gpt-5" },
      { provider: "cx", model: "embed-1", kind: "embedding" },
      { provider: "cx", model: "suara", type: "tts" },
      { provider: "lain", model: "x" },
      { provider: "codex", model: "GPT-5[1m]" },
    ],
    providerId: "codex",
    alias: "cx",
    liveModelsById: {
      c1: { state: "ok", models: [{ id: "live-1" }, { id: "gambar", kind: "image" }] },
      c2: { state: "error", models: [{ id: "hantu" }] },
    },
  });
  assert.deepEqual(ids, ["gpt-5", "live-1"]);
});

test("snapshot izinkan-semua v2 per-entri, kunci lain utuh", () => {
  assert.deepEqual(
    snapshotDisabledEntries({ cx: ["a", "b"], lain: ["a"] }, ["codex", "cx"]),
    [{ key: "cx", id: "a" }, { key: "cx", id: "b" }],
  );
});
