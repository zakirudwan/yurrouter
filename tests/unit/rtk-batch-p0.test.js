/**
 * Batch RTK+Rust-pertama (P0 audit 13 helper): autodetect mesin A,
 * keamanan/perf mesin B, suplai command, header bypass, katalog API,
 * whitelist pipelineSettings, persona exclusive, pxpipe local-only.
 */
import { describe, it, expect } from "vitest";
import { autoDetectFilter } from "../../open-sse/rtk/autodetect.js";
import { resolveFilter } from "../../open-sse/rtk/registry.js";
import { buildOutput } from "../../open-sse/rtk/filters/buildOutput.js";
import { isTokenSaverBypassed } from "../../open-sse/config/runtimeConfig.js";
import {
  compressToolOutput, compressToolMessages, matchRtkFilter,
  rtkFilterCatalog, RTK_LIMITS, isStructuredJson,
} from "../../src/lib/yur/rtk.js";
import { smartTruncate } from "../../open-sse/rtk/filters/smartTruncate.js";
import { resolveContextCompression } from "../../src/lib/yur/contextCompression.js";
import { resolvePipelineConfig } from "../../src/lib/yur/chatPipeline.js";
import {
  normalizePipeline, personaFormFromSettings, personaSettingsFromForm,
  RTK_FILTER_IDS, RTK_CATEGORIES,
} from "../../src/lib/yur/pipelineSettings.js";
import { GET as catalogGET } from "../../src/app/api/yur/rtk/filters/route.js";

const ON = { enabled: true };
const lines = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join("\n");

describe("mesin A autodetect: read-numbered/smart-truncate hidup lagi", () => {
  it("dump bernomor 300 baris -> read-numbered", () => {
    const f = autoDetectFilter(lines(300, (i) => `  ${i + 1}|content line ${i}`));
    expect(f?.filterName).toBe("read-numbered");
  });
  it("blob unik 300 baris -> smart-truncate (bukan tertelan dedup)", () => {
    const f = autoDetectFilter(lines(300, (i) => `unique blob line ${i} xyz`));
    expect(f?.filterName).toBe("smart-truncate");
  });
  it("duplikat nyata 300 baris -> dedup-log tetap", () => {
    const f = autoDetectFilter(lines(300, () => "same log line repeated"));
    expect(f?.filterName).toBe("dedup-log");
  });
  it("registry: build-output terdaftar", () => {
    expect(resolveFilter("build-output")).toBe(buildOutput);
  });
});

describe("mesin B: cap keamanan/perf, output normal tidak berubah", () => {
  it("teks raksasa dilewatkan utuh (too-large), teks kecil too-small", () => {
    const big = "x".repeat(RTK_LIMITS.maxTextChars + 1);
    expect(compressToolOutput(big, ON).reason).toBe("too-large");
    expect(compressToolOutput("pendek", ON).reason).toBe("too-small");
    expect(matchRtkFilter(big, "")).toBeNull();
  });
  it("evil spasi mendekati cap: 900 baris x 1024 spasi vitest/jest <1dtk", () => {
    // Input persis laporan reviewer (dulu 13,7 dtk): pola include
    // `\\s+at\\s+` di baris whitespace-only. Skip whitespace + pola
    // linear + cap baris 512 harus membuatnya jauh di bawah 1 dtk.
    for (const command of ["vitest run", "jest"]) {
      const evil = `${Array(900).fill(" ".repeat(1024)).join("\n")}\nFAIL src/x.test.js\nTests 1 failed`;
      expect(evil.length).toBeLessThan(RTK_LIMITS.maxTextChars);
      const t0 = Date.now();
      const r = compressToolOutput(evil, { ...ON, command });
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(r.text).toContain("FAIL");
    }
    // Varian spasi+karakter (bukan whitespace-only) juga linear.
    const evil2 = `${Array(900).fill(`${" ".repeat(1023)}x`).join("\n")}\nFAIL y`;
    const t1 = Date.now();
    compressToolOutput(evil2, { ...ON, command: "vitest run" });
    expect(Date.now() - t1).toBeLessThan(1000);
  });
  it("evil path shell-grep: 900 baris a/a/a... <1dtk", () => {
    const evil = Array(900).fill("a/".repeat(512)).join("\n");
    const t0 = Date.now();
    const r = compressToolOutput(evil, { ...ON, command: "grep -r match src" });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r.text.length).toBeLessThanOrEqual(evil.length);
  });
  it("pattern match hanya window kepala: pola di ekor tidak memilih filter", () => {
    const head = lines(200, (i) => `plain filler line number ${i} with some words`);
    const tail = "src/late.js:99:grep-like tail";
    const f = matchRtkFilter(`${head}\n${tail}`, "");
    expect(f?.id).not.toBe("shell-grep");
  });
  it("input normal git-log tetap sama seperti sebelum cap", () => {
    const input = lines(30, (i) => `commit abcdef${i}\nAuthor: Dev\nDate: today\n\n    feat ${i}`).slice(0, 4000);
    const r = compressToolOutput(input, { ...ON, command: "git log" });
    expect(r.filterId).toBe("git-log");
    expect(r.text).not.toContain("Author:");
    expect(r.savedChars).toBeGreaterThan(0);
  });
});

describe("suplai command dari tool_calls sebelumnya", () => {
  const gitLogOut = lines(20, (i) => `commit abcdef12345${i}\nAuthor: Dev <d@e.c>\nDate: today\n\n    subject ${i}`);
  it("OpenAI: tool_call_id -> command git log memilih git-log", () => {
    const msgs = [
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "git log --oneline" }) } }] },
      { role: "tool", tool_call_id: "c1", content: gitLogOut },
    ];
    const r = compressToolMessages(msgs, ON);
    expect(r.changedCount).toBe(1);
    expect(r.messages[1].content).not.toContain("Author:");
    expect(r.messages[1].content).toContain("subject 0");
  });
  it("Anthropic: tool_use_id -> command; is_error dilewatkan utuh", () => {
    const msgs = [
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "bash", input: { command: "git log" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: gitLogOut }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: gitLogOut }] },
    ];
    const r = compressToolMessages(msgs, ON);
    expect(r.changedCount).toBe(1);
    expect(r.messages[1].content[0].content).not.toContain("Author:");
    expect(r.messages[2].content[0].content).toBe(gitLogOut);
  });
  it("status error (role tool) tidak dikompres", () => {
    const msgs = [{ role: "tool", tool_call_id: "x", status: "error", content: gitLogOut }];
    expect(compressToolMessages(msgs, ON).changedCount).toBe(0);
  });
});

describe("header bypass token-saver", () => {
  it("trim + case-insensitive + alias lama X-9Router-Token-Saver", () => {
    expect(isTokenSaverBypassed({ "x-yurrouter-token-saver": " Off " })).toBe(true);
    expect(isTokenSaverBypassed({ "X-9Router-Token-Saver": "OFF" })).toBe(true);
    expect(isTokenSaverBypassed({ "x-yurrouter-token-saver": "on" })).toBe(false);
    expect(isTokenSaverBypassed(null)).toBe(false);
    expect(isTokenSaverBypassed(new Headers({ "x-9router-token-saver": "off" }))).toBe(true);
  });
  it("pipeline mesin B: header off mematikan RTK walau flag+combo on", () => {
    const base = {
      comboName: "c", flags: { rtk: true },
      comboStrategies: { c: { pipeline: { rtk: { maxLines: 10 } } } },
    };
    expect(resolvePipelineConfig(base).rtk.active).toBe(true);
    const off = resolvePipelineConfig({ ...base, headers: { "X-9Router-Token-Saver": " off " } });
    expect(off.rtk.active).toBe(false);
    expect(off.rtk.bypassed).toBe(true);
  });
});

describe("katalog API + whitelist pipelineSettings", () => {
  it("GET /api/yur/rtk/filters: 55 filter + kategori", async () => {
    const res = await catalogGET(new Request("http://localhost/api/yur/rtk/filters"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total).toBe(55);
    expect(body.filters.map((f) => f.id)).toContain("shell-grep");
    expect(body.categories).toEqual(expect.arrayContaining(["git", "system"]));
    const empty = await (await catalogGET(new Request("http://localhost/api/yur/rtk/filters?filters="))).json();
    expect(empty.filters.every((f) => f.enabled === false)).toBe(true);
  });
  it("cerminan whitelist persis katalog hidup", () => {
    expect([...RTK_FILTER_IDS].sort()).toEqual(rtkFilterCatalog().map((f) => f.id).sort());
    expect([...new Set(rtkFilterCatalog().map((f) => f.category))].sort())
      .toEqual([...RTK_CATEGORIES].sort());
  });
  it("id/kategori tak dikenal -> error jelas, bukan diam", () => {
    expect(normalizePipeline({ rtk: { filters: ["git-log", "ngawur"] } }).error)
      .toMatch(/tidak dikenal: "ngawur"/);
    expect(normalizePipeline({ rtk: { categories: ["antariksa"] } }).error)
      .toMatch(/tidak dikenal: "antariksa"/);
    expect(normalizePipeline({ rtk: { filters: "git-log" } }).error).toMatch(/harus array/);
  });
  it("[] eksplisit = allowlist kosong dipertahankan; alias kategori dinormalisasi", () => {
    const { value, error } = normalizePipeline({ rtk: { filters: [], categories: ["cloud", "shell", "git"] } });
    expect(error).toBeNull();
    expect(value.rtk.filters).toEqual([]);
    expect(value.rtk.categories).toEqual(["docker", "system", "git"]);
  });
});

describe("persona exclusive tidak hilang saat simpan kartu", () => {
  it("form roundtrip mempertahankan exclusive", () => {
    const stored = {
      presets: [{ id: "p1", name: "P1", prompt: "halo" }],
      bindings: { combo: { "combo-a": { enabled: true, presetId: "p1", exclusive: true } } },
    };
    const form = personaFormFromSettings(stored);
    expect(form.bindings.combo[0].exclusive).toBe(true);
    const { value, error } = personaSettingsFromForm(form);
    expect(error).toBeNull();
    expect(value.bindings.combo["combo-a"].exclusive).toBe(true);
  });
});

describe("wave-2: matchOutput unless cek teks penuh (error ekor)", () => {
  it("vite: error di ekor tidak diganti 'vite: build ok'", () => {
    const input = `vite v6.0.0\n✓ built in 1.2s\n${lines(500, (i) => `dist/chunk-${i}.js 1.0 kB`)}\nerror: build gagal di ekor`;
    const r = compressToolOutput(input, { ...ON, command: "vite build" });
    expect(r.text).not.toBe("vite: build ok");
    expect(r.text).toContain("error: build gagal di ekor");
  });
  it("git-branch: error di ekor tidak diganti pesan sukses (switched + already)", () => {
    for (const head of ["Switched to branch main", "Already on 'main'"]) {
      const input = `${head}\n${lines(500, (i) => `  branch-${i}`)}\nerror: checkout gagal di ekor`;
      const r = compressToolOutput(input, { ...ON, command: "git switch main" });
      expect(r.text).not.toMatch(/^git: (switched|already)/);
      expect(r.text).toContain("error: checkout gagal di ekor");
    }
  });
  it("sukses bersih tetap jadi pesan ringkas", () => {
    const input = `vite v6.0.0\n✓ built in 1.2s\n${lines(30, (i) => `dist/chunk-${i}.js 1.0 kB`)}`;
    expect(compressToolOutput(input, { ...ON, command: "vite build" }).text).toBe("vite: build ok");
  });
});

describe("wave-2: budget total + cap baris + cap command/argumen", () => {
  const gitLogOut = lines(20, (i) => `commit abcdef12345${i}\nAuthor: Dev <d@e.c>\nDate: today\n\n    subject ${i}`);
  it("budget total compressToolMessages: di luar budget passthrough", () => {
    const msgs = [0, 1, 2].map((i) => ({ role: "tool", tool_call_id: `c${i}`, content: gitLogOut }));
    const r = compressToolMessages(msgs, { ...ON, command: "git log", budgetChars: gitLogOut.length + 10 });
    expect(r.changedCount).toBe(1);
    expect(r.messages[0].content).not.toContain("Author:");
    expect(r.messages[1].content).toBe(gitLogOut);
    expect(r.messages[2].content).toBe(gitLogOut);
  });
  it("cap baris per pesan: >20000 baris passthrough too-many-lines", () => {
    const input = lines(RTK_LIMITS.maxLinesPerMessage + 1, (i) => `baris ${i}`);
    const r = compressToolOutput(input, { ...ON, command: "git log" });
    expect(r.reason).toBe("too-many-lines");
    expect(r.text).toBe(input);
  });
  it("argumen JSON >8KB tidak di-parse; command object dipotong 8KB", () => {
    const bigArgs = JSON.stringify({ command: "git log", pad: "x".repeat(9000) });
    // Output tanpa pola konten git-log: hanya command yang bisa
    // memilih filter git-log (yang membuang baris Date:).
    const dateOut = lines(20, (i) => `Date: today ${i}\n    subject ${i}`);
    const msgs = [
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "bash", arguments: bigArgs } }] },
      { role: "tool", tool_call_id: "c1", content: dateOut },
    ];
    expect(compressToolMessages(msgs, ON).messages[1].content).toContain("Date:");
    // Command langsung raksasa dipotong sebelum regex, tetap match.
    expect(matchRtkFilter(gitLogOut, `git log ${"x".repeat(20000)}`)?.id).toBe("git-log");
  });
});

describe("wave-2: JSON guard nesting dalam + is_error varian", () => {
  it("nesting 50000 dalam: terstruktur tanpa parse penuh, cepat", () => {
    const deep = `${"[".repeat(50000)}${"]".repeat(50000)}`;
    const t0 = Date.now();
    expect(isStructuredJson(deep)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(compressToolOutput(deep, ON).reason).toBe("json-guard");
    // Kurung di dalam string bukan nesting.
    expect(isStructuredJson(JSON.stringify({ a: "[[[[[[[[[[" }))).toBe(true);
    expect(isStructuredJson('{"a": [1,2,3]}')).toBe(true);
    expect(isStructuredJson("[bukan json]")).toBe(false);
  });
  it("is_error varian: 'true'/isError/status Failed semua passthrough", () => {
    const gitLogOut = lines(20, (i) => `commit abcdef12345${i}\nAuthor: Dev\nDate: today\n\n    subject ${i}`);
    for (const extra of [{ is_error: "true" }, { isError: true }, { status: "Failed" }, { status: " error " }]) {
      const msgs = [{ role: "tool", tool_call_id: "x", content: gitLogOut, ...extra }];
      expect(compressToolMessages(msgs, { ...ON, command: "git log" }).changedCount).toBe(0);
    }
    const block = [{ role: "user", content: [{ type: "tool_result", tool_use_id: "t", is_error: "true", content: gitLogOut }] }];
    expect(compressToolMessages(block, { ...ON, command: "git log" }).changedCount).toBe(0);
  });
});

describe("wave-2: bypass SEMUA (GCF + context compression)", () => {
  it("GCF mati saat header bypass, hidup tanpa header", () => {
    const base = {
      comboName: "c", flags: { gcf: true },
      comboStrategies: { c: { pipeline: { gcf: true } } },
    };
    expect(resolvePipelineConfig(base).gcf.active).toBe(true);
    const off = resolvePipelineConfig({ ...base, headers: { "x-yurrouter-token-saver": "off" } });
    expect(off.gcf.active).toBe(false);
    expect(off.gcf.bypassed).toBe(true);
  });
  it("context compression mati saat header bypass walau combo/global on", () => {
    const cfg = { contextCompressionEnabled: true, contextCompressionMode: "trim" };
    expect(resolveContextCompression({ config: cfg }).enabled).toBe(true);
    const off = resolveContextCompression({
      config: cfg, comboName: "c",
      comboStrategies: { c: { contextCompression: "trim" } },
      headers: { "X-9Router-Token-Saver": " OFF " },
    });
    expect(off).toEqual({ enabled: false, mode: "lite", source: "bypass" });
  });
});

describe("wave-2: commandMap sekuensial + id duplikat", () => {
  const gitLogOut = lines(20, (i) => `commit abcdef12345${i}\nAuthor: Dev <d@e.c>\nDate: today\n\n    subject ${i}`);
  it("hasil sebelum tool_call tidak memakai command masa depan", () => {
    const dateOut = lines(20, (i) => `Date: today ${i}\n    subject ${i}`);
    const msgs = [
      { role: "tool", tool_call_id: "c1", content: dateOut },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "git log" }) } }] },
    ];
    expect(compressToolMessages(msgs, ON).messages[0].content).toContain("Date:");
  });
  it("id duplikat: entri pertama menang, tidak ditimpa", () => {
    const msgs = [
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "git diff" }) } }] },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "git log" }) } }] },
      { role: "tool", tool_call_id: "c1", content: gitLogOut },
    ];
    // Command pertama (git diff) yang dipakai -> Author tidak dibuang
    // filter git-log.
    expect(compressToolMessages(msgs, ON).messages[2].content).toContain("Author:");
  });
});

describe("wave-2: katalog query validasi + normalisasi konsisten", () => {
  it("filters/categories tak dikenal -> 400", async () => {
    const badFilter = await catalogGET(new Request("http://localhost/api/yur/rtk/filters?filters=ngawur"));
    expect(badFilter.status).toBe(400);
    expect((await badFilter.json()).error).toMatch(/tidak dikenal: "ngawur"/);
    const badCat = await catalogGET(new Request("http://localhost/api/yur/rtk/filters?categories=antariksa"));
    expect(badCat.status).toBe(400);
  });
  it("trim+lowercase+alias: GET dan settings sama", async () => {
    const res = await catalogGET(new Request(
      "http://localhost/api/yur/rtk/filters?filters=%20GIT-LOG%20,git-log&categories=%20Cloud%20,GIT",
    ));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.filters.find((f) => f.id === "git-log").enabled).toBe(true);
    expect(body.filters.find((f) => f.id === "git-diff").enabled).toBe(false);
    const { value, error } = normalizePipeline({
      rtk: { filters: [" GIT-LOG ", "git-log"], categories: [" Cloud ", "GIT"] },
    });
    expect(error).toBeNull();
    expect(value.rtk.filters).toEqual(["git-log"]);
    expect(value.rtk.categories).toEqual(["docker", "git"]);
  });
});

describe("wave-2: autodetect duplikat terpisah + smart-truncate error tengah", () => {
  it("duplikat terpisah baris kosong bukan dominan -> smart-truncate", () => {
    const input = Array(150).fill("same log line repeated\n").join("\n");
    expect(input.split("\n").length).toBeGreaterThanOrEqual(300);
    expect(autoDetectFilter(input)?.filterName).toBe("smart-truncate");
    // Berurutan tanpa pemisah tetap dedup-log.
    expect(autoDetectFilter(lines(300, () => "same log line repeated"))?.filterName).toBe("dedup-log");
  });
  it("smart-truncate mempertahankan baris error di tengah", () => {
    const input = lines(300, (i) => (i === 150 ? "ERROR: ledakan di tengah" : `unique blob line ${i} xyz`));
    const out = smartTruncate(input);
    expect(out).toContain("ERROR: ledakan di tengah");
    expect(out).toContain("lines truncated");
    expect(out.length).toBeLessThan(input.length);
    expect(autoDetectFilter(input)?.filterName).toBe("smart-truncate");
  });
});
