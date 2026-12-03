// R3: port deteksi PII (piiMasking.js) + liteText
// (contextCompression.js) ke Rust (rust/yur-native/src/pii.rs,
// compress.rs) dengan fallback JS asli tetap di modul pemiliknya.
//
// Langkah "diff" rust-anything: korpus yang sama lewat fallback
// (YUR_NATIVE_PATH ke path tidak ada) dan addon asli, hasil wajib
// identik — termasuk offset UTF-16 sesudah karakter astral,
// gerbang İ/Σ, surrogate tunggal, dan fuzz deterministik dari
// potongan-potongan mirip PII. Tanpa binary Rust hanya fallback
// yang dibuktikan.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const triple =
  process.platform === "linux"
    ? `linux-${process.arch}-gnu`
    : `${process.platform}-${process.arch}`;
const localBinary = path.join(repoRoot, "rust/yur-native", `yur-native.${triple}.node`);
const hasBinary = existsSync(localBinary);

async function loadModules() {
  vi.resetModules();
  const pii = await import("../../src/lib/yur/piiMasking.js");
  const cc = await import("../../src/lib/yur/contextCompression.js");
  const native = await import("../../src/lib/yur/native.js");
  return { pii, cc, native };
}

async function loadNative() {
  vi.unstubAllEnvs();
  return loadModules();
}

async function loadFallback() {
  vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
  return loadModules();
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const PII_CORPUS = [
  ["", []],
  ["halo dunia biasa saja", []],
  ["hubungi a@b.com ya", []],
  ["email: budi.santoso+tag@sub.domain.co.id!", []],
  ["a@b.co1 dan x@y.z dan a@@b.com dan .a@b.co", []],
  ["telp 081234567890 / +62 812-3456-7890 / 62812345678901", []],
  ["nomor 0812 3456 789, 08-1234-5678-90, +62812345678", []],
  ["bukan telepon 123456789012 atau 08123", []],
  ["NIK 3201234567890123 tercatat", []],
  ["kartu 4111 1111 1111 1111 dan 4111-1111-1111-1112", []],
  ["amex 378282246310005, npwp 123456789012345", []],
  ["npwp bertitik 12.345.678.9-012.345 selesai", []],
  ["id 550e8400-e29b-41d4-a716-446655440000 selesai", []],
  ["uuid digit 12345678-1234-1234-1234-123456789012", []],
  ["😀 emoji sebelum a@b.com dan 081234567890", []],
  ["campur a@b.com 081234567890 3201234567890123", []],
  ["x3201234567890123@b.com", []],
  ["digit panjang 1234567890123456789012345", []],
  ["berkelompok 4111 1111 1111 1111 1111", []],
  ["telepon nempel digit 90812345678901", []],
  ["halo Budi Santoso, email budi@contoh.id", ["Budi Santoso"]],
  ["BUDI dan budi dan BuDi", ["budi"]],
  ["İstanbul ΣΣΣ a@b.com", ["istanbul"]],
  ["surrogate \uD800 tunggal a@b.com", []],
  ["pola tumpang tindih aaaa", ["aa"]],
  ["baris\nbaru\ta@b.com\r\n081234567890", []],
  ["npwp 12.345.678.9-012.3456 dan 1.234.567.8-901.234", []],
  ["kartu 5500 0055 5555 5559 visa 4222222222222", []],
];

const LITE_CORPUS = [
  "",
  "halo   dunia  \n\n\n\nbaru",
  "  indent  tetap\t di sini  ",
  "a\tb dan a \t b dan a  \t\t  b",
  "sebelum   fence\n```js\nconst  x   =  1;\n\n\n```\nsesudah   fence",
  "a  b\n```\nc   d",
  "x  y``````z  w",
  "a\n\n```\nx\n```\n\nb",
  "```` empat backtick   saja",
  "````` lima\n``` tutup",
  "tanpa perubahan sama sekali",
  "\n\n\n\nawal dan akhir\n\n\n",
  "😀   emoji  spasi   ganda",
  "baris\r\nwindows   style\r\ntetap",
];

// Fuzz deterministik (LCG tetap): rakit teks dari potongan mirip
// PII/whitespace supaya scanner dibandingkan di luar contoh tangan.
function fuzzTexts(count) {
  const pieces = [
    "a@b.com", "081234567890", " ", "  ", "\n", "\n\n\n", "3201234567890123",
    "4111 1111", "halo", "@", ".", "-", "+62", "812", "12.345.678.9-012.345",
    "```", "kode  x", "\t", "😀", "budi", "BUDI", "1234567890123", "x@y.z",
    "550e8400-e29b-41d4-a716-446655440000", "08", "9", "NPWP", "378282246310005",
  ];
  let seed = 0x2f6e2b1;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const out = [];
  for (let i = 0; i < count; i++) {
    const n = 3 + Math.floor(rnd() * 14);
    let text = "";
    for (let j = 0; j < n; j++) text += pieces[Math.floor(rnd() * pieces.length)];
    out.push(text);
  }
  return out;
}

describe("R3 native vs fallback", () => {
  it("detectPiiSpans identik di korpus + fuzz", async () => {
    const fallback = await loadFallback();
    expect(fallback.native.isNative()).toBe(false);
    const expected = PII_CORPUS.map(([text, pats]) =>
      fallback.pii.detectPiiSpans(text, pats),
    );
    const fuzz = fuzzTexts(400);
    const expectedFuzz = fuzz.map((text) =>
      fallback.pii.detectPiiSpans(text, ["budi"]),
    );
    const expectedLite = LITE_CORPUS.map((t) => fallback.cc.liteText(t));
    const expectedFuzzLite = fuzz.map((t) => fallback.cc.liteText(t));

    if (!hasBinary) return; // tanpa addon: fallback saja yang terbukti
    const native = await loadNative();
    expect(native.native.isNative()).toBe(true);
    PII_CORPUS.forEach(([text, pats], i) => {
      expect(native.pii.detectPiiSpans(text, pats)).toEqual(expected[i]);
    });
    fuzz.forEach((text, i) => {
      expect(native.pii.detectPiiSpans(text, ["budi"])).toEqual(expectedFuzz[i]);
    });
    LITE_CORPUS.forEach((t, i) => {
      expect(native.cc.liteText(t)).toBe(expectedLite[i]);
    });
    fuzz.forEach((t, i) => {
      expect(native.cc.liteText(t)).toBe(expectedFuzzLite[i]);
    });
  });

  it("luhnValid identik", async () => {
    const corpus = [
      "4111111111111111", "4111111111111112", "378282246310005",
      "123456789012345", "", "4111", "411111111111111a", "5500005555555559",
      "4222222222222", "378282246310006", "6011111111111117",
    ];
    const fallback = await loadFallback();
    const expected = corpus.map((d) => fallback.pii.luhnValid(d));
    if (!hasBinary) return;
    const native = await loadNative();
    corpus.forEach((d, i) => {
      expect(native.pii.luhnValid(d)).toBe(expected[i]);
    });
  });
});
