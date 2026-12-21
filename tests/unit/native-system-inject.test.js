import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { injectSystemPrompt } from "../../open-sse/rtk/systemInject.js";
import {
  isSystemInjectNative,
  projectSystemInject,
  systemInjectNativeStats,
  systemInjectPlanJson,
} from "../../open-sse/rtk/systemInjectNative.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const P = "NATIVE_INJECT_PROMPT";
const golden = JSON.parse(readFileSync(
  new URL("../../rust/yur-native/fixtures/system-inject-golden.json", import.meta.url),
  "utf8",
));

afterEach(() => {
  delete process.env.YUR_NATIVE_SYSTEM_INJECT;
});

function refsOf(body) {
  return {
    body,
    messages: body.messages,
    firstMessage: Array.isArray(body.messages) ? body.messages[0] : undefined,
    input: body.input,
    system: body.system,
    request: body.request,
    parts: body.systemInstruction?.parts,
    history: body.conversationState?.history,
  };
}

describe("native system-inject tracer", () => {
  it("flag =1 persis memakai plan Rust dan hasil identik JS", () => {
    const off = { messages: [{ role: "system", content: "hello" }, { role: "user", content: "hi" }] };
    injectSystemPrompt(off, FORMATS.OPENAI, P);
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    expect(isSystemInjectNative()).toBe(true);
    const before = systemInjectNativeStats();
    const on = { messages: [{ role: "system", content: "hello" }, { role: "user", content: "hi" }] };
    const msgRef = on.messages[0];
    injectSystemPrompt(on, FORMATS.OPENAI, P);
    expect(JSON.stringify(on)).toBe(JSON.stringify(off));
    expect(on.messages[0]).toBe(msgRef);
    const after = systemInjectNativeStats();
    expect(after.native).toBe(before.native + 1);
    expect(after.fallback).toBe(before.fallback);
  });

  it("flag selain 1 persis tetap JS", () => {
    for (const v of ["0", "true", " 1", "1 ", ""]) {
      process.env.YUR_NATIVE_SYSTEM_INJECT = v;
      const before = systemInjectNativeStats();
      const body = { messages: [{ role: "user", content: "hi" }] };
      injectSystemPrompt(body, FORMATS.OPENAI, P);
      expect(body.messages[0]).toEqual({ role: "system", content: P });
      expect(systemInjectNativeStats().native).toBe(before.native);
    }
  });
});

describe("golden differential flag on/off", () => {
  it(`replay ${golden.count} kasus: JSON identik expected, identitas utuh, native jalan`, () => {
    expect(golden.count).toBeGreaterThanOrEqual(200);
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    expect(isSystemInjectNative()).toBe(true);
    const before = systemInjectNativeStats();
    for (const c of golden.cases) {
      const on = JSON.parse(JSON.stringify(c.body));
      const refs = refsOf(on);
      injectSystemPrompt(on, c.format, c.prompt, {
        position: c.position,
        createInstructions: c.createInstructions,
      });
      expect(JSON.stringify(on), c.name).toBe(JSON.stringify(c.expected));
      const after = refsOf(on);
      for (const key of Object.keys(refs)) {
        if (key === "firstMessage") continue; // unshift menggeser indeks
        if (refs[key] !== undefined && typeof refs[key] === "object" && refs[key] !== null) {
          expect(after[key], `${c.name} identitas ${key}`).toBe(refs[key]);
        }
      }
      if (refs.firstMessage && typeof refs.firstMessage === "object") {
        expect(on.messages.includes(refs.firstMessage), `${c.name} identitas firstMessage`).toBe(true);
      }
    }
    const after = systemInjectNativeStats();
    // Semua kasus golden layak proyeksi: semuanya dijawab Rust.
    expect(after.native - before.native).toBe(golden.count);
    expect(after.fallback - before.fallback).toBe(0);
  });

  it("flag mati: hasil sama dengan expected golden (JS asli)", () => {
    for (const c of golden.cases) {
      const off = JSON.parse(JSON.stringify(c.body));
      injectSystemPrompt(off, c.format, c.prompt, {
        position: c.position,
        createInstructions: c.createInstructions,
      });
      expect(JSON.stringify(off), c.name).toBe(JSON.stringify(c.expected));
    }
  });

  it("idempoten dua kali native", () => {
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    const body = { messages: [{ role: "system", content: "hello" }] };
    injectSystemPrompt(body, FORMATS.OPENAI, P);
    injectSystemPrompt(body, FORMATS.OPENAI, P);
    expect(body.messages[0].content).toBe(`hello\n\n${P}`);
  });
});

describe("fallback matrix (flag nyala, JS asli sekali, hasil identik)", () => {
  function expectFallback(body, format, prompt, options) {
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    const before = systemInjectNativeStats();
    injectSystemPrompt(body, format, prompt, options);
    const after = systemInjectNativeStats();
    expect(after.fallback).toBe(before.fallback + 1);
    expect(after.native).toBe(before.native);
    return body;
  }

  it("getter di field yang dibaca", () => {
    let gets = 0;
    const body = {};
    Object.defineProperty(body, "messages", {
      enumerable: true,
      get() { gets += 1; return this._m || (this._m = [{ role: "system", content: "hello" }]); },
    });
    expectFallback(body, FORMATS.OPENAI, P);
    expect(body.messages[0].content).toBe(`hello\n\n${P}`);
    expect(gets).toBeGreaterThan(0);
  });

  it("proxy body dan proxy messages", () => {
    const proxied = new Proxy({ messages: [{ role: "user", content: "hi" }] }, {});
    expectFallback(proxied, FORMATS.OPENAI, P);
    expect(proxied.messages[0]).toEqual({ role: "system", content: P });
    const inner = { messages: new Proxy([{ role: "system", content: "hello" }], {}) };
    expectFallback(inner, FORMATS.OPENAI, P);
    expect(inner.messages[0].content).toBe(`hello\n\n${P}`);
  });

  it("lone surrogate di prompt / content terpilih; format asing tag saja", () => {
    const a = { messages: [{ role: "system", content: "hello" }] };
    expectFallback(a, FORMATS.OPENAI, "rusak \uD800 prompt");
    expect(a.messages[0].content).toBe("hello\n\nrusak \uD800 prompt");
    const b = { messages: [{ role: "system", content: "hello \uDC00" }] };
    expectFallback(b, FORMATS.OPENAI, P);
    expect(b.messages[0].content).toBe(`hello \uDC00\n\n${P}`);
    // Format hanya di-sniff sebagai enum label dikenal (REVISE P2):
    // nilai asing/lone-surrogate tidak menyeberang, native jalan.
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    const c = { messages: [{ role: "system", content: "hello" }] };
    const beforeC = systemInjectNativeStats();
    injectSystemPrompt(c, "openai\uD800", P);
    expect(c.messages[0].content).toBe(`hello\n\n${P}`);
    expect(systemInjectNativeStats().native).toBe(beforeC.native + 1);
  });

  it("objek non-polos (class instance)", () => {
    class Body { constructor() { this.messages = [{ role: "system", content: "hello" }]; } }
    const body = new Body();
    expectFallback(body, FORMATS.OPENAI, P);
    expect(body.messages[0].content).toBe(`hello\n\n${P}`);
  });

  it("cap items 10000: lewat fallback, pas native", () => {
    const mk = (n) => ({ messages: Array.from({ length: n }, () => ({ role: "user", content: "hi" })) });
    const over = mk(10001);
    expectFallback(over, FORMATS.OPENAI, P);
    expect(over.messages[0]).toEqual({ role: "system", content: P });
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    const before = systemInjectNativeStats();
    const exact = mk(10000);
    injectSystemPrompt(exact, FORMATS.OPENAI, P);
    expect(exact.messages[0]).toEqual({ role: "system", content: P });
    expect(systemInjectNativeStats().native).toBe(before.native + 1);
  });

  it("cap proyeksi 1MiB: lewat fallback", () => {
    const body = { messages: [{ role: "system", content: "x".repeat(1024 * 1024) }] };
    expectFallback(body, FORMATS.OPENAI, P);
    expect(body.messages[0].content.endsWith(`\n\n${P}`)).toBe(true);
    expect(projectSystemInject(body, "openai", P, "append", false)).toBeNull();
  });

  it("prompt non-string / body bukan objek", () => {
    const a = { messages: [{ role: "system", content: "hello" }] };
    expectFallback(a, FORMATS.OPENAI, 42);
    expect(a.messages[0].content).toBe("hello\n\n42");
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    expect(() => injectSystemPrompt(null, FORMATS.OPENAI, P)).not.toThrow();
    expect(() => injectSystemPrompt("str", FORMATS.OPENAI, P)).not.toThrow();
    expect(() => injectSystemPrompt(() => {}, FORMATS.OPENAI, P)).not.toThrow();
    expect(() => injectSystemPrompt({ messages: [] }, FORMATS.OPENAI, "")).not.toThrow();
  });

  it("envelope rusak dari addon = null (fallback di tryNativeInject)", () => {
    expect(systemInjectPlanJson("{}")).toBeNull();
    expect(systemInjectPlanJson("bukan json")).toBeNull();
  });

  it("polusi Array.prototype.includes: tag format proyeksi tetap switch", () => {
    const original = Object.getOwnPropertyDescriptor(Array.prototype, "includes");
    Object.defineProperty(Array.prototype, "includes", {
      value: () => false, writable: true, enumerable: false, configurable: true,
    });
    try {
      const proj = projectSystemInject(
        { system: "sys" }, FORMATS.CLAUDE, P, undefined, false);
      expect(proj.format).toBe("claude");
    } finally {
      Object.defineProperty(Array.prototype, "includes", original);
    }
  });

  it("addon hilang / throw / envelope sampah: subprocess fallback JS sekali", () => {
    const dir = mkdtempSync(join(tmpdir(), "yur-sysinject-"));
    const script = join(dir, "run.mjs");
    const root = new URL("../../", import.meta.url).pathname;
    writeFileSync(script, `
      const { injectSystemPrompt } = await import(${JSON.stringify(join(root, "open-sse/rtk/systemInject.js"))});
      const { systemInjectNativeStats } = await import(${JSON.stringify(join(root, "open-sse/rtk/systemInjectNative.js"))});
      const body = { messages: [{ role: "system", content: "hello" }] };
      injectSystemPrompt(body, "openai", "PROMPT_X");
      console.log(JSON.stringify({ body, stats: systemInjectNativeStats() }));
    `);
    const run = (extraEnv) => JSON.parse(execFileSync(process.execPath, [script], {
      env: { ...process.env, YUR_NATIVE_SYSTEM_INJECT: "1", ...extraEnv },
      encoding: "utf8",
    }).trim().split("\n").pop());

    const missing = run({ YUR_NATIVE_PATH: join(dir, "tidak-ada.node") });
    expect(missing.body.messages[0].content).toBe("hello\n\nPROMPT_X");
    expect(missing.stats).toEqual({ native: 0, fallback: 1 });

    const fakeThrow = join(dir, "fake-throw.js");
    writeFileSync(fakeThrow, `module.exports = { hello: () => "hello from yur-native", systemInjectPlan: () => { throw new Error("boom"); } };`);
    const thrown = run({ YUR_NATIVE_PATH: fakeThrow });
    expect(thrown.body.messages[0].content).toBe("hello\n\nPROMPT_X");
    expect(thrown.stats).toEqual({ native: 0, fallback: 1 });

    const fakeGarbage = join(dir, "fake-garbage.js");
    writeFileSync(fakeGarbage, `module.exports = { hello: () => "hello from yur-native", systemInjectPlan: () => JSON.stringify({ result: { op: "op-asing" } }) };`);
    const garbage = run({ YUR_NATIVE_PATH: fakeGarbage });
    expect(garbage.body.messages[0].content).toBe("hello\n\nPROMPT_X");
    expect(garbage.stats).toEqual({ native: 0, fallback: 1 });

    // Selaras chat-script P3b: "error" hadir bentuk apa pun
    // (bukan hanya string) = envelope rusak -> fallback, walau
    // result tampak sah. Plan none palsu tidak boleh menelan
    // injeksi JS asli.
    const fakeErrorNonString = join(dir, "fake-error-nonstring.js");
    writeFileSync(fakeErrorNonString, `module.exports = { hello: () => "hello from yur-native", systemInjectPlan: () => JSON.stringify({ error: JSON.parse(process.env.FAKE_ERROR_JSON), result: { op: "none" } }) };`);
    for (const fakeErrorJson of ["42", "null", "true", "{}", "[]"]) {
      const out = run({
        YUR_NATIVE_PATH: fakeErrorNonString,
        FAKE_ERROR_JSON: fakeErrorJson,
      });
      expect(out.body.messages[0].content, fakeErrorJson).toBe("hello\n\nPROMPT_X");
      expect(out.stats, fakeErrorJson).toEqual({ native: 0, fallback: 1 });
    }
  }, 60000);
});

describe("apply throw fail-open tanpa fallback ganda", () => {
  it("frozen body / frozen array / sealed content", () => {
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    const cases = [
      Object.freeze({ instructions: "inst" }),
      { messages: Object.freeze([{ role: "user", content: "hi" }]) },
      { messages: [{ role: "system", content: Object.seal([{ type: "text", text: "a" }]) }] },
      { system: Object.freeze([{ type: "text", text: "a" }]), messages: [] },
    ];
    const formats = [FORMATS.OPENAI, FORMATS.OPENAI, FORMATS.OPENAI, FORMATS.CLAUDE];
    cases.forEach((body, i) => {
      const snapshot = JSON.stringify(body);
      const before = systemInjectNativeStats();
      expect(() => injectSystemPrompt(body, formats[i], P)).not.toThrow();
      expect(JSON.stringify(body)).toBe(snapshot);
      const after = systemInjectNativeStats();
      expect(after.native).toBe(before.native + 1);
      expect(after.fallback).toBe(before.fallback);
    });
  });

  it("options null tetap throw seperti asal (on dan off)", () => {
    expect(() => injectSystemPrompt({ messages: [] }, FORMATS.OPENAI, P, null)).toThrow();
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    expect(() => injectSystemPrompt({ messages: [] }, FORMATS.OPENAI, P, null)).toThrow();
  });
});

describe("REVISE P2 proyeksi sadar-dispatch: nilai tak terpakai tidak menyeberang", () => {
  const projJson = (body, format, opts = {}) => {
    const pr = projectSystemInject(body, format, opts.prompt ?? P,
      opts.position ?? "append", opts.createInstructions ?? false);
    expect(pr, "proyeksi harus layak (native, bukan fallback)").not.toBeNull();
    return JSON.stringify(pr);
  };

  it("input string: tag saja, nilai tidak menyeberang", () => {
    const s = projJson({ input: "RAHASIA_INPUT_STRING" }, "openai", { createInstructions: true });
    expect(s).not.toContain("RAHASIA_INPUT_STRING");
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    const before = systemInjectNativeStats();
    const body = { input: "halo" };
    injectSystemPrompt(body, "openai", P, { createInstructions: true });
    expect(body.instructions).toBe(P);
    expect(systemInjectNativeStats().native).toBe(before.native + 1);
  });

  it("kiro: content hanya target pertama, current tidak dibaca", () => {
    const s = projJson({ conversationState: {
      history: [
        { userInputMessage: { content: "TARGET1" } },
        { userInputMessage: { content: "RAHASIA_KIRO2" } },
      ],
      currentMessage: { userInputMessage: { content: "RAHASIA_KIRO_CUR" } },
    } }, "kiro");
    expect(s).toContain("TARGET1");
    expect(s).not.toContain("RAHASIA_KIRO2");
    expect(s).not.toContain("RAHASIA_KIRO_CUR");
    // Getter currentMessage tidak disentuh bila target history ada.
    const cs = { history: [{ userInputMessage: { content: "hi" } }] };
    Object.defineProperty(cs, "currentMessage", { enumerable: true, get() { throw new Error("tidak boleh dibaca"); } });
    expect(projJson({ conversationState: cs }, "kiro")).toContain("hi");
  });

  it("claude/gemini/instructions/messages/input: content hanya cabang terpilih", () => {
    expect(projJson({
      system: "sys", messages: [{ role: "system", content: "RAHASIA_MSG" }],
      input: [{ type: "message", role: "system", content: "RAHASIA_IN" }],
      systemInstruction: { parts: [{ text: "RAHASIA_GEM" }] },
    }, "claude")).not.toContain("RAHASIA_");
    expect(projJson({
      system_instruction: { parts: [{ text: "SNAKE" }] },
      systemInstruction: { parts: [{ text: "RAHASIA_CAMEL" }] },
      messages: [{ role: "system", content: "RAHASIA_MSG" }], system: "RAHASIA_SYS",
    }, "gemini")).not.toContain("RAHASIA_");
    expect(projJson({
      request: { systemInstruction: { parts: [{ text: "REQ" }] } },
      systemInstruction: { parts: [{ text: "RAHASIA_BODY" }] },
    }, "antigravity")).not.toContain("RAHASIA_BODY");
    expect(projJson({
      instructions: "inst", messages: [{ role: "system", content: "RAHASIA_MSG" }],
      input: [{ type: "message", role: "system", content: "RAHASIA_IN" }], system: "RAHASIA_SYS",
    }, "openai")).not.toContain("RAHASIA_");
    expect(projJson({
      messages: [{ role: "system", content: "m" }],
      input: [{ type: "message", role: "system", content: "RAHASIA_IN" }],
      system: "RAHASIA_SYS", systemInstruction: { parts: [{ text: "RAHASIA_GEM" }] },
    }, "openai")).not.toContain("RAHASIA_");
    expect(projJson({
      messages: "bukan-array",
      input: [{ type: "message", role: "system", content: "r" }],
      system: "RAHASIA_SYS", systemInstruction: { parts: [{ text: "RAHASIA_GEM" }] },
    }, "openai-responses")).not.toContain("RAHASIA_");
  });

  it("getter/huge/lone-surrogate di cabang tak terpakai tidak memicu fallback", () => {
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    const body = { system: "sys" };
    Object.defineProperty(body, "messages", {
      enumerable: true,
      get() { return [{ role: "system", content: "x" }]; },
    });
    const before = systemInjectNativeStats();
    injectSystemPrompt(body, "claude", P);
    expect(body.system).toBe(`sys\n\n${P}`);
    expect(systemInjectNativeStats().native).toBe(before.native + 1);
    expect(systemInjectNativeStats().fallback).toBe(before.fallback);
    expect(projectSystemInject(
      { system: "sys", messages: [{ role: "system", content: "x".repeat(2 * 1024 * 1024) }] },
      "claude", P, "append", false)).not.toBeNull();
    expect(projectSystemInject(
      { system: "sys", messages: [{ role: "system", content: "bad \uD800" }] },
      "claude", P, "append", false)).not.toBeNull();
    // system_instruction warisan proto diabaikan (hasOwnProperty JS):
    // camel milik sendiri yang dipakai, native jalan.
    Object.prototype.system_instruction = { parts: [{ text: "RAHASIA_WARISAN" }] };
    try {
      const s2 = projJson({ systemInstruction: { parts: [{ text: "camel" }] } }, "gemini");
      expect(s2).toContain("camel");
      expect(s2).not.toContain("RAHASIA_WARISAN");
    } finally {
      delete Object.prototype.system_instruction;
    }
    // Role/type non-relevan: nilai tidak menyeberang, tidak memicu cap/surrogate.
    const s = projJson({ messages: [{ role: `user\uD800${"x".repeat(100000)}`, content: "hi" }] }, "openai");
    expect(s.length).toBeLessThan(10000);
  });
});

describe("REVISE P3 hole proto fallback + bench nol gate", () => {
  it("hole array dengan nilai warisan Array.prototype -> fallback JS asli", () => {
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    const protoMsg = { role: "system", content: "proto-hello" };
    Array.prototype[0] = protoMsg;
    try {
      const before = systemInjectNativeStats();
      const body = { messages: new Array(1) };
      injectSystemPrompt(body, "openai", P);
      const after = systemInjectNativeStats();
      expect(after.fallback).toBe(before.fallback + 1);
      expect(after.native).toBe(before.native);
      // JS asli membaca warisan di hole dan memutasinya, tanpa insert own.
      expect(protoMsg.content).toBe(`proto-hello\n\n${P}`);
      expect(body.messages.length).toBe(1);
      expect(Object.prototype.hasOwnProperty.call(body.messages, 0)).toBe(false);
      // Hole proto di blok Claude juga fallback.
      expect(projectSystemInject({ system: new Array(1), messages: [] },
        "claude", P, "append", false)).toBeNull();
    } finally {
      delete Array.prototype[0];
    }
  });

  it("bench nol ukuran gate: kesimpulan non-gate, bukan lulus", () => {
    const root = new URL("../../", import.meta.url).pathname;
    const out = execFileSync(process.execPath,
      [join(root, "scripts/bench-system-inject.mjs"), "0.001"],
      { encoding: "utf8", timeout: 60000 });
    expect(out).toContain("non-gate");
    expect(out).not.toContain("lulus gate");
    expect(out).toMatch(/kesimpulan:.*non-gate/);
  }, 60000);
});

// FIX4 (kelas sama chat-script): stringify proyeksi
// system-inject lama wajib tanpa toJSON implisit juga —
// Object/Array.prototype.toJSON pengubah/throw-first tidak
// boleh dikonsumsi native; injector JS asli tidak pernah
// JSON.stringify, jadi jalur native tetap jalan counter 0.
describe("FIX4 toJSON proyeksi system-inject", () => {
  function withAdded(obj, key, value, fn) {
    Object.defineProperty(obj, key, {
      value, writable: true, enumerable: false, configurable: true,
    });
    try {
      return fn();
    } finally {
      delete obj[key];
    }
  }
  function warm() {
    process.env.YUR_NATIVE_SYSTEM_INJECT = "1";
    const body = { messages: [{ role: "user", content: "pemanasan" }] };
    const before = systemInjectNativeStats();
    injectSystemPrompt(body, FORMATS.OPENAI, P);
    expect(systemInjectNativeStats().native).toBe(before.native + 1);
  }

  it("Object.prototype.toJSON pengubah proyeksi: native jalan, counter 0, prompt masuk", () => {
    warm();
    const counter = { calls: 0 };
    const body = { messages: [{ role: "user", content: "hi" }] };
    const before = systemInjectNativeStats();
    withAdded(Object.prototype, "toJSON", function (key) {
      counter.calls += 1;
      if (key === "body") return {};
      return this;
    }, () => injectSystemPrompt(body, FORMATS.OPENAI, P));
    const after = systemInjectNativeStats();
    expect(after.native).toBe(before.native + 1);
    expect(after.fallback).toBe(before.fallback);
    expect(counter.calls).toBe(0);
    expect(body.messages[0]).toEqual({ role: "system", content: P });
  });

  it("Array.prototype.toJSON throw-first: native jalan, counter 0, prompt masuk", () => {
    warm();
    const counter = { calls: 0 };
    const body = { messages: [{ role: "user", content: "hi" }] };
    const before = systemInjectNativeStats();
    withAdded(Array.prototype, "toJSON", function () {
      counter.calls += 1;
      throw new Error("toJSON throw-first");
    }, () => injectSystemPrompt(body, FORMATS.OPENAI, P));
    const after = systemInjectNativeStats();
    expect(after.native).toBe(before.native + 1);
    expect(after.fallback).toBe(before.fallback);
    expect(counter.calls).toBe(0);
    expect(body.messages[0]).toEqual({ role: "system", content: P });
  });
});
