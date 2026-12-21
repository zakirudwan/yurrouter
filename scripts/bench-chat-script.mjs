// Bench chat-script native vs JS asli (batch chat-script).
// L1 = plan Rust murni (addon chatScriptPlan atas JSON proyeksi
// siap pakai). L2 = jalur penuh flag nyala (proyeksi + JSON +
// envelope + apply) lawan injector JS asli flag mati.
// Sekuensial + warmup per jalur; gate jujur 1.5x untuk L2:
// kalah = flag tetap opt-in, default tidak di-wire.
// Run singkat (<50ms per pengukuran) dilabeli non-gate; nol ukuran
// gate = kesimpulan non-gate, tidak pernah klaim lulus.
// Jalankan: node scripts/bench-chat-script.mjs [skala]
import { performance } from "node:perf_hooks";

const { injectChatScript } = await import("../open-sse/rtk/systemInject.js");
const native = await import("../open-sse/rtk/systemInjectNative.js");

const TURNS = [
  { role: "user", content: "contoh tanya " + "x".repeat(100) },
  { role: "assistant", content: "contoh jawab " + "y".repeat(100) },
  { role: "user", content: "tanya lagi " + "x".repeat(100) },
  { role: "assistant", content: "jawab lagi " + "y".repeat(100) },
];
const SIZES = [
  { name: "kecil openai (2 msg)", format: "openai", messages: 2, iters: 20000 },
  { name: "sedang openai (50 msg)", format: "openai", messages: 50, iters: 5000 },
  { name: "besar openai (500 msg)", format: "openai", messages: 500, iters: 1000 },
  { name: "kiro history (100 item)", format: "kiro", kiroHistory: 100, iters: 5000 },
];
const scale = Number(process.argv[2]) > 0 ? Number(process.argv[2]) : 1;

function makeBody(size) {
  if (size.kiroHistory) {
    return {
      conversationState: {
        history: Array.from({ length: size.kiroHistory }, (_, i) => i % 2
          ? { assistantResponseMessage: { content: `balas ${i} ` + "z".repeat(80) } }
          : { userInputMessage: { content: `tanya ${i} ` + "z".repeat(80), modelId: "m1" } }),
        currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
      },
    };
  }
  return {
    messages: [
      { role: "system", content: "SYS " + "s".repeat(200) },
      { role: "user", content: "asli " + "z".repeat(80) },
      ...Array.from({ length: Math.max(0, size.messages - 2) }, (_, i) => ({
        role: i % 2 ? "user" : "assistant",
        content: `pesan ${i} ` + "z".repeat(80),
      })),
    ],
  };
}

function bench(label, iters, fn) {
  const warm = Math.min(500, iters);
  for (let i = 0; i < warm; i++) fn(i);
  const start = performance.now();
  for (let i = 0; i < iters; i++) fn(i);
  const ms = performance.now() - start;
  return { label, ms, nsPerOp: (ms * 1e6) / iters, gate: ms >= 50 };
}

process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
if (!native.isChatScriptNative()) {
  console.error(`addon native tidak termuat: ${native.chatScriptNativeLoadError()}`);
  process.exit(2);
}

console.log("bench chat-script: L1 plan murni, L2 penuh (proyeksi+envelope+apply), JS asli");
let gateCount = 0;
let gatePassCount = 0;
for (const size of SIZES) {
  const iters = Math.max(50, Math.round(size.iters * scale));

  const projection = native.projectChatScript(makeBody(size), size.format, TURNS);
  const projectionJson = JSON.stringify(projection);
  const l1 = bench("L1", iters, () => native.chatScriptPlanJson(projectionJson));

  delete process.env.YUR_NATIVE_CHAT_SCRIPT;
  const jsBodies = Array.from({ length: iters + 500 }, () => makeBody(size));
  let jsIdx = 0;
  const js = bench("JS", iters, () => injectChatScript(jsBodies[jsIdx++], size.format, TURNS));

  process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
  const l2Bodies = Array.from({ length: iters + 500 }, () => makeBody(size));
  let l2Idx = 0;
  const before = native.chatScriptNativeStats();
  const l2 = bench("L2", iters, () => injectChatScript(l2Bodies[l2Idx++], size.format, TURNS));
  const after = native.chatScriptNativeStats();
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
