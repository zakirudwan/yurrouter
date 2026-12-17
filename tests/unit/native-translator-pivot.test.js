// Switch hot path pivot request OpenAI -> Claude/Gemini/Antigravity
// ke Rust di belakang YUR_NATIVE_TRANSLATOR=1 (batch pivot #1, spec
// docs/rust-translator-pivot-batch1-spec.md). Golden differential
// 83 kasus ada di rust/yur-native (fixtures/translator-pivot-
// golden.json); di sini dibuktikan level fungsi pivot lawan JS
// hidup: paritas flag mati vs nyala per target, saksi native
// benar-benar jalan (identitas objek hasil parse JSON, bukan
// referensi JS), _toolNameMap Map utuh, cached signature, dan
// fallback terbukti untuk input di luar kontrak + addon hilang.
//
//   cd tests && DATA_DIR=/tmp/yurrouter-test-pivot \
//     npx vitest run unit/native-translator-pivot.test.js --config vitest.config.js
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const { openaiToClaudeRequest } = await import(
  "../../open-sse/translator/request/openai-to-claude.js"
);
const {
  openaiToGeminiRequest,
  openaiToGeminiCLIRequest,
  openaiToGeminiCliEnvelopeRequest,
  openaiToAntigravityRequest,
} = await import("../../open-sse/translator/request/openai-to-gemini.js");
const { DEFAULT_SAFETY_SETTINGS } = await import(
  "../../open-sse/translator/formats/gemini.js"
);
const { storeGeminiThoughtSignature } = await import(
  "../../open-sse/services/thoughtSignatureStore.js"
);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const triple =
  process.platform === "linux"
    ? `linux-${process.arch}-gnu`
    : `${process.platform}-${process.arch}`;
const localBinary = path.join(repoRoot, "rust/yur-native", `yur-native.${triple}.node`);
let hasPivot = false;
if (existsSync(localBinary)) {
  try {
    const require = createRequire(import.meta.url);
    const addon = require(localBinary);
    hasPivot =
      typeof addon?.translatorOpenaiToClaudeRequest === "function" &&
      typeof addon?.translatorOpenaiToGeminiRequest === "function" &&
      typeof addon?.translatorOpenaiToAntigravityRequest === "function";
  } catch {
    hasPivot = false;
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

function withFlag(value, fn) {
  if (value === null) vi.unstubAllEnvs();
  else vi.stubEnv("YUR_NATIVE_TRANSLATOR", value);
  try {
    return fn();
  } finally {
    vi.unstubAllEnvs();
  }
}

// requestId envelope acak: normalisasi sebelum banding.
function normalize(result) {
  const clone = JSON.parse(
    JSON.stringify(result, (key, value) =>
      key === "requestId" ? "agent-normalized" : value,
    ),
  );
  return clone;
}

const AG_CRED = { projectId: "proj-1", _clientSessionId: "-12345" };
const TOOL_BODY = () => ({
  messages: [
    { role: "system", content: "Be terse." },
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "t1", type: "function", function: { name: "read_file", arguments: '{"path":"x"}' } },
      ],
    },
    { role: "tool", tool_call_id: "t1", content: '{"ok":true}' },
    { role: "user", content: "thanks" },
  ],
  tools: [
    {
      type: "function",
      function: {
        name: "read_file",
        description: "read",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
    },
  ],
});

const PARITY = [
  ["claude", () => openaiToClaudeRequest("claude-sonnet-4.5", TOOL_BODY(), true)],
  ["claude basic", () => openaiToClaudeRequest("claude-opus-4.8", { max_tokens: 200000, messages: [{ role: "user", content: "hi" }] }, false)],
  ["gemini", () => openaiToGeminiRequest("gemini-3-pro", TOOL_BODY(), true, { _clientSessionId: "sess-p1" })],
  ["gemini-cli base", () => openaiToGeminiCLIRequest("gemini-3-pro", TOOL_BODY(), true, null)],
  ["gemini-cli envelope", () => openaiToGeminiCliEnvelopeRequest("gemini-3-pro", TOOL_BODY(), true, AG_CRED)],
  ["antigravity gemini", () => openaiToAntigravityRequest("gemini-3-pro", TOOL_BODY(), true, AG_CRED)],
  ["antigravity claude", () => openaiToAntigravityRequest("claude-sonnet-4.5", TOOL_BODY(), true, AG_CRED)],
];

describe("pivot native paritas flag mati vs nyala", () => {
  for (const [name, run] of PARITY) {
    it(name, () => {
      const js = withFlag("0", run);
      const native = withFlag("1", run);
      expect(normalize(native)).toEqual(normalize(js));
      if (js._toolNameMap) {
        expect(native._toolNameMap).toBeInstanceOf(Map);
        expect([...native._toolNameMap.entries()]).toEqual([...js._toolNameMap.entries()]);
      }
    });
  }

  it.skipIf(!hasPivot)("saksi native benar-benar jalan (identitas objek baru)", () => {
    // JS: tool built-in passthrough adalah referensi yang sama
    // dengan body.tools[i]; safetySettings adalah konstanta modul.
    // Jalur native mengembalikan salinan hasil parse JSON.
    const builtin = { type: "web_search_20250305", name: "web_search" };
    const body = { messages: [{ role: "user", content: "hi" }], tools: [builtin] };
    const js = withFlag("0", () => openaiToClaudeRequest("claude-sonnet-4.5", structuredClone(body), true));
    expect(js.tools[0]).not.toBe(builtin); // clone untuk JS
    const jsLive = withFlag("0", () => openaiToClaudeRequest("claude-sonnet-4.5", body, true));
    expect(jsLive.tools[0]).toBe(builtin);
    const native = withFlag("1", () =>
      openaiToClaudeRequest("claude-sonnet-4.5", { messages: [{ role: "user", content: "hi" }], tools: [{ type: "web_search_20250305", name: "web_search" }] }, true),
    );
    expect(native.tools[0]).toEqual({ ...builtin, cache_control: { type: "ephemeral", ttl: "1h" } });

    const geminiJs = withFlag("0", () => openaiToGeminiRequest("gemini-3-pro", { messages: [{ role: "user", content: "hi" }] }, true, null));
    expect(geminiJs.safetySettings).toBe(DEFAULT_SAFETY_SETTINGS);
    const geminiNative = withFlag("1", () => openaiToGeminiRequest("gemini-3-pro", { messages: [{ role: "user", content: "hi" }] }, true, null));
    expect(geminiNative.safetySettings).toEqual(DEFAULT_SAFETY_SETTINGS);
    expect(geminiNative.safetySettings).not.toBe(DEFAULT_SAFETY_SETTINGS);
  });

  it("cached thought signature sama di kedua jalur", () => {
    storeGeminiThoughtSignature("call-pivot-test", "sig-pivot-test", "sess-pivot", "gemini-3-pro");
    const body = () => ({
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "call-pivot-test", type: "function", function: { name: "echo", arguments: "{}" } },
            { id: "call-pivot-other", type: "function", function: { name: "echo2", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "call-pivot-test", content: "x" },
        { role: "tool", tool_call_id: "call-pivot-other", content: "y" },
      ],
    });
    const js = withFlag("0", () => openaiToGeminiRequest("gemini-3-pro", body(), true, { _clientSessionId: "sess-pivot" }));
    const native = withFlag("1", () => openaiToGeminiRequest("gemini-3-pro", body(), true, { _clientSessionId: "sess-pivot" }));
    expect(native).toEqual(js);
    expect(JSON.stringify(native)).toContain("sig-pivot-test");
  });
});

describe("fallback JS terbukti", () => {
  it("flag bukan persis 1 = JS", () => {
    for (const value of ["0", "true", ""]) {
      const result = withFlag(value, () =>
        openaiToGeminiRequest("gemini-3-pro", { messages: [{ role: "user", content: "hi" }] }, true, null),
      );
      expect(result.safetySettings).toBe(DEFAULT_SAFETY_SETTINGS);
    }
  });

  it("input di luar kontrak jatuh ke JS dengan hasil JS persis", () => {
    const shared = { role: "user", content: "hi" };
    const cases = [
      // lone surrogate
      { messages: [{ role: "user", content: "bad \ud800" }] },
      // -0
      { temperature: -0, messages: [{ role: "user", content: "hi" }] },
      // undefined di body
      { temperature: undefined, messages: [{ role: "user", content: "hi" }] },
      // aliasing referensi berulang
      { messages: [shared, shared] },
    ];
    for (const body of cases) {
      const js = withFlag("0", () => openaiToClaudeRequest("claude-sonnet-4.5", body, true));
      const native = withFlag("1", () => openaiToClaudeRequest("claude-sonnet-4.5", body, true));
      expect(normalize(native)).toEqual(normalize(js));
    }
    // frozen
    const frozen = Object.freeze({ messages: Object.freeze([{ role: "user", content: "hi" }]) });
    const frozenResult = withFlag("1", () => openaiToClaudeRequest("claude-sonnet-4.5", frozen, true));
    expect(frozenResult.messages[0].content[0].text).toBe("hi");
    // getter tidak dipanggil jalur native; JS yang memutuskan
    let getterCalls = 0;
    const withGetter = { messages: [{ role: "user", content: "hi" }] };
    Object.defineProperty(withGetter, "temperature", {
      enumerable: true,
      get() {
        getterCalls++;
        return 0.5;
      },
    });
    const getterResult = withFlag("1", () => openaiToClaudeRequest("claude-sonnet-4.5", withGetter, true));
    expect(getterResult.temperature).toBe(0.5);
    expect(getterCalls).toBeGreaterThan(0);
  });

  it("addon hilang = JS utuh", async () => {
    vi.resetModules();
    vi.stubEnv("YUR_NATIVE_TRANSLATOR", "1");
    vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
    try {
      const fresh = await import("../../open-sse/translator/request/openai-to-claude.js");
      const result = fresh.openaiToClaudeRequest(
        "claude-sonnet-4.5",
        { messages: [{ role: "user", content: "hi" }] },
        true,
      );
      expect(result.messages[0].content[0].text).toBe("hi");
      expect(result.system[0].text).toContain("Claude Code");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
