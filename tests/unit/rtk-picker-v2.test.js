/**
 * RTK picker v2: paritas legacy PipelineConfigCard (enabled + style +
 * maxLines + filters), draft diangkat ke parent combos (bertahan
 * tutup/buka <details>), categories hanya terhapus bila filter diubah.
 * Logika murni di svelte-dashboard/src/lib/rtkDraft.js; komponen/parent
 * dicek source-assertion (pola persona-ui-v2-roundtrip.test.js, harness
 * vitest di sini tidak me-render komponen Svelte).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  RTK_STYLES,
  draftFromPipeline,
  isRtkDraftDirty,
  applyRtkDraft,
  rtkChipLabel,
  savedRtkSelection,
  effectiveRtkSelection,
  clearRtkDraftIfSame,
  pruneRtkDrafts,
} from "../../svelte-dashboard/src/lib/rtkDraft.js";

const picker = readFileSync(
  new URL("../../svelte-dashboard/src/lib/components/RtkFilterPicker.svelte", import.meta.url),
  "utf8",
);
const combosPage = readFileSync(
  new URL("../../svelte-dashboard/src/routes/combos/+page.svelte", import.meta.url),
  "utf8",
);

const ALL = ["git-status", "git-diff", "docker-logs"];

describe("draftFromPipeline", () => {
  it("tanpa section rtk = draft default mati, filters undefined (semua)", () => {
    expect(draftFromPipeline(null)).toEqual({
      enabled: false, style: null, maxLines: 0, filters: undefined, filtersTouched: false,
    });
    expect(draftFromPipeline({})).toEqual(draftFromPipeline(null));
    expect(draftFromPipeline({ cache: { enabled: true } })).toEqual(draftFromPipeline(null));
  });

  it("section rtk terbaca utuh: enabled/style/maxLines/filters", () => {
    const draft = draftFromPipeline({
      rtk: { enabled: true, style: "terse", maxLines: 120, filters: ["git-diff"] },
    });
    expect(draft).toEqual({
      enabled: true, style: "terse", maxLines: 120, filters: ["git-diff"], filtersTouched: false,
    });
  });

  it("enabled:false dipertahankan; style invalid -> null; maxLines di-clamp", () => {
    const draft = draftFromPipeline({ rtk: { enabled: false, style: "bogus", maxLines: 99999 } });
    expect(draft.enabled).toBe(false);
    expect(draft.style).toBeNull();
    expect(draft.maxLines).toBe(10000);
  });

  it("categories-only: filtersTouched false (categories tidak disentuh draft)", () => {
    const draft = draftFromPipeline({ rtk: { enabled: true, style: null, maxLines: 0, categories: ["git"] } });
    expect(draft.filtersTouched).toBe(false);
    expect(draft.filters).toBeUndefined();
  });

  it("RTK_STYLES sama persis backend pipelineSettings", () => {
    expect(RTK_STYLES).toEqual(["caveman-lite", "caveman", "caveman-ultra", "terse", "terse-ultra"]);
  });
});

describe("isRtkDraftDirty semantik", () => {
  it("tanpa section + draft default mati = tidak dirty (simpan no-op)", () => {
    expect(isRtkDraftDirty(draftFromPipeline(null), null, ALL)).toBe(false);
    expect(isRtkDraftDirty(draftFromPipeline({}), {}, ALL)).toBe(false);
  });

  it("menyalakan dari kosong = dirty", () => {
    const draft = { ...draftFromPipeline(null), enabled: true };
    expect(isRtkDraftDirty(draft, null, ALL)).toBe(true);
  });

  it("toggle filter bolak-balik kembali ke tersimpan = tidak dirty", () => {
    const pipeline = { rtk: { enabled: true, style: null, maxLines: 0, filters: ["git-status", "git-diff"] } };
    const draft = { ...draftFromPipeline(pipeline), filters: ["git-diff", "git-status"], filtersTouched: true };
    expect(isRtkDraftDirty(draft, pipeline, ALL)).toBe(false);
  });

  it("pilih semua manual = sama dengan semua (undefined) = tidak dirty", () => {
    const pipeline = { rtk: { enabled: true, style: null, maxLines: 0 } };
    const draft = { ...draftFromPipeline(pipeline), filters: [...ALL], filtersTouched: true };
    expect(isRtkDraftDirty(draft, pipeline, ALL)).toBe(false);
    const draftAll = { ...draftFromPipeline(pipeline), filters: undefined, filtersTouched: true };
    expect(isRtkDraftDirty(draftAll, pipeline, ALL)).toBe(false);
  });

  it("subset filter / kosong eksplisit vs semua = dirty", () => {
    const pipeline = { rtk: { enabled: true, style: null, maxLines: 0 } };
    expect(isRtkDraftDirty(
      { ...draftFromPipeline(pipeline), filters: ["git-status"], filtersTouched: true }, pipeline, ALL,
    )).toBe(true);
    expect(isRtkDraftDirty(
      { ...draftFromPipeline(pipeline), filters: [], filtersTouched: true }, pipeline, ALL,
    )).toBe(true);
  });

  it("enabled/style/maxLines beda = dirty; sama = tidak", () => {
    const pipeline = { rtk: { enabled: true, style: "caveman", maxLines: 50, filters: ["git-diff"] } };
    const base = draftFromPipeline(pipeline);
    expect(isRtkDraftDirty(base, pipeline, ALL)).toBe(false);
    expect(isRtkDraftDirty({ ...base, enabled: false }, pipeline, ALL)).toBe(true);
    expect(isRtkDraftDirty({ ...base, style: "terse" }, pipeline, ALL)).toBe(true);
    expect(isRtkDraftDirty({ ...base, style: null }, pipeline, ALL)).toBe(true);
    expect(isRtkDraftDirty({ ...base, maxLines: 51 }, pipeline, ALL)).toBe(true);
    // style kosong/invalid dinormalisasi null sebelum dibandingkan
    expect(isRtkDraftDirty({ ...base, style: "caveman" }, pipeline, ALL)).toBe(false);
  });

  it("categories-only + filter tidak disentuh = tidak dirty walau enabled sama", () => {
    const pipeline = { rtk: { enabled: true, style: null, maxLines: 0, categories: ["git"] } };
    expect(isRtkDraftDirty(draftFromPipeline(pipeline), pipeline, ALL)).toBe(false);
    // mengubah enabled saja tetap dirty, categories tidak ikut terhapus (apply)
    expect(isRtkDraftDirty({ ...draftFromPipeline(pipeline), enabled: false }, pipeline, ALL)).toBe(true);
    // menyentuh filter pada categories-only = dirty (representasi berubah)
    expect(isRtkDraftDirty(
      { ...draftFromPipeline(pipeline), filters: ["git-status"], filtersTouched: true }, pipeline, ALL,
    )).toBe(true);
  });
});

describe("applyRtkDraft", () => {
  it("categories dipertahankan bila filter tidak disentuh", () => {
    const saved = { enabled: true, style: null, maxLines: 0, categories: ["git"] };
    const draft = { ...draftFromPipeline({ rtk: saved }), enabled: false, style: "terse", maxLines: 80 };
    expect(applyRtkDraft(saved, draft)).toEqual({
      enabled: false, style: "terse", maxLines: 80, categories: ["git"],
    });
  });

  it("categories terhapus + filters ditulis bila filter disentuh", () => {
    const saved = { enabled: true, style: null, maxLines: 0, categories: ["git"] };
    const draft = { ...draftFromPipeline({ rtk: saved }), filters: ["git-diff"], filtersTouched: true };
    const out = applyRtkDraft(saved, draft);
    expect(out.filters).toEqual(["git-diff"]);
    expect("categories" in out).toBe(false);
  });

  it("filters undefined + disentuh = kunci filters dibuang (semua)", () => {
    const saved = { enabled: true, style: null, maxLines: 0, filters: ["git-diff"], categories: ["git"] };
    const draft = { ...draftFromPipeline({ rtk: saved }), filters: undefined, filtersTouched: true };
    const out = applyRtkDraft(saved, draft);
    expect("filters" in out).toBe(false);
    expect("categories" in out).toBe(false);
  });

  it("filters tersimpan tidak diubah bila tidak disentuh", () => {
    const saved = { enabled: true, style: "caveman", maxLines: 10, filters: ["git-diff"] };
    const out = applyRtkDraft(saved, { ...draftFromPipeline({ rtk: saved }), maxLines: 20 });
    expect(out.filters).toEqual(["git-diff"]);
    expect(out.maxLines).toBe(20);
  });

  it("maxLines clamp trunc 0..10000; style invalid/kosong -> null", () => {
    const base = draftFromPipeline(null);
    expect(applyRtkDraft(undefined, { ...base, enabled: true, maxLines: 12345.9 }).maxLines).toBe(10000);
    expect(applyRtkDraft(undefined, { ...base, enabled: true, maxLines: -5 }).maxLines).toBe(0);
    expect(applyRtkDraft(undefined, { ...base, enabled: true, maxLines: 42.7 }).maxLines).toBe(42);
    expect(applyRtkDraft(undefined, { ...base, enabled: true, maxLines: NaN }).maxLines).toBe(0);
    expect(applyRtkDraft(undefined, { ...base, enabled: true, style: "bogus" }).style).toBeNull();
    expect(applyRtkDraft(undefined, { ...base, enabled: true, style: "" }).style).toBeNull();
    expect(applyRtkDraft(undefined, { ...base, enabled: true, style: "terse-ultra" }).style).toBe("terse-ultra");
  });

  it("dari kosong: section baru hanya field draft, tanpa filters/categories", () => {
    const out = applyRtkDraft(undefined, { ...draftFromPipeline(null), enabled: true });
    expect(out).toEqual({ enabled: true, style: null, maxLines: 0 });
  });
});

describe("rtkChipLabel jujur", () => {
  it("mati tanpa section + flag global mati disebut", () => {
    const label = rtkChipLabel({ pipeline: null, draft: null, globalRtkEnabled: false, allCount: 55, dirty: false });
    expect(label).toMatch(/mati/);
    expect(label).toMatch(/flag global mati/);
    expect(label).not.toMatch(/belum tersimpan/);
  });

  it("nyala + semua filter + style + maxLines", () => {
    const label = rtkChipLabel({
      pipeline: { rtk: { enabled: true, style: "terse", maxLines: 120 } },
      draft: null, globalRtkEnabled: true, allCount: 55, dirty: false,
    });
    expect(label).toMatch(/nyala/);
    expect(label).toMatch(/semua filter \(55\)/);
    expect(label).toContain("terse");
    expect(label).toMatch(/120/);
    expect(label).not.toMatch(/flag global mati/);
  });

  it("jumlah filter subset + belum tersimpan saat dirty (draft menang atas tersimpan)", () => {
    const pipeline = { rtk: { enabled: true, style: null, maxLines: 0 } };
    const draft = { ...draftFromPipeline(pipeline), filters: ["git-diff"], filtersTouched: true };
    const label = rtkChipLabel({ pipeline, draft, globalRtkEnabled: true, allCount: 55, dirty: true });
    expect(label).toMatch(/1 dari 55 filter/);
    expect(label).toMatch(/belum tersimpan/);
  });

  it("categories-only disebut kategori, bukan semua filter", () => {
    const label = rtkChipLabel({
      pipeline: { rtk: { enabled: true, style: null, maxLines: 0, categories: ["git", "docker"] } },
      draft: null, globalRtkEnabled: true, allCount: 55, dirty: false,
    });
    expect(label).toMatch(/kategori git, docker/);
    expect(label).not.toMatch(/semua filter/);
  });

  it("maxLines 0 tidak disebut; draft mati disebut mati walau tersimpan nyala", () => {
    const pipeline = { rtk: { enabled: true, style: null, maxLines: 0, filters: [] } };
    const draft = { ...draftFromPipeline(pipeline), enabled: false };
    const label = rtkChipLabel({ pipeline, draft, globalRtkEnabled: true, allCount: 55, dirty: true });
    expect(label).toMatch(/mati/);
    expect(label).toMatch(/0 dari 55 filter/);
    expect(label).not.toMatch(/baris/);
  });
});

describe("picker + parent mengekspos kontrol penuh (source-assertion)", () => {
  it("picker menerima draft + onDraft dari parent (draft tidak lokal)", () => {
    expect(picker).toMatch(/let \{[^}]*\bdraft\b[^}]*\bonDraft\b[^}]*\} = \$props\(\)/);
    expect(picker).not.toMatch(/let draft = \$state/);
    expect(picker).toContain("filtersTouched: true");
  });

  it("picker punya toggle enabled, select style, input maxLines", () => {
    expect(picker).toContain("draft.enabled");
    expect(picker).toContain("RTK_STYLES");
    expect(picker).toMatch(/<select[^>]*value=\{draft\.style/);
    expect(picker).toContain("Tanpa directive gaya");
    expect(picker).toMatch(/type="number"[^>]*value=\{draft\.maxLines\}|value=\{draft\.maxLines\}[^>]*type="number"/);
    expect(picker).toContain("Baris maksimum hasil tool");
  });

  it("satu tombol Simpan RTK disabled bila tidak dirty + batalkan reset ke saved", () => {
    expect(picker).toContain("Simpan RTK");
    expect(picker).toMatch(/disabled=\{[^}]*!dirty[^}]*\}[^>]*onclick=\{save\}|onclick=\{save\}[^>]*disabled=\{[^}]*!dirty/);
    expect(picker).toContain("onDraft(null)");
    expect(picker).toContain("Batalkan perubahan");
  });

  it("peringatan categories hanya terhapus bila filter diubah + flag global mati tetap", () => {
    expect(picker).toMatch(/categories[\s\S]{0,400}filtersTouched|filtersTouched[\s\S]{0,400}categories/);
    expect(picker).toContain("Flag global RTK per combo sedang mati");
  });

  it("parent: rtkDrafts per combo.id, chip rtkChipLabel di summary, saveRtk applyRtkDraft", () => {
    expect(combosPage).toMatch(/let rtkDrafts = \$state\(\{\}\)/);
    expect(combosPage).toContain("rtkDrafts[combo.id]");
    expect(combosPage).toContain("rtkChipLabel(");
    expect(combosPage).toMatch(/<summary>[\s\S]{0,300}rtkChipLabel\(/);
    expect(combosPage).toContain("async function saveRtk(comboName, draft)");
    expect(combosPage).toContain("applyRtkDraft(");
    expect(combosPage).toContain("isRtkDraftDirty(");
    expect(combosPage).not.toContain("saveRtkFilters");
  });

  it("parent meneruskan draft + onDraft ke picker (bertahan tutup/buka details)", () => {
    expect(combosPage).toMatch(/<RtkFilterPicker[\s\S]{0,400}draft=\{/);
    expect(combosPage).toMatch(/<RtkFilterPicker[\s\S]{0,400}onDraft=\{/);
  });
});

// ---- REVISE reviewer 20 Des 2026 (P1 + P2-2..P2-5) ----
const CATALOG = [
  { id: "git-status", category: "git" },
  { id: "git-diff", category: "git" },
  { id: "docker-logs", category: "docker" },
];
const BOTH = { rtk: { enabled: true, style: null, maxLines: 0, filters: ["git-status", "docker-logs"], categories: ["git"] } };

describe("P1 filters+categories bersamaan = intersection AND", () => {
  it("savedRtkSelection: filters ∩ categories, bukan salah satu", () => {
    expect([...savedRtkSelection(BOTH, CATALOG)]).toEqual(["git-status"]);
    expect([...savedRtkSelection({ rtk: { categories: ["git"] } }, CATALOG)].sort())
      .toEqual(["git-diff", "git-status"]);
    expect([...savedRtkSelection({ rtk: { filters: ["docker-logs"] } }, CATALOG)]).toEqual(["docker-logs"]);
    expect(savedRtkSelection({ rtk: { enabled: true } }, CATALOG)).toBeNull();
    expect(savedRtkSelection(null, CATALOG)).toBeNull();
  });

  it("selected picker hanya dari draft bila filtersTouched; selain itu savedSelected", () => {
    // Snapshot draft.filters TIDAK boleh membypass intersection kategori.
    const untouched = { ...draftFromPipeline(BOTH), enabled: false };
    expect(untouched.filters).toEqual(["git-status", "docker-logs"]);
    expect([...effectiveRtkSelection(untouched, BOTH, CATALOG)]).toEqual(["git-status"]);
    const touched = { ...untouched, filters: ["docker-logs"], filtersTouched: true };
    expect([...effectiveRtkSelection(touched, BOTH, CATALOG)]).toEqual(["docker-logs"]);
    const touchedAll = { ...untouched, filters: undefined, filtersTouched: true };
    expect(effectiveRtkSelection(touchedAll, BOTH, CATALOG)).toBeNull();
  });

  it("toggle git-diff ON dari efektif tidak menyalakan docker-logs (terfilter kategori)", () => {
    const current = new Set(effectiveRtkSelection(draftFromPipeline(BOTH), BOTH, CATALOG));
    current.add("git-diff"); // toggle ON satu filter
    const draft = { ...draftFromPipeline(BOTH), filters: [...current], filtersTouched: true };
    const out = applyRtkDraft(BOTH.rtk, draft);
    expect(out.filters.sort()).toEqual(["git-diff", "git-status"]);
    expect(out.filters).not.toContain("docker-logs");
    expect("categories" in out).toBe(false);
  });

  it("chip menyebut kedua dimensi jujur (dengan katalog: hitungan efektif)", () => {
    const label = rtkChipLabel({
      pipeline: BOTH, draft: null, globalRtkEnabled: true,
      allCount: 3, catalogFilters: CATALOG, dirty: false,
    });
    expect(label).toMatch(/1 dari 3 filter/);
    expect(label).toMatch(/kategori git/);
    expect(label).toMatch(/filter/);
  });

  it("chip tanpa katalog: kedua dimensi disebut, tanpa klaim hitungan efektif", () => {
    const label = rtkChipLabel({
      pipeline: BOTH, draft: null, globalRtkEnabled: true, allCount: 0, dirty: false,
    });
    expect(label).toMatch(/2 filter/);
    expect(label).toMatch(/kategori git/);
    expect(label).not.toMatch(/dari/);
  });

  it("chip draft belum disentuh filter (enabled diubah) tetap kedua dimensi", () => {
    const draft = { ...draftFromPipeline(BOTH), enabled: false };
    const label = rtkChipLabel({
      pipeline: BOTH, draft, globalRtkEnabled: true,
      allCount: 3, catalogFilters: CATALOG, dirty: true,
    });
    expect(label).toMatch(/mati/);
    expect(label).toMatch(/1 dari 3 filter/);
    expect(label).toMatch(/kategori git/);
  });

  it("picker memakai effectiveRtkSelection, parent meneruskan katalog ke chip", () => {
    expect(picker).toContain("effectiveRtkSelection(draft, pipeline, catalog?.filters || [])");
    expect(combosPage).toContain("catalogFilters:");
    expect(picker).toContain("onCatalog?.(data.filters || [])");
  });
});

describe("P2-2 draft snapshot basi dibuang", () => {
  it("cancel menghapus draft parent (onDraft(null)), bukan snapshot saved", () => {
    expect(picker).toMatch(/function cancelDraft\(\) \{[^}]*onDraft\(null\)/);
    expect(picker).not.toContain("onDraft(draftFromPipeline(pipeline))");
  });

  it("patch yang kembali tidak dirty menghapus draft (toggle-balik bersih)", () => {
    expect(picker).toMatch(/isRtkDraftDirty\(next, pipeline, allIds\) \? next : null/);
    expect(combosPage).toMatch(/function setRtkDraft\(comboId, next\) \{[\s\S]{0,300}next === null/);
  });

  it("pruneRtkDrafts: draft yang jadi tidak dirty vs pipeline baru dibuang, dirty dipertahankan", () => {
    const pipelineBaru = { rtk: { enabled: false, style: "terse", maxLines: 10 } };
    const basi = { enabled: false, style: "terse", maxLines: 10, filters: undefined, filtersTouched: false };
    const dirty = { ...basi, maxLines: 99 };
    const out = pruneRtkDrafts({ a: basi, b: dirty }, { a: pipelineBaru, b: pipelineBaru }, ALL);
    expect(out.a).toBeUndefined();
    expect(out.b).toBe(dirty);
    // combo hilang dari peta pipeline = draft yatim dibuang
    expect(pruneRtkDrafts({ x: dirty }, {}, ALL).x).toBeUndefined();
  });

  it("parent memangkas draft basi sesudah load strategies segar", () => {
    expect(combosPage).toContain("pruneRtkDrafts(");
  });
});

describe("P2-3 race simpan", () => {
  it("clearRtkDraftIfSame: hanya hapus bila draft identik dengan yang disimpan", () => {
    const disimpan = { enabled: true };
    const editBaru = { enabled: false };
    expect(clearRtkDraftIfSame({ a: disimpan, b: editBaru }, "a", disimpan)).toEqual({ b: editBaru });
    // edit baru saat simpan berjalan tidak terhapus save pertama
    expect(clearRtkDraftIfSame({ a: editBaru }, "a", disimpan)).toEqual({ a: editBaru });
  });

  it("parent cegah simpan konkuren per combo + clear hanya bila identik", () => {
    expect(combosPage).toMatch(/rtkSaving/);
    expect(combosPage).toContain("clearRtkDraftIfSame(rtkDrafts, combo.id, draft)");
    expect(picker).toMatch(/async function save\(\) \{\s*if \(saving \|\| !dirty\) return;/);
  });
});

describe("P2-4 chip tepi", () => {
  it("categories [] jujur 0 filter (sendiri maupun dengan filters)", () => {
    const sendiri = rtkChipLabel({
      pipeline: { rtk: { enabled: true, categories: [] } },
      draft: null, globalRtkEnabled: true, allCount: 3, catalogFilters: CATALOG, dirty: false,
    });
    expect(sendiri).toMatch(/0 filter/);
    expect(sendiri).not.toMatch(/kategori\s*(·|$)/);
    const bareng = rtkChipLabel({
      pipeline: { rtk: { enabled: true, filters: ["git-status"], categories: [] } },
      draft: null, globalRtkEnabled: true, allCount: 3, catalogFilters: CATALOG, dirty: false,
    });
    expect(bareng).toMatch(/0 filter/);
    expect([...savedRtkSelection({ rtk: { categories: [] } }, CATALOG)]).toEqual([]);
  });

  it("categories non-array tidak crash (string/object/angka)", () => {
    for (const categories of ["git", { git: true }, 42, true]) {
      expect(() => rtkChipLabel({
        pipeline: { rtk: { enabled: true, categories } },
        draft: null, globalRtkEnabled: true, allCount: 3, catalogFilters: CATALOG, dirty: false,
      })).not.toThrow();
      expect(() => savedRtkSelection({ rtk: { categories } }, CATALOG)).not.toThrow();
    }
    const label = rtkChipLabel({
      pipeline: { rtk: { enabled: true, categories: "git" } },
      draft: null, globalRtkEnabled: true, allCount: 3, catalogFilters: CATALOG, dirty: false,
    });
    expect(label).toMatch(/kategori tidak valid/);
  });

  it("rtk:true dibaca nyala sama backend/legacy", () => {
    expect(draftFromPipeline({ rtk: true })).toEqual({
      enabled: true, style: null, maxLines: 0, filters: undefined, filtersTouched: false,
    });
    expect(isRtkDraftDirty(draftFromPipeline({ rtk: true }), { rtk: true }, ALL)).toBe(false);
    const label = rtkChipLabel({
      pipeline: { rtk: true }, draft: null, globalRtkEnabled: true, allCount: 3, dirty: false,
    });
    expect(label).toMatch(/RTK nyala/);
    expect(applyRtkDraft(true, { ...draftFromPipeline({ rtk: true }), maxLines: 5 }))
      .toEqual({ enabled: true, style: null, maxLines: 5 });
  });
});

describe("P2-5 maxLines oninput", () => {
  it("input maxLines memakai oninput supaya dirty/Simpan langsung aktif", () => {
    expect(picker).toMatch(/oninput=\{\(e\) => patch\(\{ maxLines: clampRtkMaxLines\(e\.currentTarget\.value\) \}\)\}/);
    expect(picker).not.toMatch(/onchange=\{\(e\) => patch\(\{ maxLines:/);
  });
});
