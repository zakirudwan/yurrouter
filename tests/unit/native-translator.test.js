// Paritas translatorNative (fallback JS + addon Rust bila termuat)
// vs fungsi asli open-sse/translator/formats + ekspektasi korpus
// (4 Des 2026). Ekspektasi yang sama dipakai tes Rust di
// rust/yur-native/src/translator.rs, jadi paritas Rust↔JS terbukti
// transitif walau binary addon belum membawa fungsi translator;
// bila binary sudah membawanya, blok "addon" membandingkan jalur
// native langsung.
//
// Perbandingan dinormalisasi lewat JSON round-trip: jalur addon
// memang JSON-shaped (properti undefined asli hilang), dan fungsi
// asli memutasi inputnya — tiap panggilan menerima clone segar.
//
//   cd tests && DATA_DIR=/tmp/yurrouter-test-translator \
//     npx vitest run unit/native-translator.test.js --config vitest.config.js
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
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

async function loadTranslatorNative() {
  vi.resetModules();
  return import("../../src/lib/yur/translatorNative.js");
}

async function loadFallback() {
  vi.stubEnv("YUR_NATIVE_TRANSLATOR", "0");
  vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
  return loadTranslatorNative();
}

async function loadNative() {
  vi.unstubAllEnvs();
  // Native hanya opt-in YUR_NATIVE_TRANSLATOR=1 (default fallback).
  vi.stubEnv("YUR_NATIVE_TRANSLATOR", "1");
  return loadTranslatorNative();
}

afterEach(() => {
  vi.unstubAllEnvs();
});

// [nama fungsi, argumen, ekspektasi]
const CASES = [
  // maxTokens
  ["adjustMaxTokens", [{}], 64000],
  ["adjustMaxTokens", [{ max_tokens: 1000 }], 1000],
  ["adjustMaxTokens", [{ max_tokens: 100000 }], 64000],
  ["adjustMaxTokens", [{ max_tokens: 100000 }, 128000], 100000],
  ["adjustMaxTokens", [{ max_tokens: 1000, tools: [{}] }], 32000],
  ["adjustMaxTokens", [{ max_tokens: 8000, thinking: { budget_tokens: 8000 } }], 9024],
  [
    "adjustMaxTokens",
    [{ max_tokens: 1000, thinking: { budget_tokens: 100000 } }, 128000],
    101024,
  ],
  // openai
  [
    "filterToOpenAIFormat",
    [
      {
        messages: [
          { role: "developer", content: "hi" },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "x" },
              { type: "text", text: "yo" },
            ],
          },
        ],
      },
    ],
    {
      messages: [
        { role: "system", content: "hi" },
        { role: "assistant", content: "yo" },
      ],
    },
  ],
  [
    "filterToOpenAIFormat",
    [
      {
        messages: [
          { role: "user", content: "  " },
          { role: "tool", content: "", tool_call_id: "c1" },
          { role: "user", content: "ok" },
        ],
        tools: [],
      },
    ],
    {
      messages: [
        { role: "tool", content: "", tool_call_id: "c1" },
        { role: "user", content: "ok" },
      ],
    },
  ],
  [
    "filterToOpenAIFormat",
    [
      {
        messages: [{ role: "user", content: "hi" }],
        tools: [
          { name: "f", description: "d", input_schema: { type: "object" } },
          { functionDeclarations: [{ name: "g", parameters: { type: "object" } }] },
        ],
        tool_choice: { type: "any" },
      },
    ],
    {
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          type: "function",
          function: { name: "f", description: "d", parameters: { type: "object" } },
        },
        {
          type: "function",
          function: { name: "g", description: "", parameters: { type: "object" } },
        },
      ],
      tool_choice: "required",
    },
  ],
  // responsesApi
  [
    "normalizeResponsesInput",
    ["hello"],
    [{ type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] }],
  ],
  [
    "normalizeResponsesInput",
    ["  "],
    [{ type: "message", role: "user", content: [{ type: "input_text", text: "..." }] }],
  ],
  ["normalizeResponsesInput", [42], null],
  ["clampResponsesCallId", ["call_1", 5, 2], "call_1"],
  ["clampResponsesCallId", ["x".repeat(70), 5, 2], "x".repeat(64)],
  ["clampResponsesCallId", ["", 1700000000000, 3], "call_1700000000000_3"],
  ["clampResponsesCallId", [42, 5, 1], "call_5_1"],
  ["coerceResponsesArguments", [undefined], "{}"],
  ["coerceResponsesArguments", ['{"a":1}'], '{"a":1}'],
  ["coerceResponsesArguments", ["{oops"], "{}"],
  ["coerceResponsesArguments", [{ a: 1 }], '{"a":1}'],
  ["coerceResponsesOutput", [undefined], ""],
  ["coerceResponsesOutput", [[{ text: "a" }, { text: "b" }]], "ab"],
  ["coerceResponsesOutput", [{ x: 1 }], '{"x":1}'],
  [
    "convertResponsesApiFormat",
    [
      {
        model: "m",
        instructions: "sys",
        input: [
          { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
          { type: "function_call", call_id: "c1", name: "f", arguments: "{}" },
          { type: "function_call_output", call_id: "c1", output: "done" },
          { type: "reasoning", summary: [] },
        ],
        store: true,
      },
    ],
    {
      model: "m",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: [{ type: "text", text: "hi" }] },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c1", type: "function", function: { name: "f", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "c1", content: "done" },
      ],
    },
  ],
  // claude
  ["lastCacheableToolIndex", [[{}, { defer_loading: true }]], 0],
  ["lastCacheableToolIndex", [[{ defer_loading: true }]], -1],
  ["hasValidContent", [{ content: "hi" }], true],
  ["hasValidContent", [{ content: [{ type: "thinking", thinking: "x" }] }], false],
  [
    "hasValidContent",
    [{ content: { type: "container_upload", file_id: "f" } }],
    true,
  ],
  [
    "fixToolUseOrdering",
    [
      [
        {
          role: "assistant",
          content: [
            { type: "text", text: "a" },
            { type: "tool_use", id: "t1" },
            { type: "text", text: "b" },
          ],
        },
        { role: "user", content: [{ type: "text", text: "note" }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1" }] },
      ],
    ],
    [
      {
        role: "assistant",
        content: [
          { type: "text", text: "a" },
          { type: "tool_use", id: "t1" },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1" },
          { type: "text", text: "note" },
        ],
      },
    ],
  ],
  [
    "ensureTrailingUserTurn",
    [[{ role: "assistant", content: "x" }], "user"],
    [
      { role: "assistant", content: "x" },
      { role: "user", content: [{ type: "text", text: "Continue." }] },
    ],
  ],
  ["isAdaptiveThinkingUnsupported", ["claude-haiku-4-5"], true],
  ["isAdaptiveThinkingUnsupported", ["claude-3-5-haiku-20241022"], true],
  ["isAdaptiveThinkingUnsupported", ["claude-haiku-5"], false],
  ["isAdaptiveThinkingUnsupported", ["claude-sonnet-4-5"], false],
  ["isValidClaudeSignature", ["Eg=="], true],
  ["isValidClaudeSignature", ["RWc9PQ=="], true],
  ["isValidClaudeSignature", ["asing"], false],
  [
    "normalizeClaudePassthrough",
    [
      {
        messages: [
          { role: "user", content: "hi" },
          { role: "system", content: "reminder" },
          {
            role: "assistant",
            content: [
              { type: "text", text: "ok" },
              { type: "text", text: "  " },
            ],
          },
        ],
      },
      "claude-sonnet-4-5",
    ],
    {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "hi" },
            { type: "text", text: "reminder" },
          ],
        },
        { role: "assistant", content: [{ type: "text", text: "ok" }] },
      ],
    },
  ],
  [
    "normalizeClaudePassthrough",
    [
      {
        thinking: { type: "adaptive" },
        output_config: { effort: "high" },
        messages: [{ role: "user", content: "hi" }],
      },
      "claude-haiku-4-5",
    ],
    {
      thinking: { type: "enabled", budget_tokens: 10000 },
      messages: [{ role: "user", content: "hi" }],
    },
  ],
  [
    "anchorClaudeCache",
    [
      {
        system: [{ type: "text", text: "sys" }],
        tools: [
          { name: "f" },
          { name: "g", defer_loading: true, cache_control: { type: "ephemeral" } },
        ],
        messages: [
          { role: "user", content: [{ type: "text", text: "hi" }] },
          { role: "assistant", content: [{ type: "text", text: "ok" }] },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "t1", content: "done" }],
          },
        ],
      },
    ],
    {
      system: [
        { type: "text", text: "sys", cache_control: { type: "ephemeral", ttl: "1h" } },
      ],
      tools: [
        { name: "f", cache_control: { type: "ephemeral", ttl: "1h" } },
        { name: "g", defer_loading: true },
      ],
      messages: [
        { role: "user", content: [{ type: "text", text: "hi" }] },
        {
          role: "assistant",
          content: [{ type: "text", text: "ok", cache_control: { type: "ephemeral" } }],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: "done",
              cache_control: { type: "ephemeral" },
            },
          ],
        },
      ],
    },
  ],
  [
    "countCacheControlBlocks",
    [
      {
        system: [{ cache_control: {} }],
        messages: [{ content: [{ cache_control: {} }, { type: "text" }] }],
      },
    ],
    2,
  ],
  [
    "hoistToolResultImages",
    [
      {
        messages: [
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "t1",
                content: [{ type: "image", source: { type: "base64", data: "AA" } }],
              },
            ],
          },
        ],
      },
    ],
    {
      messages: [
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: [{ type: "text", text: "(image attached below)" }],
            },
            { type: "text", text: "[Image from tool result t1]" },
            { type: "image", source: { type: "base64", data: "AA" } },
          ],
        },
      ],
    },
  ],
  // gemini
  ["convertOpenAIContentToParts", ["halo"], [{ text: "halo" }]],
  [
    "convertOpenAIContentToParts",
    [
      [
        { type: "text", text: "a" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
        { type: "image_url", image_url: { url: "https://x.test/pic.JPG?v=1" } },
        { type: "input_audio", input_audio: { data: "BB", format: "mp3" } },
      ],
    ],
    [
      { text: "a" },
      { inlineData: { mime_type: "image/png", data: "AA==" } },
      { fileData: { fileUri: "https://x.test/pic.JPG?v=1", mimeType: "image/jpeg" } },
      { inlineData: { mime_type: "audio/mpeg", data: "BB" } },
    ],
  ],
  [
    "extractTextContent",
    [[{ type: "text", text: "a" }, { type: "image_url" }, { type: "text", text: "b" }], "-"],
    "a-b",
  ],
  [
    "cleanJSONSchemaForAntigravity",
    [
      {
        type: "object",
        title: "T",
        "x-foo": 1,
        properties: { a: { type: "string", minLength: 2, format: "email" } },
        required: ["a", "hilang"],
        additionalProperties: false,
      },
    ],
    {
      type: "object",
      properties: { a: { type: "string" } },
      required: ["a"],
    },
  ],
  [
    "cleanJSONSchemaForAntigravity",
    [
      {
        type: "object",
        properties: {
          v: {
            anyOf: [
              { type: "null" },
              { type: "object", properties: { x: { type: "string" } } },
            ],
          },
          s: { type: ["string", "null"] },
        },
        required: ["v"],
      },
    ],
    {
      type: "object",
      properties: {
        v: { type: "object", properties: { x: { type: "string" } } },
        s: { type: "string" },
      },
      required: ["v"],
    },
  ],
  [
    "cleanJSONSchemaForAntigravity",
    [{}],
    {
      type: "object",
      properties: {
        reason: {
          type: "string",
          description: "Brief explanation of why you are calling this tool",
        },
      },
      required: ["reason"],
    },
  ],
  [
    "sanitizeFunctionResponsePayload",
    [{ $ref: "#/defs/x", nested: [{ $ref: "y" }] }],
    { _ref: "#/defs/x", nested: [{ _ref: "y" }] },
  ],
  [
    "normalizeGeminiContents",
    [
      [
        { role: "model", parts: [{ text: "a" }] },
        { role: "model", parts: [{ text: "b" }] },
      ],
    ],
    [
      { role: "user", parts: [{ text: "..." }] },
      { role: "model", parts: [{ text: "a" }, { text: "b" }] },
      { role: "user", parts: [{ text: "Continue." }] },
    ],
  ],
  [
    "normalizeGeminiContents",
    [
      [
        { role: "user", parts: [{ text: "hi" }] },
        { role: "model", parts: [{ functionCall: { name: "f", id: "c1" } }] },
      ],
    ],
    [
      { role: "user", parts: [{ text: "hi" }] },
      { role: "model", parts: [{ functionCall: { name: "f", id: "c1" } }] },
      {
        role: "user",
        parts: [
          {
            functionResponse: {
              name: "f",
              response: { result: "Continue." },
              id: "c1",
            },
          },
        ],
      },
    ],
  ],
  // finishReason
  ["toOpenAIFinish", ["end_turn", "claude"], "stop"],
  ["toOpenAIFinish", ["max_tokens", "claude"], "length"],
  ["toOpenAIFinish", ["refusal", "claude"], "content_filter"],
  ["toOpenAIFinish", ["MAX_TOKENS", "gemini"], "length"],
  ["toOpenAIFinish", ["safety", "gemini"], "content_filter"],
  ["toOpenAIFinish", ["tool-calls", "commandcode"], "tool_calls"],
  ["toOpenAIFinish", [undefined, "claude"], "stop"],
  ["fromOpenAIFinish", ["stop", "claude"], "end_turn"],
  ["fromOpenAIFinish", ["content_filter", "claude"], "refusal"],
  ["fromOpenAIFinish", ["stop", "gemini"], "stop"],
  ["fromOpenAIFinish", [undefined, "gemini"], undefined],
];

function normalize(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function runCases(mod) {
  for (const [name, args, expected] of CASES) {
    const cloned = args.map((arg) => (arg === undefined ? undefined : structuredClone(arg)));
    const actual = mod[name](...cloned);
    expect(normalize(actual), `${name}(${JSON.stringify(args)})`).toEqual(
      normalize(expected),
    );
  }
}

describe("native-translator fallback vs korpus", () => {
  it("fallback JS identik dengan ekspektasi korpus", async () => {
    const mod = await loadFallback();
    expect(mod.isTranslatorNative()).toBe(false);
    runCases(mod);
  }, 60000);

  it("ekspektasi korpus cocok dengan fungsi asli open-sse", async () => {
    const [maxTokens, openai, responses, claude, gemini, finish, signature] =
      await Promise.all([
        import("../../open-sse/translator/formats/maxTokens.js"),
        import("../../open-sse/translator/formats/openai.js"),
        import("../../open-sse/translator/formats/responsesApi.js"),
        import("../../open-sse/translator/formats/claude.js"),
        import("../../open-sse/translator/formats/gemini.js"),
        import("../../open-sse/translator/concerns/finishReason.js"),
        import("../../open-sse/utils/claudeSignature.js"),
      ]);
    const originals = {
      ...maxTokens,
      ...openai,
      ...responses,
      ...claude,
      ...gemini,
      ...finish,
      ...signature,
    };
    for (const [name, args, expected] of CASES) {
      // Internal claude.js yang tidak diekspor asli: lewati di sini,
      // ekspektasinya dibuktikan tes Rust + fallback di atas.
      if (typeof originals[name] !== "function") continue;
      // clampResponsesCallId asli tidak menerima suntikan jam/seq;
      // kasus id valid tetap dibandingkan, kasus buatan dilewati.
      if (name === "clampResponsesCallId" && !(typeof args[0] === "string" && args[0])) {
        continue;
      }
      const cloned = args.map((arg) =>
        arg === undefined ? undefined : structuredClone(arg),
      );
      const actual = originals[name](...cloned);
      expect(normalize(actual), `asli ${name}`).toEqual(normalize(expected));
    }
  }, 60000);
});

describe("native-translator addon", () => {
  it.skipIf(!hasBinary)("jalur native identik bila addon membawa translator", async () => {
    const mod = await loadNative();
    if (!mod.isTranslatorNative()) {
      // Binary ada tapi belum di-wire koordinator (lib.rs): jalur
      // ini masih fallback. Bukan kegagalan — catat dan lewati
      // perbandingan native; korpus fallback di atas tetap bukti.
      console.warn(
        "addon termuat tanpa fungsi translator; wiring lib.rs belum ada",
      );
      return;
    }
    runCases(mod);
  }, 60000);
});

// ─── Wiring caller asli + opt-in flag + throw→fallback ────────────
// Stub addon (JS biasa yang di-require loader lewat YUR_NATIVE_PATH)
// mengembalikan sentinel 424242, atau melempar / envelope rusak
// sesuai YUR_TRANSLATOR_STUB_MODE yang dibaca stub per panggilan.
const STUB_SOURCE = `
exports.hello = () => "hello from yur-native";
function handle(name) {
  return (input) => {
    (globalThis.__translatorStubCalls ??= []).push({ name, input: JSON.parse(input) });
    const mode = process.env.YUR_TRANSLATOR_STUB_MODE;
    if (mode === "throw") throw new Error("stub native boom");
    if (mode === "garbage") return "bukan json{";
    if (mode === "empty") return "{}";
    if (mode === "null") return null;
    return JSON.stringify({ result: 424242 });
  };
}
exports.translatorAdjustMaxTokens = handle("translatorAdjustMaxTokens");
`;

function writeStubAddon() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "yur-translator-stub-"));
  const file = path.join(dir, "stub-addon.cjs");
  writeFileSync(file, STUB_SOURCE);
  return file;
}

async function loadWithStub() {
  globalThis.__translatorStubCalls = [];
  vi.stubEnv("YUR_NATIVE_TRANSLATOR", "1");
  vi.stubEnv("YUR_NATIVE_PATH", writeStubAddon());
  vi.stubEnv("YUR_TRANSLATOR_STUB_MODE", "ok");
  vi.resetModules();
  return import("../../src/lib/yur/translatorNative.js");
}

describe("native-translator wiring adjustMaxTokens", () => {
  it("opt-in =1: native dipakai dengan proyeksi minimal (messages tidak dikirim)", async () => {
    const mod = await loadWithStub();
    expect(mod.isTranslatorNative()).toBe(true);
    const body = {
      max_tokens: 1000,
      tools: [{ name: "x", input_schema: { type: "object" } }],
      thinking: { budget_tokens: 10, type: "enabled" },
      messages: [{ role: "user", content: "isi-rahasia-tidak-boleh-dikirim" }],
    };
    expect(mod.adjustMaxTokens(body)).toBe(424242);
    expect(globalThis.__translatorStubCalls).toHaveLength(1);
    const sent = globalThis.__translatorStubCalls[0].input;
    expect(sent.body).toEqual({
      max_tokens: 1000,
      tools: [{}],
      thinking: { budget_tokens: 10 },
    });
    expect(JSON.stringify(sent)).not.toContain("isi-rahasia");
  }, 60000);

  it("default fallback; hanya YUR_NATIVE_TRANSLATOR=1 yang native", async () => {
    const mod = await loadWithStub();
    // Default (flag dicabut) + nilai selain "1": fallback, addon
    // tidak dipanggil. tools non-kosong -> fallback JS menaikkan
    // ke DEFAULT_MIN_TOKENS.
    delete process.env.YUR_NATIVE_TRANSLATOR;
    expect(mod.isTranslatorNative()).toBe(false);
    expect(mod.translatorNativeLoadError()).toMatch(/YUR_NATIVE_TRANSLATOR=1/);
    expect(mod.adjustMaxTokens({ max_tokens: 1000, tools: [{}] })).toBe(32000);
    for (const value of ["0", "", "true", "yes"]) {
      process.env.YUR_NATIVE_TRANSLATOR = value;
      expect(mod.isTranslatorNative(), value).toBe(false);
      expect(mod.adjustMaxTokens({ max_tokens: 1000, tools: [{}] })).toBe(32000);
    }
    expect(globalThis.__translatorStubCalls).toHaveLength(0);
    // Opt-in "1" -> native lagi, tanpa reload modul.
    process.env.YUR_NATIVE_TRANSLATOR = "1";
    expect(mod.isTranslatorNative()).toBe(true);
    expect(mod.adjustMaxTokens({ max_tokens: 1000, tools: [{}] })).toBe(424242);
    expect(globalThis.__translatorStubCalls).toHaveLength(1);
  }, 60000);

  it.each(["throw", "garbage", "empty", "null"])(
    "addon mode %s jatuh ke fallback JS",
    async (mode) => {
      const mod = await loadWithStub();
      vi.stubEnv("YUR_TRANSLATOR_STUB_MODE", mode);
      expect(mod.adjustMaxTokens({ max_tokens: 1000, tools: [{}] })).toBe(32000);
      expect(mod.adjustMaxTokens({ max_tokens: 100000 })).toBe(64000);
    },
    60000,
  );

  it("caller asli di translator/request: default fallback, opt-in native, throw fallback", async () => {
    globalThis.__translatorStubCalls = [];
    delete process.env.YUR_NATIVE_TRANSLATOR;
    vi.stubEnv("YUR_NATIVE_PATH", writeStubAddon());
    vi.stubEnv("YUR_TRANSLATOR_STUB_MODE", "ok");
    vi.resetModules();
    const [claudeToOpenAI, openaiToClaude, geminiToOpenAI, antigravityToOpenAI] =
      await Promise.all([
        import("../../open-sse/translator/request/claude-to-openai.js"),
        import("../../open-sse/translator/request/openai-to-claude.js"),
        import("../../open-sse/translator/request/gemini-to-openai.js"),
        import("../../open-sse/translator/request/antigravity-to-openai.js"),
      ]);
    const calls = [
      () =>
        claudeToOpenAI.claudeToOpenAIRequest(
          "m",
          { max_tokens: 1000, tools: [{}], messages: [{ role: "user", content: "hi" }] },
          false,
        ).max_tokens,
      () =>
        openaiToClaude.openaiToClaudeRequest(
          "model-tidak-dikenal",
          { max_tokens: 1000, tools: [{}], messages: [{ role: "user", content: "hi" }] },
          false,
        ).max_tokens,
      () =>
        geminiToOpenAI.geminiToOpenAIRequest(
          "m",
          { generationConfig: { maxOutputTokens: 1000 }, tools: [{}], contents: [] },
          false,
        ).max_tokens,
      () =>
        antigravityToOpenAI.antigravityToOpenAIRequest(
          "m",
          {
            request: {
              generationConfig: { maxOutputTokens: 1000 },
              tools: [{}],
              contents: [],
            },
          },
          false,
        ).max_tokens,
    ];
    // Default tanpa opt-in: fallback JS, addon tidak dipanggil.
    for (const call of calls) expect(call()).toBe(32000);
    expect(globalThis.__translatorStubCalls).toHaveLength(0);

    // Opt-in =1: native sentinel lewat keempat caller.
    vi.stubEnv("YUR_NATIVE_TRANSLATOR", "1");
    for (const call of calls) expect(call()).toBe(424242);
    expect(globalThis.__translatorStubCalls).toHaveLength(4);

    vi.stubEnv("YUR_NATIVE_TRANSLATOR", "0");
    for (const call of calls) expect(call()).toBe(32000);
    expect(globalThis.__translatorStubCalls).toHaveLength(4);

    vi.stubEnv("YUR_NATIVE_TRANSLATOR", "1");
    vi.stubEnv("YUR_TRANSLATOR_STUB_MODE", "throw");
    for (const call of calls) expect(call()).toBe(32000);
  }, 60000);
});
