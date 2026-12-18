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
  loadRtkFilters, applyRtkFilter,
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

describe("round-3: ReDoS eslint/go baris spasi 512 + sweep evil 55 filter", () => {
  // Bentuk baris jahat campuran ~512 char: spasi+karakter (eslint
  // `\\s+\\d+:\\d+`, go `^\\s+.*_test.go`), run karakter, token
  // berulang pemicu `.*`/`.+`/`\\S+` (pytest/composer/kubectl).
  const shapes = [
    " ".repeat(511) + "x",
    " ".repeat(500) + "1:2 x",
    "y".repeat(512),
    "requires a ".repeat(40),
    "a/".repeat(256),
    "1:1 ".repeat(128),
    "== a ".repeat(100),
    "X ".repeat(256),
    "[a".repeat(256),
    "1".repeat(512),
    "\t".repeat(511) + "x",
    "deployment.apps/" + "a".repeat(497),
    "Class a ".repeat(64),
    " ".repeat(256) + "at ".repeat(85),
    "- Installing ".repeat(36),
    " ".repeat(400) + "error x",
    " " + "a".repeat(480) + " _test.go:1",
    "= a ".repeat(128),
    "test a ... ".repeat(40),
    "deployment.apps/".repeat(34),
    " ".repeat(256) + "1:2 " + " ".repeat(200) + "x",
  ];
  const evilLines = [];
  let total = 0;
  for (let i = 0; total < 975_000; i++) {
    const line = shapes[i % shapes.length].slice(0, 512);
    evilLines.push(line);
    total += line.length + 1;
  }
  const evil = evilLines.join("\n");

  it("evil ~975KB eslint + go masing-masing <1dtk, budget 2 pesan <1dtk", () => {
    expect(evil.length).toBeGreaterThan(975_000);
    expect(evil.length).toBeLessThan(RTK_LIMITS.maxTextChars);
    for (const command of ["eslint .", "go test ./..."]) {
      const t0 = Date.now();
      const r = compressToolOutput(evil, { ...ON, command });
      expect(Date.now() - t0, command).toBeLessThan(1000);
      expect(r.text.length).toBeLessThanOrEqual(evil.length);
    }
    const msgs = [0, 1].map((i) => ({ role: "tool", tool_call_id: `e${i}`, content: evil }));
    const t0 = Date.now();
    compressToolMessages(msgs, { ...ON, command: "eslint ." });
    expect(Date.now() - t0).toBeLessThan(1000);
  }, 30_000);

  it("sweep evil 55 filter: semua <1dtk mendekati cap", () => {
    const filters = loadRtkFilters();
    expect(filters).toHaveLength(55);
    for (const f of filters) {
      const t0 = Date.now();
      const r = applyRtkFilter(f, evil);
      expect(Date.now() - t0, f.id).toBeLessThan(1000);
      expect(typeof r.text).toBe("string");
    }
  }, 60_000);

  it("output normal eslint/go tidak berubah", () => {
    const es = "/src/a.js\n  12:5  error  Unexpected x  no-undef\n  20:1  warning  y  semi\n"
      + lines(30, () => "  1:1  error  z  rule")
      + "\n✖ 32 problems (31 errors, 1 warning)";
    const rEs = compressToolOutput(es, { ...ON, command: "eslint ." });
    expect(rEs.filterId).toBe("build-eslint");
    expect(rEs.text).toContain("  12:5  error  Unexpected x  no-undef");
    expect(rEs.text).toContain("✖ 32 problems");
    const go = "--- FAIL: TestX (0.00s)\n    main_test.go:42: want 1 got 2\nFAIL pkg 0.1s\n"
      + lines(30, () => "=== RUN TestY");
    const rGo = compressToolOutput(go, { ...ON, command: "go test ./..." });
    expect(rGo.filterId).toBe("test-go");
    expect(rGo.text).toContain("    main_test.go:42: want 1 got 2");
    expect(rGo.text).not.toContain("=== RUN");
  });
});

describe("round-3: unless/error blocker baris panjang >512", () => {
  const cases = [
    ["vite build", "vite v6.0.0\n✓ built in 1.2s", "error: build gagal", "vite: build ok"],
    ["git switch main", "Switched to branch 'main'", "error: checkout gagal", "git: switched branch"],
    ["ruff check .", "All checks passed!", "E501 line too long", "ruff: ok"],
  ];
  it("error sesudah 600 spasi / y*600 / awalan unik 600 tetap blokir (vite/git/ruff)", () => {
    for (const [command, head, tail, success] of cases) {
      for (const pad of [" ".repeat(600), "y".repeat(600), "z".repeat(300) + "w".repeat(300)]) {
        const input = `${head}\n${lines(30, (i) => `filler baris biasa ${i}`)}\n${pad} ${tail}`;
        const r = compressToolOutput(input, { ...ON, command });
        expect(r.text, `${command} pad=${pad[0]}`).not.toBe(success);
        expect(r.text).toContain(tail);
      }
    }
  });
  it("sukses bersih baris panjang tanpa error tetap pesan ringkas", () => {
    const input = `vite v6.0.0\n✓ built in 1.2s\n${" ".repeat(600)}dist/chunk.js\n`
      + lines(30, (i) => `dist/chunk-${i}.js 1.0 kB`);
    expect(compressToolOutput(input, { ...ON, command: "vite build" }).text).toBe("vite: build ok");
  });
});

describe("round-3: id reuse sesudah terkonsumsi + budget teks mungil", () => {
  const gitLogOut = lines(20, (i) => `commit abcdef12345${i}\nAuthor: Dev <d@e.c>\nDate: today\n\n    subject ${i}`);
  const call = (id, command) => ({
    role: "assistant", content: null,
    tool_calls: [{ id, function: { name: "bash", arguments: JSON.stringify({ command }) } }],
  });
  it("id sama dipakai ulang antar giliran: command baru menang sesudah hasil pertama", () => {
    const msgs = [
      call("c1", "git diff"),
      { role: "tool", tool_call_id: "c1", content: gitLogOut },
      call("c1", "git log"),
      { role: "tool", tool_call_id: "c1", content: gitLogOut },
    ];
    const r = compressToolMessages(msgs, ON);
    // Hasil pertama command git diff (Author utuh), hasil kedua
    // command git log hasil reuse id (Author dibuang).
    expect(r.messages[1].content).toContain("Author:");
    expect(r.messages[3].content).not.toContain("Author:");
  });
  it("id reuse Anthropic tool_use/tool_result juga ditimpa sesudah terkonsumsi", () => {
    const use = (command) => ({
      role: "assistant",
      content: [{ type: "tool_use", id: "t1", name: "bash", input: { command } }],
    });
    const result = () => ({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t1", content: gitLogOut }],
    });
    const r = compressToolMessages(
      [use("git diff"), result(), use("git log"), result()], ON,
    );
    expect(r.messages[1].content[0].content).toContain("Author:");
    expect(r.messages[3].content[0].content).not.toContain("Author:");
  });
  it("teks mungil tak berubah tidak menghabiskan budget teks/maxTexts", () => {
    const msgs = [
      { role: "tool", tool_call_id: "a", content: "ok" },
      { role: "tool", tool_call_id: "b", content: "x".repeat(50) },
      { role: "tool", tool_call_id: "c", content: gitLogOut },
    ];
    const r = compressToolMessages(msgs, {
      ...ON, command: "git log", maxToolTexts: 1, budgetChars: gitLogOut.length + 10,
    });
    expect(r.changedCount).toBe(1);
    expect(r.messages[2].content).not.toContain("Author:");
  });
});

describe("round-4: baris blocker pad unik/token >500 dipertahankan di output", () => {
  // Pad unik (tidak ter-collapse matchView) dan pad token: error
  // sesudah posisi 512 tidak terlihat view include/drop. Blocker
  // harus ada di OUTPUT, bukan hanya memblokir pesan ringkas.
  const uniqPad = (n) => {
    let s = "";
    for (let i = 0; s.length < n; i++) s += `tok${i}x`;
    return s.slice(0, n);
  };
  const tokenPad = Array.from({ length: 140 }, (_, i) => `w${i}`).join(" ");
  const cases = [
    ["vite build", "vite v6.0.0\n✓ built in 1.2s", "error: build gagal unik", "vite: build ok"],
    ["git switch main", "Switched to branch 'main'", "error: checkout gagal unik", "git: switched branch"],
    ["prettier --check .", "All matched files use Prettier code style!", "[error] gagal unik", "prettier: ok"],
  ];
  it("vite/git/prettier: error sesudah pad unik 600 / token >500 tetap ada", () => {
    expect(tokenPad.length).toBeGreaterThan(500);
    for (const [command, head, tail, success] of cases) {
      for (const pad of [uniqPad(600), tokenPad]) {
        const input = `${head}\n${lines(30, (i) => `filler baris biasa ${i}`)}\n${pad} ${tail}`;
        const r = compressToolOutput(input, { ...ON, command });
        expect(r.text, `${command} pad=${pad.length}`).not.toBe(success);
        expect(r.text, `${command} pad=${pad.length}`).toContain(tail);
      }
    }
  });
  it("drop pattern cocok di awalan, error di ekor baris tetap dipertahankan", () => {
    const input = `vite v6.0.0\n✓ built in 1.2s\n${lines(30, (i) => `dist/chunk-${i}.js 1.0 kB`)}\ntransforming ${uniqPad(600)} error: modul rusak`;
    const r = compressToolOutput(input, { ...ON, command: "vite build" });
    expect(r.text).toContain("error: modul rusak");
  });
});

describe("round-4: token-scan anchored baris <=512 non-indent (ruff)", () => {
  const uniqPad = (n) => {
    let s = "";
    for (let i = 0; s.length < n; i++) s += `tok${i}x`;
    return s.slice(0, n);
  };
  it("ruff uniq+E501 terblokir konsisten pad 100/300/480/600", () => {
    for (const padLen of [100, 300, 480, 600]) {
      const input = `All checks passed!\n${lines(30, (i) => `filler baris biasa ${i}`)}\n${uniqPad(padLen)} E501 line too long unik`;
      const r = compressToolOutput(input, { ...ON, command: "ruff check ." });
      expect(r.text, `pad=${padLen}`).not.toBe("ruff: ok");
      expect(r.text, `pad=${padLen}`).toContain("E501 line too long unik");
    }
  });
});

describe("round-4: compileSafe cap longgar, segmen panjang tidak dibuang", () => {
  const filler = lines(30, (i) => `filler baris biasa ${i}`);
  it("composer Class FQCN >64 dan requires constraint >64 dipertahankan", () => {
    const fqcn = `App\\${"VeryLongNamespaceSegment\\".repeat(6)}MissingClass`;
    expect(fqcn.length).toBeGreaterThan(64);
    const r1 = compressToolOutput(
      `Loading composer repositories\n${filler}\nClass ${fqcn} not found`,
      { ...ON, command: "composer install" },
    );
    expect(r1.text).toContain(`Class ${fqcn} not found`);
    expect(r1.text).not.toContain("filler baris biasa 0");
    const constraint = `^${"1.2.3 || ^2.0.0 || ".repeat(8)}3.0.0`;
    expect(constraint.length).toBeGreaterThan(64);
    const r2 = compressToolOutput(
      `Your requirements could not be resolved\n${filler}\n  - root composer.json requires vendor/pkg ${constraint} but it does not match`,
      { ...ON, command: "composer install" },
    );
    expect(r2.text).toContain(`requires vendor/pkg ${constraint} but`);
    expect(r2.text).not.toContain("filler baris biasa 0");
  });
  it("eslint path >384 dan df device >128 dipertahankan", () => {
    const path = `/${"verylongdir/".repeat(35)}file.ts`;
    expect(path.length).toBeGreaterThan(384);
    const r1 = compressToolOutput(
      `${path}\n  12:5  error  Unexpected x  no-undef\n${filler}\n✖ 1 problem (1 error)`,
      { ...ON, command: "eslint ." },
    );
    expect(r1.text).toContain(path);
    const dev = `/dev/${"mapper/verylongdevice-".repeat(8)}part1`;
    expect(dev.length).toBeGreaterThan(128);
    const r2 = compressToolOutput(
      `Filesystem     1K-blocks    Used Available Use% Mounted on\n${dev}  1000000 500000 500000 50% /\ntmpfs 100 0 100 0% /run\n${filler}`,
      { ...ON, command: "df -h" },
    );
    expect(r2.text).toContain(dev);
    expect(r2.text).not.toContain("tmpfs");
  });
});

describe("round-4: id reuse tanpa command terekstrak menghapus entri lama", () => {
  it("df -> read-file id sama: hasil read-file utuh, bukan filter df", () => {
    const dfOut = `Filesystem     1K-blocks    Used Available Use% Mounted on\n/dev/sda1 1000000 500000 500000 50% /\ntmpfs 100 0 100 0% /run\n${lines(30, (i) => `filler baris biasa ${i}`)}`;
    const fileContent = `Filesystem catatan penting baris pertama\n${lines(30, (i) => `isi file penting baris ${i} jangan dibuang`)}`;
    const msgs = [
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "df -h" }) } }] },
      { role: "tool", tool_call_id: "c1", content: dfOut },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "read_file", arguments: JSON.stringify({ path: "/tmp/catatan.txt" }) } }] },
      { role: "tool", tool_call_id: "c1", content: fileContent },
    ];
    const r = compressToolMessages(msgs, ON);
    expect(r.messages[1].content).not.toContain("tmpfs");
    expect(r.messages[3].content).toBe(fileContent);
    expect(r.changedCount).toBe(1);
  });
});

describe("round-4: budget kerja + refund json-guard/no-change", () => {
  const gitLogOut = lines(20, (i) => `commit abcdef12345${i}\nAuthor: Dev <d@e.c>\nDate: today\n\n    subject ${i}`);
  it("maxTexts turun ke 256", () => {
    expect(RTK_LIMITS.maxToolTextsPerCall).toBe(256);
  });
  it("400 teks no-match tidak makan detik (biaya tetap per teks dihitung)", () => {
    const msgs = Array.from({ length: 400 }, (_, i) => ({
      role: "tool", tool_call_id: `n${i}`,
      content: lines(100, (j) => `plain unique line ${i}-${j} some words here ok`),
    }));
    const t0 = Date.now();
    const r = compressToolMessages(msgs, ON);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r.changedCount).toBe(0);
  }, 30_000);
  it("log sesudah JSON besar tetap kompres (refund json-guard)", () => {
    const bigJson = JSON.stringify({ data: "x".repeat(900_000) });
    const msgs = [
      { role: "tool", tool_call_id: "j", content: bigJson },
      { role: "tool", tool_call_id: "g", content: gitLogOut },
    ];
    const r = compressToolMessages(msgs, { ...ON, command: "git log" });
    expect(r.messages[0].content).toBe(bigJson);
    expect(r.messages[1].content).not.toContain("Author:");
  });
  it("log sesudah 600 json-guard / 600 no-change tetap kompres (refund kuota teks)", () => {
    const manyJson = Array.from({ length: 600 }, (_, i) => ({
      role: "tool", tool_call_id: `j${i}`,
      content: JSON.stringify({ a: "x".repeat(200), i }),
    }));
    manyJson.push({ role: "tool", tool_call_id: "g", content: gitLogOut });
    const r1 = compressToolMessages(manyJson, { ...ON, command: "git log" });
    expect(r1.messages.at(-1).content).not.toContain("Author:");
    const noChange = Array.from({ length: 600 }, (_, i) => ({
      role: "tool", tool_call_id: `x${i}`,
      content: lines(10, (j) => `commit abc${i}x${j} subject`),
    }));
    noChange.push({ role: "tool", tool_call_id: "g", content: gitLogOut });
    const r2 = compressToolMessages(noChange, { ...ON, command: "git log" });
    expect(r2.messages.at(-1).content).not.toContain("Author:");
  });
});

describe("round-5: id reuse antrean FIFO per id + sentinel null", () => {
  const gitLogOut = lines(20, (i) => `commit abcdef12345${i}\nAuthor: Dev <d@e.c>\nDate: today\n\n    subject ${i}`);
  const call = (id, command) => ({
    role: "assistant", content: null,
    tool_calls: [{ id, function: { name: "bash", arguments: JSON.stringify({ command }) } }],
  });
  const readCall = (id) => ({
    role: "assistant", content: null,
    tool_calls: [{ id, function: { name: "read_file", arguments: JSON.stringify({ path: "/tmp/catatan.txt" }) } }],
  });
  const res = (id, content = gitLogOut, extra = {}) =>
    ({ role: "tool", tool_call_id: id, content, ...extra });

  it("se-pesan: dua tool_call id sama, hasil mengonsumsi kepala antrean berurutan", () => {
    const msgs = [
      { role: "assistant", content: null, tool_calls: [
        { id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "git diff" }) } },
        { id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "git log" }) } },
      ] },
      res("c1"), res("c1"),
    ];
    const r = compressToolMessages(msgs, ON);
    // Hasil pertama pasangan git diff (Author utuh), kedua git log.
    expect(r.messages[1].content).toContain("Author:");
    expect(r.messages[2].content).not.toContain("Author:");
  });

  it("sentinel null se-pesan: df lalu read-file id sama, hasil kedua utuh; urutan terbalik juga sejajar", () => {
    const dfOut = `Filesystem     1K-blocks    Used Available Use% Mounted on\n/dev/sda1 1000000 500000 500000 50% /\ntmpfs 100 0 100 0% /run\n${lines(30, (i) => `filler baris biasa ${i}`)}`;
    const fileContent = `Filesystem catatan penting baris pertama\n${lines(30, (i) => `isi file penting baris ${i} jangan dibuang`)}`;
    const dfCall = (id) => ({
      id, function: { name: "bash", arguments: JSON.stringify({ command: "df -h" }) },
    });
    const readTc = (id) => ({
      id, function: { name: "read_file", arguments: JSON.stringify({ path: "/tmp/catatan.txt" }) },
    });
    // [df, read] -> [dfOut terkompres, file utuh]
    let r = compressToolMessages([
      { role: "assistant", content: null, tool_calls: [dfCall("c1"), readTc("c1")] },
      res("c1", dfOut), res("c1", fileContent),
    ], ON);
    expect(r.messages[1].content).not.toContain("tmpfs");
    expect(r.messages[2].content).toBe(fileContent);
    // [read, df] -> [file utuh, dfOut terkompres]: sentinel di
    // kepala tidak menggeser pasangan berikutnya.
    r = compressToolMessages([
      { role: "assistant", content: null, tool_calls: [readTc("c1"), dfCall("c1")] },
      res("c1", fileContent), res("c1", dfOut),
    ], ON);
    expect(r.messages[1].content).toBe(fileContent);
    expect(r.messages[2].content).not.toContain("tmpfs");
    expect(r.changedCount).toBe(1);
  });

  it("interleave id lain: antrean tiap id tetap urut walau hasil datang berselang", () => {
    const msgs = [
      call("c1", "git diff"), call("c2", "git log"),
      call("c1", "git log"), call("c2", "git diff"),
      res("c2"), res("c1"), res("c2"), res("c1"),
    ];
    const r = compressToolMessages(msgs, ON);
    // c2#1 git log, c1#1 git diff, c2#2 git diff, c1#2 git log.
    expect(r.messages.slice(4).map((m) => m.content.includes("Author:")))
      .toEqual([false, true, true, false]);
  });

  it("Anthropic se-pesan: dua tool_use id sama + dua tool_result satu pesan", () => {
    const use = (command) => ({
      type: "tool_use", id: "t1", name: "bash", input: { command },
    });
    const result = () => ({ type: "tool_result", tool_use_id: "t1", content: gitLogOut });
    const r = compressToolMessages([
      { role: "assistant", content: [use("git diff"), use("git log")] },
      { role: "user", content: [result(), result()] },
    ], ON);
    expect(r.messages[1].content[0].content).toContain("Author:");
    expect(r.messages[1].content[1].content).not.toContain("Author:");
  });

  it("hasil is_error tetap mengonsumsi kepala antrean", () => {
    const msgs = [
      call("c1", "git diff"), call("c1", "git log"),
      res("c1", gitLogOut, { is_error: true }), res("c1"),
    ];
    const r = compressToolMessages(msgs, ON);
    expect(r.messages[2].content).toBe(gitLogOut);
    // Hasil kedua pasangan git log, bukan git diff yang basi.
    expect(r.messages[3].content).not.toContain("Author:");
  });

  it("sentinel antar giliran sesudah antrean kosong tetap null (read-file saja)", () => {
    const fileContent = `Filesystem catatan penting baris pertama\n${lines(30, (i) => `isi file penting baris ${i} jangan dibuang`)}`;
    const r = compressToolMessages([readCall("c9"), res("c9", fileContent)], ON);
    expect(r.messages[1].content).toBe(fileContent);
    expect(r.changedCount).toBe(0);
  });
});

describe("round-5: matchOutput blocker + SEVERITY_RE (fatal/exception)", () => {
  const filler = lines(30, (i) => `filler baris biasa ${i}`);
  const cases = [
    ["git switch main", "Already on 'main'", "git: already on branch"],
    ["git switch main", "Switched to branch 'main'", "git: switched branch"],
    ["prettier --check .", "All matched files use Prettier code style!", "prettier: ok"],
    ["ruff check .", "All checks passed!", "ruff: ok"],
    ["vite build", "vite v6.0.0\n✓ built in 1.2s", "vite: build ok"],
  ];
  it("git/prettier/ruff/vite: fatal/exception sesudah penanda sukses tidak jadi pesan ringkas", () => {
    for (const [command, head, success] of cases) {
      for (const tail of ["fatal: proses mati unik", "Exception: boom unik"]) {
        const r = compressToolOutput(
          `${head}\n${filler}\n${tail}`, { ...ON, command },
        );
        expect(r.text, `${command} ${tail}`).not.toBe(success);
        expect(r.text, `${command} ${tail}`).toContain(tail);
      }
    }
  });
  it("sukses bersih tetap pesan ringkas (ruff/prettier/git)", () => {
    expect(compressToolOutput(
      `All checks passed!\n${filler}`, { ...ON, command: "ruff check ." },
    ).text).toBe("ruff: ok");
    expect(compressToolOutput(
      `All matched files use Prettier code style!\n${filler}`,
      { ...ON, command: "prettier --check ." },
    ).text).toBe("prettier: ok");
    expect(compressToolOutput(
      `Already on 'main'\n${filler}`, { ...ON, command: "git switch main" },
    ).text).toBe("git: already on branch");
  });
});

describe("round-5: compileSafe cap .+/\\S+ 512 + eslint path >512 ekor/chunk", () => {
  const filler = lines(30, (i) => `filler baris biasa ${i}`);
  it("composer .+ segmen 490 dan kubectl/df \\S+ segmen 470 dipertahankan", () => {
    const fqcn = `A${"b".repeat(489)}`;
    expect(fqcn.length).toBe(490);
    const r1 = compressToolOutput(
      `Loading composer repositories\n${filler}\nClass ${fqcn} not found`,
      { ...ON, command: "composer install" },
    );
    expect(r1.text).toContain(`Class ${fqcn} not found`);
    expect(r1.text).not.toContain("filler baris biasa 0");
    const kname = `n${"a".repeat(469)}`;
    const r2 = compressToolOutput(
      `deployment.apps/${kname} created\n${filler}`,
      { ...ON, command: "kubectl apply -f x.yaml" },
    );
    expect(r2.filterId).toBe("kubectl");
    expect(r2.text).toContain(`deployment.apps/${kname} created`);
    expect(r2.text).not.toContain("filler baris biasa 0");
    const dev = `/dev/m${"a".repeat(469)}`;
    const r3 = compressToolOutput(
      `Filesystem     1K-blocks    Used Available Use% Mounted on\n${dev}  1000000 500000 500000 50% /\ntmpfs 100 0 100 0% /run\n${filler}`,
      { ...ON, command: "df -h" },
    );
    expect(r3.text).toContain(dev);
    expect(r3.text).not.toContain("tmpfs");
  });
  it("eslint path batas 512/513/700/1200 dipertahankan lewat cek ekor", () => {
    for (const plen of [512, 513, 700, 1200]) {
      const path = `/${"verylongdir/".repeat(120).slice(0, plen - 4)}.ts`;
      expect(path.length).toBe(plen);
      const r = compressToolOutput(
        `${path}\n  12:5  error  Unexpected x  no-undef\n${filler}\n✖ 1 problem (1 error)`,
        { ...ON, command: "eslint ." },
      );
      expect(r.text, `path=${plen}`).toContain(path);
      expect(r.text, `path=${plen}`).not.toContain("filler baris biasa 0");
    }
  });
});

describe("round-5: refund json-guard pool dibatasi total", () => {
  const bigLog = lines(1000, (i) =>
    `commit abcdef12345${i}\nAuthor: Dev <d@e.c>\n    subject ${i} ${"kata ".repeat(60)}`);
  const bigJson = JSON.stringify({ data: "x".repeat(900_000) });
  const withJson = (n) => [
    ...Array.from({ length: n }, (_, i) => ({
      role: "tool", tool_call_id: `j${i}`, content: bigJson,
    })),
    { role: "tool", tool_call_id: "g", content: bigLog },
  ];
  it("pool total 1.000.000: 1-2 JSON raksasa log besar tetap kompres, 3 JSON pool habis log besar terblokir budget", () => {
    expect(RTK_LIMITS.maxJsonRefundCharsPerCall).toBe(1_000_000);
    expect(bigLog.length).toBeGreaterThan(300_000);
    for (const n of [1, 2]) {
      const r = compressToolMessages(withJson(n), { ...ON, command: "git log" });
      expect(r.messages.at(-1).content, `json=${n}`).not.toContain("Author:");
    }
    // Refund per JSON ~880rb; pool 1jt habis di JSON kedua,
    // JSON ketiga membayar penuh sehingga spentChars melewati
    // sisa budget untuk log besar berikutnya.
    const r3 = compressToolMessages(withJson(3), { ...ON, command: "git log" });
    expect(r3.messages.at(-1).content).toContain("Author:");
    expect(r3.messages.at(-1).content).toBe(bigLog);
  });
  it("JSON raksasa berurutan banyak: parse dibatasi, log kecil sesudahnya tetap kompres", () => {
    const gitLogOut = lines(20, (i) => `commit abcdef12345${i}\nAuthor: Dev <d@e.c>\nDate: today\n\n    subject ${i}`);
    const msgs = [
      ...Array.from({ length: 20 }, (_, i) => ({
        role: "tool", tool_call_id: `j${i}`, content: bigJson,
      })),
      { role: "tool", tool_call_id: "g", content: gitLogOut },
    ];
    const t0 = Date.now();
    const r = compressToolMessages(msgs, { ...ON, command: "git log" });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r.messages.at(-1).content).not.toContain("Author:");
  }, 30_000);
});

describe("round-6: segmen unik >512 diagnostik kubectl/composer/df (head+tail)", () => {
  const filler = lines(30, (i) => `filler baris biasa ${i}`);
  // Segmen unik (bukan run karakter sama yang diruntuhkan
  // matchView): prefix pola di kepala baris, suffix sesudah segmen
  // >512 — view/chunk/ekor saja tidak melihat keduanya sekaligus.
  const uniq = (n) => {
    let s = "";
    for (let i = 0; s.length < n; i++) s += `tok${i}x`;
    return s.slice(0, n);
  };
  it("composer Class/requires, kubectl deployment, df device segmen unik 520/600/900 dipertahankan, filler dibuang", () => {
    for (const n of [520, 600, 900]) {
      const seg = uniq(n);
      expect(seg).not.toMatch(/^(.)\1+$/);
      const r1 = compressToolOutput(
        `Package operations: 3 installs\n${filler}\nClass ${seg} not found`,
        { ...ON, command: "composer install" },
      );
      expect(r1.text, `composer class ${n}`).toContain(`Class ${seg} not found`);
      expect(r1.text, `composer class ${n}`).not.toContain("filler baris biasa 0");
      const r2 = compressToolOutput(
        `Your requirements could not be resolved\n${filler}\n  - root composer.json requires vendor/pkg ${seg} but it does not match`,
        { ...ON, command: "composer install" },
      );
      expect(r2.text, `composer requires ${n}`).toContain(`requires vendor/pkg ${seg} but`);
      expect(r2.text, `composer requires ${n}`).not.toContain("filler baris biasa 0");
      const r3 = compressToolOutput(
        `deployment.apps/web created\n${filler}\ndeployment.apps/${seg} created`,
        { ...ON, command: "kubectl apply -f x.yaml" },
      );
      expect(r3.filterId).toBe("kubectl");
      expect(r3.text, `kubectl ${n}`).toContain(`deployment.apps/${seg} created`);
      expect(r3.text, `kubectl ${n}`).not.toContain("filler baris biasa 0");
      const r4 = compressToolOutput(
        `Filesystem     1K-blocks    Used Available Use% Mounted on\n/dev/${seg}  1000000 500000 500000 50% /\ntmpfs 100 0 100 0% /run\n${filler}`,
        { ...ON, command: "df -h" },
      );
      expect(r4.text, `df ${n}`).toContain(`/dev/${seg}`);
      expect(r4.text, `df ${n}`).not.toContain("tmpfs");
      expect(r4.text, `df ${n}`).not.toContain("filler baris biasa 0");
    }
  });
});

describe("round-6: SEVERITY blocker warning/denied/killed/segfault/timed out/abort", () => {
  const filler = lines(30, (i) => `filler baris biasa ${i}`);
  const tails = [
    "warning: hati-hati unik",
    "Permission denied unik",
    "process killed unik",
    "segfault at 0x0 unik",
    "request timed out unik",
    "abort: dibatalkan unik",
  ];
  it("vite/git/prettier/ruff: baris severity baru sesudah penanda sukses tidak jadi pesan ringkas", () => {
    const cases = [
      ["vite build", "vite v6.0.0\n✓ built in 1.2s", "vite: build ok"],
      ["git switch main", "Switched to branch 'main'", "git: switched branch"],
      ["prettier --check .", "All matched files use Prettier code style!", "prettier: ok"],
      ["ruff check .", "All checks passed!", "ruff: ok"],
    ];
    for (const [command, head, success] of cases) {
      for (const tail of tails) {
        const r = compressToolOutput(`${head}\n${filler}\n${tail}`, { ...ON, command });
        expect(r.text, `${command} ${tail}`).not.toBe(success);
        expect(r.text, `${command} ${tail}`).toContain(tail);
      }
    }
  });
  it("sukses bersih tetap pesan ringkas", () => {
    expect(compressToolOutput(
      `vite v6.0.0\n✓ built in 1.2s\n${filler}`, { ...ON, command: "vite build" },
    ).text).toBe("vite: build ok");
  });
});

describe("round-6: FIFO hybrid dedup per pesan", () => {
  const gitLogOut = lines(20, (i) => `commit abcdef12345${i}\nAuthor: Dev <d@e.c>\nDate: today\n\n    subject ${i}`);
  const dfOut = `Filesystem     1K-blocks    Used Available Use% Mounted on\n/dev/sda1 1000000 500000 500000 50% /\ntmpfs 100 0 100 0% /run\n${lines(30, (i) => `filler baris biasa ${i}`)}`;
  const fileContent = `Filesystem catatan penting baris pertama\n${lines(30, (i) => `isi file penting baris ${i} jangan dibuang`)}`;
  it("register hybrid tool_calls+tool_use id sama sekali saja: hasil berikutnya tidak memakai sisa basi", () => {
    const r = compressToolMessages([
      { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "bash", input: { command: "df -h" } }],
        tool_calls: [{ id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "df -h" }) } }] },
      { role: "tool", tool_call_id: "c1", content: dfOut },
      { role: "tool", tool_call_id: "c1", content: fileContent },
    ], ON);
    expect(r.messages[1].content).not.toContain("tmpfs");
    // Tanpa dedup, hasil kedua mengonsumsi duplikat df dan
    // fileContent terfilter df; dengan dedup antrean kosong.
    expect(r.messages[2].content).toBe(fileContent);
  });
  it("register hybrid sentinel null di-upgrade command representasi berikutnya", () => {
    const r = compressToolMessages([
      { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "bash", input: { command: "git log" } }],
        tool_calls: [{ id: "c1", function: { name: "read_file", arguments: JSON.stringify({ path: "/tmp/x" }) } }] },
      { role: "tool", tool_call_id: "c1", content: gitLogOut },
      { role: "tool", tool_call_id: "c1", content: fileContent },
    ], ON);
    expect(r.messages[1].content).not.toContain("Author:");
    expect(r.messages[2].content).toBe(fileContent);
  });
  it("konsumsi hybrid role tool + blok tool_result id sama sekali saja", () => {
    const r = compressToolMessages([
      { role: "assistant", content: null, tool_calls: [
        { id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "git diff" }) } },
        { id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "git log" }) } },
      ] },
      { role: "tool", tool_call_id: "c1",
        content: [{ type: "tool_result", tool_use_id: "c1", content: gitLogOut }] },
      { role: "tool", tool_call_id: "c1", content: gitLogOut },
    ], ON);
    // Blok memakai command pertama (git diff, Author utuh) sama
    // seperti representasi role-nya; hasil berikutnya git log.
    // Tanpa dedup blok mengonsumsi git log dan hasil berikutnya
    // kehabisan antrean.
    expect(r.messages[1].content[0].content).toContain("Author:");
    expect(r.messages[2].content).not.toContain("Author:");
  });
  it("hybrid id berbeda tetap dua-duanya terdaftar", () => {
    const r = compressToolMessages([
      { role: "assistant", content: [{ type: "tool_use", id: "c2", name: "bash", input: { command: "git log" } }],
        tool_calls: [{ id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "git diff" }) } }] },
      { role: "tool", tool_call_id: "c1", content: gitLogOut },
      { role: "tool", tool_call_id: "c2", content: gitLogOut },
    ], ON);
    expect(r.messages[1].content).toContain("Author:");
    expect(r.messages[2].content).not.toContain("Author:");
  });
});

describe("round-6: sweep evil unik >512 (scan blocker+include satu lintasan)", () => {
  it("evil baris unik ~950KB: semua 55 filter <1dtk", () => {
    const uniq = (n) => {
      let s = "";
      for (let i = 0; s.length < n; i++) s += `tok${i}x`;
      return s.slice(0, n);
    };
    const evilLines = [];
    let total = 0;
    for (let i = 0; total < 950_000; i++) {
      const line = `${uniq(700)} w${i} ${uniq(200)}`;
      evilLines.push(line);
      total += line.length + 1;
    }
    const evil = evilLines.join("\n");
    expect(evil.length).toBeGreaterThan(950_000);
    expect(evil.length).toBeLessThan(RTK_LIMITS.maxTextChars);
    const filters = loadRtkFilters();
    expect(filters).toHaveLength(55);
    for (const f of filters) {
      const t0 = Date.now();
      const r = applyRtkFilter(f, evil);
      expect(Date.now() - t0, f.id).toBeLessThan(1000);
      expect(typeof r.text).toBe("string");
    }
  }, 60_000);
});

describe("reviewer REVISE: SEVERITY sinonim + FIFO paralel + evil token-padat", () => {
  it("warn/timeout/SIGSEGV/Segmentation fault tidak hilang jadi build ok", () => {
    for (const diag of ["warn: hati-hati unik", "WARN deprecated unik", "timeout after 30s unik", "SIGSEGV unik", "Segmentation fault unik"]) {
      const text = ["vite v5 building", "✓ built in 1.2s", "dist/index.html 1 kB", ...Array.from({length:30},(_,i)=>`filler ${i}`), diag].join("\n");
      const r = compressToolOutput(text, { ...ON, command: "npm run build" });
      expect(r.text, diag).toContain(diag);
    }
  });
  it("FIFO hybrid 2 panggilan paralel id sama: hasil ketiga tak berhubungan utuh", () => {
    const gitLogOut2 = lines(40, (i) => `commit abc${i}\nAuthor: A <a@b.c>\nDate: today\n\n    msg ${i}`);
    const dfOut = lines(40, (i) => `/dev/sda${i} 100G 50G 50G 50% /mnt/${i}`);
    const fileOut = lines(40, (i) => `isi file baris ${i} penting`);
    const r = compressToolMessages([
      { role: "assistant",
        tool_calls: [
          { id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "git log" }) } },
          { id: "c1", function: { name: "bash", arguments: JSON.stringify({ command: "df -h" }) } },
        ],
        content: [
          { type: "tool_use", id: "c1", name: "bash", input: { command: "git log" } },
          { type: "tool_use", id: "c1", name: "bash", input: { command: "df -h" } },
        ] },
      { role: "tool", tool_call_id: "c1", content: gitLogOut2 },
      { role: "tool", tool_call_id: "c1", content: dfOut },
      { role: "tool", tool_call_id: "c1", content: fileOut },
    ], ON);
    expect(r.messages[3].content).toBe(fileOut);
  });
  it("evil token-padat ~950KB grep <2dtk", () => {
    const line = Array.from({length:200},(_,i)=>`tok${i}`).join(" ");
    const evil = Array.from({length:1100},()=>line).join("\n");
    const t0 = Date.now();
    const r = compressToolOutput(evil, { ...ON, command: "grep -r match src" });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(typeof r.text).toBe("string");
  }, 30_000);
});
