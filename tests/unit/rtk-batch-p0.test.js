/**
 * Batch RTK+Rust-pertama (P0 audit 13 helper): autodetect mesin A,
 * keamanan/perf mesin B, suplai command, header bypass, katalog API,
 * whitelist pipelineSettings, persona exclusive, pxpipe local-only.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { autoDetectFilter } from "../../open-sse/rtk/autodetect.js";
import { resolveFilter } from "../../open-sse/rtk/registry.js";
import { buildOutput } from "../../open-sse/rtk/filters/buildOutput.js";
import { isTokenSaverBypassed } from "../../open-sse/config/runtimeConfig.js";
import {
  compressToolOutput, compressToolMessages, matchRtkFilter,
  rtkFilterCatalog, RTK_LIMITS,
} from "../../src/lib/yur/rtk.js";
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
  it("baris 16KB pemicu ReDoS shell-grep selesai cepat", () => {
    const evil = `${"a".repeat(16384)}\n${lines(20, (i) => `src/file${i}.js:${i}:match`)}`;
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

describe("pxpipe local-only menyamai headroom", () => {
  it("install/start/restart/stop masuk LOCAL_ONLY_PATHS", () => {
    const src = readFileSync(new URL("../../src/dashboardGuard.js", import.meta.url), "utf8");
    for (const p of ["install", "start", "restart", "stop"]) {
      expect(src).toContain(`"/api/pxpipe/${p}"`);
    }
  });
});
