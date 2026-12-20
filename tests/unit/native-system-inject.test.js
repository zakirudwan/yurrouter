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

  it("lone surrogate di prompt / content / format", () => {
    const a = { messages: [{ role: "system", content: "hello" }] };
    expectFallback(a, FORMATS.OPENAI, "rusak \uD800 prompt");
    expect(a.messages[0].content).toBe("hello\n\nrusak \uD800 prompt");
    const b = { messages: [{ role: "system", content: "hello \uDC00" }] };
    expectFallback(b, FORMATS.OPENAI, P);
    expect(b.messages[0].content).toBe(`hello \uDC00\n\n${P}`);
    const c = { messages: [{ role: "system", content: "hello" }] };
    expectFallback(c, "openai\uD800", P);
    expect(c.messages[0].content).toBe(`hello\n\n${P}`);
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
  });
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
