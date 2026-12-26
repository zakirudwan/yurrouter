// YurShield Batch 3 — streaming & unmask dispatcher: konteks YurShield vs
// legacy PII, SSE placeholder terbelah, error sanitization, canary echo.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { beforeEach, describe, expect, it } from "vitest";
import {
  unmaskTextForCtx,
  unmaskJsonTextForCtx,
  createUnmaskStreamForCtx,
  mergeYurShieldMaskContexts,
} from "../../src/lib/yur/yurshield/unmask.js";
import {
  createYurShieldMaskContext,
  maskTextWithYurShieldCtx,
  maskRequestBodyForYurShield,
} from "../../src/lib/yur/yurshield/masking.js";
import {
  createMaskContext,
  maskTextWithContext as legacyMaskText,
} from "../../src/lib/yur/piiMasking.js";
import { sanitizeErrorMessage } from "../../open-sse/utils/error.js";
import {
  createYurShieldChatSession,
  evaluateYurShieldAttempt,
  finalizeYurShieldAttemptAudit,
} from "../../src/lib/yur/yurshield/integration.js";
import {
  clearYurShieldAuditForTest,
} from "../../src/lib/yur/yurshield/audit.js";

const NONCE = "00112233445566778899aabbccddeeff";
const NOW = 1_700_000_000_000;

async function pipeStream(stream, chunks) {
  const encoder = new TextEncoder();
  const readable = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  const reader = readable.pipeThrough(stream).getReader();
  const decoder = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  out += decoder.decode();
  return out;
}

function sseData(text) {
  const events = [];
  for (const block of text.split("\n\n")) {
    for (const line of block.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") continue;
      events.push(JSON.parse(payload));
    }
  }
  return events;
}

function makeYurShieldCtx(text) {
  const ctx = createYurShieldMaskContext({ nonce: NONCE });
  const masked = maskTextWithYurShieldCtx(text, ctx);
  return { ctx, masked };
}

beforeEach(() => {
  clearYurShieldAuditForTest();
});

describe("dispatcher unmask: YurShield vs legacy", () => {
  it("unmaskTextForCtx memilih unmask YurShield untuk ctx __yurshield", () => {
    const { ctx, masked } = makeYurShieldCtx("email budi@mail.com");
    expect(masked).toBe(`email [YS:${NONCE}:EMAIL:1]`);
    expect(unmaskTextForCtx(masked, ctx)).toBe("email budi@mail.com");
  });

  it("unmaskTextForCtx mempertahankan perilaku legacy (jsonEscape) untuk ctx non-YurShield", () => {
    const legacyCtx = createMaskContext();
    const masked = legacyMaskText('path "C:\\\\a" dan budi@mail.com', null, legacyCtx);
    expect(masked).not.toContain("budi@mail.com");
    // Legacy unmask meng-escape ulang untuk JSON; YurShield tidak.
    expect(unmaskTextForCtx(masked, legacyCtx)).toContain("budi@mail.com");
    expect(legacyCtx.__yurshield).toBeUndefined();
  });

  it("unmaskTextForCtx mengembalikan teks apa adanya untuk ctx null", () => {
    expect(unmaskTextForCtx("halo", null)).toBe("halo");
    expect(unmaskTextForCtx(null, { __yurshield: true, map: new Map() })).toBeNull();
  });

  it("unmaskJsonTextForCtx memulihkan JSON YurShield dan legacy", () => {
    const { ctx, masked } = makeYurShieldCtx("Halo budi@mail.com");
    const raw = JSON.stringify({ choices: [{ message: { content: masked } }] });
    expect(JSON.parse(unmaskJsonTextForCtx(raw, ctx)).choices[0].message.content).toBe(
      "Halo budi@mail.com"
    );

    const legacyCtx = createMaskContext();
    const legacyMasked = legacyMaskText("budi@mail.com", null, legacyCtx);
    const legacyRaw = JSON.stringify({ content: legacyMasked });
    expect(JSON.parse(unmaskJsonTextForCtx(legacyRaw, legacyCtx)).content).toBe(
      "budi@mail.com"
    );
  });
});

describe("createUnmaskStreamForCtx", () => {
  it("stream SSE YurShield: placeholder terbelah antar-chunk dipulihkan utuh", async () => {
    const { ctx, masked } = makeYurShieldCtx("email budi@mail.com selesai");
    const splitAt = masked.indexOf(":EMAIL");
    const part1 = masked.slice(0, splitAt);
    const part2 = masked.slice(splitAt);
    const sse =
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: part1 } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: part2 } }] })}\n\n` +
      `data: [DONE]\n\n`;
    const chunks = [sse.slice(0, 17), sse.slice(17, 60), sse.slice(60)];
    const out = await pipeStream(createUnmaskStreamForCtx(ctx), chunks);
    const events = sseData(out);
    expect(events.map((e) => e.choices[0].delta.content).join("")).toBe(
      "email budi@mail.com selesai"
    );
  });

  it("stream SSE legacy tetap memakai createPiiUnmaskStream", async () => {
    const legacyCtx = createMaskContext();
    const masked = legacyMaskText("email budi@mail.com", null, legacyCtx);
    const sse =
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: masked } }] })}\n\n` +
      `data: [DONE]\n\n`;
    const out = await pipeStream(createUnmaskStreamForCtx(legacyCtx), [sse]);
    expect(sseData(out).map((e) => e.choices[0].delta.content).join("")).toBe(
      "email budi@mail.com"
    );
  });

  it("stream tanpa placeholder adalah passthrough byte-exact", async () => {
    const { ctx } = makeYurShieldCtx("halo");
    const input = "event: ping\ndata: {\"hello\":\"world\"}\n\n";
    const out = await pipeStream(createUnmaskStreamForCtx(ctx), [input]);
    expect(out).toBe(input);
  });

  it("handler streaming/non-streaming/sseToJson/error memakai dispatcher YurShield", () => {
    const root = path.resolve(process.cwd(), "..");
    const files = {
      "open-sse/handlers/chatCore/streamingHandler.js": ["createUnmaskStreamForCtx", "../../../src/lib/yur/yurshield/unmask.js"],
      "open-sse/handlers/chatCore/nonStreamingHandler.js": ["unmaskJsonTextForCtx", "../../../src/lib/yur/yurshield/unmask.js"],
      "open-sse/handlers/chatCore/sseToJsonHandler.js": ["unmaskJsonTextForCtx", "../../../src/lib/yur/yurshield/unmask.js"],
      "open-sse/utils/error.js": ["unmaskTextForCtx", "../../src/lib/yur/yurshield/unmask.js"],
    };
    for (const [rel, [fn, spec]] of Object.entries(files)) {
      const src = fs.readFileSync(path.join(root, rel), "utf8");
      expect(src).toContain(`from "${spec}"`);
      expect(src).toContain(fn);
      expect(src).not.toContain("from \"@/lib/yur/piiMasking.js\"");
    }
  });

  it("modul YurShield dan open-sse bisa di-import plain Node (tanpa alias @/ atau bare open-sse/)", () => {
    const root = path.resolve(process.cwd(), "..");
    const chain = [
      "src/lib/yur/yurshield/unmask.js",
      "src/lib/yur/yurshield/policy.js",
      "src/lib/yur/yurshield/integration.js",
      "src/lib/yur/yurshield/audit.js",
      "open-sse/utils/error.js",
      "open-sse/services/combo.js",
    ];
    for (const rel of chain) {
      const src = fs.readFileSync(path.join(root, rel), "utf8");
      expect(src).not.toMatch(/from "@\/lib\//);
      expect(src).not.toMatch(/from "open-sse\//);
    }
    for (const rel of ["open-sse/utils/error.js", "open-sse/services/combo.js"]) {
      const res = spawnSync(
        process.execPath,
        ["--input-type=module", "-e", `import(${JSON.stringify(path.join(root, rel))})`],
        { cwd: root, encoding: "utf8", timeout: 30000 }
      );
      expect(res.status, res.stderr).toBe(0);
    }
  });
});

describe("mergeYurShieldMaskContexts", () => {
  it("menggabungkan map dan deteksi dari beberapa konteks bernonce berbeda", () => {
    const nonceA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const nonceB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const a = createYurShieldMaskContext({ nonce: nonceA });
    const b = createYurShieldMaskContext({ nonce: nonceB });
    maskTextWithYurShieldCtx("budi@mail.com", a);
    maskTextWithYurShieldCtx("citra@mail.com", b);
    const merged = mergeYurShieldMaskContexts(a, b);
    expect(merged.__yurshield).toBe(true);
    expect(merged.map.size).toBe(2);
    expect(merged.maskedCount).toBe(2);
    expect(merged.detectedTypes).toEqual(["EMAIL"]);
    expect(merged.detectedCounts.EMAIL).toBe(2);
    expect(
      unmaskTextForCtx(
        `[YS:${nonceA}:EMAIL:1] [YS:${nonceB}:EMAIL:1]`,
        merged
      )
    ).toBe("budi@mail.com citra@mail.com");
  });

  it("mengembalikan null untuk daftar kosong dan konteks legacy pertama bila tanpa YurShield", () => {
    expect(mergeYurShieldMaskContexts(null, undefined)).toBeNull();
    const legacy = { map: new Map() };
    expect(mergeYurShieldMaskContexts(legacy)).toBe(legacy);
  });
});

describe("sanitizeErrorMessage dengan konteks YurShield", () => {
  it("placeholder YurShield dipulihkan SESUDAH sanitasi", () => {
    const { ctx: _ctx, masked } = makeYurShieldCtx("budi@mail.com");
    const ctx = createYurShieldMaskContext({ nonce: NONCE });
    maskTextWithYurShieldCtx("budi@mail.com", ctx);
    const msg = `Provider error untuk ${masked}`;
    const out = sanitizeErrorMessage(msg, ctx);
    expect(out).toBe("Provider error untuk budi@mail.com");
  });

  it("tanpa ctx, placeholder tidak dipulihkan dan secret tetap diredaksi", () => {
    const { ctx, masked } = makeYurShieldCtx("budi@mail.com");
    expect(ctx.__yurshield).toBe(true);
    const out = sanitizeErrorMessage(
      `gagal kirim ke ${masked} dengan key sk-ant-abcdefghijklmnop`,
      null
    );
    expect(out).not.toContain("sk-ant-abcdefghijklmnop");
    expect(out).not.toContain("budi@mail.com");
    expect(out).toContain("[redacted]");
    expect(out).toContain(masked);
  });
});

describe("canary echo pada stream SSE via finalizeYurShieldAttemptAudit", () => {
  it("memindai ID canary yang terbelah antar-chunk tanpa mengubah stream", async () => {
    const body = {
      model: "gpt-4o",
      messages: [{ role: "user", content: "Halo" }],
    };
    const session = createYurShieldChatSession({
      body,
      settings: { yurshieldEnabled: true, yurshieldCanaryInject: true },
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-test-123", id: "conn-1" },
    });
    const id = attempt.canaryId;
    expect(id).toMatch(/^YRSC-[0-9a-f]{24}$/);
    const split = Math.floor(id.length / 2);
    const encoder = new TextEncoder();
    const chunks = [
      `data: {"choices":[{"delta":{"content":"awal ${id.slice(0, split)}`,
      `${id.slice(split)} akhir"}}]}\n\n`,
      "data: [DONE]\n\n",
    ];
    const upstream = new Response(
      new ReadableStream({
        start(controller) {
          for (const c of chunks) controller.enqueue(encoder.encode(c));
          controller.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } }
    );
    const wrapped = await finalizeYurShieldAttemptAudit({
      session,
      attempt: attempt.attempt,
      response: upstream,
    });
    expect(wrapped.headers.get("content-type")).toBe("text/event-stream");
    expect(await wrapped.text()).toBe(chunks.join(""));
    expect(attempt.attempt.finalized).toBe(true);
    expect(attempt.attempt.audit).toMatchObject({ canaryEcho: true });
    expect(session.canaryEcho).toBe(true);
    expect(JSON.stringify(attempt.attempt.audit)).not.toContain(id);
  });

  it("stream SSE tanpa echo → canaryEcho false", async () => {
    const body = {
      model: "gpt-4o",
      messages: [{ role: "user", content: "Halo" }],
    };
    const session = createYurShieldChatSession({
      body,
      settings: { yurshieldEnabled: true, yurshieldCanaryInject: true },
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-test-123", id: "conn-1" },
    });
    const upstream = new Response(
      'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
      { status: 200, headers: { "content-type": "text/event-stream" } }
    );
    const wrapped = await finalizeYurShieldAttemptAudit({
      session,
      attempt: attempt.attempt,
      response: upstream,
    });
    expect(await wrapped.text()).toContain("ok");
    expect(attempt.attempt.audit).toMatchObject({ canaryEcho: false });
    expect(session.canaryEcho).toBe(false);
  });
});
