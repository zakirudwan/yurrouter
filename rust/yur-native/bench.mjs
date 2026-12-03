// Bench R2: fallback JS vs addon Rust, lewat API native.js yang sama.
// Jalankan dua proses:
//   node rust/yur-native/bench.mjs
//   YUR_NATIVE_PATH=/nonexistent/yur-native.node node rust/yur-native/bench.mjs
// Angka VM bersama berisik — median 3 ronde, baca sebagai orde besaran.
import * as native from "../../src/lib/yur/native.js";

function bench(name, fn) {
  fn(); // warmup
  const rates = [];
  for (let round = 0; round < 3; round++) {
    let iterations = 0;
    const start = performance.now();
    const deadline = start + 250;
    while (performance.now() < deadline) {
      fn();
      iterations++;
    }
    rates.push(iterations / ((performance.now() - start) / 1000));
  }
  rates.sort((a, b) => a - b);
  console.log(`${name}\t${Math.round(rates[1]).toLocaleString("en-US")} ops/s`);
}

console.log(`isNative=${native.isNative()}`);

// Fase D: estimateTokens ter-wire ke smartRouting/contextCompression.
// Fungsi sekecil ini kalah dari JS murni yang di-inline JIT (biaya
// menyeberang napi mendominasi) — diukur apa adanya, x1000 per iterasi
// supaya overhead timer bench tidak menenggelamkan angkanya.
bench("estimateTokens x1000", () => {
  let acc = 0;
  for (let i = 0; i < 1000; i++) acc += native.estimateTokens(1000 + (i & 1023));
  return acc;
});

const stableSmall = JSON.stringify({ messages: [{ role: "user", content: "halo dunia" }], temperature: 0 });
const stableLarge = JSON.stringify({
  messages: [{ role: "user", content: "x".repeat(50000) }],
  temperature: 0,
});
bench("responseCacheKey ~120B", () => native.responseCacheKey("t1", "m1", stableSmall));
bench("responseCacheKey ~50KB", () => native.responseCacheKey("t1", "m1", stableLarge));
bench("sha256Hex 50KB", () => native.sha256Hex(stableLarge));

const durations100 = Array.from({ length: 100 }, (_, i) => (i * 37) % 500);
const durations10k = Array.from({ length: 10000 }, (_, i) => (i * 37) % 5000);
bench("percentile 100", () => native.percentile(durations100, 95));
bench("percentile 10000", () => native.percentile(durations10k, 95));
bench("estimateP95FromBuckets", () =>
  native.estimateP95FromBuckets({ latLt500: 90, latLt1000: 10 }, 100));

const rows100 = Array.from({ length: 100 }, (_, i) => ({
  id: i, name: `model-${i}`, provider: "p", score: i / 7,
  ok: i % 2 === 0, note: null, tags: ["a", "b"], meta: { region: "x" },
}));
const rows1000 = Array.from({ length: 1000 }, (_, i) => ({ ...rows100[i % 100], id: i }));
bench("encodeGcf 100 rows", () => native.encodeGcf(rows100));
bench("encodeGcf 1000 rows", () => native.encodeGcf(rows1000));

const logText = Array.from({ length: 5000 }, (_, i) =>
  i % 10 === 0 ? `baris unik ${i}` : "baris berulang").join("\n");
bench("deduplicateLines 5000", () => native.deduplicateLines(logText));
bench("normalizeCommand", () => native.normalizeCommand("git -C /repo diff --stat"));

const pool100 = Array.from({ length: 100 }, (_, i) => ({
  provider: `prov-${i % 7}`, modelId: `model-${i}`,
  sizeLabel: ["Frontier", "Large", "Medium", "Small"][i % 4], speedRank: i % 13,
}));
const pool5000 = Array.from({ length: 5000 }, (_, i) => ({ ...pool100[i % 100], modelId: `model-${i}` }));
bench("sortPoolOrderIndices 100", () => native.sortPoolOrderIndices(pool100));
bench("sortPoolOrderIndices 5000", () => native.sortPoolOrderIndices(pool5000));

// R3: deteksi PII + liteText. detectPiiSpansNative null di fallback
// (fallback aslinya di piiMasking.js, bukan di native.js), jadi
// bench-nya lewat modul pemilik supaya dua jalur dibandingkan adil.
// Memo piiMasking membuat teks sama jadi cache-hit: variasikan teks
// per iterasi dengan suffix penghitung.
const { detectPiiSpans } = await import("../../src/lib/yur/piiMasking.js");
const { liteText } = await import("../../src/lib/yur/contextCompression.js");
const piiText = ("Hubungi budi.santoso@contoh.co.id atau 081234567890, " +
  "NIK 3201234567890123, kartu 4111 1111 1111 1111. ").repeat(20);
let piiCounter = 0;
bench("detectPiiSpans ~2KB", () => detectPiiSpans(`${piiText}#${piiCounter++}`, ["Budi Santoso"]));
const liteInput = ("paragraf   dengan    spasi ganda dan trailing   \n\n\n\n").repeat(40) +
  "```js\nconst  x   =  1;\n```\n" + "sesudah   fence   ".repeat(40);
bench("liteText ~3KB", () => liteText(liteInput));
