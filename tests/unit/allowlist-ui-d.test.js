// Batch D UI allowlist: helper murni editor enabledModels +
// disabled ternormalisasi. Tes perilaku lewat interface publik helper;
// mutasi yang harus terbunuh: mode terbatas kosong jadi [] (passthrough
// diam-diam), merge union antar koneksi, disabled exact-match saja,
// chunk >500, clear hanya kunci storage.
import { describe, it, expect } from "vitest";
import {
  parseEnabledModelsText,
  formatEnabledModelsText,
  countInvalidEnabledEntries,
  buildEnabledModelsUpdate,
  mergeEnabledModelsIntoPsd,
  connectionAllowlistSummary,
  providerAllowlistSummary,
  isModelDisabledForUi,
  matchingDisabledEntries,
  disabledKeysWithEntries,
  disabledOrphanEntries,
  snapshotDisabledEntries,
  enabledWarningPrefixes,
  chunkDisabledIds,
  planDisableAll,
  normalizedDuplicateGroups,
  defaultModelOutsideList,
} from "../../src/shared/utils/enabledModelsEditor.js";

describe("parseEnabledModelsText", () => {
  it("baris + koma, trim, kosong diabaikan, dedupe persis verbatim", () => {
    const r = parseEnabledModelsText(" GPT-5[1m] , cx/gpt-5\n\nvendor/model(high)\nGPT-5[1m] ");
    expect(r.ok).toBe(true);
    expect(r.value).toEqual(["GPT-5[1m]", "cx/gpt-5", "vendor/model(high)"]);
    expect(r.count).toBe(4);
  });
  it("lebih dari 500 entri mentah ditolak sama backend walau duplikat", () => {
    const r = parseEnabledModelsText(Array(501).fill("m").join("\n"));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/500/);
  });
  it("teks kosong = daftar kosong sah di parse (penolakan di build update)", () => {
    expect(parseEnabledModelsText(" \n, ")).toEqual({ ok: true, value: [], count: 0 });
  });
});

describe("format + invalid warisan", () => {
  it("format hanya entri string non-kosong, invalid dihitung terpisah", () => {
    expect(formatEnabledModelsText([" a ", "", 123, null, "b"])).toBe("a\nb");
    expect(countInvalidEnabledEntries(["a", "", 123, null])).toBe(3);
    expect(countInvalidEnabledEntries("bukan-array")).toBe(1);
    expect(countInvalidEnabledEntries(undefined)).toBe(0);
    expect(formatEnabledModelsText(undefined)).toBe("");
  });
});

describe("buildEnabledModelsUpdate", () => {
  it("mode terbatas kosong ERROR, bukan [] passthrough", () => {
    const r = buildEnabledModelsUpdate({ mode: "only", text: " \n", original: ["a"] });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/kosong/i);
  });
  it("mode semua dari explicit = null clear; dari absen/[] = omit", () => {
    expect(buildEnabledModelsUpdate({ mode: "all", text: "", original: ["a"] }))
      .toEqual({ ok: true, value: null });
    expect(buildEnabledModelsUpdate({ mode: "all", text: "", original: undefined }))
      .toEqual({ ok: true, omit: true });
    expect(buildEnabledModelsUpdate({ mode: "all", text: "", original: [] }))
      .toEqual({ ok: true, omit: true });
    // Warisan invalid non-array harus bisa dibersihkan eksplisit.
    expect(buildEnabledModelsUpdate({ mode: "all", text: "", original: "rusak" }))
      .toEqual({ ok: true, value: null });
  });
  it("mode terbatas tidak berubah persis = omit; berubah = value verbatim", () => {
    expect(buildEnabledModelsUpdate({ mode: "only", text: "a\nB[1m]", original: ["a", "B[1m]"] }))
      .toEqual({ ok: true, omit: true });
    expect(buildEnabledModelsUpdate({ mode: "only", text: "a, c", original: ["a"] }))
      .toEqual({ ok: true, value: ["a", "c"] });
    // Warisan invalid: teks valid yang sama subset tetap ditulis (memperbaiki).
    expect(buildEnabledModelsUpdate({ mode: "only", text: "a", original: ["a", ""] }))
      .toEqual({ ok: true, value: ["a"] });
  });
});

describe("mergeEnabledModelsIntoPsd (payload PSD gabung cabang lain)", () => {
  it("omit mempertahankan PSD cabang Azure/CF/AWS/region apa adanya", () => {
    const psd = { azureEndpoint: "https://x", region: "us" };
    expect(mergeEnabledModelsIntoPsd(psd, { ok: true, omit: true })).toBe(psd);
    expect(mergeEnabledModelsIntoPsd(undefined, { ok: true, omit: true })).toBeUndefined();
  });
  it("value/null digabung tanpa menghapus kunci PSD lain", () => {
    expect(mergeEnabledModelsIntoPsd({ accountId: "acc" }, { ok: true, value: ["m"] }))
      .toEqual({ accountId: "acc", enabledModels: ["m"] });
    expect(mergeEnabledModelsIntoPsd({ region: "eu", enabledModels: ["m"] }, { ok: true, value: null }))
      .toEqual({ region: "eu", enabledModels: null });
    expect(mergeEnabledModelsIntoPsd(undefined, { ok: true, value: ["m"] }))
      .toEqual({ enabledModels: ["m"] });
  });
});

describe("connectionAllowlistSummary label jujur per koneksi", () => {
  const conn = (enabledModels) => ({ providerSpecificData: { enabledModels } });
  it("passthrough absen/[]", () => {
    expect(connectionAllowlistSummary({}, "codex").kind).toBe("passthrough");
    expect(connectionAllowlistSummary(conn([]), "codex").label).toMatch(/semua model/i);
  });
  it("enforced untuk codex/compatible, kurasi untuk provider lain", () => {
    const e = connectionAllowlistSummary(conn(["a", "b"]), "codex");
    expect(e.kind).toBe("enforced");
    expect(e.label).toMatch(/2 model/);
    expect(e.label).toMatch(/blokir|dibatasi/i);
    const c = connectionAllowlistSummary(conn(["a"]), "openai");
    expect(c.kind).toBe("curation");
    expect(c.label).toMatch(/kurasi/i);
  });
  it("broken: semua invalid = 0 diizinkan; sebagian invalid disebut", () => {
    const all = connectionAllowlistSummary(conn(["", 123]), "codex");
    expect(all.kind).toBe("broken");
    expect(all.label).toMatch(/tidak valid/i);
    const some = connectionAllowlistSummary(conn(["a", ""]), "codex");
    expect(some.kind).toBe("broken");
    expect(some.invalidCount).toBe(1);
  });
  it("non-array warisan = passthrough + peringatan rusak, BUKAN 0 diizinkan", () => {
    for (const rusak of ["rusak", 123, { a: 1 }, true]) {
      const r = connectionAllowlistSummary(conn(rusak), "codex");
      expect(r.kind).toBe("passthrough");
      expect(r.invalidCount).toBe(1);
      expect(r.label).toMatch(/passthrough/i);
      expect(r.label).toMatch(/rusak|tidak valid/i);
      expect(r.label).not.toMatch(/0 model diizinkan/);
    }
    const allInvalid = connectionAllowlistSummary(conn(["", 123]), "codex");
    expect(allInvalid.kind).toBe("broken");
    expect(allInvalid.label).toMatch(/0 model diizinkan/);
    const prov = providerAllowlistSummary([conn("rusak"), conn(["a"])], "codex");
    expect(prov).toMatchObject({ explicit: 1, passthrough: 1, broken: 1 });
    expect(prov.label).toMatch(/passthrough/i);
    expect(prov.label).toMatch(/tidak valid|rusak/i);
  });
});

describe("providerAllowlistSummary anti-merge", () => {
  it("hanya hitungan koneksi + peringatan passthrough, TANPA union model", () => {
    const conns = [
      { providerSpecificData: { enabledModels: ["a", "b"] } },
      { providerSpecificData: {} },
      { providerSpecificData: { enabledModels: ["c"] } },
    ];
    const s = providerAllowlistSummary(conns, "codex");
    expect(s).toMatchObject({ total: 3, explicit: 2, passthrough: 1, broken: 0 });
    expect(s.label).toMatch(/passthrough/i);
    expect(JSON.stringify(s)).not.toMatch(/"a"|"b"|"c"/);
  });
});

describe("disabled UI ternormalisasi semua kunci dikenal", () => {
  const disabled = {
    cx: ["GPT-5[1m]"],
    Codex: ["cx/o3(high)"],
    "node-prefix": ["vendor/model"],
    lain: ["gpt-5"],
  };
  const keys = ["codex", "cx", "node-prefix"];
  it("case/suffix/prefix cocok; kunci provider lain tidak ikut; vendor/model utuh", () => {
    expect(isModelDisabledForUi("gpt-5", disabled, keys)).toBe(true);
    expect(isModelDisabledForUi("o3", disabled, keys)).toBe(true);
    expect(isModelDisabledForUi("vendor/model", disabled, keys)).toBe(true);
    expect(isModelDisabledForUi("model", disabled, keys)).toBe(false);
    expect(isModelDisabledForUi("gpt-5", { lain: ["gpt-5"] }, keys)).toBe(false);
  });
  it("matchingDisabledEntries mengembalikan kunci+id tersimpan verbatim untuk DELETE", () => {
    expect(matchingDisabledEntries(disabled, keys, "gpt-5"))
      .toEqual([{ key: "cx", id: "GPT-5[1m]" }]);
    expect(matchingDisabledEntries(disabled, keys, "O3"))
      .toEqual([{ key: "Codex", id: "cx/o3(high)" }]);
  });
  it("disabledKeysWithEntries: semua kunci dikenal ber-entri (varian case), bukan kunci lain", () => {
    expect(disabledKeysWithEntries(disabled, keys).sort())
      .toEqual(["Codex", "cx", "node-prefix"]);
    expect(disabledKeysWithEntries({ cx: [] }, keys)).toEqual([]);
  });
});

describe("orphan + snapshot aktifkan-semua (P2-2/P2-4)", () => {
  const disabled = {
    "openai-compatible-1": ["lokal", "search", "yatim"],
    node: ["node/YATIM[1m]", "fetch", "lokal"],
    lain: ["rahasia"],
  };
  const keys = ["openai-compatible-1", "node"];
  it("orphan: di luar katalog ternormalisasi, search/fetch ditandai, kunci lain tidak ikut", () => {
    expect(disabledOrphanEntries(disabled, keys, ["lokal", "lain-model"]))
      .toEqual([
        { id: "search", searchFetch: true },
        { id: "yatim", searchFetch: false },
        { id: "fetch", searchFetch: true },
      ]);
    expect(disabledOrphanEntries(disabled, keys, ["search", "fetch", "yatim", "lokal"]))
      .toEqual([]);
  });
  it("snapshot: per-entri verbatim semua kunci dikenal saja, dedupe persis", () => {
    const snap = snapshotDisabledEntries(
      { cx: ["a", "a", "b"], Codex: ["a"], lain: ["a"], kosong: [] },
      ["codex", "cx"],
    );
    expect(snap).toEqual([
      { key: "cx", id: "a" },
      { key: "cx", id: "b" },
      { key: "Codex", id: "a" },
    ]);
    // Entri yang ditambah SESUDAH snapshot (mis. provider lain yang
    // prefix-nya tabrakan kunci) tidak ada di snapshot, jadi tidak
    // ikut terhapus aktifkan-semua.
    expect(snap).not.toContainEqual({ key: "cx", id: "baru-dari-provider-lain" });
  });
});

describe("chunk + plan nonaktifkan-semua", () => {
  it("chunk maksimal 500", () => {
    const ids = Array.from({ length: 1201 }, (_, i) => `m${i}`);
    expect(chunkDisabledIds(ids).map((c) => c.length)).toEqual([500, 500, 201]);
    expect(chunkDisabledIds([])).toEqual([]);
  });
  it("plan melewati yang sudah disabled ternormalisasi + dedupe ternormalisasi", () => {
    const plan = planDisableAll(
      ["gpt-5", "GPT-5[1m]", "o3", "o3", "baru"],
      { cx: ["gpt-5"] },
      ["codex", "cx"],
    );
    expect(plan.ids).toEqual(["o3", "baru"]);
    expect(plan.chunks).toEqual([["o3", "baru"]]);
  });
});

describe("summary count + warning prefixes (P3)", () => {
  const conn = (enabledModels, extra = {}) => ({
    providerSpecificData: { enabledModels, ...extra },
  });
  it("count dedupe ternormalisasi case/suffix/prefix alias+PSD", () => {
    const r = connectionAllowlistSummary(
      conn(["gpt-5", "CX/GPT-5[1m]", "node/gpt-5(high)", "o3"], { prefix: "node" }),
      "codex",
      ["codex", "cx", "node"],
    );
    expect(r.count).toBe(2);
    expect(r.label).toMatch(/2 model/);
  });
  it("enabledWarningPrefixes gabung provider+alias+PSD prefix dedupe", () => {
    expect(enabledWarningPrefixes({
      providerId: "openai-compatible-1",
      alias: "node",
      connection: { providerSpecificData: { prefix: "Node" } },
    })).toEqual(["openai-compatible-1", "node"]);
    expect(enabledWarningPrefixes({ providerId: "codex", alias: "cx" }))
      .toEqual(["codex", "cx"]);
  });
});

describe("peringatan lunak editor", () => {
  it("duplikat ternormalisasi terdeteksi walau verbatim beda", () => {
    expect(normalizedDuplicateGroups(["gpt-5", "cx/GPT-5[1m]", "o3"], ["cx"]))
      .toEqual([["gpt-5", "cx/GPT-5[1m]"]]);
    expect(normalizedDuplicateGroups(["a", "b"], [])).toEqual([]);
  });
  it("defaultModel di luar daftar = true; di dalam ternormalisasi = false; kosong = false", () => {
    expect(defaultModelOutsideList("o3", ["gpt-5"], ["cx"])).toBe(true);
    expect(defaultModelOutsideList("cx/GPT-5[1m]", ["gpt-5"], ["cx"])).toBe(false);
    expect(defaultModelOutsideList("", ["gpt-5"], [])).toBe(false);
    expect(defaultModelOutsideList("o3", [], [])).toBe(false);
  });
});

// ─── Source assertion UI (pola persona/rtk: komponen tidak dirender
// di harness vitest; perilaku murni sudah dites di atas) ───────────
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const root = join(__dirname, "..", "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

describe("legacy editor enabledModels (source)", () => {
  const modal = () => read("src/shared/components/EditConnectionModal.js");
  it("radio Semua/Hanya, textarea 16px, N/500, chip hapus 44px", () => {
    const s = modal();
    expect(s).toMatch(/Semua model/);
    expect(s).toMatch(/Hanya model ini/);
    expect(s).toMatch(/text-\[16px\]/);
    expect(s).toMatch(/\/500/);
    expect(s).toMatch(/min-h-11/);
    expect(s).toMatch(/aria-label=\{`Hapus \$\{/);
  });
  it("payload PSD gabung cabang + error/warnings modal tetap terbuka", () => {
    const s = modal();
    expect(s).toMatch(/mergeEnabledModelsIntoPsd/);
    expect(s).toMatch(/buildEnabledModelsUpdate/);
    expect(s).toMatch(/saveWarnings/);
    expect(s).toMatch(/saveError/);
  });
  it("peringatan invalid warisan, defaultModel luar daftar, duplikat ternormalisasi", () => {
    const s = modal();
    expect(s).toMatch(/countInvalidEnabledEntries/);
    expect(s).toMatch(/defaultModelOutsideList/);
    expect(s).toMatch(/normalizedDuplicateGroups/);
  });
  it("chip ConnectionRow per koneksi dari summary helper", () => {
    const s = read("src/app/(dashboard)/dashboard/providers/[id]/ConnectionRow.js");
    expect(s).toMatch(/connectionAllowlistSummary/);
  });
});

describe("legacy disabled relabel + ternormalisasi (source)", () => {
  const page = () => read("src/app/(dashboard)/dashboard/providers/[id]/page.js");
  it("Nonaktifkan/Aktifkan blokir routing+listing, bukan Hide/Show", () => {
    const s = page();
    expect(s).toMatch(/Nonaktifkan semua/);
    expect(s).toMatch(/Aktifkan semua/);
    expect(s).not.toMatch(/Hide all|Show all/);
    const card = read("src/app/(dashboard)/dashboard/providers/[id]/ModelGridCard.js");
    expect(card).toMatch(/Nonaktifkan model \(blokir routing \+ listing\)/);
    expect(card).toMatch(/min-h-11|min-w-11|size-11/);
  });
  it("GET tanpa alias, matching entries, chunk, error tampil + refetch", () => {
    const s = page();
    expect(s).toMatch(/fetch\("\/api\/models\/disabled"/);
    expect(s).toMatch(/matchingDisabledEntries/);
    expect(s).toMatch(/planDisableAll/);
    expect(s).toMatch(/snapshotDisabledEntries/);
    expect(s).toMatch(/disabledError/);
    // Aktifkan-semua per-entri snapshot, bukan clear-all kunci.
    expect(s).not.toMatch(/providerAlias=\$\{encodeURIComponent\(key\)\}`/);
    expect(s).toMatch(/search.*fetch|fetch.*search/i);
  });
  it("Compatible/Passthrough section toggle disabled sama", () => {
    for (const f of ["CompatibleModelsSection.js", "PassthroughModelsSection.js"]) {
      const s = read(`src/app/(dashboard)/dashboard/providers/[id]/${f}`);
      expect(s, f).toMatch(/Nonaktifkan|Akitfkan|Aktifkan/);
      expect(s, f).toMatch(/onToggleDisabled/);
      expect(s, f).toMatch(/min-h-11/);
    }
  });
  it("cabang compatible: chip orphan/search-fetch + Aktifkan semua", () => {
    const s = page();
    const compat = s.slice(s.indexOf("if (isCompatible)"), s.indexOf("// Combine hardcoded models"));
    expect(compat).toMatch(/CompatibleModelsSection/);
    expect(compat).toMatch(/orphanDisabled|disabledOrphanEntries/);
    expect(compat).toMatch(/handleEnableAll/);
    expect(compat).toMatch(/handleEnableModel/);
    const section = read("src/app/(dashboard)/dashboard/providers/[id]/CompatibleModelsSection.js");
    expect(section).toMatch(/Aktifkan semua/);
    expect(section).toMatch(/search\/fetch|searchFetch/);
    expect(section).toMatch(/onEnableAll/);
  });
  it("handleUpdate/handleSave teruskan error+warnings", () => {
    const s = page();
    expect(s).toMatch(/data\?\.warnings/);
    expect(s).toMatch(/addConnectionWarning/);
  });
});

describe("v2 editor + panel disabled (source)", () => {
  it("komponen presentasional + draft parent + payload sempit", () => {
    const compPath = "svelte-dashboard/src/lib/components/ConnectionAllowlistEditor.svelte";
    expect(existsSync(join(root, compPath))).toBe(true);
    const comp = read(compPath);
    expect(comp).toMatch(/aria-label/);
    expect(comp).toMatch(/min-height:\s*44px/);
    expect(comp).toMatch(/role="alert"|role="status"/);
    const detail = read("svelte-dashboard/src/routes/providers/detail/+page.svelte");
    expect(detail).toMatch(/ConnectionAllowlistEditor/);
    expect(detail).toMatch(/pruneAllowlistDrafts/);
    expect(detail).toMatch(/buildAllowlistPayload/);
    expect(detail).toMatch(/Blokir|Nonaktifkan/);
    expect(detail).toMatch(/enabledModelsCurationWarning/);
  });
  it("load disabled/static error tampil panel tidak andal; izinkan-semua snapshot per-entri", () => {
    const detail = read("svelte-dashboard/src/routes/providers/detail/+page.svelte");
    expect(detail).toMatch(/disabledPanelLoadError/);
    expect(detail).not.toMatch(/fetchDisabledModels\(\)\.catch\(\(\) => \(\{\}\)\)/);
    expect(detail).not.toMatch(/fetchStaticModels\(\)\.catch\(\(\) => \[\]\)/);
    expect(detail).toMatch(/snapshotDisabledEntries/);
    expect(detail).not.toMatch(/clearDisabledKey/);
    expect(detail).toMatch(/panelCatalogModelIds/);
    expect(detail).toMatch(/yang tampil|subset|katalog statis/i);
  });
});

describe("P3 sisa (source)", () => {
  it("ModelGridCard Blocked 44px + aria-label", () => {
    const card = read("src/app/(dashboard)/dashboard/providers/[id]/ModelGridCard.js");
    const blocked = card.slice(card.indexOf('testStatus === "error" && toggleHidden'), card.indexOf("{onSetAlias"));
    expect(blocked).toMatch(/min-h-11/);
    expect(blocked).toMatch(/aria-label=/);
  });
  it("legacy simpan sukses refresh gagal dipisah dari error simpan", () => {
    const s = read("src/app/(dashboard)/dashboard/providers/[id]/page.js");
    expect(s).toMatch(/tersimpan, tapi gagal memuat ulang|refresh gagal/i);
  });
  it("v2 simpan sukses refresh gagal dipisah", () => {
    const s = read("svelte-dashboard/src/routes/providers/detail/+page.svelte");
    expect(s).toMatch(/tersimpan, tapi gagal memuat ulang/);
  });
});

describe("picker legacy satu sumber helper (source-assert)", () => {
  it("ModelSelectModal + selectableModels memakai helper modelAllowlist sama", () => {
    for (const f of ["src/shared/components/ModelSelectModal.js", "src/shared/utils/selectableModels.js"]) {
      const s = read(f);
      expect(s, f).toMatch(/explicitEnabledSet\(providerConns, knownPrefixes\)/);
      expect(s, f).toMatch(/disabledSetFor\(disabledModels/);
      expect(s, f).toMatch(/explicitEnabledCandidates\(providerConns, knownPrefixes\)/);
    }
    const picker = read("svelte-dashboard/src/lib/modelPicker.js");
    expect(picker).toMatch(/explicitEnabledSet\(providerConns, knownPrefixes\)/);
    expect(picker).toMatch(/disabledSetFor\(disabledModels, knownPrefixes\)/);
  });
});
