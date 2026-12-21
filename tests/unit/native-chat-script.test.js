import { describe, it, expect, afterEach } from "vitest";
import { injectChatScript } from "../../open-sse/rtk/systemInject.js";
import {
  chatScriptNativeStats,
  isChatScriptNative,
} from "../../open-sse/rtk/systemInjectNative.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const turns = [
  { role: "user", content: "contoh tanya" },
  { role: "assistant", content: "contoh jawab" },
];

afterEach(() => {
  delete process.env.YUR_NATIVE_CHAT_SCRIPT;
});

describe("native chat-script tracer", () => {
  it("flag =1 persis memakai plan Rust, hasil+return identik JS, identitas utuh", () => {
    const off = { messages: [{ role: "system", content: "SYS" }, { role: "user", content: "asli" }] };
    expect(injectChatScript(off, FORMATS.OPENAI, turns)).toBe(true);
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    expect(isChatScriptNative()).toBe(true);
    const before = chatScriptNativeStats();
    const on = { messages: [{ role: "system", content: "SYS" }, { role: "user", content: "asli" }] };
    const arrRef = on.messages;
    const firstRef = on.messages[0];
    expect(injectChatScript(on, FORMATS.OPENAI, turns)).toBe(true);
    expect(JSON.stringify(on)).toBe(JSON.stringify(off));
    expect(on.messages).toBe(arrRef);
    expect(on.messages[0]).toBe(firstRef);
    const after = chatScriptNativeStats();
    expect(after.native).toBe(before.native + 1);
    expect(after.fallback).toBe(before.fallback);
    // Idempoten native: panggilan kedua false, tanpa mutasi.
    expect(injectChatScript(on, FORMATS.OPENAI, turns)).toBe(false);
    expect(on.messages).toHaveLength(4);
  });
});

import { readFileSync } from "node:fs";
import { projectChatScript } from "../../open-sse/rtk/systemInjectNative.js";

const golden = JSON.parse(readFileSync(
  new URL("../../rust/yur-native/fixtures/chat-script-golden.json", import.meta.url),
  "utf8",
));

function collRefs(body) {
  if (!body || typeof body !== "object") return {};
  return {
    messages: body.messages,
    input: body.input,
    contents: body.contents,
    request: body.request,
    requestContents: body.request?.contents,
    params: body.params,
    paramsMessages: body.params?.messages,
    cs: body.conversationState,
    history: body.conversationState?.history,
  };
}

describe("golden differential flag on/off", () => {
  it(`replay ${golden.count} kasus: JSON+return identik expected, identitas utuh, native jalan`, () => {
    expect(golden.count).toBeGreaterThanOrEqual(300);
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    expect(isChatScriptNative()).toBe(true);
    const before = chatScriptNativeStats();
    for (const c of golden.cases) {
      const on = JSON.parse(JSON.stringify(c.body));
      const refs = collRefs(on);
      const result = injectChatScript(on, c.format, JSON.parse(JSON.stringify(c.turns)));
      expect(result, c.name).toBe(c.result);
      expect(JSON.stringify(on), c.name).toBe(JSON.stringify(c.expected));
      const after = collRefs(on);
      for (const key of Object.keys(refs)) {
        if (refs[key] !== undefined && typeof refs[key] === "object" && refs[key] !== null) {
          expect(after[key], `${c.name} identitas ${key}`).toBe(refs[key]);
        }
      }
    }
    const after = chatScriptNativeStats();
    expect(after.native - before.native).toBe(golden.count);
    expect(after.fallback - before.fallback).toBe(0);
  });

  it("flag mati: hasil sama dengan expected golden (JS asli)", () => {
    for (const c of golden.cases) {
      const off = JSON.parse(JSON.stringify(c.body));
      const result = injectChatScript(off, c.format, JSON.parse(JSON.stringify(c.turns)));
      expect(result, c.name).toBe(c.result);
      expect(JSON.stringify(off), c.name).toBe(JSON.stringify(c.expected));
    }
  });

  it("flag selain 1 persis tetap JS; flag terpisah dari system-inject", () => {
    for (const v of ["0", "true", " 1", "1 ", ""]) {
      process.env.YUR_NATIVE_CHAT_SCRIPT = v;
      const before = chatScriptNativeStats();
      const body = { messages: [{ role: "user", content: "asli" }] };
      expect(injectChatScript(body, FORMATS.OPENAI, turns)).toBe(true);
      expect(body.messages).toHaveLength(3);
      expect(chatScriptNativeStats().native).toBe(before.native);
    }
    // YUR_NATIVE_SYSTEM_INJECT saja tidak menyalakan chat-script.
    delete process.env.YUR_NATIVE_CHAT_SCRIPT;
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    try {
      const before = chatScriptNativeStats();
      const body = { messages: [{ role: "user", content: "asli" }] };
      expect(injectChatScript(body, FORMATS.OPENAI, turns)).toBe(true);
      expect(chatScriptNativeStats().native).toBe(before.native);
    } finally {
      delete process.env.YUR_NATIVE_SYSTEM_INJECT;
    }
  });
});

describe("privasi proyeksi + cabang tak terpilih/ekor tidak dibaca", () => {
  it("isi turns + isi body tidak menyeberang; hanya role+panjang/boolean", () => {
    const secretTurns = [
      { role: "user", content: "RAHASIA_TURN_USER" },
      { role: "assistant", content: "RAHASIA_TURN_ASST" },
    ];
    const bodies = [
      [{ messages: [{ role: "system", content: "RAHASIA_SYS" }, { role: "user", content: "RAHASIA_ASLI" }] }, "openai"],
      [{ messages: [{ role: "user", content: [{ type: "text", text: "RAHASIA_ASLI" }] }] }, "claude"],
      [{ contents: [{ role: "user", parts: [{ text: "RAHASIA_ASLI" }] }] }, "gemini"],
      [{ request: { contents: [{ role: "user", parts: [{ text: "RAHASIA_ASLI" }] }] } }, "antigravity"],
      [{ params: { messages: [{ role: "user", content: [{ type: "text", text: "RAHASIA_ASLI" }] }] } }, "commandcode"],
      [{ input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "RAHASIA_ASLI" }] }], previous_response_id: "RAHASIA_PREV" }, "openai-responses"],
      [{ conversationState: { history: [{ userInputMessage: { content: "RAHASIA_LAMA", modelId: "RAHASIA_MODEL" } }], currentMessage: { userInputMessage: { content: "RAHASIA_ASLI", modelId: "RAHASIA_MODEL" } } } }, "kiro"],
    ];
    for (const [body, format] of bodies) {
      const proj = projectChatScript(body, format, secretTurns);
      expect(proj, format).not.toBeNull();
      const s = JSON.stringify(proj);
      expect(s, format).not.toContain("RAHASIA_");
      expect(proj.turns.items).toEqual([
        { role: "user", len: "RAHASIA_TURN_USER".length },
        { role: "assistant", len: "RAHASIA_TURN_ASST".length },
      ]);
    }
  });

  it("getter rahasia di cabang tak terpilih + ekor sesudah idx+seq: counter 0, native jalan", () => {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    let gets = 0;
    const secret = (obj, key, value) => Object.defineProperty(obj, key, {
      enumerable: true,
      get() { gets += 1; return value; },
    });
    // OpenAI: field liar + ekor sesudah idx(1)+seq(2) tidak dibaca.
    const tail = { role: "assistant", content: "ekor" };
    secret(tail, "content", "RAHASIA_EKOR");
    const body = {
      messages: [
        { role: "system", content: "SYS" },
        { role: "user", content: "asli" },
        { role: "assistant", content: "balas" },
        tail,
      ],
    };
    secret(body, "input", [{ type: "message", role: "user", content: "RAHASIA_INPUT" }]);
    secret(body, "conversationState", { history: [] });
    const before = chatScriptNativeStats();
    expect(injectChatScript(body, FORMATS.OPENAI, turns)).toBe(true);
    expect(gets).toBe(0);
    expect(chatScriptNativeStats().native).toBe(before.native + 1);
    expect(chatScriptNativeStats().fallback).toBe(before.fallback);
    const proj = JSON.stringify(projectChatScript(
      { messages: [{ role: "user", content: "asli" }, { role: "assistant", content: "b" }, tail] },
      "openai", turns));
    expect(proj).not.toContain("RAHASIA_EKOR");
    expect(gets).toBe(0);
  });

  it("getter cabang asing per format tidak fallback (claude/gemini/antigravity/commandcode/kiro/responses)", () => {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    let gets = 0;
    const secret = (obj, key, value) => Object.defineProperty(obj, key, {
      enumerable: true,
      get() { gets += 1; return value; },
    });
    const cases = [];
    const claude = { messages: [{ role: "user", content: "asli" }] };
    secret(claude, "contents", [{ role: "user", parts: [] }]);
    secret(claude, "input", []);
    cases.push([claude, FORMATS.CLAUDE]);
    const gemini = { contents: [{ role: "user", parts: [{ text: "asli" }] }] };
    secret(gemini, "request", { contents: [] });
    secret(gemini, "messages", []);
    cases.push([gemini, FORMATS.GEMINI]);
    const anti = { request: { contents: [{ role: "user", parts: [{ text: "asli" }] }] } };
    secret(anti, "contents", [{ role: "user", parts: [] }]);
    cases.push([anti, FORMATS.ANTIGRAVITY]);
    const cc = { params: { messages: [{ role: "user", content: "asli" }] } };
    secret(cc, "messages", []);
    cases.push([cc, FORMATS.COMMANDCODE]);
    const resp = { input: [{ type: "message", role: "user", content: "asli" }] };
    secret(resp, "messages", []);
    cases.push([resp, FORMATS.OPENAI_RESPONSES]);
    for (const [body, format] of cases) {
      const before = chatScriptNativeStats();
      expect(injectChatScript(body, format, turns), format).toBe(true);
      expect(chatScriptNativeStats().native, format).toBe(before.native + 1);
      expect(chatScriptNativeStats().fallback, format).toBe(before.fallback);
    }
    expect(gets).toBe(0);
  });

  it("kiro scan modelId: getter sesudah ketemu tidak fallback, sebelum wajib fallback", () => {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    // Current modelId ketemu: history[5] getter tidak dibaca.
    let gets = 0;
    const history = [
      { userInputMessage: { content: "lama", modelId: "m1" } },
      { assistantResponseMessage: { content: "balas" } },
      { userInputMessage: { content: "lama2" } },
      { assistantResponseMessage: { content: "balas2" } },
      { userInputMessage: { content: "lama3" } },
    ];
    const tailItem = {};
    Object.defineProperty(tailItem, "userInputMessage", {
      enumerable: true,
      get() { gets += 1; return { content: "RAHASIA", modelId: "m9" }; },
    });
    history.push(tailItem);
    const body = { conversationState: {
      history,
      currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
    } };
    let before = chatScriptNativeStats();
    expect(injectChatScript(body, FORMATS.KIRO, turns)).toBe(true);
    expect(gets).toBe(0);
    expect(chatScriptNativeStats().native).toBe(before.native + 1);
    expect(body.conversationState.history[0].userInputMessage.modelId).toBe("m1");

    // Current tanpa modelId: find memindai history, getter di item
    // yang dipindai sebelum ketemu -> fallback JS asli sekali.
    let gets2 = 0;
    const scanItem = {};
    Object.defineProperty(scanItem, "userInputMessage", {
      enumerable: true,
      get() { gets2 += 1; return { content: "lama", modelId: "m7" }; },
    });
    const body2 = { conversationState: {
      history: [scanItem, { assistantResponseMessage: { content: "balas" } }],
      currentMessage: { userInputMessage: { content: "asli" } },
    } };
    before = chatScriptNativeStats();
    expect(injectChatScript(body2, FORMATS.KIRO, turns)).toBe(true);
    expect(chatScriptNativeStats().fallback).toBe(before.fallback + 1);
    expect(chatScriptNativeStats().native).toBe(before.native);
    expect(gets2).toBeGreaterThan(0);
    expect(body2.conversationState.history[0].userInputMessage.modelId).toBe("m7");
  });

  it("lone surrogate non-enum/tag + isi turns tidak fallback", () => {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    const loneTurns = [
      { role: "user", content: "tanya \uD800 unik" },
      { role: "assistant", content: "jawab \uDC00 unik" },
    ];
    const body = { messages: [
      { role: "system", content: "SYS \uD800" },
      { role: "user", content: "asli \uDC00" },
    ] };
    const before = chatScriptNativeStats();
    expect(injectChatScript(body, FORMATS.OPENAI, loneTurns)).toBe(true);
    expect(body.messages[1].content).toBe("tanya \uD800 unik");
    expect(chatScriptNativeStats().native).toBe(before.native + 1);
    // Format asing lone-surrogate: tag saja, native none.
    const body2 = { messages: [{ role: "user", content: "asli" }] };
    expect(injectChatScript(body2, "openai\uD800", turns)).toBe(false);
    expect(body2.messages).toHaveLength(1);
    expect(chatScriptNativeStats().native).toBe(before.native + 2);
  });

  it("null-proto body/turn/item boleh native", () => {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    const body = Object.create(null);
    const msg = Object.create(null);
    msg.role = "user"; msg.content = "asli";
    body.messages = [msg];
    const nullTurns = turns.map(t => Object.assign(Object.create(null), t));
    const before = chatScriptNativeStats();
    expect(injectChatScript(body, FORMATS.OPENAI, nullTurns)).toBe(true);
    expect(body.messages).toHaveLength(3);
    expect(chatScriptNativeStats().native).toBe(before.native + 1);
  });
});

describe("fallback matrix (flag nyala, JS asli sekali, hasil identik)", () => {
  function expectFallback(body, format, script = turns) {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    const before = chatScriptNativeStats();
    const result = injectChatScript(body, format, script);
    const after = chatScriptNativeStats();
    expect(after.fallback).toBe(before.fallback + 1);
    expect(after.native).toBe(before.native);
    return result;
  }

  it("getter cabang terpilih: proyeksi tidak memicu, fallback sekali (getter total = JS asli)", () => {
    // previous_response_id dibaca JS asli tepat sekali.
    let gets = 0;
    const body = { input: [{ type: "message", role: "user", content: "asli" }] };
    Object.defineProperty(body, "previous_response_id", {
      enumerable: true,
      get() { gets += 1; return "r1"; },
    });
    expect(expectFallback(body, FORMATS.OPENAI_RESPONSES)).toBe(false);
    expect(gets).toBe(1);
    expect(body.input).toHaveLength(1);
    // Getter messages: hasil identik JS, fallback tepat sekali.
    let gets2 = 0;
    const body2 = {};
    Object.defineProperty(body2, "messages", {
      enumerable: true,
      get() { gets2 += 1; return this._m || (this._m = [{ role: "user", content: "asli" }]); },
    });
    expect(expectFallback(body2, FORMATS.OPENAI)).toBe(true);
    expect(body2.messages).toHaveLength(3);
    expect(gets2).toBeGreaterThan(0);
  });

  it("proxy body/messages/turns/item", () => {
    const proxied = new Proxy({ messages: [{ role: "user", content: "asli" }] }, {});
    expect(expectFallback(proxied, FORMATS.OPENAI)).toBe(true);
    expect(proxied.messages).toHaveLength(3);
    const inner = { messages: new Proxy([{ role: "user", content: "asli" }], {}) };
    expect(expectFallback(inner, FORMATS.OPENAI)).toBe(true);
    const proxyTurns = new Proxy(turns.map(t => ({ ...t })), {});
    const body = { messages: [{ role: "user", content: "asli" }] };
    expect(expectFallback(body, FORMATS.OPENAI, proxyTurns)).toBe(true);
    const itemProxy = { messages: [new Proxy({ role: "user", content: "asli" }, {})] };
    expect(expectFallback(itemProxy, FORMATS.OPENAI)).toBe(true);
  });

  it("non-polos/function/String-object cabang terpilih", () => {
    class Body { constructor() { this.messages = [{ role: "user", content: "asli" }]; } }
    expect(expectFallback(new Body(), FORMATS.OPENAI)).toBe(true);
    class Msg { constructor() { this.role = "user"; this.content = "asli"; } }
    expect(expectFallback({ messages: [new Msg()] }, FORMATS.OPENAI)).toBe(true);
    const fnMsg = () => {};
    fnMsg.role = "user"; fnMsg.content = "asli";
    expect(expectFallback({ messages: [fnMsg] }, FORMATS.OPENAI)).toBe(true);
    const strMsg = new String("asli");
    strMsg.role = "user"; strMsg.content = "asli";
    expect(expectFallback({ messages: [strMsg] }, FORMATS.OPENAI)).toBe(true);
    const strTurns = [
      { role: "user", content: new String("tanya") },
      { role: "assistant", content: "jawab" },
    ];
    const body = { messages: [{ role: "user", content: "asli" }] };
    expect(expectFallback(body, FORMATS.OPENAI, strTurns)).toBe(false);
    expect(body.messages).toHaveLength(1);
    class Turn { constructor() { this.role = "user"; this.content = "tanya"; } }
    const body2 = { messages: [{ role: "user", content: "asli" }] };
    expect(expectFallback(body2, FORMATS.OPENAI, [new Turn(), turns[1]])).toBe(true);
    // Presisi wording: role String-object/function pada ITEM BODY
    // hanya enum "other" -> native none identik JS, BUKAN
    // fallback. Yang fallback: function/String-object di posisi
    // yang ditraversal (turn/content turns/item) di atas.
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    for (const [body3, format] of [
      [{ messages: [{ role: new String("user"), content: "asli" }] }, FORMATS.OPENAI],
      [{ messages: [{ role: new String("user"), content: "asli" }] }, FORMATS.CLAUDE],
      [{ messages: [{ role: () => {}, content: "asli" }] }, FORMATS.OPENAI],
    ]) {
      const before = chatScriptNativeStats();
      expect(injectChatScript(body3, format, turns), format).toBe(false);
      expect(body3.messages).toHaveLength(1);
      const after = chatScriptNativeStats();
      expect(after.native, format).toBe(before.native + 1);
      expect(after.fallback, format).toBe(before.fallback);
    }
    // Role String-object pada TURN tetap fallback (assertPlain).
    const body4 = { messages: [{ role: "user", content: "asli" }] };
    expect(expectFallback(body4, FORMATS.OPENAI, [
      { role: new String("user"), content: "tanya" }, turns[1],
    ])).toBe(false);
  });

  it("warisan proto + hole berproto fallback; hole bersih native undefined", () => {
    // messages warisan dari prototipe kustom (non-polos).
    const proto = { messages: [{ role: "user", content: "asli" }] };
    const inherited = Object.create(proto);
    expect(expectFallback(inherited, FORMATS.OPENAI)).toBe(true);
    expect(proto.messages).toHaveLength(3);
    // Hole dengan nilai warisan Array.prototype.
    const protoMsg = { role: "system", content: "proto" };
    Array.prototype[0] = protoMsg;
    try {
      const body = { messages: new Array(2) };
      body.messages[1] = { role: "user", content: "asli" };
      expect(expectFallback(body, FORMATS.OPENAI)).toBe(true);
      // JS asli membaca warisan di hole sebagai prefix system.
      expect(body.messages.length).toBe(4);
      expect(Object.prototype.hasOwnProperty.call(body.messages, 0)).toBe(false);
    } finally {
      delete Array.prototype[0];
    }
    // Hole bersih: next falsy, native insert sebelum hole.
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    const clean = { messages: new Array(1) };
    const before = chatScriptNativeStats();
    expect(injectChatScript(clean, FORMATS.OPENAI, turns)).toBe(true);
    expect(clean.messages).toHaveLength(3);
    expect(chatScriptNativeStats().native).toBe(before.native + 1);
  });

  it("cap proyeksi hanya yang dipindai: prefix/head lewat fallback, ekor raksasa native", () => {
    const manyPrefix = {
      messages: [
        ...Array.from({ length: 10001 }, () => ({ role: "system", content: "S" })),
        { role: "user", content: "asli" },
      ],
    };
    expect(expectFallback(manyPrefix, FORMATS.OPENAI)).toBe(true);
    // Head sameSeq dengan string raksasa >1MiB: fallback.
    const hugeHead = { messages: [
      { role: "user", content: "asli", extra: "x".repeat(1024 * 1024 + 1) },
      { role: "assistant", content: "balas" },
    ] };
    expect(projectChatScript(hugeHead, "openai", turns)).toBeNull();
    expect(expectFallback(hugeHead, FORMATS.OPENAI)).toBe(true);
    // Ekor raksasa sesudah idx+seq tidak dipindai: native.
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    const hugeTail = { messages: [
      { role: "user", content: "asli" },
      { role: "assistant", content: "balas" },
      { role: "user", content: "x".repeat(2 * 1024 * 1024) },
      ...Array.from({ length: 20000 }, () => ({ role: "user", content: "ekor" })),
    ] };
    const before = chatScriptNativeStats();
    expect(injectChatScript(hugeTail, FORMATS.OPENAI, turns)).toBe(true);
    expect(chatScriptNativeStats().native).toBe(before.native + 1);
    expect(chatScriptNativeStats().fallback).toBe(before.fallback);
  });

  it("envelope rusak dari addon = null (fallback di tryNativeChatScript)", async () => {
    const { chatScriptPlanJson } = await import("../../open-sse/rtk/systemInjectNative.js");
    expect(chatScriptPlanJson("{}")).toBeNull();
    expect(chatScriptPlanJson("bukan json")).toBeNull();
  });

  it("addon hilang / throw / envelope sampah / plan invalid: subprocess fallback JS sekali", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "yur-chatscript-"));
    const script = join(dir, "run.mjs");
    const root = new URL("../../", import.meta.url).pathname;
    writeFileSync(script, `
      const { injectChatScript } = await import(${JSON.stringify(join(root, "open-sse/rtk/systemInject.js"))});
      const { chatScriptNativeStats } = await import(${JSON.stringify(join(root, "open-sse/rtk/systemInjectNative.js"))});
      const body = { messages: [{ role: "user", content: "asli" }] };
      const result = injectChatScript(body, "openai", [
        { role: "user", content: "tanya" }, { role: "assistant", content: "jawab" },
      ]);
      console.log(JSON.stringify({ result, body, stats: chatScriptNativeStats() }));
    `);
    const run = (extraEnv) => JSON.parse(execFileSync(process.execPath, [script], {
      env: { ...process.env, YUR_NATIVE_CHAT_SCRIPT: "1", ...extraEnv },
      encoding: "utf8",
    }).trim().split("\n").pop());

    const missing = run({ YUR_NATIVE_PATH: join(dir, "tidak-ada.node") });
    expect(missing.result).toBe(true);
    expect(missing.body.messages).toHaveLength(3);
    expect(missing.stats).toEqual({ native: 0, fallback: 1 });

    const fakeThrow = join(dir, "fake-throw.js");
    writeFileSync(fakeThrow, `module.exports = { hello: () => "hello from yur-native", chatScriptPlan: () => { throw new Error("boom"); } };`);
    const thrown = run({ YUR_NATIVE_PATH: fakeThrow });
    expect(thrown.result).toBe(true);
    expect(thrown.stats).toEqual({ native: 0, fallback: 1 });

    const fakeGarbage = join(dir, "fake-garbage.js");
    writeFileSync(fakeGarbage, `module.exports = { hello: () => "hello from yur-native", chatScriptPlan: () => JSON.stringify({ result: { op: "op-asing" } }) };`);
    const garbage = run({ YUR_NATIVE_PATH: fakeGarbage });
    expect(garbage.result).toBe(true);
    expect(garbage.body.messages).toHaveLength(3);
    expect(garbage.stats).toEqual({ native: 0, fallback: 1 });

    // Plan insert collection salah untuk format: invalid sebelum
    // mutasi -> fallback sekali, hasil JS asli.
    const fakeWrong = join(dir, "fake-wrong.js");
    writeFileSync(fakeWrong, `module.exports = { hello: () => "hello from yur-native", chatScriptPlan: () => JSON.stringify({ result: { op: "insert", result: true, collection: "input", index: 0, createHistory: false } }) };`);
    const wrong = run({ YUR_NATIVE_PATH: fakeWrong });
    expect(wrong.result).toBe(true);
    expect(wrong.body.messages).toHaveLength(3);
    expect(wrong.stats).toEqual({ native: 0, fallback: 1 });

    const fakeError = join(dir, "fake-error.js");
    writeFileSync(fakeError, `module.exports = { hello: () => "hello from yur-native", chatScriptPlan: () => JSON.stringify({ error: "rusak" }) };`);
    const errored = run({ YUR_NATIVE_PATH: fakeError });
    expect(errored.result).toBe(true);
    expect(errored.stats).toEqual({ native: 0, fallback: 1 });

    // REVISE P3b: "error" hadir bentuk apa pun (bukan hanya
    // string) = envelope rusak -> fallback, walau result tampak
    // sah. Plan none palsu tidak boleh menelan sisipan JS asli.
    const fakeErrorNonString = join(dir, "fake-error-nonstring.js");
    writeFileSync(fakeErrorNonString, `module.exports = { hello: () => "hello from yur-native", chatScriptPlan: () => JSON.stringify({ error: JSON.parse(process.env.FAKE_ERROR_JSON), result: { op: "none", result: false, createHistory: false } }) };`);
    for (const fakeErrorJson of ["42", "null", "true", "{}", "[]"]) {
      const out = run({
        YUR_NATIVE_PATH: fakeErrorNonString,
        FAKE_ERROR_JSON: fakeErrorJson,
      });
      expect(out.result, fakeErrorJson).toBe(true);
      expect(out.body.messages, fakeErrorJson).toHaveLength(3);
      expect(out.stats, fakeErrorJson).toEqual({ native: 0, fallback: 1 });
    }
  }, 60000);
});

describe("apply throw fail-open tanpa fallback ganda", () => {
  it("frozen array / sealed / setter: return false, native stats, tanpa fallback", () => {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    const cases = [
      [{ messages: Object.freeze([{ role: "user", content: "asli" }]) }, FORMATS.OPENAI],
      [{ messages: Object.seal([{ role: "user", content: "asli" }]) }, FORMATS.CLAUDE],
      [{ contents: Object.freeze([{ role: "user", parts: [{ text: "asli" }] }]) }, FORMATS.GEMINI],
      [{ input: Object.freeze([{ type: "message", role: "user", content: "asli" }]) }, FORMATS.CODEX],
      [{ params: { messages: Object.freeze([{ role: "user", content: "asli" }]) } }, FORMATS.COMMANDCODE],
      [{ conversationState: { history: Object.freeze([{ userInputMessage: { content: "lama", modelId: "m1" } }]), currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } } } }, FORMATS.KIRO],
    ];
    for (const [body, format] of cases) {
      const snapshot = JSON.stringify(body);
      const before = chatScriptNativeStats();
      expect(injectChatScript(body, format, turns), format).toBe(false);
      expect(JSON.stringify(body), format).toBe(snapshot);
      const after = chatScriptNativeStats();
      expect(after.native, format).toBe(before.native + 1);
      expect(after.fallback, format).toBe(before.fallback);
    }
  });

  it("kiro history absent dibuat [] lalu unshift throw -> [] tertinggal, sama JS", () => {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    const original = Array.prototype.unshift;
    Array.prototype.unshift = function () { throw new Error("unshift boom"); };
    try {
      const body = { conversationState: {
        currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
      } };
      const before = chatScriptNativeStats();
      expect(injectChatScript(body, FORMATS.KIRO, turns)).toBe(false);
      expect(body.conversationState.history).toEqual([]);
      const after = chatScriptNativeStats();
      expect(after.native).toBe(before.native + 1);
      expect(after.fallback).toBe(before.fallback);
      // JS asli (flag mati) berperilaku sama persis.
      delete process.env.YUR_NATIVE_CHAT_SCRIPT;
      const off = { conversationState: {
        currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
      } };
      expect(injectChatScript(off, FORMATS.KIRO, turns)).toBe(false);
      expect(off.conversationState.history).toEqual([]);
    } finally {
      Array.prototype.unshift = original;
    }
  });

  it("kiro history non-array dipertahankan native; absent dibuat native", () => {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    const bad = { conversationState: { history: "rusak", currentMessage: { userInputMessage: { content: "asli" } } } };
    let before = chatScriptNativeStats();
    expect(injectChatScript(bad, FORMATS.KIRO, turns)).toBe(false);
    expect(bad.conversationState.history).toBe("rusak");
    expect(chatScriptNativeStats().native).toBe(before.native + 1);
    const absent = { conversationState: { currentMessage: { userInputMessage: { content: "asli", modelId: "m2" } } } };
    before = chatScriptNativeStats();
    expect(injectChatScript(absent, FORMATS.KIRO, turns)).toBe(true);
    expect(absent.conversationState.history).toHaveLength(2);
    expect(absent.conversationState.history[0].userInputMessage.modelId).toBe("m2");
    expect(chatScriptNativeStats().native).toBe(before.native + 1);
  });
});

describe("REVISE P2 override method array yang dipanggil JS asli", () => {
  const script = [
    { role: "user", content: "tanya" },
    { role: "assistant", content: "jawab" },
  ];
  function run(body, format, turnsArg = script) {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    const before = chatScriptNativeStats();
    const result = injectChatScript(body, format, turnsArg);
    const after = chatScriptNativeStats();
    return {
      result,
      native: after.native - before.native,
      fallback: after.fallback - before.fallback,
    };
  }
  function expectFallback(body, format, turnsArg) {
    const out = run(body, format, turnsArg);
    expect(out.fallback).toBe(1);
    expect(out.native).toBe(0);
    return out.result;
  }
  function expectNative(body, format, turnsArg) {
    const out = run(body, format, turnsArg);
    expect(out.native).toBe(1);
    expect(out.fallback).toBe(0);
    return out.result;
  }
  // Polusi Array.prototype wajib dibersihkan walau asersi gagal.
  function withProto(key, value, fn) {
    const original = Object.getOwnPropertyDescriptor(Array.prototype, key);
    Object.defineProperty(Array.prototype, key, {
      value, writable: true, enumerable: false, configurable: true,
    });
    try {
      return fn();
    } finally {
      Object.defineProperty(Array.prototype, key, original);
    }
  }

  it("own turns[Symbol.iterator] yield beda: fallback, isi iterator yang disisipkan JS", () => {
    const weird = [
      { role: "user", content: "tanya" },
      { role: "assistant", content: "jawab" },
    ];
    weird[Symbol.iterator] = function* () {
      yield { role: "user", content: "dari iterator" };
      yield { role: "assistant", content: "jawab iterator" };
    };
    const body = { messages: [{ role: "user", content: "asli" }] };
    expect(expectFallback(body, FORMATS.OPENAI, weird)).toBe(true);
    expect(body.messages[0].content).toBe("dari iterator");
    expect(body.messages[1].content).toBe("jawab iterator");
  });

  it("own arr.slice=42 sameSeq: fallback, JS throw -> false tanpa mutasi", () => {
    const body = { messages: [{ role: "user", content: "asli" }] };
    body.messages.slice = 42;
    expect(expectFallback(body, FORMATS.OPENAI)).toBe(false);
    expect(body.messages).toHaveLength(1);
  });

  it("own content.some tool-gate: fallback, return some JS yang menentukan", () => {
    const content = [{ type: "tool_result", content: "x" }];
    content.some = () => false;
    const body = { messages: [{ role: "user", content }] };
    expect(expectFallback(body, FORMATS.CLAUDE)).toBe(true);
    expect(body.messages).toHaveLength(3);
    const content2 = [{ type: "text", text: "asli" }];
    content2.some = () => true;
    const body2 = { messages: [{ role: "user", content: content2 }] };
    expect(expectFallback(body2, FORMATS.CLAUDE)).toBe(false);
    expect(body2.messages).toHaveLength(1);
  });

  it("own history.find scan modelId: fallback, modelId hasil find JS dipakai", () => {
    const history = [
      { userInputMessage: { content: "lama" } },
      { assistantResponseMessage: { content: "balas" } },
    ];
    history.find = () => ({ userInputMessage: { modelId: "dari-find" } });
    const body = { conversationState: {
      history,
      currentMessage: { userInputMessage: { content: "asli" } },
    } };
    expect(expectFallback(body, FORMATS.KIRO)).toBe(true);
    expect(body.conversationState.history[0].userInputMessage.modelId).toBe("dari-find");
  });

  it("polusi Array.prototype iterator/slice/some/find: fallback per method, proto bersih sesudahnya", () => {
    // iterator: yield beda dari turns asli.
    const bodyIt = { messages: [{ role: "user", content: "asli" }] };
    const outIt = withProto(Symbol.iterator, function* () {
      yield { role: "user", content: "proto iterator" };
      yield { role: "assistant", content: "jawab proto" };
    }, () => run(bodyIt, FORMATS.OPENAI));
    expect(outIt).toEqual({ result: true, native: 0, fallback: 1 });
    expect(bodyIt.messages[0].content).toBe("proto iterator");

    // slice: pura-pura sudah terinjeksi -> JS false tanpa mutasi.
    const bodySlice = { messages: [{ role: "user", content: "asli" }] };
    const outSlice = withProto("slice", () => [
      { role: "user", content: "tanya" },
      { role: "assistant", content: "jawab" },
    ], () => run(bodySlice, FORMATS.OPENAI));
    expect(outSlice).toEqual({ result: false, native: 0, fallback: 1 });
    expect(bodySlice.messages).toHaveLength(1);

    // some: tool-result disembunyikan -> JS menyisipkan.
    const bodySome = { messages: [{ role: "user", content: [{ type: "tool_result", content: "x" }] }] };
    const outSome = withProto("some", () => false,
      () => run(bodySome, FORMATS.CLAUDE));
    expect(outSome).toEqual({ result: true, native: 0, fallback: 1 });
    expect(bodySome.messages).toHaveLength(3);

    // find: modelId dari hasil find polusi.
    const bodyFind = { conversationState: {
      history: [
        { userInputMessage: { content: "lama" } },
        { assistantResponseMessage: { content: "balas" } },
      ],
      currentMessage: { userInputMessage: { content: "asli" } },
    } };
    const outFind = withProto("find",
      () => ({ userInputMessage: { modelId: "proto-find" } }),
      () => run(bodyFind, FORMATS.KIRO));
    expect(outFind).toEqual({ result: true, native: 0, fallback: 1 });
    expect(bodyFind.conversationState.history[0].userInputMessage.modelId).toBe("proto-find");

    // Proto kembali intrinsik: panggilan bersih native lagi.
    const clean = { messages: [{ role: "user", content: "asli" }] };
    expect(expectNative(clean, FORMATS.OPENAI)).toBe(true);
  });

  it("getter Array.prototype.slice: proyeksi tidak memicu, fallback JS sekali", () => {
    let gets = 0;
    const original = Object.getOwnPropertyDescriptor(Array.prototype, "slice");
    Object.defineProperty(Array.prototype, "slice", {
      configurable: true,
      get() { gets += 1; throw new Error("slice getter"); },
    });
    let out;
    try {
      out = run({ messages: [{ role: "user", content: "asli" }] }, FORMATS.OPENAI);
    } finally {
      Object.defineProperty(Array.prototype, "slice", original);
    }
    expect(out).toEqual({ result: false, native: 0, fallback: 1 });
    expect(gets).toBe(1);
  });

  it("array relevan null-proto (method tak ter-resolve): fallback seperti JS throw", () => {
    const nullProto = (arr) => Object.setPrototypeOf(arr, null);
    const bodySlice = { messages: nullProto([{ role: "user", content: "asli" }]) };
    expect(expectFallback(bodySlice, FORMATS.OPENAI)).toBe(false);
    const bodySome = { messages: [{ role: "user", content: nullProto([{ type: "text", text: "asli" }]) }] };
    expect(expectFallback(bodySome, FORMATS.CLAUDE)).toBe(false);
    const bodyFind = { conversationState: {
      history: nullProto([{ userInputMessage: { content: "lama" } }]),
      currentMessage: { userInputMessage: { content: "asli" } },
    } };
    expect(expectFallback(bodyFind, FORMATS.KIRO)).toBe(false);
    const weirdTurns = nullProto([
      { role: "user", content: "tanya" },
      { role: "assistant", content: "jawab" },
    ]);
    const bodyIt = { messages: [{ role: "user", content: "asli" }] };
    expect(expectFallback(bodyIt, FORMATS.OPENAI, weirdTurns)).toBe(false);
    expect(bodyIt.messages).toHaveLength(1);
  });

  it("method override tak relevan / tak terpanggil: tetap native (presisi dispatch)", () => {
    // own slice/some/find/iterator di array yang tidak dipanggil
    // method itu oleh JS asli.
    const body = { messages: [{ role: "user", content: "asli" }] };
    body.messages.some = () => true;
    body.messages.find = () => null;
    body.messages[Symbol.iterator] = function* () { yield { role: "assistant", content: "x" }; };
    const turnsOwnSlice = [
      { role: "user", content: "tanya" },
      { role: "assistant", content: "jawab" },
    ];
    turnsOwnSlice.slice = 42;
    expect(expectNative(body, FORMATS.OPENAI, turnsOwnSlice)).toBe(true);
    expect(body.messages).toHaveLength(3);

    // slice tak terpanggil bila gerbang next gagal.
    const gateFail = { messages: [{ role: "assistant", content: "x" }] };
    gateFail.messages.slice = 42;
    expect(expectNative(gateFail, FORMATS.OPENAI)).toBe(false);
    // some tak terpanggil bila first bukan user.
    const content = [{ type: "tool_result", content: "x" }];
    content.some = () => false;
    const firstAssistant = { messages: [{ role: "assistant", content }] };
    expect(expectNative(firstAssistant, FORMATS.CLAUDE)).toBe(false);
    // find tak terpanggil bila current modelId sudah ada.
    const history = [{ userInputMessage: { content: "lama", modelId: "m1" } }];
    history.find = () => { throw new Error("find tak boleh dipanggil"); };
    const kiro = { conversationState: {
      history,
      currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
    } };
    expect(expectNative(kiro, FORMATS.KIRO)).toBe(true);
    // iterator tak terpanggil bila panjang turns di luar cap.
    const shortTurns = [{ role: "user", content: "tanya" }];
    shortTurns[Symbol.iterator] = function* () {
      yield { role: "user", content: "tanya" };
      yield { role: "assistant", content: "jawab" };
    };
    const bodyShort = { messages: [{ role: "user", content: "asli" }] };
    expect(expectNative(bodyShort, FORMATS.OPENAI, shortTurns)).toBe(false);
    expect(bodyShort.messages).toHaveLength(1);
  });

  // FIX2-1: seq.every Kiro (idempotensi SEP) juga method yang
  // dipanggil JS asli, hanya bila history.length >= seq.length
  // (short-circuit &&). Polusi every wajib fallback di titik itu,
  // dan tetap native bila every tak terpanggil.
  it("polusi Array.prototype.every Kiro: fallback true/false/throw, presisi history pendek/absent", () => {
    const kiroBody = (history) => ({ conversationState: {
      history,
      currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
    } });
    const mismatch = () => [
      { userInputMessage: { content: "lama", modelId: "m1" } },
      { assistantResponseMessage: { content: "balas" } },
    ];
    const exact = () => [
      { userInputMessage: { content: "tanya", modelId: "m1" } },
      { assistantResponseMessage: { content: "jawab" } },
    ];
    // every -> true: JS menganggap idempoten, false tanpa sisipan.
    const bodyTrue = kiroBody(mismatch());
    const outTrue = withProto("every", () => true,
      () => run(bodyTrue, FORMATS.KIRO));
    expect(outTrue).toEqual({ result: false, native: 0, fallback: 1 });
    expect(bodyTrue.conversationState.history).toHaveLength(2);
    // every -> false: JS menyisipkan duplikat walau exact.
    const bodyFalse = kiroBody(exact());
    const outFalse = withProto("every", () => false,
      () => run(bodyFalse, FORMATS.KIRO));
    expect(outFalse).toEqual({ result: true, native: 0, fallback: 1 });
    expect(bodyFalse.conversationState.history).toHaveLength(4);
    // every throw: JS catch -> false tanpa mutasi.
    const bodyThrow = kiroBody(mismatch());
    const outThrow = withProto("every",
      () => { throw new Error("every boom"); },
      () => run(bodyThrow, FORMATS.KIRO));
    expect(outThrow).toEqual({ result: false, native: 0, fallback: 1 });
    expect(bodyThrow.conversationState.history).toHaveLength(2);
    // Presisi: history lebih pendek dari seq -> every tak
    // terpanggil (short-circuit), polusi throw tetap native.
    const bodyShort = kiroBody([
      { userInputMessage: { content: "lama", modelId: "m1" } },
    ]);
    const outShort = withProto("every",
      () => { throw new Error("every tak boleh dipanggil"); },
      () => run(bodyShort, FORMATS.KIRO));
    expect(outShort).toEqual({ result: true, native: 1, fallback: 0 });
    expect(bodyShort.conversationState.history).toHaveLength(3);
    // Presisi: history absent -> history [] lebih pendek dari seq.
    const bodyAbsent = { conversationState: {
      currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
    } };
    const outAbsent = withProto("every",
      () => { throw new Error("every tak boleh dipanggil"); },
      () => run(bodyAbsent, FORMATS.KIRO));
    expect(outAbsent).toEqual({ result: true, native: 1, fallback: 0 });
    expect(bodyAbsent.conversationState.history).toHaveLength(2);
  });

  // FIX2-2: norm.map dipanggil JS asli SEKALI, native dua kali
  // (proyeksi + apply). Polusi map bergantian/throw di panggilan
  // kedua mengubah hasil native; asert intrinsik proto sebelum
  // chatSeq pertama -> fallback, JS memanggil map polusi sekali.
  it("polusi Array.prototype.map bergantian/throw panggilan-2: fallback, map JS sekali", () => {
    const intrinsicMap = Array.prototype.map;
    // Bergantian: panggilan-1 normal, panggilan-2 seq kosong.
    let calls = 0;
    const alternating = function (...args) {
      calls += 1;
      return calls === 1 ? intrinsicMap.apply(this, args) : [];
    };
    const bodyAlt = { messages: [{ role: "user", content: "asli" }] };
    const outAlt = withProto("map", alternating,
      () => run(bodyAlt, FORMATS.OPENAI));
    expect(outAlt).toEqual({ result: true, native: 0, fallback: 1 });
    expect(calls).toBe(1);
    expect(bodyAlt.messages).toHaveLength(3);
    expect(bodyAlt.messages[0].content).toBe("tanya");
    // Throw di panggilan-2 saja.
    calls = 0;
    const throwSecond = function (...args) {
      calls += 1;
      if (calls === 2) throw new Error("map panggilan-2");
      return intrinsicMap.apply(this, args);
    };
    const bodyThrow2 = { messages: [{ role: "user", content: "asli" }] };
    const outThrow2 = withProto("map", throwSecond,
      () => run(bodyThrow2, FORMATS.OPENAI));
    expect(outThrow2).toEqual({ result: true, native: 0, fallback: 1 });
    expect(calls).toBe(1);
    expect(bodyThrow2.messages).toHaveLength(3);
    // Throw selalu: JS catch false, map hanya sekali.
    calls = 0;
    const bodyThrow = { messages: [{ role: "user", content: "asli" }] };
    const outThrow = withProto("map", () => {
      calls += 1;
      throw new Error("map boom");
    }, () => run(bodyThrow, FORMATS.OPENAI));
    expect(outThrow).toEqual({ result: false, native: 0, fallback: 1 });
    expect(calls).toBe(1);
    expect(bodyThrow.messages).toHaveLength(1);
    // Kiro: map sesudah scan modelId, sebelum every.
    calls = 0;
    const bodyKiro = { conversationState: {
      history: [{ userInputMessage: { content: "lama", modelId: "m1" } }],
      currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
    } };
    const outKiro = withProto("map", alternating,
      () => run(bodyKiro, FORMATS.KIRO));
    expect(outKiro).toEqual({ result: true, native: 0, fallback: 1 });
    expect(calls).toBe(1);
    expect(bodyKiro.conversationState.history).toHaveLength(3);
    // Presisi: gerbang first gagal -> JS tidak memanggil map,
    // native none, counter 0.
    calls = 0;
    const gateFail = { messages: [{ role: "assistant", content: "x" }] };
    const outGate = withProto("map", () => {
      calls += 1;
      throw new Error("map tak boleh dipanggil");
    }, () => run(gateFail, FORMATS.CLAUDE));
    expect(outGate).toEqual({ result: false, native: 1, fallback: 0 });
    expect(calls).toBe(0);
    // Presisi: collection absent -> JS tidak memanggil map.
    const noColl = {};
    const outNoColl = withProto("map", () => {
      calls += 1;
      throw new Error("map tak boleh dipanggil");
    }, () => run(noColl, FORMATS.CLAUDE));
    expect(outNoColl).toEqual({ result: false, native: 1, fallback: 0 });
    expect(calls).toBe(0);
    // Presisi: Kiro cs/history tidak sah -> map tak terpanggil.
    const kiroBad = { conversationState: { history: "rusak" } };
    const outKiroBad = withProto("map", () => {
      calls += 1;
      throw new Error("map tak boleh dipanggil");
    }, () => run(kiroBad, FORMATS.KIRO));
    expect(outKiroBad).toEqual({ result: false, native: 1, fallback: 0 });
    expect(calls).toBe(0);
  });

  // FIX2-3: dispatch format native tidak boleh lewat
  // CHAT_FORMATS.includes (polusi Array.prototype.includes
  // mengubah label sah jadi asing / asing jadi sah).
  it("polusi Array.prototype.includes: dispatch format tetap switch, native jalan", () => {
    const bodyFalse = { messages: [{ role: "user", content: "asli" }] };
    const outFalse = withProto("includes", () => false,
      () => run(bodyFalse, FORMATS.OPENAI));
    expect(outFalse).toEqual({ result: true, native: 1, fallback: 0 });
    expect(bodyFalse.messages).toHaveLength(3);
    const bodyTrue = { messages: [{ role: "user", content: "asli" }] };
    const outTrue = withProto("includes", () => true,
      () => run(bodyTrue, "format-asing"));
    expect(outTrue).toEqual({ result: false, native: 1, fallback: 0 });
    expect(bodyTrue.messages).toHaveLength(1);
    const bodyThrow = { messages: [{ role: "user", content: "asli" }] };
    const outThrow = withProto("includes",
      () => { throw new Error("includes boom"); },
      () => run(bodyThrow, FORMATS.CLAUDE));
    expect(outThrow).toEqual({ result: true, native: 1, fallback: 0 });
    expect(bodyThrow.messages).toHaveLength(3);
  });

  // FIX2-4: arr.slice sameSeq melakukan ArraySpeciesCreate:
  // membaca arr.constructor lalu constructor[Symbol.species].
  // Own constructor hadir (bentuk apa pun) atau resolusi
  // species bukan intrinsik saat import -> fallback, tanpa
  // proyeksi memicu getter-nya (JS asli yang memicu sekali).
  it("slice species: own constructor getter throw Claude/Gemini fallback, getter JS sekali", () => {
    let gets = 0;
    const claude = { messages: [{ role: "user", content: [{ type: "text", text: "asli" }] }] };
    Object.defineProperty(claude.messages, "constructor", {
      configurable: true,
      get() { gets += 1; throw new Error("constructor getter"); },
    });
    expect(expectFallback(claude, FORMATS.CLAUDE)).toBe(false);
    expect(gets).toBe(1);
    expect(claude.messages).toHaveLength(1);

    gets = 0;
    const gemini = { contents: [{ role: "user", parts: [{ text: "asli" }] }] };
    Object.defineProperty(gemini.contents, "constructor", {
      configurable: true,
      get() { gets += 1; throw new Error("constructor getter"); },
    });
    expect(expectFallback(gemini, FORMATS.GEMINI)).toBe(false);
    expect(gets).toBe(1);
    expect(gemini.contents).toHaveLength(1);

    // Own constructor data jinak (= Array) pun fallback:
    // kehadiran own constructor saja sudah tidak layak.
    const benign = { messages: [{ role: "user", content: "asli" }] };
    benign.messages.constructor = Array;
    expect(expectFallback(benign, FORMATS.OPENAI)).toBe(true);
    expect(benign.messages).toHaveLength(3);

    // Presisi: gerbang first gagal -> slice tak terpanggil,
    // own constructor getter tidak dibaca, tetap native.
    gets = 0;
    const gateFail = { messages: [{ role: "assistant", content: "x" }] };
    Object.defineProperty(gateFail.messages, "constructor", {
      configurable: true,
      get() { gets += 1; throw new Error("constructor tak boleh dibaca"); },
    });
    expect(expectNative(gateFail, FORMATS.CLAUDE)).toBe(false);
    expect(gets).toBe(0);
  });

  it("slice/map species: Array[Symbol.species] getter throw + Array.prototype.constructor polusi fallback", () => {
    // Species getter throw di intrinsik Array: slice JS throw.
    let gets = 0;
    const speciesDesc = Object.getOwnPropertyDescriptor(Array, Symbol.species);
    Object.defineProperty(Array, Symbol.species, {
      configurable: true,
      get() { gets += 1; throw new Error("species getter"); },
    });
    let out;
    const bodySlice = { messages: [{ role: "user", content: "asli" }] };
    try {
      out = run(bodySlice, FORMATS.OPENAI);
    } finally {
      Object.defineProperty(Array, Symbol.species, speciesDesc);
    }
    expect(out).toEqual({ result: false, native: 0, fallback: 1 });
    // Map JS yang pertama kena species (sebelum slice): sekali.
    expect(gets).toBe(1);
    expect(bodySlice.messages).toHaveLength(1);

    // Array.prototype.constructor getter throw: resolusi
    // constructor slice/map bukan intrinsik -> fallback.
    gets = 0;
    const ctorDesc = Object.getOwnPropertyDescriptor(Array.prototype, "constructor");
    Object.defineProperty(Array.prototype, "constructor", {
      configurable: true,
      get() { gets += 1; throw new Error("proto constructor getter"); },
    });
    const bodyCtor = { messages: [{ role: "user", content: "asli" }] };
    try {
      out = run(bodyCtor, FORMATS.OPENAI);
    } finally {
      Object.defineProperty(Array.prototype, "constructor", ctorDesc);
    }
    expect(out).toEqual({ result: false, native: 0, fallback: 1 });
    expect(gets).toBe(1);
    expect(bodyCtor.messages).toHaveLength(1);

    // Array.prototype.constructor = konstruktor asing dengan
    // species throw: fallback, species JS sekali.
    gets = 0;
    function Evil() {}
    Object.defineProperty(Evil, Symbol.species, {
      configurable: true,
      get() { gets += 1; throw new Error("evil species"); },
    });
    const bodyEvil = { messages: [{ role: "user", content: "asli" }] };
    out = withProto("constructor", Evil, () => run(bodyEvil, FORMATS.OPENAI));
    expect(out).toEqual({ result: false, native: 0, fallback: 1 });
    expect(gets).toBe(1);
    expect(bodyEvil.messages).toHaveLength(1);

    // Proto bersih lagi: native jalan.
    const clean = { messages: [{ role: "user", content: "asli" }] };
    expect(expectNative(clean, FORMATS.OPENAI)).toBe(true);
  });
});

describe("REVISE P3a scan turns berhenti di penolak pertama", () => {
  // Turn ekor ber-getter: JS asli tidak pernah membacanya bila
  // penolak per-turn muncul lebih dulu -> native none, counter 0.
  function tailGetter(counter, role = "assistant") {
    const tail = {};
    Object.defineProperty(tail, "role", {
      enumerable: true,
      get() { counter.gets += 1; return role; },
    });
    Object.defineProperty(tail, "content", {
      enumerable: true,
      get() { counter.gets += 1; return "ekor"; },
    });
    return tail;
  }
  function expectNativeNone(script) {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    const body = { messages: [{ role: "user", content: "asli" }] };
    const before = chatScriptNativeStats();
    expect(injectChatScript(body, FORMATS.OPENAI, script)).toBe(false);
    expect(body.messages).toHaveLength(1);
    const after = chatScriptNativeStats();
    expect(after.native).toBe(before.native + 1);
    expect(after.fallback).toBe(before.fallback);
  }

  it("role asing / content kosong / content bukan string / turn null: ekor getter tak dibaca", () => {
    for (const bad of [
      { role: "system", content: "x" },
      { role: "user", content: "" },
      { role: "user", content: 42 },
      null,
    ]) {
      const counter = { gets: 0 };
      expectNativeNone([
        { role: "user", content: "tanya" },
        { role: "assistant", content: "jawab" },
        bad,
        tailGetter(counter),
      ]);
      expect(counter.gets).toBe(0);
    }
    // Penolak di turn pertama sekalipun.
    const counter = { gets: 0 };
    expectNativeNone([{ role: "tool", content: "x" }, tailGetter(counter)]);
    expect(counter.gets).toBe(0);
  });

  it("content >8000: ekor getter tak dibaca", () => {
    const counter = { gets: 0 };
    expectNativeNone([
      { role: "user", content: "x".repeat(8001) },
      { role: "assistant", content: "jawab" },
      tailGetter(counter),
    ]);
    expect(counter.gets).toBe(0);
  });

  it("total >64000: ekor getter tak dibaca", () => {
    const counter = { gets: 0 };
    const script = [];
    for (let i = 0; i < 9; i++) {
      script.push({
        role: i % 2 === 0 ? "user" : "assistant",
        content: "x".repeat(8000),
      });
    }
    // 8 turn pertama total tepat 64000 (lolos), turn ke-9 penolak.
    script.push(tailGetter(counter));
    expectNativeNone(script);
    expect(counter.gets).toBe(0);
  });

  it("alternasi/awal/akhir dinilai sesudah loop penuh: ekor getter tetap memicu fallback", () => {
    // Alternasi rusak tapi semua turn sah per-turn: JS memindai
    // seluruh turns dulu, getter ekor terbaca -> fallback sekali.
    for (const [script, tailRole] of [
      // Alternasi user-user.
      [[
        { role: "user", content: "tanya" },
        { role: "user", content: "tanya lagi" },
      ], "assistant"],
      // Awal assistant.
      [[
        { role: "assistant", content: "jawab" },
        { role: "user", content: "tanya" },
      ], "assistant"],
      // Akhir user (ekor getter berperan user).
      [[
        { role: "user", content: "tanya" },
        { role: "assistant", content: "jawab" },
      ], "user"],
    ]) {
      const counter = { gets: 0 };
      process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
      const body = { messages: [{ role: "user", content: "asli" }] };
      const before = chatScriptNativeStats();
      expect(injectChatScript(body, FORMATS.OPENAI,
        [...script, tailGetter(counter, tailRole)])).toBe(false);
      expect(body.messages).toHaveLength(1);
      const after = chatScriptNativeStats();
      expect(after.fallback).toBe(before.fallback + 1);
      expect(after.native).toBe(before.native);
      expect(counter.gets).toBeGreaterThan(0);
    }
  });
});

// FIX3 re-reviewer P2 kelas intrinsik: intrinsik yang DIPAKAI
// native ditangkap saat import (native code) dan tidak boleh
// terkonsumsi polusi; intrinsik yang DIPANGGIL JS asli
// (norm.push turn-valid pertama, Array.isArray sesudah body
// valid sebelum turns, JSON.stringify di titik sameSeq)
// diasert persis di titik panggil JS -> fallback sekali, polusi
// hanya dikonsumsi JS asli. Presisi: titik yang tak terpanggil
// JS (body/turns invalid, gerbang gagal, Kiro untuk sameSeq)
// tetap native dengan counter polusi 0.
describe("FIX3 intrinsik native vs JS-called", () => {
  const script = [
    { role: "user", content: "tanya" },
    { role: "assistant", content: "jawab" },
  ];
  // Referensi bersih untuk patch/restore di tes ini sendiri.
  const gopd = Object.getOwnPropertyDescriptor;
  const define = Object.defineProperty;
  function run(body, format, turnsArg = script) {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    const before = chatScriptNativeStats();
    const result = injectChatScript(body, format, turnsArg);
    const after = chatScriptNativeStats();
    return {
      result,
      native: after.native - before.native,
      fallback: after.fallback - before.fallback,
    };
  }
  function withPatched(obj, key, value, fn) {
    const original = gopd(obj, key);
    define(obj, key, {
      value, writable: true, enumerable: false, configurable: true,
    });
    try {
      return fn();
    } finally {
      define(obj, key, original);
    }
  }
  // Muat addon dulu dalam keadaan bersih: require internal
  // panggilan native pertama bisa mengonsumsi intrinsik
  // polusi (mis. Array.prototype.push) di luar jalur injector.
  function warm() {
    const body = { messages: [{ role: "user", content: "pemanasan" }] };
    expect(run(body, FORMATS.OPENAI).native).toBe(1);
  }
  // Throw di panggilan pertama saja, sesudahnya intrinsik:
  // membuktikan siapa yang mengonsumsi panggilan pertama.
  function throwFirst(intrinsic, counter) {
    return function (...args) {
      counter.calls += 1;
      if (counter.calls === 1) throw new Error("throw-first");
      return intrinsic.apply(this, args);
    };
  }

  it("push throw-first: fallback di turn-valid pertama, JS mengonsumsi sekali", () => {
    warm();
    const counter = { calls: 0 };
    const body = { messages: [{ role: "user", content: "asli" }] };
    const out = withPatched(Array.prototype, "push",
      throwFirst(Array.prototype.push, counter),
      () => run(body, FORMATS.OPENAI));
    // JS asli norm.push throw -> catch false, tanpa mutasi.
    expect(out).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(body.messages).toHaveLength(1);
    // Kiro pun push dulu sebelum cabang: tetap fallback.
    counter.calls = 0;
    const kiro = { conversationState: {
      currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
    } };
    const outKiro = withPatched(Array.prototype, "push",
      throwFirst(Array.prototype.push, counter),
      () => run(kiro, FORMATS.KIRO));
    expect(outKiro).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(kiro.conversationState.history).toBeUndefined();
  });

  it("push presisi: body/turns invalid tak terpanggil JS, tetap native counter 0", () => {
    warm();
    const counter = { calls: 0 };
    const patched = () => throwFirst(Array.prototype.push, counter);
    // Body bukan objek: JS berhenti sebelum turns/push.
    const outBody = withPatched(Array.prototype, "push", patched(),
      () => run(null, FORMATS.OPENAI));
    expect(outBody).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    // Turn pertama invalid: JS return sebelum push pertama.
    const body = { messages: [{ role: "user", content: "asli" }] };
    const outTurns = withPatched(Array.prototype, "push", patched(),
      () => run(body, FORMATS.OPENAI, [
        { role: "system", content: "x" },
        { role: "assistant", content: "y" },
      ]));
    expect(outTurns).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(body.messages).toHaveLength(1);
    // Panjang turns di luar cap: loop/push tak jalan.
    const outLen = withPatched(Array.prototype, "push", patched(),
      () => run(body, FORMATS.OPENAI, [{ role: "user", content: "x" }]));
    expect(outLen).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
  });

  it("Array.isArray throw-first/palsu: fallback sesudah body valid, JS sekali", () => {
    warm();
    const counter = { calls: 0 };
    const body = { messages: [{ role: "user", content: "asli" }] };
    const out = withPatched(Array, "isArray",
      throwFirst(Array.isArray, counter),
      () => run(body, FORMATS.OPENAI));
    expect(out).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(body.messages).toHaveLength(1);
    // isArray palsu selalu false: JS menolak turns di titik sama.
    counter.calls = 0;
    const bodyFake = { messages: [{ role: "user", content: "asli" }] };
    const outFake = withPatched(Array, "isArray", () => {
      counter.calls += 1;
      return false;
    }, () => run(bodyFake, FORMATS.OPENAI));
    expect(outFake).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(bodyFake.messages).toHaveLength(1);
    // Global Array diganti: resolusi JS asli ikut palsu.
    counter.calls = 0;
    const bodyGlobal = { messages: [{ role: "user", content: "asli" }] };
    const outGlobal = withPatched(globalThis, "Array", {
      isArray: () => { counter.calls += 1; throw new Error("fake Array"); },
    }, () => run(bodyGlobal, FORMATS.OPENAI));
    expect(outGlobal).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(bodyGlobal.messages).toHaveLength(1);
  });

  it("Array.isArray presisi: body invalid tak terpanggil, tetap native counter 0", () => {
    warm();
    const counter = { calls: 0 };
    const out = withPatched(Array, "isArray",
      throwFirst(Array.isArray, counter),
      () => run("bukan-body", FORMATS.OPENAI));
    expect(out).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    const outFn = withPatched(Array, "isArray",
      throwFirst(Array.isArray, counter),
      () => run(() => {}, FORMATS.OPENAI));
    expect(outFn).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
  });

  it("JSON.stringify throw-first di sameSeq: fallback, JS mengonsumsi sekali", () => {
    warm();
    const counter = { calls: 0 };
    const body = { messages: [{ role: "user", content: "asli" }] };
    const out = withPatched(JSON, "stringify",
      throwFirst(JSON.stringify, counter),
      () => run(body, FORMATS.OPENAI));
    expect(out).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(body.messages).toHaveLength(1);
    // Global JSON diganti: sameSeq JS membaca binding palsu.
    counter.calls = 0;
    const bodyGlobal = { messages: [{ role: "user", content: "asli" }] };
    const outGlobal = withPatched(globalThis, "JSON", {
      stringify: () => { counter.calls += 1; throw new Error("fake JSON"); },
      parse: JSON.parse,
    }, () => run(bodyGlobal, FORMATS.OPENAI));
    expect(outGlobal).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(bodyGlobal.messages).toHaveLength(1);
  });

  it("JSON.stringify presisi: gerbang gagal/Kiro/turns+body invalid tetap native counter 0", () => {
    warm();
    const counter = { calls: 0 };
    const patched = () => throwFirst(JSON.stringify, counter);
    // Gerbang next gagal: sameSeq tak terpanggil.
    const gateFail = { messages: [{ role: "assistant", content: "x" }] };
    const outGate = withPatched(JSON, "stringify", patched(),
      () => run(gateFail, FORMATS.OPENAI));
    expect(outGate).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    // Kiro tidak memakai sameSeq: sisipan native jalan.
    const kiro = { conversationState: {
      currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
    } };
    const outKiro = withPatched(JSON, "stringify", patched(),
      () => run(kiro, FORMATS.KIRO));
    expect(outKiro).toEqual({ result: true, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(kiro.conversationState.history).toHaveLength(2);
    // Turns invalid / body invalid: sameSeq jauh tak terpanggil.
    const body = { messages: [{ role: "user", content: "asli" }] };
    const outTurns = withPatched(JSON, "stringify", patched(),
      () => run(body, FORMATS.OPENAI, [
        { role: "assistant", content: "x" },
        { role: "assistant", content: "y" },
      ]));
    expect(outTurns).toEqual({ result: false, native: 1, fallback: 0 });
    const outBody = withPatched(JSON, "stringify", patched(),
      () => run(null, FORMATS.OPENAI));
    expect(outBody).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
  });

  it("Math.min palsu already: ternary native, tidak duplikat, counter 0", () => {
    warm();
    const counter = { calls: 0 };
    // Sudah terinjeksi persis + ekor asli: Math.min raksasa
    // membuat head native lama ikut ekor -> mismatch -> duplikat.
    const body = { messages: [
      { role: "user", content: "tanya" },
      { role: "assistant", content: "jawab" },
      { role: "user", content: "asli" },
    ] };
    const out = withPatched(Math, "min", () => {
      counter.calls += 1;
      return 999;
    }, () => run(body, FORMATS.OPENAI));
    expect(out).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(body.messages).toHaveLength(3);
    // Math.min throw pun tidak disentuh native.
    const bodyThrow = { messages: [{ role: "user", content: "asli" }] };
    const outThrow = withPatched(Math, "min", () => {
      counter.calls += 1;
      throw new Error("min boom");
    }, () => run(bodyThrow, FORMATS.OPENAI));
    expect(outThrow).toEqual({ result: true, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(bodyThrow.messages).toHaveLength(3);
  });

  it("JSON.parse palsu/throw envelope: intrinsik import, native jalan counter 0", () => {
    warm();
    const counter = { calls: 0 };
    const body = { messages: [{ role: "user", content: "asli" }] };
    const out = withPatched(JSON, "parse", () => {
      counter.calls += 1;
      return { result: { op: "none", result: false, createHistory: false } };
    }, () => run(body, FORMATS.OPENAI));
    expect(out).toEqual({ result: true, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(body.messages).toHaveLength(3);
    const bodyThrow = { messages: [{ role: "user", content: "asli" }] };
    const outThrow = withPatched(JSON, "parse", () => {
      counter.calls += 1;
      throw new Error("parse boom");
    }, () => run(bodyThrow, FORMATS.OPENAI));
    expect(outThrow).toEqual({ result: true, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(bodyThrow.messages).toHaveLength(3);
  });

  it("Object GOPD/GPO/keys + Set + types.isProxy polusi: intrinsik import native counter 0", async () => {
    const { types } = await import("node:util");
    warm();
    const counter = { calls: 0 };
    const boom = () => {
      counter.calls += 1;
      throw new Error("intrinsik polusi");
    };
    // GOPD throw: proyeksi+asert apply native tidak boleh
    // jadi false/fallback; JS asli tidak memanggil GOPD.
    const bodyGopd = { messages: [{ role: "user", content: "asli" }] };
    const outGopd = withPatched(Object, "getOwnPropertyDescriptor", boom,
      () => run(bodyGopd, FORMATS.OPENAI));
    expect(outGopd).toEqual({ result: true, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(bodyGopd.messages).toHaveLength(3);
    // GPO throw.
    const bodyGpo = { messages: [{ role: "user", content: "asli" }] };
    const outGpo = withPatched(Object, "getPrototypeOf", boom,
      () => run(bodyGpo, FORMATS.OPENAI));
    expect(outGpo).toEqual({ result: true, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(bodyGpo.messages).toHaveLength(3);
    // Object.keys throw: walkPlain head sameSeq.
    const bodyKeys = { messages: [
      { role: "user", content: "tanya" },
      { role: "assistant", content: "jawab" },
      { role: "user", content: "asli" },
    ] };
    const outKeys = withPatched(Object, "keys", boom,
      () => run(bodyKeys, FORMATS.OPENAI));
    expect(outKeys).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(bodyKeys.messages).toHaveLength(3);
    // Global Set palsu + Set.prototype.has throw: seen walkPlain.
    const bodySet = { messages: [
      { role: "user", content: "tanya" },
      { role: "assistant", content: "jawab" },
      { role: "user", content: "asli" },
    ] };
    const outSet = withPatched(globalThis, "Set", boom,
      () => run(bodySet, FORMATS.OPENAI));
    expect(outSet).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    const bodySetHas = { messages: [
      { role: "user", content: "tanya" },
      { role: "assistant", content: "jawab" },
      { role: "user", content: "asli" },
    ] };
    const outSetHas = withPatched(Set.prototype, "has", boom,
      () => run(bodySetHas, FORMATS.OPENAI));
    expect(outSetHas).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(bodySetHas.messages).toHaveLength(3);
    // types.isProxy palsu selalu true: tangkapan import menang.
    const bodyProxy = { messages: [{ role: "user", content: "asli" }] };
    const outProxy = withPatched(types, "isProxy", () => {
      counter.calls += 1;
      return true;
    }, () => run(bodyProxy, FORMATS.OPENAI));
    expect(outProxy).toEqual({ result: true, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(bodyProxy.messages).toHaveLength(3);
  });

  it("String startsWith/endsWith Kiro SEP: asert titik JS, presisi exact-match", () => {
    warm();
    const counter = { calls: 0 };
    const kiroBody = (firstContent) => ({ conversationState: {
      history: [
        { userInputMessage: { content: firstContent, modelId: "m1" } },
        { assistantResponseMessage: { content: "jawab" } },
      ],
      currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
    } });
    // Suffix SEP: JS memanggil startsWith (false) lalu
    // endsWith (true) -> idempoten false. startsWith
    // throw-first wajib fallback, JS mengonsumsi sekali.
    const bodySuffix = kiroBody("PROMPT\n\ntanya");
    const outSuffix = withPatched(String.prototype, "startsWith",
      throwFirst(String.prototype.startsWith, counter),
      () => run(bodySuffix, FORMATS.KIRO));
    expect(outSuffix).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(bodySuffix.conversationState.history).toHaveLength(2);
    // Exact match: short-circuit JS, startsWith tak terpanggil.
    counter.calls = 0;
    const bodyExact = kiroBody("tanya");
    const outExact = withPatched(String.prototype, "startsWith",
      throwFirst(String.prototype.startsWith, counter),
      () => run(bodyExact, FORMATS.KIRO));
    expect(outExact).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(bodyExact.conversationState.history).toHaveLength(2);
  });

  it("asert apply throw native-only: fallback JS sekali, bukan false tanpa fallback", async () => {
    // Addon palsu mempolusi Array.prototype.map SESUDAH
    // proyeksi (asert map proyeksi bersih) lalu mengembalikan
    // plan insert sah: asert map di applyChatPlan throw.
    // Itu kegagalan native-only sebelum mutasi -> wajib
    // fallback JS asli sekali (map polusi dikonsumsi JS),
    // bukan return false native tanpa fallback.
    const { execFileSync } = await import("node:child_process");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "yur-chatscript-fix3-"));
    const root = new URL("../../", import.meta.url).pathname;
    const fake = join(dir, "fake-pollute-map.js");
    writeFileSync(fake, `
      module.exports = {
        hello: () => "hello from yur-native",
        chatScriptPlan: () => {
          globalThis.__mapCalls = 0;
          Array.prototype.map = function () {
            globalThis.__mapCalls += 1;
            throw new Error("map polusi addon");
          };
          return JSON.stringify({ result: {
            op: "insert", result: true, collection: "messages",
            index: 0, createHistory: false,
          } });
        },
      };`);
    const scriptPath = join(dir, "run.mjs");
    writeFileSync(scriptPath, `
      const { injectChatScript } = await import(${JSON.stringify(join(root, "open-sse/rtk/systemInject.js"))});
      const { chatScriptNativeStats } = await import(${JSON.stringify(join(root, "open-sse/rtk/systemInjectNative.js"))});
      const body = { messages: [{ role: "user", content: "asli" }] };
      const result = injectChatScript(body, "openai", [
        { role: "user", content: "tanya" }, { role: "assistant", content: "jawab" },
      ]);
      console.log(JSON.stringify({
        result, body, stats: chatScriptNativeStats(),
        mapCalls: globalThis.__mapCalls,
      }));
    `);
    const out = JSON.parse(execFileSync(process.execPath, [scriptPath], {
      env: {
        ...process.env, YUR_NATIVE_CHAT_SCRIPT: "1", YUR_NATIVE_PATH: fake,
      },
      encoding: "utf8",
    }).trim().split("\n").pop());
    // JS asli: norm.push lolos, norm.map throw -> false.
    expect(out.result).toBe(false);
    expect(out.body.messages).toHaveLength(1);
    expect(out.stats).toEqual({ native: 0, fallback: 1 });
    expect(out.mapCalls).toBe(1);
  }, 60000);
});

// FIX4 re-reviewer P2 toJSON implisit + P3 Buffer.byteLength:
// JSON.stringify tangkapan import tetap lookup toJSON lewat
// prototipe. Serialisasi proyeksi wajib tanpa toJSON (manual),
// alreadyInjected wajib asert descriptor toJSON
// Object/Array.prototype persis di titik sameSeq JS, dan own
// toJSON elemen head (termasuk non-enumerable/getter/nested)
// wajib fallback di walkPlain. Presisi: gerbang gagal / Kiro /
// turns+body invalid tidak pernah stringify di JS, jadi tetap
// native dengan counter toJSON 0. Buffer.byteLength polusi
// sebelum import (identitas tangkapan, bukan native code)
// throw/nilai sampah wajib fallback, bukan lolos keluar
// injectChatScript (caller tanpa try) atau lolos cap.
describe("FIX4 toJSON implisit + Buffer.byteLength", () => {
  const script = [
    { role: "user", content: "tanya" },
    { role: "assistant", content: "jawab" },
  ];
  const define = Object.defineProperty;
  function run(body, format, turnsArg = script) {
    process.env.YUR_NATIVE_CHAT_SCRIPT = "1";
    const before = chatScriptNativeStats();
    const result = injectChatScript(body, format, turnsArg);
    const after = chatScriptNativeStats();
    return {
      result,
      native: after.native - before.native,
      fallback: after.fallback - before.fallback,
    };
  }
  // Tambah properti yang aslinya absent (toJSON proto), hapus
  // sesudahnya supaya prototipe kembali persis semula.
  function withAdded(obj, key, descriptor, fn) {
    define(obj, key, { configurable: true, enumerable: false, ...descriptor });
    try {
      return fn();
    } finally {
      delete obj[key];
    }
  }
  function warm() {
    const body = { messages: [{ role: "user", content: "pemanasan" }] };
    expect(run(body, FORMATS.OPENAI).native).toBe(1);
  }

  it("Object.prototype.toJSON pengubah proyeksi: fallback sameSeq, JS insert, native counter 0", () => {
    warm();
    const counter = { calls: 0 };
    const body = { messages: [{ role: "user", content: "asli" }] };
    const out = withAdded(Object.prototype, "toJSON", {
      writable: true,
      value: function (key) {
        counter.calls += 1;
        // Pengubah proyeksi: turns->{t:length} membuat plan
        // Rust lama none tanpa insert (native, bukan fallback).
        if (key === "turns") return { t: "length" };
        return this;
      },
    }, () => run(body, FORMATS.OPENAI));
    // JS asli sameSeq: stringify slice (array+1 elemen) +
    // stringify seq (array+2 elemen) = 5 panggilan toJSON,
    // semuanya oleh JS sesudah fallback; native 0.
    expect(out).toEqual({ result: true, native: 0, fallback: 1 });
    expect(counter.calls).toBe(5);
    expect(body.messages).toHaveLength(3);
  });

  it("Array.prototype.toJSON throw-first: fallback, JS mengonsumsi sekali, false tanpa mutasi", () => {
    warm();
    const counter = { calls: 0 };
    const body = { messages: [{ role: "user", content: "asli" }] };
    const out = withAdded(Array.prototype, "toJSON", {
      writable: true,
      value: function () {
        counter.calls += 1;
        if (counter.calls === 1) throw new Error("toJSON throw-first");
        return this;
      },
    }, () => run(body, FORMATS.OPENAI));
    // JS asli saja: sameSeq stringify slice throw -> catch
    // false tanpa mutasi. Native lama mengonsumsi throw itu
    // di alreadyInjected lalu fallback JS insert true.
    expect(out).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(body.messages).toHaveLength(1);
    // Getter toJSON di Object.prototype throw-first: asert
    // descriptor-only tidak memicu getter native; JS asli
    // stringify slice memicunya sekali -> false tanpa mutasi.
    counter.calls = 0;
    const bodyGetter = { messages: [{ role: "user", content: "asli" }] };
    const outGetter = withAdded(Object.prototype, "toJSON", {
      get() {
        counter.calls += 1;
        if (counter.calls === 1) throw new Error("proto toJSON getter");
        return undefined;
      },
    }, () => run(bodyGetter, FORMATS.OPENAI));
    expect(outGetter).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(bodyGetter.messages).toHaveLength(1);
  });

  it("toJSON proto presisi: gerbang gagal/Kiro/turns+body invalid tetap native counter 0", () => {
    warm();
    const counter = { calls: 0 };
    const transformer = function (key) {
      counter.calls += 1;
      if (key === "turns") return { t: "length" };
      return this;
    };
    const patchBoth = (fn) => withAdded(Object.prototype, "toJSON",
      { writable: true, value: transformer },
      () => withAdded(Array.prototype, "toJSON",
        { writable: true, value: transformer }, fn));
    // Gerbang next gagal: JS tidak pernah stringify.
    const gateFail = { messages: [{ role: "assistant", content: "x" }] };
    const outGate = patchBoth(() => run(gateFail, FORMATS.OPENAI));
    expect(outGate).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(gateFail.messages).toHaveLength(1);
    // Kiro tidak memakai sameSeq: sisipan native jalan.
    const kiro = { conversationState: {
      currentMessage: { userInputMessage: { content: "asli", modelId: "m1" } },
    } };
    const outKiro = patchBoth(() => run(kiro, FORMATS.KIRO));
    expect(outKiro).toEqual({ result: true, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(kiro.conversationState.history).toHaveLength(2);
    // Turns invalid / body invalid: sameSeq jauh tak terpanggil.
    const body = { messages: [{ role: "user", content: "asli" }] };
    const outTurns = patchBoth(() => run(body, FORMATS.OPENAI, [
      { role: "assistant", content: "x" },
      { role: "assistant", content: "y" },
    ]));
    expect(outTurns).toEqual({ result: false, native: 1, fallback: 0 });
    const outBody = patchBoth(() => run(null, FORMATS.OPENAI));
    expect(outBody).toEqual({ result: false, native: 1, fallback: 0 });
    expect(counter.calls).toBe(0);
    expect(body.messages).toHaveLength(1);
  });

  it("own toJSON elemen head non-enumerable: throw-first/pengubah/getter/nested fallback JS sekali", () => {
    warm();
    // Throw-first non-enumerable: walkPlain lama melewatkannya,
    // stringify native mengonsumsi throw lalu fallback insert.
    const counter = { calls: 0 };
    const headThrow = { role: "user", content: "asli" };
    define(headThrow, "toJSON", {
      configurable: true, enumerable: false, writable: true,
      value: function () {
        counter.calls += 1;
        if (counter.calls === 1) throw new Error("own toJSON throw-first");
        return this;
      },
    });
    const bodyThrow = { messages: [headThrow] };
    const outThrow = run(bodyThrow, FORMATS.OPENAI);
    expect(outThrow).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(bodyThrow.messages).toHaveLength(1);
    // Pengubah non-enumerable pada head yang sudah terinjeksi:
    // JS sameSeq mismatch -> insert duplikat lewat fallback.
    counter.calls = 0;
    const headChange = { role: "user", content: "tanya" };
    define(headChange, "toJSON", {
      configurable: true, enumerable: false, writable: true,
      value: function () {
        counter.calls += 1;
        return { role: "user", content: "beda" };
      },
    });
    const bodyChange = { messages: [
      headChange,
      { role: "assistant", content: "jawab" },
      { role: "user", content: "asli" },
    ] };
    const outChange = run(bodyChange, FORMATS.OPENAI);
    expect(outChange).toEqual({ result: true, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(bodyChange.messages).toHaveLength(5);
    // Getter toJSON non-enumerable throw-first.
    counter.calls = 0;
    const headGetter = { role: "user", content: "asli" };
    define(headGetter, "toJSON", {
      configurable: true, enumerable: false,
      get() {
        counter.calls += 1;
        if (counter.calls === 1) throw new Error("toJSON getter throw-first");
        return undefined;
      },
    });
    const bodyGetter = { messages: [headGetter] };
    const outGetter = run(bodyGetter, FORMATS.OPENAI);
    expect(outGetter).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(bodyGetter.messages).toHaveLength(1);
    // Own toJSON nested di dalam elemen head.
    counter.calls = 0;
    const nested = { x: 1 };
    define(nested, "toJSON", {
      configurable: true, enumerable: false, writable: true,
      value: function () {
        counter.calls += 1;
        if (counter.calls === 1) throw new Error("nested toJSON throw-first");
        return this;
      },
    });
    const bodyNested = { messages: [{ role: "user", content: "asli", extra: nested }] };
    const outNested = run(bodyNested, FORMATS.OPENAI);
    expect(outNested).toEqual({ result: false, native: 0, fallback: 1 });
    expect(counter.calls).toBe(1);
    expect(bodyNested.messages).toHaveLength(1);
  });

  it("Buffer.byteLength polusi sebelum import throw/sampah: fallback chat+system, tidak lolos keluar", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "yur-chatscript-fix4-"));
    const root = new URL("../../", import.meta.url).pathname;
    const scriptPath = join(dir, "run.mjs");
    // Patch SEBELUM import modul native: tangkapan identitas
    // Buffer.byteLength di import menangkap fungsi polusi ini.
    writeFileSync(scriptPath, `
      const mode = process.env.FIX4_MODE;
      let calls = 0;
      Buffer.byteLength = () => {
        calls += 1;
        if (mode === "throw") throw new Error("byteLength polusi");
        if (mode === "string") return "0";
        if (mode === "nan") return NaN;
        if (mode === "zero") return 0;
        if (mode === "negative") return -1;
        if (mode === "huge") return Number.MAX_SAFE_INTEGER;
        return 0;
      };
      const { injectChatScript, injectSystemPrompt } =
        await import(${JSON.stringify(join(root, "open-sse/rtk/systemInject.js"))});
      const native = await import(${JSON.stringify(join(root, "open-sse/rtk/systemInjectNative.js"))});
      const chatBody = { messages: [{ role: "user", content: "asli" }] };
      const chatResult = injectChatScript(chatBody, "openai", [
        { role: "user", content: "tanya" }, { role: "assistant", content: "jawab" },
      ]);
      const sysBody = { messages: [{ role: "user", content: "hi" }] };
      injectSystemPrompt(sysBody, "openai", "PROMPT_FIX4");
      console.log(JSON.stringify({
        chatResult,
        chatLen: chatBody.messages.length,
        chatStats: native.chatScriptNativeStats(),
        sysFirst: sysBody.messages[0],
        sysStats: native.systemInjectNativeStats(),
        calls,
      }));
    `);
    for (const mode of ["throw", "string", "nan", "zero", "negative", "huge"]) {
      const out = JSON.parse(execFileSync(process.execPath, [scriptPath], {
        env: {
          ...process.env,
          YUR_NATIVE_CHAT_SCRIPT: "1",
          YUR_NATIVE_SYSTEM_INJECT: "1",
          FIX4_MODE: mode,
        },
        encoding: "utf8",
      }).trim().split("\n").pop());
      // Fallback JS asli sekali di kedua titik: hasil identik
      // JS, tidak ada throw yang lolos keluar injector.
      expect(out.chatResult, mode).toBe(true);
      expect(out.chatLen, mode).toBe(3);
      expect(out.chatStats, mode).toEqual({ native: 0, fallback: 1 });
      expect(out.sysFirst, mode).toEqual({ role: "system", content: "PROMPT_FIX4" });
      expect(out.sysStats, mode).toEqual({ native: 0, fallback: 1 });
      expect(out.calls, mode).toBeGreaterThan(0);
    }
  }, 120000);
});

describe("fuzz + bench gate", () => {
  it("fuzz differential subprocess mismatch 0, native semua", async () => {
    const { execFileSync } = await import("node:child_process");
    const { join } = await import("node:path");
    const root = new URL("../../", import.meta.url).pathname;
    const out = execFileSync(process.execPath,
      [join(root, "scripts/fuzz-chat-script.mjs"), "3000"],
      { encoding: "utf8", timeout: 120000 });
    expect(out).toContain("mismatch 0");
    expect(out).toContain("native 3000, fallback 0");
  }, 120000);

  it("bench nol ukuran gate: kesimpulan non-gate, bukan lulus", async () => {
    const { execFileSync } = await import("node:child_process");
    const { join } = await import("node:path");
    const root = new URL("../../", import.meta.url).pathname;
    const out = execFileSync(process.execPath,
      [join(root, "scripts/bench-chat-script.mjs"), "0.001"],
      { encoding: "utf8", timeout: 60000 });
    expect(out).toContain("non-gate");
    expect(out).not.toContain("lulus gate");
    expect(out).toMatch(/kesimpulan:.*non-gate/);
  }, 60000);
});
