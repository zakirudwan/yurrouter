// R2 (Fase 4): port hash kunci cache, persentil/p95, encode GCF,
// inti RTK, dan sort katalog free-pool ke Rust (rust/yur-native)
// dengan fallback JS identik di src/lib/yur/native.js.
//
// Langkah "diff" rust-anything: korpus yang sama lewat fallback
// (YUR_NATIVE_PATH ke path tidak ada) dan addon asli, hasil wajib
// identik — termasuk tepi NaN, koersi, surrogate tunggal, angka
// eksponensial, dan komparator katalog yang menghasilkan NaN.
// Tanpa binary Rust (CI/Termux) hanya fallback yang dibuktikan.
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildResponseCacheKey, stableStringify } from "../../src/lib/yur/responseCache.js";
import { percentile as prometheusPercentile } from "../../src/lib/yur/prometheus.js";
// healthCollector tidak diimpor: alias @/lib/db tidak ter-resolve di vitest polos; unit p95 yang sama dibuktikan lewat freeScore.
import { estimateP95FromBuckets as freeScoreP95 } from "../../src/lib/yur/freeScore.js";
import { encodeGcf, decodeGcf } from "../../src/lib/yur/gcf.js";
import { deduplicateLines, normalizeCommand } from "../../src/lib/yur/rtk.js";
import {
  comparePoolOrder,
  resolvePoolMembers,
} from "../../open-sse/services/freePool/catalog.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const triple =
  process.platform === "linux"
    ? `linux-${process.arch}-gnu`
    : `${process.platform}-${process.arch}`;
const localBinary = path.join(repoRoot, "rust/yur-native", `yur-native.${triple}.node`);
const hasBinary = existsSync(localBinary);

async function loadNative() {
  vi.resetModules();
  vi.unstubAllEnvs();
  return import("../../src/lib/yur/native.js");
}

async function loadFallback() {
  vi.resetModules();
  vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
  return import("../../src/lib/yur/native.js");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const SHA_CORPUS = [
  "", "abc", "model:m1\n{}", "tenant:t\nmodel:m\n{\"messages\":[]}",
  "ünïcödé ✓", "😀 astral", "nul\0di tengah", "x".repeat(100000),
  "\uD800 surrogate tunggal", "baris\nbaru\r\n",
];

const CACHE_KEY_CORPUS = [
  ["", "m1", "{}"],
  ["t1", "m1", "{\"messages\":[{\"role\":\"user\",\"content\":\"halo\"}]}"],
  ["key:abc", "provider/model", stableStringify({ temperature: 0, messages: [{ content: "x".repeat(5000) }] })],
  ["", "", ""],
  ["\uD800", "m", "{}"],
];

const PERCENTILE_CORPUS = [
  [[], 50], [[], NaN], [[5], 95], [[10, 20, 30, 40], 50],
  [[10, 20, 30, 40], 95], [[10, 20, 30, 40], 0], [[10, 20, 30, 40], 100],
  [[10, 20, 30, 40], 150], [[10, 20, 30, 40], -5], [[10, 20, 30, 40], NaN],
  [[10, 20, 30, 40], Infinity], [[10, 20, 30, 40], -Infinity],
  [[3, 1, 2, NaN, Infinity, -Infinity, "9", null], 50],
  [[-0, 0], 50], [[0, -0], 50], [[1.5, -2.5, 0], 33.3],
  [null, 95], [undefined, 95], [[7, 7, 7], "95"],
  [Array.from({ length: 1000 }, (_, i) => 1000 - i), 99],
];

const P95_CORPUS = [
  [{ latLt500: 100 }, 100],
  [{ latLt500: 90, latLt1000: 10 }, 100],
  [{ latLt500: 94, latLt1000: 1, latGte15000: 5 }, 100],
  [{ latGte15000: 5 }, 5],
  [{ latLt500: 1 }, 100],
  [{}, 10], [null, 10], [undefined, 10],
  [{ latLt500: 100 }, 0], [{ latLt500: 100 }, -1],
  [{ latLt500: 100 }, NaN], [{ latLt500: 100 }, "100"],
  [{ latLt500: "90", latLt1000: "10" }, 100],
  [{ latLt500: NaN, latLt1000: 100 }, 100],
  [{ latLt500: 47.5, latLt1000: 2.5 }, 50],
  [{ latLt2000: 19, latLt5000: 1 }, 20],
];

const GCF_CORPUS = [
  [],
  [{ id: 1, name: "a" }, { id: 2, name: "b", extra: null }],
  [{ a: { b: 1, c: { d: "x" } }, tags: ["x", "y", 3, null, true] }],
  [{ __proto__: { p: 1 }, constructor: { q: 2 }, empty: {}, objs: [{ z: 1 }] }],
  [{ a: "true", b: "42", c: "x|y", d: "a,b", e: "it's", f: 'say "hi"' }],
  [{ a: "-lead", b: "~x", c: "^x", d: "=x", e: ".[1]:x", f: "", g: " spasi " }],
  [{ a: 0, b: -0, c: 1.5, d: 1e21, e: 1e-7, f: 123456789.123456789, g: 1e20 }],
  [{ a: "0x10", b: "1e3", c: "Infinity", d: ".5", e: "5.", f: "1_000", g: "12px" }],
  [{ "kunci|aneh": 1, "a>b": 2, a: { b: 3 } }],
  [{ s: "ünïcödé 😀", t: "tab\tdi sini", u: "baris\nbaru" }],
  [{ n: null, t: true, f: false, arr: [], nested: { arr: [[1]] } }],
  // Tidak setia JSON: wajib fallback, hasil tetap identik.
  [{ a: undefined, b: 1 }],
  [{ a: NaN, b: Infinity }],
  [{ a: "\uD800" }],
  [{ a: [,] }],
  [{ a: 10n }],
];

const DEDUP_CORPUS = [
  "", "satu", "a\na\nb", "a\na\na\na\nb", "  x\nx\n x ",
  "\n\n\n", "a\r\na\r\na\r", "log\nlog\nlog\nbeda\nlog\nlog",
  "\uFEFFx\nx\nx", "\u0085x\nx\nx", "😀\n😀\n😀",
  123, null, undefined,
];

const COMMAND_CORPUS = [
  "git -C /repo diff", "git --git-dir=/x log", "  ls -la  ",
  "git -C /repo", "git status", "", null, undefined,
  "git -c user.name=x commit", "git --namespace ns push",
  "git -p log", "git\t-C\t/repo\tdiff", "GIT status",
];

const POOL_CORPUS = [
  [],
  [{ provider: "p", modelId: "a" }],
  [
    { provider: "p", modelId: "b", sizeLabel: "Small", speedRank: 1 },
    { provider: "p", modelId: "a", sizeLabel: "Frontier", speedRank: 9 },
    { provider: "a", modelId: "z", sizeLabel: "Large", speedRank: 2 },
    { provider: "a", modelId: "y", sizeLabel: "Large", speedRank: 2 },
    { provider: "q", modelId: "m" },
  ],
  // sizeLabel menabrak properti warisan Object: komparator NaN = sama.
  [
    { provider: "z", modelId: "z", sizeLabel: "constructor" },
    { provider: "a", modelId: "a", sizeLabel: "Frontier" },
  ],
  [
    { provider: "p", modelId: "a", speedRank: NaN },
    { provider: "a", modelId: "a", speedRank: 1 },
  ],
  // Urutan UTF-16: astral sebelum U+E000.
  [
    { provider: "\uE000", modelId: "a" },
    { provider: "\u{1F600}", modelId: "a" },
  ],
  [
    { provider: "p", modelId: "b", sizeLabel: "Medium", speedRank: "cepat" },
    { provider: "p", modelId: "a", sizeLabel: "Medium", speedRank: 3 },
  ],
];

describe("native R2: hash cache, persentil, GCF/RTK, katalog", () => {
  it("fallback memberi hasil yang diharapkan", async () => {
    const fb = await loadFallback();
    expect(fb.isNative()).toBe(false);
    expect(fb.sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(fb.percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(fb.estimateP95FromBuckets({ latLt500: 100 }, 100)).toBe(500);
    expect(fb.encodeGcf([{ id: 1 }])).toBe("GCF profile=generic\n## [1]{id}\n1.0");
    expect(fb.deduplicateLines("a\na\na")).toEqual({
      text: "a\n... (repeated 2 times)", changed: true,
    });
    expect(fb.normalizeCommand("git -C /repo diff")).toBe("git diff");
  });

  it("jumlah korpus terkunci persis + golden RTK dedup/normalize eksak (tidak vacuous tanpa addon)", async () => {
    // Total korpus native-r2 dikunci: kasus baru wajib menaikkan
    // angka ini sadar, bukan menyusut diam-diam.
    expect({
      sha: SHA_CORPUS.length, cache: CACHE_KEY_CORPUS.length,
      percentile: PERCENTILE_CORPUS.length, p95: P95_CORPUS.length,
      gcf: GCF_CORPUS.length, dedup: DEDUP_CORPUS.length,
      command: COMMAND_CORPUS.length, pool: POOL_CORPUS.length,
    }).toEqual({ sha: 10, cache: 5, percentile: 20, p95: 16, gcf: 16, dedup: 14, command: 13, pool: 7 });
    // Golden fixture dari JS hidup untuk 2 fungsi native RTK; jalan
    // juga saat addon absen (fallback), jadi CI tanpa .node tetap
    // mengunci perilaku, bukan lolos kosong.
    const fb = await loadFallback();
    expect(["", "satu", "a\na\nb", "a\na\na\na\nb", "  x\nx\n x ", "\n\n\n",
      "log\nlog\nlog\nbeda\nlog\nlog"].map((x) => fb.deduplicateLines(x))).toEqual([
      { text: "", changed: false },
      { text: "satu", changed: false },
      { text: "a\na\nb", changed: false },
      { text: "a\n... (repeated 3 times)\nb", changed: true },
      { text: "  x\n... (repeated 2 times)", changed: true },
      { text: "\n... (repeated 3 times)", changed: true },
      { text: "log\n... (repeated 2 times)\nbeda\nlog\nlog", changed: true },
    ]);
    expect(["git -C /repo diff", "git --git-dir=/x log", "  ls -la  ",
      "git status", "GIT status", "git -c user.name=x commit"]
      .map((x) => fb.normalizeCommand(x)))
      .toEqual(["git diff", "git log", "ls -la", "git status", "GIT status", "git commit"]);
  });

  it("korpus identik JS fallback vs Rust native (diff)", async () => {
    const fb = await loadFallback();
    const nat = await loadNative();
    if (!hasBinary) {
      expect(nat.isNative()).toBe(false);
      return;
    }
    expect(nat.isNative()).toBe(true);
    for (const text of SHA_CORPUS) {
      expect(nat.sha256Hex(text)).toBe(fb.sha256Hex(text));
    }
    for (const [tenant, model, stable] of CACHE_KEY_CORPUS) {
      expect(nat.responseCacheKey(tenant, model, stable))
        .toBe(fb.responseCacheKey(tenant, model, stable));
    }
    for (const [values, p] of PERCENTILE_CORPUS) {
      const a = nat.percentile(values, p);
      const b = fb.percentile(values, p);
      expect(Object.is(a, b), `percentile p=${String(p)}: ${a} vs ${b}`).toBe(true);
    }
    for (const [buckets, count] of P95_CORPUS) {
      expect(nat.estimateP95FromBuckets(buckets, count))
        .toBe(fb.estimateP95FromBuckets(buckets, count));
    }
    for (const rows of GCF_CORPUS) {
      let a; let b; let aErr; let bErr;
      try { a = nat.encodeGcf(rows); } catch (e) { aErr = e; }
      try { b = fb.encodeGcf(rows); } catch (e) { bErr = e; }
      expect(Boolean(aErr)).toBe(Boolean(bErr));
      if (!aErr) expect(a).toBe(b);
    }
    for (const s of DEDUP_CORPUS) {
      expect(nat.deduplicateLines(s)).toEqual(fb.deduplicateLines(s));
    }
    for (const cmd of COMMAND_CORPUS) {
      expect(nat.normalizeCommand(cmd)).toBe(fb.normalizeCommand(cmd));
    }
    for (const entries of POOL_CORPUS) {
      expect(nat.sortPoolOrderIndices(entries)).toEqual(fb.sortPoolOrderIndices(entries));
    }
  });

  it("wiring modul asal tetap sama", () => {
    // responseCache: kunci sama dengan rumus createHash aslinya.
    const body = { model: "m1", temperature: 0, messages: [{ role: "user", content: "halo" }] };
    const expected = createHash("sha256")
      .update("tenant:t1\n")
      .update("model:m1\n")
      .update(stableStringify({ messages: body.messages, temperature: 0 }))
      .digest("hex");
    expect(buildResponseCacheKey({ tenantId: "t1", model: "m1", body })).toBe(expected);
    expect(buildResponseCacheKey({ body: {} })).toBe("");

    expect(prometheusPercentile([10, 20, 30, 40], 95)).toBe(40);
    expect(freeScoreP95({ latLt500: 90, latLt1000: 10 }, 100)).toBe(1000);
    expect(freeScoreP95({ latLt500: 90, latLt1000: 10 }, 100)).toBe(1000);

    const rows = [{ id: 1, name: "a" }, { id: 2, name: "b" }];
    expect(decodeGcf(encodeGcf(rows))).toEqual(rows);
    expect(() => encodeGcf("bukan array")).toThrow(TypeError);

    expect(deduplicateLines("x\nx\nx\n")).toEqual({
      text: "x\n... (repeated 2 times)\n", changed: true,
    });
    expect(normalizeCommand("git -C /repo diff")).toBe("git diff");

    // Katalog: urutan resolvePoolMembers sama dengan sort komparator asli.
    const entries = [
      { provider: "p", modelId: "b", sizeLabel: "Small", speedRank: 1, routable: 1, status: "active" },
      { provider: "p", modelId: "a", sizeLabel: "Frontier", speedRank: 9, routable: 1, status: "active" },
      { provider: "a", modelId: "z", sizeLabel: "Large", speedRank: 2, routable: 1, status: "active" },
    ];
    const store = { listEntries: () => [...entries] };
    const members = resolvePoolMembers(store, {
      providersWithConnection: new Set(["p", "a"]),
    });
    const expectedOrder = [...entries]
      .sort(comparePoolOrder)
      .map((e) => `${e.provider}/${e.modelId}`);
    expect(members).toEqual(expectedOrder);
  });
});
