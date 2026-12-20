// Bench system-inject native vs JS asli (batch system-inject).
// L1 = plan Rust murni (addon systemInjectPlan atas JSON proyeksi
// siap pakai). L2 = jalur penuh flag nyala (proyeksi + JSON +
// envelope + apply) lawan injector JS asli flag mati.
// Sekuensial + warmup per jalur; gate jujur 1.5x untuk L2:
// kalah = flag tetap opt-in, default tidak di-wire (memang begitu).
// Run singkat (<50ms per pengukuran) dilabeli non-gate; nol ukuran
// gate = kesimpulan non-gate, tidak pernah klaim lulus (REVISE P3).
// Jalankan: node scripts/bench-system-inject.mjs [iterasi]
import { performance } from "node:perf_hooks";

const { injectSystemPrompt } = await import("../open-sse/rtk/systemInject.js");
const native = await import("../open-sse/rtk/systemInjectNative.js");

const PROMPT = "BENCH_PROMPT " + "x".repeat(200);
const SIZES = [
  { name: "kecil (2 msg, sys 40c)", messages: 2, sysChars: 40, iters: 20000 },
  { name: "sedang (50 msg, sys 2k)", messages: 50, sysChars: 2000, iters: 5000 },
  { name: "besar (500 msg, sys 20k)", messages: 500, sysChars: 20000, iters: 1000 },
  { name: "claude array (100 blok cache)", claudeBlocks: 100, iters: 5000 },
];
const scale = Number(process.argv[2]) > 0 ? Number(process.argv[2]) : 1;

function makeBody(size) {
  if (size.claudeBlocks) {
    return {
      system: Array.from({ length: size.claudeBlocks }, (_, i) => ({
        type: "text",
        text: `blok ${i} ` + "y".repeat(100),
        ...(i === size.claudeBlocks - 1 ? { cache_control: { type: "ephemeral" } } : {}),
      })),
      messages: [{ role: "user", content: "hi" }],
    };
  }
  return {
    messages: [
      { role: "system", content: "s".repeat(size.sysChars) },
      ...Array.from({ length: size.messages - 1 }, (_, i) => ({
        role: i % 2 ? "assistant" : "user",
        content: `pesan ${i} ` + "z".repeat(80),
      })),
    ],
  };
}
const formatOf = (size) => (size.claudeBlocks ? "claude" : "openai");

function bench(label, iters, fn) {
  // Warmup sekuensial jalur ini saja sebelum ukur.
  const warm = Math.min(500, iters);
  for (let i = 0; i < warm; i++) fn(i);
  const start = performance.now();
  for (let i = 0; i < iters; i++) fn(i);
  const ms = performance.now() - start;
  return { label, ms, nsPerOp: (ms * 1e6) / iters, gate: ms >= 50 };
}

process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
if (!native.isSystemInjectNative()) {
  console.error(`addon native tidak termuat: ${native.systemInjectNativeLoadError()}`);
  process.exit(2);
}

console.log("bench system-inject: L1 plan murni, L2 penuh (proyeksi+envelope+apply), JS asli");
let gateCount = 0;
let gatePassCount = 0;
for (const size of SIZES) {
  const iters = Math.max(50, Math.round(size.iters * scale));
  const format = formatOf(size);

  // L1: JSON proyeksi sekali, plan berulang (tanpa apply).
  const projection = native.projectSystemInject(makeBody(size), format, PROMPT, "append", false);
  const projectionJson = JSON.stringify(projection);
  const l1 = bench("L1", iters, () => native.systemInjectPlanJson(projectionJson));

  // JS asli: body segar per iterasi (mutasi in-place), dibuat di luar ukur.
  delete process.env.YUR_NATIVE_SYSTEM_INJECT;
  const jsBodies = Array.from({ length: iters + 500 }, () => makeBody(size));
  let jsIdx = 0;
  const js = bench("JS", iters, () => injectSystemPrompt(jsBodies[jsIdx++], format, PROMPT));

  // L2 penuh flag nyala, body segar per iterasi.
  process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
  const l2Bodies = Array.from({ length: iters + 500 }, () => makeBody(size));
  let l2Idx = 0;
  const before = native.systemInjectNativeStats();
  const l2 = bench("L2", iters, () => injectSystemPrompt(l2Bodies[l2Idx++], format, PROMPT));
  const after = native.systemInjectNativeStats();
  const nativeRan = after.native - before.native;
  const fallbackRan = after.fallback - before.fallback;

  const ratioL2 = js.nsPerOp / l2.nsPerOp;
  const ratioL1 = js.nsPerOp / l1.nsPerOp;
  const isGate = js.gate && l2.gate;
  const pass = ratioL2 >= 1.5;
  if (isGate) {
    gateCount += 1;
    if (pass) gatePassCount += 1;
  }
  console.log(
    `${size.name}: JS ${js.nsPerOp.toFixed(0)}ns/op | L1 ${l1.nsPerOp.toFixed(0)}ns/op (${ratioL1.toFixed(2)}x) `
    + `| L2 ${l2.nsPerOp.toFixed(0)}ns/op (${ratioL2.toFixed(2)}x) `
    + `| proyeksi ${projectionJson.length}B | native ${nativeRan} fallback ${fallbackRan} `
    + `| ${isGate ? (pass ? "GATE L2 >=1.5x LULUS" : "GATE L2 >=1.5x KALAH") : "non-gate (run singkat)"}`,
  );
}
if (gateCount === 0) {
  console.log("kesimpulan: non-gate (nol ukuran gate, semua run singkat) -> tidak ada kesimpulan gate; flag tetap opt-in, default JS");
} else if (gatePassCount === gateCount) {
  console.log(`kesimpulan: L2 lulus gate 1.5x di semua ${gateCount} ukuran gate`);
} else {
  console.log(`kesimpulan: L2 KALAH gate 1.5x di ${gateCount - gatePassCount}/${gateCount} ukuran gate -> flag tetap opt-in, default JS (tidak di-wire default)`);
}
