// R1 (Fase 4): port hitung token + sidik tokenizer Scan ke Rust
// (rust/yur-native) dengan fallback JS identik di src/lib/yur/native.js.
//
// Ini langkah "diff" rust-anything: korpus yang sama dijalankan lewat
// fallback (YUR_NATIVE_PATH ke path tidak ada) dan lewat addon asli
// (binary lokal hasil build), hasilnya wajib identik — termasuk tepi
// NaN, koersi tipe, urutan keluarga, dan surrogate tunggal.
// Di mesin tanpa binary Rust (CI/Termux), yang dibuktikan hanya
// fallback-nya; perbandingan native dilewati, bukan digagalkan.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scoreTokenizer } from "../../src/lib/yur/scan.js";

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

const ESTIMATE_CORPUS = [
  0, 1, 3, 4, 5, 8, 9, 100, 101, 4000, -1, -100, 2.5, 0.1,
  NaN, Infinity, -Infinity, null, undefined, "100", "", true,
  1e15, 9007199254740991,
];

const CLAIM_CORPUS = [
  "claude-opus-4", "GPT-5", "gemini-2.5-flash", "deepseek-v4",
  "llama-3-8b", "qwen3-coder", "kimi-k3", "mistral-large", "grok-4",
  "anthropic/claude-sonnet-4", "openai/gpt-4o", "chatgpt-4o",
  "google/gemini-3-pro", "meta ai llama", "alibaba/qwen",
  "moonshot/kimi", "xai/grok",
  // Dua keluarga disebut: urutan tabel yang menang (claude dulu).
  "openai/gpt-4o claude", "grok kimi qwen llama",
  // Tak dikenal / kosong / bukan string.
  "koboldcpp/L3-8B-Stheno", "model-tak-dikenal-xyz", "", null,
  undefined, 0, 123, true,
  // Tepi Unicode: tanda Kelvin -> "k" di JS dan Rust; fullwidth
  // tidak jadi ASCII; surrogate tunggal sah di JS, ditolak napi
  // (wrapper jatuh ke fallback, hasil tetap sama).
  "\u212Aimi-k3", "\uFF27\uFF30\uFF34-5", "\uD800claude-x", "İSTANBUL-gpt",
];

const FINGERPRINT_CORPUS = [
  // gemini ref 19 toleransi 4: batas pass 15..23.
  [19, "gemini-2.5-flash"], [15, "gemini"], [23, "gemini"],
  [14, "gemini"], [24, "gemini"], [19.5, "gemini"], [-19, "gemini"],
  // llama ref 38 toleransi 8: batas pass 30..46.
  [38, "llama-3-8b"], [30, "llama"], [46, "llama"],
  [29, "llama"], [47, "llama"], [19, "llama-3-8b"],
  // Keluarga dikenal tanpa referensi / tak dikenal: inconclusive.
  [19, "claude-opus-4"], [38, "gpt-5"], [19, "unknown-xyz"],
  [19, ""], [19, null],
  // Koersi delta seperti kode asli (pengurangan): NaN -> fail.
  [NaN, "gemini"], [undefined, "gemini"], [null, "gemini"],
  ["19", "gemini"], [Infinity, "llama"], [[19], "gemini"],
];

describe("native R1: hitung token + sidik tokenizer", () => {
  it("fallback memberi hasil yang diharapkan korpus", async () => {
    const fb = await loadFallback();
    expect(fb.isNative()).toBe(false);
    expect(fb.estimateTokens(0)).toBe(1);
    expect(fb.estimateTokens(101)).toBe(26);
    expect(fb.estimateTokens(NaN)).toBe(1);
    expect(fb.familyOfClaim("GPT-5")).toBe("gpt");
    expect(fb.familyOfClaim("koboldcpp/L3-8B-Stheno")).toBeNull();
    expect(fb.TOKENIZER_REFERENCE).toEqual({ gemini: 19, llama: 38 });
    expect(fb.tokenizerFingerprint(19, "gemini-2.5-flash")).toEqual({
      family: "gemini", reference: 19, tolerance: 4, diff: 0, result: "pass",
    });
    expect(fb.tokenizerFingerprint(19, "claude-opus-4")).toEqual({
      family: "claude", reference: null, tolerance: null, diff: null,
      result: "inconclusive",
    });
  });

  it("korpus identik JS fallback vs Rust native (diff)", async () => {
    const fb = await loadFallback();
    const nat = await loadNative();
    if (!hasBinary) {
      // Tanpa binary: fallback adalah perilaku yang benar.
      expect(nat.isNative()).toBe(false);
      return;
    }
    expect(nat.isNative()).toBe(true);
    for (const chars of ESTIMATE_CORPUS) {
      expect(nat.estimateTokens(chars), `estimateTokens(${String(chars)})`)
        .toBe(fb.estimateTokens(chars));
    }
    for (const claim of CLAIM_CORPUS) {
      expect(nat.familyOfClaim(claim), `familyOfClaim(${String(claim)})`)
        .toBe(fb.familyOfClaim(claim));
    }
    for (const [delta, claim] of FINGERPRINT_CORPUS) {
      const a = nat.tokenizerFingerprint(delta, claim);
      const b = fb.tokenizerFingerprint(delta, claim);
      expect(a, `tokenizerFingerprint(${String(delta)}, ${String(claim)})`).toEqual(b);
      // Urutan field objek ikut identik (JSON), bukan cuma nilainya.
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    }
    expect(nat.TOKENIZER_REFERENCE).toEqual(fb.TOKENIZER_REFERENCE);
  });

  it("Fase D: estimateTokens ter-wire ke contextCompression + smartRouting (diff/shadow)", async () => {
    // Shadow dua mode: korpus yang sama lewat export pemanggilnya,
    // fallback JS vs addon Rust — wajib identik dengan hasil rekaman
    // rumus asli Math.max(1, Math.ceil((chars || 0) / 4)).
    const recorded = (chars) => Math.max(1, Math.ceil((chars || 0) / 4));
    const fb = await loadFallback();
    const ccFb = await import("../../src/lib/yur/contextCompression.js");
    expect(ccFb.estimateTokens).toBe(fb.estimateTokens);
    for (const chars of ESTIMATE_CORPUS) {
      expect(ccFb.estimateTokens(chars), `fallback ${String(chars)}`).toBe(recorded(chars));
    }
    const nat = await loadNative();
    const ccNat = await import("../../src/lib/yur/contextCompression.js");
    expect(ccNat.estimateTokens).toBe(nat.estimateTokens);
    for (const chars of ESTIMATE_CORPUS) {
      expect(ccNat.estimateTokens(chars), `native=${nat.isNative()} ${String(chars)}`)
        .toBe(recorded(chars));
    }
    // smartRouting menarik DB/alias berat — wiring-nya dijaga di level
    // sumber: re-export unit yang sama, bukan salinan rumus lagi.
    const { readFileSync } = await import("node:fs");
    const smart = readFileSync(
      path.join(repoRoot, "src/lib/yur/smartRouting.js"), "utf8",
    );
    expect(smart).toContain('import { estimateTokens } from "./native.js";');
    expect(smart).toContain("export { estimateTokens };");
    expect(smart).not.toContain("Math.ceil((chars || 0) / 4)");
  });

  it("scoreTokenizer scan tetap sama sesudah wiring R1", () => {
    const raw = {
      name: "Sidik tokenizer", weight: 20, strong: true, tokensUsed: 100,
      result: "pending-family", score: null, delta: 38, tokensA: 40, tokensB: 78,
    };
    const pass = scoreTokenizer(raw, "llama-3-8b");
    expect(pass.result).toBe("pass");
    expect(pass.score).toBe(100);
    expect(pass.evidence).toBe(
      "Delta token 38 cocok dengan referensi keluarga llama (38 ± 8).",
    );
    const fail = scoreTokenizer({ ...raw, delta: 19 }, "llama-3-8b");
    expect(fail.result).toBe("fail");
    expect(fail.evidence).toBe(
      "Delta token 19 jauh dari referensi keluarga llama (38 ± 8) — tokenizer tidak cocok dengan klaim.",
    );
    const inconclusive = scoreTokenizer({ ...raw, delta: 19 }, "claude-opus-4");
    expect(inconclusive.result).toBe("inconclusive");
    expect(inconclusive.evidence).toBe(
      'Keluarga "claude" belum punya referensi terukur — sidik tidak dapat dinilai (bukan bukti palsu). Delta terukur: 19 token (A=40, B=78).',
    );
  });
});
