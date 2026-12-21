// Fuzz differential chat-script native vs JS asli: body/format/turns
// acak deterministik (seed tetap), flag on/off wajib identik
// JSON+return, semua kasus data polos wajib dijawab Rust (stats).
// Jalankan: node scripts/fuzz-chat-script.mjs [jumlah]
const { injectChatScript } = await import("../open-sse/rtk/systemInject.js");
const native = await import("../open-sse/rtk/systemInjectNative.js");

const total = Number(process.argv[2]) > 0 ? Number(process.argv[2]) : 20000;
let seed = 0x9e3779b9;
function rnd() {
  seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  return ((seed >>> 0) / 4294967296);
}
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const maybe = (p = 0.5) => rnd() < p;

const FORMATS = ["openai", "ollama", "cursor", "claude", "gemini", "gemini-cli",
  "vertex", "antigravity", "commandcode", "openai-responses", "openai-response",
  "codex", "kiro", "format-asing", null];
const ROLES = ["system", "developer", "user", "assistant", "model", "tool", "asing", 42, null];
const TEXTS = ["asli", "SYS", "contoh tanya unik", "contoh jawab unik", "", "x 😀", "a\n\nb"];

function randomContent() {
  return pick([
    () => pick(TEXTS),
    () => [{ type: "text", text: pick(TEXTS) }],
    () => [{ type: "tool_result", content: "x" }],
    () => [{ type: "tool-result", output: "x" }],
    () => [{ functionResponse: { name: "f", response: {} } }],
    () => [{ type: "input_text", text: pick(TEXTS) }],
    () => null,
    () => 42,
    () => [],
  ])();
}
function randomItem() {
  return pick([
    () => ({ role: pick(ROLES), content: randomContent() }),
    () => ({ role: pick(ROLES), parts: [{ text: pick(TEXTS) }] }),
    () => ({ role: "user", parts: [{ functionResponse: { name: "f" } }] }),
    () => ({ type: "message", role: pick(ROLES), content: randomContent() }),
    () => ({ type: pick(["function_call_output", "function_call", "asing"]), role: pick(ROLES), content: "x" }),
    () => ({ content: "tanpa role" }),
    () => null,
    () => "string item",
    () => 7,
  ])();
}
function randomArray(max = 6) {
  return Array.from({ length: Math.floor(rnd() * (max + 1)) }, randomItem);
}
function randomKiroItem() {
  return pick([
    () => ({ userInputMessage: { content: pick(TEXTS), ...(maybe(0.4) ? { modelId: pick(["m1", "", "m2"]) } : {}) } }),
    () => ({ userInputMessage: { content: "x", userInputMessageContext: { toolResults: maybe() ? [{ toolUseId: "t" }] : [] } } }),
    () => ({ assistantResponseMessage: { content: pick(TEXTS) } }),
    () => null,
    () => ({}),
  ])();
}
function randomBody() {
  const body = {};
  if (maybe(0.7)) body.messages = maybe(0.9) ? randomArray() : pick(["x", null, 42]);
  if (maybe(0.5)) body.contents = randomArray();
  if (maybe(0.4)) body.request = maybe(0.8) ? { contents: randomArray() } : pick([null, "x", {}]);
  if (maybe(0.4)) body.params = maybe(0.8) ? { messages: randomArray() } : pick([null, "x", {}]);
  if (maybe(0.5)) body.input = maybe(0.9) ? randomArray() : pick(["halo", null]);
  if (maybe(0.25)) body.previous_response_id = pick(["r1", "", null]);
  if (maybe(0.25)) body.conversation = pick(["c1", { id: "c1" }, null]);
  if (maybe(0.5)) {
    body.conversationState = pick([
      () => ({
        history: Array.from({ length: Math.floor(rnd() * 5) }, randomKiroItem),
        currentMessage: { userInputMessage: { content: "asli", ...(maybe() ? { modelId: "m1" } : {}) } },
      }),
      () => ({ currentMessage: { userInputMessage: { content: "asli", modelId: "m2" } } }),
      () => ({ history: pick(["rusak", null, { x: 1 }]), currentMessage: { userInputMessage: { content: "asli" } } }),
      () => ({}),
      () => null,
    ])();
  }
  if (maybe(0.3)) body.system = pick(["SYS", [{ type: "text", text: "SYS" }], null]);
  return body;
}
function randomTurns() {
  if (maybe(0.08)) return pick(["halo", null, { role: "user", content: "x" }, 42]);
  const n = pick([0, 1, 2, 2, 4, 4, 6, 20, 21]);
  return Array.from({ length: n }, (_, i) => {
    const validRole = i % 2 ? "assistant" : "user";
    return {
      role: maybe(0.85) ? validRole : pick(["system", "tool", validRole]),
      content: maybe(0.9)
        ? pick(["contoh tanya unik", "contoh jawab unik", `turn ${i} 😀`, "x".repeat(pick([1, 10, 8000, 8001]))])
        : pick(["", 42, null]),
    };
  });
}

process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
if (!native.isChatScriptNative()) {
  console.error(`addon native tidak termuat: ${native.chatScriptNativeLoadError()}`);
  process.exit(2);
}
const before = native.chatScriptNativeStats();
let mismatch = 0;
for (let i = 0; i < total; i++) {
  const format = pick(FORMATS);
  const body = randomBody();
  const turns = randomTurns();
  // Kadang pra-injeksi supaya jalur idempotensi kena fuzz juga.
  if (maybe(0.2)) {
    delete process.env.YUR_NATIVE_CHAT_SCRIPT;
    injectChatScript(body, format, JSON.parse(JSON.stringify(turns)));
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
  }
  const on = JSON.parse(JSON.stringify(body));
  const off = JSON.parse(JSON.stringify(body));
  const resultOn = injectChatScript(on, format, JSON.parse(JSON.stringify(turns)));
  delete process.env.YUR_NATIVE_CHAT_SCRIPT;
  const resultOff = injectChatScript(off, format, JSON.parse(JSON.stringify(turns)));
  process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
  if (resultOn !== resultOff || JSON.stringify(on) !== JSON.stringify(off)) {
    mismatch += 1;
    console.error(`mismatch #${i} format=${format} result on=${resultOn} off=${resultOff}`);
    console.error("body:", JSON.stringify(body));
    console.error("turns:", JSON.stringify(turns));
    console.error("on:", JSON.stringify(on));
    console.error("off:", JSON.stringify(off));
    if (mismatch >= 5) break;
  }
}
const after = native.chatScriptNativeStats();
console.log(
  `fuzz chat-script: ${total} kasus, mismatch ${mismatch}, `
  + `native ${after.native - before.native}, fallback ${after.fallback - before.fallback}`,
);
process.exit(mismatch === 0 ? 0 : 1);
