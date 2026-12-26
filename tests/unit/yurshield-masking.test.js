// YurShield Batch 1 — unit test constants, detectors, masking, unmask, perf.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DECISIONS,
  HEADER_OVERRIDE,
  JSON_DENY_KEYS,
  MAX_BODY_BYTES,
  MAX_STRING_BYTES,
  MEDIA_PART_TYPES,
  PII_TYPES,
  REASON_CODES,
  REASON_CODE_VALUES,
  YURSHIELD_TYPES,
  isReasonCode,
  isYurShieldType,
} from "@/lib/yur/yurshield/constants.js";
import {
  classifyDigitRun,
  detectSensitiveSpans,
  findEmailSpans,
  findPemSpans,
  isOpaqueString,
  isPlaceholderValue,
  isValidNik,
  typesFromSpans,
} from "@/lib/yur/yurshield/detectors.js";
import {
  YurShieldScanError,
  createYurShieldMaskContext,
  hasCredentialType,
  maskRequestBodyForYurShield,
  maskTextWithYurShieldCtx,
} from "@/lib/yur/yurshield/masking.js";
import {
  createYurShieldUnmaskStream,
  unmaskJsonTextWithCtx,
  unmaskTextWithCtx,
} from "@/lib/yur/yurshield/unmask.js";
import {
  createMaskContext,
  maskRequestBody as legacyMaskRequestBody,
  maskTextWithContext as legacyMaskText,
  unmaskText as legacyUnmaskText,
} from "@/lib/yur/piiMasking.js";

const NONCE = "00112233445566778899aabbccddeeff";

function maskText(text, opts = {}) {
  const ctx = createYurShieldMaskContext({ nonce: NONCE, ...opts });
  const masked = maskTextWithYurShieldCtx(text, ctx, opts);
  return { masked, ctx };
}

function unmaskDeep(value, ctx) {
  if (typeof value === "string") return unmaskTextWithCtx(value, ctx);
  if (Array.isArray(value)) return value.map((v) => unmaskDeep(v, ctx));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = unmaskDeep(v, ctx);
    return out;
  }
  return value;
}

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

describe("constants kontrak YurShield", () => {
  it("YURSHIELD_TYPES adalah union tertutup PII lama + secret + lokasi tanpa duplikat", () => {
    expect(YURSHIELD_TYPES).toEqual([
      ...PII_TYPES,
      "API_KEY",
      "BEARER_TOKEN",
      "JWT",
      "PRIVATE_KEY",
      "PASSWORD",
      "DB_URI",
      "PATH",
      "PROJECT",
      "MEDIA",
      "SECRET",
      "TOKEN",
    ]);
    expect(new Set(YURSHIELD_TYPES).size).toBe(YURSHIELD_TYPES.length);
    for (const t of PII_TYPES) expect(isYurShieldType(t)).toBe(true);
    for (const t of ["SECRET", "API_KEY", "TOKEN", "PASSWORD", "PATH", "PROJECT"]) {
      expect(isYurShieldType(t)).toBe(true);
    }
    expect(isYurShieldType("NOT_A_TYPE")).toBe(false);
  });

  it("semua YURSHIELD_TYPES unik dan string non kosong", () => {
    for (const t of YURSHIELD_TYPES) {
      expect(typeof t).toBe("string");
      expect(t.length).toBeGreaterThan(0);
    }
  });

  it("REASON_CODES tertutup dan memuat kode yang disepakati", () => {
    for (const code of [
      "allowed_clean",
      "allowed_trusted_local",
      "allowed_trusted_explicit",
      "masked",
      "blocked_credential",
      "blocked_media",
      "blocked_scan_error",
      "blocked_scan_limit",
      "blocked_fetch_url_invalid",
      "blocked_strict_override",
      "legacy_overridden",
    ]) {
      expect(REASON_CODE_VALUES).toContain(code);
      expect(isReasonCode(code)).toBe(true);
    }
    expect(isReasonCode("unknown_reason")).toBe(false);
    expect(REASON_CODE_VALUES.length).toBe(Object.keys(REASON_CODES).length);
  });

  it("DECISIONS tertutup allow/masked/blocked", () => {
    expect(Object.values(DECISIONS).sort()).toEqual(["allow", "blocked", "masked"]);
  });

  it("batas scan 2 MiB per string dan 8 MiB per body", () => {
    expect(MAX_STRING_BYTES).toBe(2 * 1024 * 1024);
    expect(MAX_BODY_BYTES).toBe(8 * 1024 * 1024);
  });

  it("header override sesuai kontrak", () => {
    expect(HEADER_OVERRIDE).toBe("x-yurrouter-yurshield-override");
  });

  it("JSON_DENY_KEYS identik dengan JSON_DENY_KEYS legacy di piiMasking.js", () => {
    const legacySource = fs.readFileSync(
      path.resolve(process.cwd(), "../src/lib/yur/piiMasking.js"),
      "utf8"
    );
    const m = /const JSON_DENY_KEYS = new Set\(\[([^\]]+)\]\)/.exec(legacySource);
    expect(m).toBeTruthy();
    const legacyKeys = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    expect([...JSON_DENY_KEYS].sort()).toEqual(legacyKeys.sort());
    expect([...JSON_DENY_KEYS]).toEqual([
      "id",
      "tool_call_id",
      "tool_use_id",
      "uuid",
      "model",
      "role",
      "type",
    ]);
  });

  it("MEDIA_PART_TYPES memuat image/audio/pdf/file", () => {
    for (const t of ["image", "image_url", "input_image", "audio", "input_audio", "file", "pdf", "document"]) {
      expect(MEDIA_PART_TYPES.has(t)).toBe(true);
    }
  });
});

describe("placeholder bernonce", () => {
  it("format [YS:<nonce>:<TYPE>:<n>] dan dedupe nilai sama", () => {
    const { masked, ctx } = maskText("email a@b.com dan a@b.com lagi");
    expect(masked).toBe(
      `email [YS:${NONCE}:EMAIL:1] dan [YS:${NONCE}:EMAIL:1] lagi`
    );
    expect(ctx.map.size).toBe(1);
    expect(ctx.detectedCounts.EMAIL).toBe(2);
    expect(ctx.maskedCount).toBe(2);
    expect(ctx.nonce).toBe(NONCE);
    expect(unmaskTextWithCtx(masked, ctx)).toBe("email a@b.com dan a@b.com lagi");
  });

  it("nonce berbeda menghasilkan placeholder berbeda untuk nilai sama", () => {
    const a = maskText("a@b.com", { nonce: "aaaaaaaaaaaaaaaa" });
    const b = maskText("a@b.com", { nonce: "bbbbbbbbbbbbbbbb" });
    expect(a.masked).toBe("[YS:aaaaaaaaaaaaaaaa:EMAIL:1]");
    expect(b.masked).toBe("[YS:bbbbbbbbbbbbbbbb:EMAIL:1]");
    expect(a.masked).not.toBe(b.masked);
  });

  it("nonce default acak 128-bit hex 32 karakter", () => {
    const ctx1 = createYurShieldMaskContext();
    const ctx2 = createYurShieldMaskContext();
    expect(ctx1.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(ctx2.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(ctx1.nonce).not.toBe(ctx2.nonce);
  });

  it("literal [EMAIL_1] dan [YS:...] nonce lain tidak ditukar saat unmask", () => {
    const { masked, ctx } = maskText("punya saya [EMAIL_1] dan [YS:deadbeef:EMAIL:1], email a@b.com");
    expect(masked).toContain("[EMAIL_1]");
    expect(masked).toContain("[YS:deadbeef:EMAIL:1]");
    const out = unmaskTextWithCtx(masked, ctx);
    expect(out).toBe("punya saya [EMAIL_1] dan [YS:deadbeef:EMAIL:1], email a@b.com");
  });
});

describe("detektor semua tipe kontrak", () => {
  const positives = [
    ["EMAIL", "hubungi budi.santoso@mail.com"],
    ["EMAIL", "a.b+c@sub.example.co.id"],
    ["PHONE", "telp 081234567890"],
    ["PHONE", "telp +62 812-3456-7890"],
    ["PHONE", "telp 6281234567890"],
    ["NIK", "NIK 3201010101010001"],
    ["NIK", "NIK 3201410101010001"],
    ["CARD", "kartu 4111111111111111"],
    ["CARD", "kartu 4111 1111 1111 1111"],
    ["CARD", "amex 378282246310005"],
    ["NPWP", "NPWP 01.234.567.8-901.000"],
    ["NPWP", "NPWP 123456789012345"],
    ["API_KEY", "key sk-ant-abcdefghijklmnop"],
    ["API_KEY", "key sk-proj-abcdefghijklmnop"],
    ["API_KEY", "key sk_live_abcdefghijklmnop1234"],
    ["API_KEY", "AKIAIOSFODNN7EXAMPLE"],
    ["API_KEY", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["API_KEY", "xoxb-1234567890-abcdefghij"],
    ["API_KEY", 'api_key = "ABCDEF123456"'],
    ["API_KEY", "AIzaSyA1234567890abcdefghijklmnopqrstuvw"],
    ["TOKEN", "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop"],
    ["TOKEN", "Authorization: Bearer abcdef1234567890"],
    ["TOKEN", 'token = "abc12345"'],
    ["PASSWORD", 'password = "hunter2"'],
    ["PASSWORD", "DB_PASSWORD=supersecret1"],
    ["PASSWORD", 'passphrase = "correct horse"'],
    ["SECRET", 'secret = "topsecret123"'],
    ["SECRET", "postgres://user:pass123@db.example.com:5432/app"],
    ["SECRET", "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----"],
    ["SECRET", "-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END RSA PRIVATE KEY-----"],
    ["PATH", "baca /home/budi/secret.txt"],
    ["PATH", "baca C:\\Users\\budi\\secret.txt"],
    ["PATH", "baca ~/projects/private/notes.md"],
    ["PATH", "baca \\\\server\\share\\file.txt"],
    ["PROJECT", 'project: "merger-alpha"'],
    ["PROJECT", 'repo = "internal-finance"'],
    ["PROJECT", 'projectName = "secret-sauce"'],
  ];

  for (const [type, text] of positives) {
    it(`mendeteksi ${type}: ${JSON.stringify(text)}`, () => {
      const spans = detectSensitiveSpans(text);
      expect(spans.length).toBeGreaterThan(0);
      expect(spans.some((s) => s.type === type)).toBe(true);
      const { masked, ctx } = maskText(text);
      expect(masked).not.toBe(text);
      expect(unmaskTextWithCtx(masked, ctx)).toBe(text);
    });
  }

  it("deteksi CUSTOM dari customPatterns (case-insensitive, maks 20)", () => {
    const opts = { customPatterns: ["Kampung Melati", "Jalan Kenanga 7"] };
    const spans = detectSensitiveSpans("tinggal di kampung melati dekat JALAN KENANGA 7", opts);
    expect(typesFromSpans(spans)).toEqual(["CUSTOM"]);
    const { masked, ctx } = maskText("tinggal di kampung melati dekat JALAN KENANGA 7", opts);
    expect(masked).toContain(`[YS:${NONCE}:CUSTOM:1]`);
    expect(unmaskTextWithCtx(masked, ctx)).toBe("tinggal di kampung melati dekat JALAN KENANGA 7");
  });

  it("membatasi customPatterns ke 20 pola", () => {
    const customPatterns = Array.from({ length: 30 }, (_, i) => `pola-rahasia-${i}`);
    const text = "pola-rahasia-0 dan pola-rahasia-25";
    const spans = detectSensitiveSpans(text, { customPatterns });
    // pola-rahasia-25 di luar 20 pertama → tidak terdeteksi
    expect(spans.some((s) => text.slice(s.start, s.end) === "pola-rahasia-0")).toBe(true);
    expect(spans.some((s) => text.slice(s.start, s.end) === "pola-rahasia-25")).toBe(false);
  });
});

describe("parser linear & helper detektor", () => {
  it("findEmailSpans parse email valid tanpa backtracking kuadratik", () => {
    const text = "a".repeat(65536) + " budi@mail.com " + "b".repeat(65536);
    const t0 = performance.now();
    const spans = findEmailSpans(text);
    const elapsed = performance.now() - t0;
    expect(spans).toHaveLength(1);
    expect(text.slice(spans[0].start, spans[0].end)).toBe("budi@mail.com");
    expect(elapsed).toBeLessThan(50);
  });

  it("findEmailSpans menolak domain tanpa TLD valid", () => {
    expect(findEmailSpans("a@b.c")).toEqual([]);
    expect(findEmailSpans("a@b")).toEqual([]);
    expect(findEmailSpans("budi@mail.com.")).toHaveLength(1);
  });

  it("findPemSpans menangani PRIVATE KEY tanpa END (sampai akhir teks)", () => {
    const text = "x -----BEGIN PRIVATE KEY-----\nAAAA";
    const spans = findPemSpans(text);
    expect(spans).toHaveLength(1);
    expect(spans[0].type).toBe("SECRET");
    expect(text.slice(spans[0].start, spans[0].end)).toBe("-----BEGIN PRIVATE KEY-----\nAAAA");
  });

  it("isValidNik memvalidasi kode provinsi dan tanggal", () => {
    expect(isValidNik("3201010101010001")).toBe(true);
    expect(isValidNik("3201410101010001")).toBe(true);
    expect(isValidNik("1234567890123456")).toBe(false);
    expect(isValidNik("2026122512345678")).toBe(false);
    expect(isValidNik("320101010101000")).toBe(false);
  });

  it("isPlaceholderValue mengenali placeholder umum", () => {
    for (const v of [
      "your-password-here",
      "your_api_key",
      "<password>",
      "${TOKEN}",
      "{{ secret }}",
      "changeme",
      "redacted",
      "****",
      "xxxx",
      "password",
      "api-key",
    ]) {
      expect(isPlaceholderValue(v)).toBe(true);
    }
    expect(isPlaceholderValue("hunter2")).toBe(false);
    expect(isPlaceholderValue("sk-ant-abcdefghijklmnop")).toBe(false);
  });

  it("isOpaqueString mengenali data URI dan base64 panjang", () => {
    expect(isOpaqueString("data:image/png;base64,AAAA")).toBe(true);
    expect(isOpaqueString("A".repeat(300))).toBe(true);
    expect(isOpaqueString("hello world")).toBe(false);
  });

  it("classifyDigitRun/kartu Luhn tidak menandai angka acak", () => {
    expect(classifyDigitRun("4111111111111111")).toBe("CARD");
    expect(classifyDigitRun("1234567890123456")).toBeNull();
    expect(classifyDigitRun("2026122512345678")).toBeNull();
  });
});

describe("guard false-positive wajib", () => {
  const negatives = [
    // URL span
    "https://example.com/sk-ant-abcdefghijklmnop",
    "https://wa.me/6281234567890",
    "https://github.com/org/repo/blob/main/src/index.js",
    "mailto:budi@mail.com",
    "http://127.0.0.1:8080/home/budi/secret.txt",
    // UUID / 32-hex
    "550e8400-e29b-41d4-a716-446655440000",
    "0123456789abcdef0123456789abcdef",
    // assignment expressions / kode
    "const apiKey = extractApiKey(request);",
    "const apiKey = resolvedApiKey?.key;",
    "apiKey = null",
    "token: refresh",
    "max_tokens: 4096",
    "const MAX_TOKENS = 4096;",
    "const API_KEY = process.env.OPENAI_API_KEY;",
    'password = "${process.env.DB_PASSWORD}"',
    "const CHECK = 4111111111111111;",
    // placeholder
    "your-password-here",
    'apiKey = "your-api-key-here"',
    'password = "<password>"',
    'token = "${TOKEN}"',
    "hubungi [EMAIL_1] dan [PHONE_2]",
    "[YS:abcdef:EMAIL:1]",
    // angka/order/timestamp/ref
    "order 1234567890123456",
    "ts 2026122512345678",
    "id 123456789012345",
    "ref A081234567890",
    // base64 / data URI
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB",
    `data:application/octet-stream;base64,${"A".repeat(300)}`,
    // kalimat biasa
    "password must be at least 8 characters",
    "The bearer of this message",
    "npm install @scope/pkg",
  ];

  for (const text of negatives) {
    it(`tidak menandai: ${JSON.stringify(text.slice(0, 60))}`, () => {
      expect(detectSensitiveSpans(text)).toEqual([]);
      const { masked, ctx } = maskText(text);
      expect(masked).toBe(text);
      expect(ctx.maskedCount).toBe(0);
    });
  }
});

describe("maskRequestBodyForYurShield", () => {
  it("tidak memutasi body asli (deep copy) dan mengembalikan keputusan allow untuk bersih", () => {
    const original = {
      model: "gpt-x",
      messages: [
        { role: "user", content: "halo apa kabar" },
        { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "x", arguments: "{\"q\":\"ok\"}" } }] },
      ],
    };
    const before = JSON.stringify(original);
    const res = maskRequestBodyForYurShield(original, { nonce: NONCE });
    expect(JSON.stringify(original)).toBe(before);
    expect(res.decision).toBe("allow");
    expect(res.reasonCode).toBe("allowed_clean");
    expect(res.maskedCount).toBe(0);
    expect(res.detectedTypes).toEqual([]);
    expect(res.blockedMedia).toBe(false);
    expect(res.body).toEqual(original);
    expect(res.body).not.toBe(original);
  });

  it("mask email di messages[].content user/system/assistant dan role tool (strict)", () => {
    const original = {
      model: "gpt-x",
      messages: [
        { role: "system", content: "email admin budi@mail.com" },
        { role: "user", content: "saya ani@mail.com" },
        { role: "assistant", content: "oke cek citra@mail.com" },
        { role: "tool", tool_call_id: "call_1", content: '{"owner":"dewi@mail.com"}' },
      ],
    };
    const before = JSON.stringify(original);
    const res = maskRequestBodyForYurShield(original, { nonce: NONCE });
    expect(JSON.stringify(original)).toBe(before);
    expect(res.decision).toBe("masked");
    expect(res.reasonCode).toBe("masked");
    expect(res.detectedTypes).toEqual(["EMAIL"]);
    expect(res.detectedCounts.EMAIL).toBe(4);
    expect(res.maskedCount).toBe(4);
    expect(res.body.messages[0].content).toBe(`email admin [YS:${NONCE}:EMAIL:1]`);
    expect(res.body.messages[3].content).toBe(`{"owner":"[YS:${NONCE}:EMAIL:4]"}`);
    expect(JSON.stringify(res.body)).not.toContain("@mail.com");
    expect(unmaskDeep(res.body, res.ctx)).toEqual(original);
  });

  it("mask tool_calls[].function.arguments JSON valid tanpa mengubah kunci/struktur", () => {
    const original = {
      model: "gpt-x",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_abc",
              type: "function",
              function: {
                name: "send_email",
                arguments: JSON.stringify({
                  to: "budi@mail.com",
                  message: "hubungi 081234567890",
                  nested: { apiKey: "sk-ant-abcdefghijklmnop", note: "aman" },
                }),
              },
            },
          ],
        },
      ],
    };
    const res = maskRequestBodyForYurShield(original, { nonce: NONCE });
    expect(res.decision).toBe("blocked");
    expect(res.reasonCode).toBe("blocked_credential");
    expect(res.detectedTypes).toEqual(["EMAIL", "PHONE", "API_KEY"]);
    const args = JSON.parse(res.body.messages[0].tool_calls[0].function.arguments);
    expect(Object.keys(args)).toEqual(["to", "message", "nested"]);
    expect(args.to).toBe(`[YS:${NONCE}:EMAIL:1]`);
    expect(args.message).toBe(`hubungi [YS:${NONCE}:PHONE:1]`);
    expect(args.nested.apiKey).toBe(`[YS:${NONCE}:API_KEY:1]`);
    expect(args.nested.note).toBe("aman");
    expect(res.body.messages[0].tool_calls[0].id).toBe("call_abc");
    expect(unmaskDeep(res.body, res.ctx)).toEqual(original);
    expect(JSON.stringify(original)).toContain("budi@mail.com");
  });

  it("arguments JSON rusak tetap di-mask sebagai teks mentah, tidak pernah dilepas", () => {
    const broken = '{"to":"budi@mail.com","token":"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop"';
    const original = {
      model: "gpt-x",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "c1", type: "function", function: { name: "x", arguments: broken } }],
        },
      ],
    };
    const res = maskRequestBodyForYurShield(original, { nonce: NONCE });
    const args = res.body.messages[0].tool_calls[0].function.arguments;
    expect(args).not.toContain("budi@mail.com");
    expect(args).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(args).toContain(`[YS:${NONCE}:EMAIL:1]`);
    expect(args).toContain(`[YS:${NONCE}:TOKEN:1]`);
    expect(res.decision).toBe("blocked");
    expect(res.reasonCode).toBe("blocked_credential");
    expect(unmaskTextWithCtx(args, res.ctx)).toBe(broken);
  });

  it("mask function_call.arguments (legacy function_call) JSON valid dan rusak", () => {
    const original = {
      model: "gpt-x",
      messages: [
        { role: "assistant", content: null, function_call: { name: "fn", arguments: '{"email":"budi@mail.com"}' } },
      ],
    };
    const res = maskRequestBodyForYurShield(original, { nonce: NONCE });
    expect(res.body.messages[0].function_call.arguments).toBe(`{"email":"[YS:${NONCE}:EMAIL:1]"}`);
    expect(res.body.messages[0].function_call.name).toBe("fn");
    const broken = {
      model: "gpt-x",
      messages: [{ role: "assistant", content: null, function_call: { name: "fn", arguments: '{"email":"budi@mail.com"' } }],
    };
    const res2 = maskRequestBodyForYurShield(broken, { nonce: NONCE });
    expect(res2.body.messages[0].function_call.arguments).not.toContain("budi@mail.com");
    expect(res2.body.messages[0].function_call.arguments).toContain(`[YS:${NONCE}:EMAIL:1]`);
  });

  it("Anthropic: system string/array, content blocks thinking/tool_use input/tool_result", () => {
    const original = {
      model: "claude-x",
      system: [
        { type: "text", text: "sys budi@mail.com" },
        { type: "text", text: "sys2 081234567890" },
      ],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "user citra@mail.com" },
            {
              type: "tool_result",
              tool_use_id: "toolu_1",
              content: "hasil /home/budi/secret.txt",
            },
            {
              type: "tool_result",
              tool_use_id: "toolu_2",
              content: [{ type: "text", text: "dalam tool result dewi@mail.com" }],
            },
          ],
        },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "pikirkan project: \"rahasia-alpha\"" },
            {
              type: "tool_use",
              id: "toolu_3",
              name: "run",
              input: { path: "/home/budi/app.db", id: "keep-id", uuid: "keep-uuid", note: "ani@mail.com" },
            },
          ],
        },
      ],
    };
    const before = JSON.stringify(original);
    const res = maskRequestBodyForYurShield(original, { nonce: NONCE });
    expect(JSON.stringify(original)).toBe(before);
    expect(res.decision).toBe("masked");
    expect(res.reasonCode).toBe("masked");
    expect(res.detectedTypes).toEqual(["EMAIL", "PHONE", "PATH", "PROJECT"]);
    expect(res.body.system[0].text).toBe(`sys [YS:${NONCE}:EMAIL:1]`);
    expect(res.body.messages[0].content[1].content).toBe(`hasil [YS:${NONCE}:PATH:1]`);
    expect(res.body.messages[0].content[2].content[0].text).toBe(
      `dalam tool result [YS:${NONCE}:EMAIL:3]`
    );
    expect(res.body.messages[1].content[0].thinking).toBe(
      `pikirkan project: "[YS:${NONCE}:PROJECT:1]"`
    );
    const input = res.body.messages[1].content[1].input;
    expect(input.id).toBe("keep-id");
    expect(input.uuid).toBe("keep-uuid");
    expect(input.path).toBe(`[YS:${NONCE}:PATH:2]`);
    expect(input.note).toBe(`[YS:${NONCE}:EMAIL:4]`);
    expect(unmaskDeep(res.body, res.ctx)).toEqual(original);
  });

  it("JSON_DENY_KEYS tidak di-mask nilainya (id, tool_call_id, tool_use_id, uuid, model, role, type)", () => {
    const original = {
      model: "gpt-x",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: {
                name: "fn",
                arguments: JSON.stringify({
                  id: "budi@mail.com",
                  tool_call_id: "budi@mail.com",
                  tool_use_id: "budi@mail.com",
                  uuid: "budi@mail.com",
                  model: "budi@mail.com",
                  role: "budi@mail.com",
                  type: "budi@mail.com",
                  note: "budi@mail.com",
                }),
              },
            },
          ],
        },
      ],
    };
    const res = maskRequestBodyForYurShield(original, { nonce: NONCE });
    const args = JSON.parse(res.body.messages[0].tool_calls[0].function.arguments);
    for (const k of JSON_DENY_KEYS) {
      expect(args[k]).toBe("budi@mail.com");
    }
    expect(args.note).toBe(`[YS:${NONCE}:EMAIL:1]`);
    expect(res.detectedCounts.EMAIL).toBe(1);
  });

  it("Responses API: instructions, input[] message/reasoning/function_call/custom_tool_call/*_output", () => {
    const original = {
      model: "gpt-x",
      instructions: "inst budi@mail.com",
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "user ani@mail.com" }] },
        { type: "reasoning", summary: [{ type: "summary_text", text: "ringkas citra@mail.com" }] },
        { type: "function_call", call_id: "call_1", name: "fn", arguments: '{"to":"dewi@mail.com"}' },
        { type: "custom_tool_call", call_id: "call_2", name: "fn", input: "input eka@mail.com" },
        { type: "function_call_output", call_id: "call_1", output: "output fajar@mail.com" },
        { type: "custom_tool_call_output", call_id: "call_2", output: { result: "output gita@mail.com" } },
      ],
    };
    const res = maskRequestBodyForYurShield(original, { nonce: NONCE });
    expect(res.decision).toBe("masked");
    expect(res.detectedTypes).toEqual(["EMAIL"]);
    expect(res.detectedCounts.EMAIL).toBe(7);
    expect(res.body.instructions).toBe(`inst [YS:${NONCE}:EMAIL:1]`);
    expect(res.body.input[0].content[0].text).toBe(`user [YS:${NONCE}:EMAIL:2]`);
    expect(res.body.input[1].summary[0].text).toBe(`ringkas [YS:${NONCE}:EMAIL:3]`);
    expect(res.body.input[2].arguments).toBe(`{"to":"[YS:${NONCE}:EMAIL:4]"}`);
    expect(res.body.input[3].input).toBe(`input [YS:${NONCE}:EMAIL:5]`);
    expect(res.body.input[4].output).toBe(`output [YS:${NONCE}:EMAIL:6]`);
    expect(res.body.input[5].output.result).toBe(`output [YS:${NONCE}:EMAIL:7]`);
    expect(unmaskDeep(res.body, res.ctx)).toEqual(original);
  });

  it("Responses API: reasoning content string & *_output object bersarang", () => {
    const original = {
      model: "gpt-x",
      input: [
        { type: "reasoning", content: "pikir budi@mail.com" },
        { type: "mcp_call", name: "mcp", output: { nested: ["ani@mail.com", { deep: "citra@mail.com" }] } },
      ],
    };
    const res = maskRequestBodyForYurShield(original, { nonce: NONCE });
    expect(res.body.input[0].content).toBe(`pikir [YS:${NONCE}:EMAIL:1]`);
    expect(res.body.input[1].output.nested[0]).toBe(`[YS:${NONCE}:EMAIL:2]`);
    expect(res.body.input[1].output.nested[1].deep).toBe(`[YS:${NONCE}:EMAIL:3]`);
  });

  it("Gemini: systemInstruction, contents[].parts text, functionCall.args, functionResponse.response, thought", () => {
    const original = {
      model: "gemini-x",
      systemInstruction: { parts: [{ text: "sys budi@mail.com" }] },
      contents: [
        { role: "user", parts: [{ text: "user ani@mail.com" }] },
        {
          role: "model",
          parts: [
            { text: "pikir", thought: true },
            { functionCall: { name: "fn", args: { to: "citra@mail.com", id: "keep" } } },
            { functionResponse: { name: "fn", response: { result: "dewi@mail.com" } } },
          ],
        },
      ],
    };
    const res = maskRequestBodyForYurShield(original, { nonce: NONCE });
    expect(res.decision).toBe("masked");
    expect(res.detectedTypes).toEqual(["EMAIL"]);
    expect(res.detectedCounts.EMAIL).toBe(4);
    expect(res.body.systemInstruction.parts[0].text).toBe(`sys [YS:${NONCE}:EMAIL:1]`);
    expect(res.body.contents[0].parts[0].text).toBe(`user [YS:${NONCE}:EMAIL:2]`);
    expect(res.body.contents[1].parts[1].functionCall.args.to).toBe(`[YS:${NONCE}:EMAIL:3]`);
    expect(res.body.contents[1].parts[1].functionCall.args.id).toBe("keep");
    expect(res.body.contents[1].parts[2].functionResponse.response.result).toBe(
      `[YS:${NONCE}:EMAIL:4]`
    );
    expect(unmaskDeep(res.body, res.ctx)).toEqual(original);
  });

  it("system_instruction snake_case Gemini dan top-level prompt/suffix/system string", () => {
    const gem = {
      system_instruction: { text: "sistem budi@mail.com" },
      contents: [{ parts: [{ text: "user ani@mail.com" }] }],
    };
    const r1 = maskRequestBodyForYurShield(gem, { nonce: NONCE });
    expect(r1.body.system_instruction.text).toBe(`sistem [YS:${NONCE}:EMAIL:1]`);
    expect(r1.body.contents[0].parts[0].text).toBe(`user [YS:${NONCE}:EMAIL:2]`);

    const comp = { model: "m", prompt: ["prompt citra@mail.com", "lagi dewi@mail.com"], suffix: "eka@mail.com" };
    const r2 = maskRequestBodyForYurShield(comp, { nonce: NONCE });
    expect(r2.body.prompt[0]).toBe(`prompt [YS:${NONCE}:EMAIL:1]`);
    expect(r2.body.prompt[1]).toBe(`lagi [YS:${NONCE}:EMAIL:2]`);
    expect(r2.body.suffix).toBe(`[YS:${NONCE}:EMAIL:3]`);

    const an = { model: "m", system: "sys budi@mail.com", messages: [{ role: "user", content: "hi" }] };
    const r3 = maskRequestBodyForYurShield(an, { nonce: NONCE });
    expect(r3.body.system).toBe(`sys [YS:${NONCE}:EMAIL:1]`);
  });

  it("masking atas objek sembarang: nilai string di bawah kunci apa pun di-mask, kunci dipertahankan", () => {
    const original = {
      model: "m",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_use: { id: "tu", input: { jalan: "/home/budi/x", kontak: "budi@mail.com" } },
        },
      ],
    };
    const res = maskRequestBodyForYurShield(original, { nonce: NONCE });
    expect(Object.keys(res.body.messages[0].tool_use.input)).toEqual(["jalan", "kontak"]);
    expect(res.body.messages[0].tool_use.input.jalan).toBe(`[YS:${NONCE}:PATH:1]`);
    expect(res.body.messages[0].tool_use.input.kontak).toBe(`[YS:${NONCE}:EMAIL:1]`);
  });

  it("media part → blockedMedia + decision blocked blocked_media, teks lain tetap di-mask", () => {
    const mediaPartTypes = [
      { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      { type: "input_image", image_url: "data:image/png;base64,AAAA" },
      { type: "audio", source: { data: "AAAA" } },
      { type: "input_audio", input_audio: { data: "AAAA", format: "wav" } },
      { type: "file", file: { file_id: "file-1" } },
      { type: "document", source: { type: "base64", data: "AAAA" } },
      { type: "pdf", data: "AAAA" },
    ];
    for (const media of mediaPartTypes) {
      const original = {
        model: "m",
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: "email budi@mail.com" }, media],
          },
        ],
      };
      const before = JSON.stringify(original);
      const res = maskRequestBodyForYurShield(original, { nonce: NONCE });
      expect(res.blockedMedia).toBe(true);
      expect(res.decision).toBe("blocked");
      expect(res.reasonCode).toBe("blocked_media");
      expect(res.body.messages[0].content[0].text).toBe(`email [YS:${NONCE}:EMAIL:1]`);
      expect(JSON.stringify(original)).toBe(before);
    }
  });

  it("media di Responses input dan Gemini inlineData/fileData → blockedMedia", () => {
    const r = maskRequestBodyForYurShield({
      model: "m",
      input: [{ type: "message", role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,AAAA" }] }],
    });
    expect(r.blockedMedia).toBe(true);
    expect(r.reasonCode).toBe("blocked_media");

    for (const part of [
      { inlineData: { mimeType: "image/png", data: "AAAA" } },
      { fileData: { mimeType: "application/pdf", fileUri: "gs://x/y" } },
      { inline_data: { mime_type: "audio/wav", data: "AAAA" } },
    ]) {
      const g = maskRequestBodyForYurShield({
        model: "m",
        contents: [{ role: "user", parts: [part] }],
      });
      expect(g.blockedMedia).toBe(true);
      expect(g.decision).toBe("blocked");
      expect(g.reasonCode).toBe("blocked_media");
    }
  });

  it("media di tool_result Anthropic → blockedMedia", () => {
    const res = maskRequestBodyForYurShield({
      model: "claude-x",
      messages: [
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: [
                { type: "text", text: "budi@mail.com" },
                { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
              ],
            },
          ],
        },
      ],
    }, { nonce: NONCE });
    expect(res.blockedMedia).toBe(true);
    expect(res.decision).toBe("blocked");
    expect(res.reasonCode).toBe("blocked_media");
    expect(res.body.messages[0].content[0].content[0].text).toBe(`[YS:${NONCE}:EMAIL:1]`);
  });

  it("kredensial menang atas media: decision blocked blocked_credential", () => {
    const res = maskRequestBodyForYurShield({
      model: "m",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "api_key = \"ABCDEF123456\"" },
            { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
          ],
        },
      ],
    });
    expect(res.blockedMedia).toBe(true);
    expect(res.decision).toBe("blocked");
    expect(res.reasonCode).toBe("blocked_credential");
    expect(hasCredentialType(res.detectedTypes)).toBe(true);
  });

  it("semua tipe yang dapat di-mask (PII/PATH/PROJECT) → decision masked, bukan blocked", () => {
    for (const body of [
      { model: "m", messages: [{ role: "user", content: "budi@mail.com" }] },
      { model: "m", messages: [{ role: "user", content: "081234567890" }] },
      { model: "m", messages: [{ role: "user", content: "NIK 3201010101010001" }] },
      { model: "m", messages: [{ role: "user", content: "4111111111111111" }] },
      { model: "m", messages: [{ role: "user", content: "NPWP 01.234.567.8-901.000" }] },
      { model: "m", messages: [{ role: "user", content: "/home/budi/secret.txt" }] },
      { model: "m", messages: [{ role: "user", content: 'project: "rahasia-alpha"' }] },
    ]) {
      const res = maskRequestBodyForYurShield(body, { nonce: NONCE });
      expect(res.decision).toBe("masked");
      expect(res.reasonCode).toBe("masked");
      expect(res.maskedCount).toBe(1);
    }
  });

  it("semua tipe kredensial → blocked_credential", () => {
    for (const text of [
      "api_key = \"ABCDEF123456\"",
      "token = \"abc12345\"",
      "password = \"hunter2\"",
      "secret = \"topsecret123\"",
      "postgres://user:pass123@db.example.com:5432/app",
      "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----",
    ]) {
      const res = maskRequestBodyForYurShield(
        { model: "m", messages: [{ role: "user", content: text }] },
        { nonce: NONCE }
      );
      expect(res.decision).toBe("blocked");
      expect(res.reasonCode).toBe("blocked_credential");
      expect(hasCredentialType(res.detectedTypes)).toBe(true);
    }
  });

  it("customPatterns diteruskan ke masking body", () => {
    const res = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "tinggal di Kampung Melati" }] },
      { nonce: NONCE, customPatterns: ["Kampung Melati"] }
    );
    expect(res.detectedTypes).toEqual(["CUSTOM"]);
    expect(res.body.messages[0].content).toBe(`tinggal di [YS:${NONCE}:CUSTOM:1]`);
  });

  it("body kosong/null → allow allowed_clean", () => {
    const r0 = maskRequestBodyForYurShield(null);
    expect(r0.decision).toBe("allow");
    expect(r0.reasonCode).toBe("allowed_clean");
    expect(r0.body).toBeNull();
    const r1 = maskRequestBodyForYurShield({}, { nonce: NONCE });
    expect(r1.decision).toBe("allow");
    expect(r1.reasonCode).toBe("allowed_clean");
  });

  it("body bukan objek → YurShieldScanError blocked_scan_error (fail-closed)", () => {
    expect(() => maskRequestBodyForYurShield("teks")).toThrowError(YurShieldScanError);
    try {
      maskRequestBodyForYurShield("teks");
      expect.unreachable();
    } catch (err) {
      expect(err.name).toBe("YurShieldScanError");
      expect(err.reasonCode).toBe("blocked_scan_error");
    }
  });

  it("body tidak JSON-serializable (circular/BigInt) → blocked_scan_error", () => {
    const circular = { model: "m" };
    circular.self = circular;
    for (const bad of [circular, { model: "m", n: 1n }]) {
      try {
        maskRequestBodyForYurShield(bad);
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(YurShieldScanError);
        expect(err.reasonCode).toBe("blocked_scan_error");
      }
    }
  });

  it("string melebihi MAX_STRING_BYTES → YurShieldScanError blocked_scan_limit", () => {
    const big = "a".repeat(MAX_STRING_BYTES + 1);
    try {
      maskRequestBodyForYurShield({ model: "m", messages: [{ role: "user", content: big }] });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(YurShieldScanError);
      expect(err.reasonCode).toBe("blocked_scan_limit");
    }
  });

  it("body melebihi MAX_BODY_BYTES → YurShieldScanError blocked_scan_limit", () => {
    const big = "a".repeat(MAX_BODY_BYTES + 1);
    try {
      maskRequestBodyForYurShield({ model: "m", prompt: big });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(YurShieldScanError);
      expect(err.reasonCode).toBe("blocked_scan_limit");
    }
  });

  it("batas custom maxStringBytes/maxBodyBytes dihormati", () => {
    expect(() =>
      maskTextWithYurShieldCtx("abcdefghij", createYurShieldMaskContext(), {
        maxStringBytes: 5,
      })
    ).toThrowError(YurShieldScanError);
    try {
      maskRequestBodyForYurShield(
        { model: "m", messages: [{ role: "user", content: "hello world" }] },
        { maxBodyBytes: 10 }
      );
      expect.unreachable();
    } catch (err) {
      expect(err.reasonCode).toBe("blocked_scan_limit");
    }
  });

  it("string multibyte dihitung dalam byte UTF-8, bukan jumlah karakter", () => {
    // 3 byte per karakter: 3x melebihi batas 6 byte walau hanya 3 karakter.
    try {
      maskTextWithYurShieldCtx("éééé", createYurShieldMaskContext(), { maxStringBytes: 6 });
      expect.unreachable();
    } catch (err) {
      expect(err.reasonCode).toBe("blocked_scan_limit");
    }
  });

  it("melempar error scanner → fail-closed blocked_scan_error (tidak mengembalikan body asli)", () => {
    const getterBody = {};
    Object.defineProperty(getterBody, "messages", {
      enumerable: true,
      get() {
        throw new Error("boom scanner");
      },
    });
    try {
      maskRequestBodyForYurShield(getterBody);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(YurShieldScanError);
      expect(err.reasonCode).toBe("blocked_scan_error");
    }
  });
});

describe("unmask non-streaming", () => {
  it("tidak double-escape path Windows dan backslash", () => {
    const original = "baca C:\\Users\\budi\\secret.txt sekarang";
    const { masked, ctx } = maskText(original);
    expect(masked).toBe(`baca [YS:${NONCE}:PATH:1] sekarang`);
    expect(unmaskTextWithCtx(masked, ctx)).toBe(original);
  });

  it("tidak double-escape JSON string hasil mask JSON", () => {
    const original = { to: "C:\\Users\\budi\\a.txt", msg: "line1\nline2 \"quote\"" };
    const res = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: JSON.stringify(original) }] },
      { nonce: NONCE }
    );
    expect(res.body.messages[0].content).not.toContain("budi");
    const unmaskedJson = unmaskJsonTextWithCtx(
      JSON.stringify({ content: res.body.messages[0].content }),
      res.ctx
    );
    expect(JSON.parse(JSON.parse(unmaskedJson).content)).toEqual(original);
  });

  it("unmaskJsonTextWithCtx memulihkan nilai string bersarang", () => {
    const original = { a: "budi@mail.com", b: ["081234567890", { c: "/home/budi/x" }] };
    const { masked, ctx } = maskText(JSON.stringify(original));
    expect(JSON.parse(unmaskJsonTextWithCtx(masked, ctx))).toEqual(original);
  });

  it("nilai asli berisi placeholder literal pengguna tidak berubah", () => {
    const original = "email budi@mail.com dan literal [EMAIL_1]";
    const { masked, ctx } = maskText(original);
    expect(unmaskTextWithCtx(masked, ctx)).toBe(original);
  });
});

describe("streaming unmask YurShield", () => {
  it("OpenAI SSE: placeholder terbelah antar-chunk di-unmask utuh (satu channel)", async () => {
    const { masked, ctx } = maskText("email budi@mail.com selesai");
    expect(masked).toBe(`email [YS:${NONCE}:EMAIL:1] selesai`);
    const splitAt = masked.indexOf(":EMAIL");
    const part1 = masked.slice(0, splitAt);
    const part2 = masked.slice(splitAt);
    const sse =
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: part1 } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: part2 } }] })}\n\n` +
      `data: [DONE]\n\n`;
    // potong SSE di tengah event juga
    const chunks = [sse.slice(0, 17), sse.slice(17, 60), sse.slice(60)];
    const out = await pipeStream(createYurShieldUnmaskStream(ctx), chunks);
    const events = sseData(out);
    expect(events.map((e) => e.choices[0].delta.content).join("")).toBe("email budi@mail.com selesai");
  });

  it("OpenAI SSE: placeholder terbelah tiga delta di-unmask utuh", async () => {
    const { ctx } = maskText("x");
    // buat ctx dengan placeholder penuh
    const maskedRes = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "hubungi budi@mail.com" }] },
      { nonce: NONCE }
    );
    const c = maskedRes.ctx;
    expect(maskedRes.body.messages[0].content).toBe(`hubungi [YS:${NONCE}:EMAIL:1]`);
    const ph = `[YS:${NONCE}:EMAIL:1]`;
    const parts = [ph.slice(0, 4), ph.slice(4, 20), ph.slice(20)];
    const sse = parts
      .map(
        (p, i) =>
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: i === 0 ? `hubungi ${p}` : p } }],
          })}\n\n`
      )
      .join("") + "data: [DONE]\n\n";
    const out = await pipeStream(createYurShieldUnmaskStream(c), [sse]);
    const events = sseData(out);
    expect(events.map((e) => e.choices[0].delta.content).join("")).toBe("hubungi budi@mail.com");
    expect(ctx.map.size).toBe(0);
  });

  it("OpenAI SSE: multi-choice index punya buffer terpisah (tidak saling mencemari)", async () => {
    // Dua channel masing-masing memegang prefix placeholder berbeda.
    const res0 = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "budi@mail.com" }] },
      { nonce: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
    );
    const res1 = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "citra@mail.com" }] },
      { nonce: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }
    );
    const ph0 = `[YS:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:EMAIL:1]`;
    const ph1 = `[YS:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:EMAIL:1]`;
    const ctx = {
      map: new Map([...res0.ctx.map, ...res1.ctx.map]),
      maxPlaceholderLen: Math.max(res0.ctx.maxPlaceholderLen, res1.ctx.maxPlaceholderLen),
    };
    const sse =
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: ph0.slice(0, 8) } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ index: 1, delta: { content: ph1.slice(0, 8) } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: ph0.slice(8) } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ index: 1, delta: { content: ph1.slice(8) } }] })}\n\n` +
      "data: [DONE]\n\n";
    const out = await pipeStream(createYurShieldUnmaskStream(ctx), [sse]);
    const events = sseData(out);
    const c0 = events.filter((e) => e.choices[0].index === 0).map((e) => e.choices[0].delta.content).join("");
    const c1 = events.filter((e) => e.choices[0].index === 1).map((e) => e.choices[0].delta.content).join("");
    expect(c0).toBe("budi@mail.com");
    expect(c1).toBe("citra@mail.com");
  });

  it("OpenAI SSE: content, reasoning_content, dan tool_calls arguments per-index bercampur", async () => {
    const bodyRes = maskRequestBodyForYurShield(
      {
        model: "m",
        messages: [
          {
            role: "assistant",
            content: "jawab budi@mail.com",
            reasoning_content: "pikir ani@mail.com",
            tool_calls: [
              { id: "t0", type: "function", function: { name: "f", arguments: '{"to":"citra@mail.com"}' } },
              { id: "t1", type: "function", function: { name: "g", arguments: '{"to":"dewi@mail.com"}' } },
            ],
          },
        ],
      },
      { nonce: NONCE }
    );
    const res = bodyRes.ctx;
    const content = bodyRes.body.messages[0].content;
    const reasoning = bodyRes.body.messages[0].reasoning_content;
    const arg0 = bodyRes.body.messages[0].tool_calls[0].function.arguments;
    const arg1 = bodyRes.body.messages[0].tool_calls[1].function.arguments;
    const split = (s) => [s.slice(0, Math.floor(s.length / 2)), s.slice(Math.floor(s.length / 2))];
    const [c1, c2] = split(content);
    const [r1, r2] = split(reasoning);
    const [a01, a02] = split(arg0);
    const [a11, a12] = split(arg1);
    const events = [
      { choices: [{ index: 0, delta: { content: c1, reasoning_content: r1 } }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: a01 } }, { index: 1, function: { arguments: a11 } }] } }] },
      { choices: [{ index: 0, delta: { content: c2, reasoning_content: r2 } }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, function: { arguments: a12 } }, { index: 0, function: { arguments: a02 } }] } }] },
    ];
    const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
    const out = await pipeStream(createYurShieldUnmaskStream(res), [sse]);
    const parsed = sseData(out);
    let contentOut = "";
    let reasoningOut = "";
    const argsOut = ["", ""];
    for (const e of parsed) {
      const d = e.choices[0].delta;
      if (d.content) contentOut += d.content;
      if (d.reasoning_content) reasoningOut += d.reasoning_content;
      if (Array.isArray(d.tool_calls)) {
        for (const tc of d.tool_calls) argsOut[tc.index] += tc.function.arguments || "";
      }
    }
    expect(contentOut).toBe("jawab budi@mail.com");
    expect(reasoningOut).toBe("pikir ani@mail.com");
    expect(JSON.parse(argsOut[0])).toEqual({ to: "citra@mail.com" });
    expect(JSON.parse(argsOut[1])).toEqual({ to: "dewi@mail.com" });
  });

  it("Claude SSE: text_delta per content block index dengan placeholder terbelah", async () => {
    const res = maskRequestBodyForYurShield(
      { model: "claude-x", messages: [{ role: "user", content: "budi@mail.com dan citra@mail.com" }] },
      { nonce: NONCE }
    );
    const text = res.body.messages[0].content;
    const ph1 = `[YS:${NONCE}:EMAIL:1]`;
    const ph2 = `[YS:${NONCE}:EMAIL:2]`;
    expect(text).toBe(`${ph1} dan ${ph2}`);
    const events = [
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ph1.slice(0, 9) } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ph1.slice(9) + " dan " } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ph2.slice(0, 5) } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ph2.slice(5) } },
      { type: "content_block_stop", index: 0 },
      { type: "message_stop" },
    ];
    const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    const parsed = sseData(out);
    const combined = parsed
      .filter((e) => e.type === "content_block_delta")
      .map((e) => e.delta.text)
      .join("");
    expect(combined).toBe("budi@mail.com dan citra@mail.com");
    // non-content events tidak berubah
    expect(parsed.find((e) => e.type === "message_stop")).toEqual({ type: "message_stop" });
  });

  it("Claude SSE: thinking_delta terbelah dan thinking_done tidak bocor", async () => {
    const res = maskRequestBodyForYurShield(
      { model: "claude-x", messages: [{ role: "user", content: "pikir /home/budi/secret.txt" }] },
      { nonce: NONCE }
    );
    const masked = res.body.messages[0].content;
    const events = [
      { type: "content_block_start", index: 1, content_block: { type: "thinking", thinking: "" } },
      { type: "content_block_delta", index: 1, delta: { type: "thinking_delta", thinking: masked.slice(0, 14) } },
      { type: "content_block_delta", index: 1, delta: { type: "thinking_delta", thinking: masked.slice(14) } },
      { type: "content_block_stop", index: 1 },
    ];
    const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    const combined = sseData(out)
      .filter((e) => e.type === "content_block_delta")
      .map((e) => e.delta.thinking)
      .join("");
    expect(combined).toBe("pikir /home/budi/secret.txt");
  });

  it("Claude SSE: input_json_delta per content block index ter-unmask dan JSON valid", async () => {
    const argsObj = { path: "/home/budi/secret.txt", to: "budi@mail.com" };
    const res = maskRequestBodyForYurShield(
      {
        model: "claude-x",
        messages: [
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_1", name: "f", input: argsObj }],
          },
        ],
      },
      { nonce: NONCE }
    );
    const maskedInput = res.body.messages[0].content[0].input;
    const json = JSON.stringify(maskedInput);
    const events = [
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "f", input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json.slice(0, 7) } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json.slice(7, 25) } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json.slice(25) } },
      { type: "content_block_stop", index: 0 },
    ];
    const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    const combined = sseData(out)
      .filter((e) => e.type === "content_block_delta")
      .map((e) => e.delta.partial_json)
      .join("");
    expect(JSON.parse(combined)).toEqual(argsObj);
  });

  it("Responses SSE: output_text.delta terbelah + output_text.done", async () => {
    const res = maskRequestBodyForYurShield(
      { model: "m", input: "budi@mail.com" },
      { nonce: NONCE }
    );
    const ph = `[YS:${NONCE}:EMAIL:1]`;
    const events = [
      { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: ph.slice(0, 10) },
      { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: ph.slice(10) },
      { type: "response.output_text.done", item_id: "msg_1", output_index: 0, content_index: 0, text: ph },
    ];
    const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    const parsed = sseData(out);
    const deltas = parsed.filter((e) => e.type === "response.output_text.delta").map((e) => e.delta).join("");
    expect(deltas).toBe("budi@mail.com");
    expect(parsed.find((e) => e.type === "response.output_text.done").text).toBe("budi@mail.com");
  });

  it("Responses SSE: reasoning_summary_text.delta dan function_call_arguments.delta terpisah", async () => {
    const res = maskRequestBodyForYurShield(
      {
        model: "m",
        input: [
          { type: "reasoning", summary: [{ type: "summary_text", text: "pikir ani@mail.com" }] },
          { type: "function_call", call_id: "call_1", name: "f", arguments: '{"to":"citra@mail.com"}' },
        ],
      },
      { nonce: NONCE }
    );
    const reasoning = res.body.input[0].summary[0].text;
    const args = res.body.input[1].arguments;
    const events = [
      { type: "response.reasoning_summary_text.delta", item_id: "rs_1", output_index: 0, summary_index: 0, delta: reasoning.slice(0, 12) },
      { type: "response.reasoning_summary_text.delta", item_id: "rs_1", output_index: 0, summary_index: 0, delta: reasoning.slice(12) },
      { type: "response.function_call_arguments.delta", item_id: "call_1", output_index: 1, delta: args.slice(0, 10) },
      { type: "response.function_call_arguments.delta", item_id: "call_1", output_index: 1, delta: args.slice(10) },
    ];
    const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    const parsed = sseData(out);
    expect(
      parsed.filter((e) => e.type === "response.reasoning_summary_text.delta").map((e) => e.delta).join("")
    ).toBe("pikir ani@mail.com");
    const argsOut = parsed
      .filter((e) => e.type === "response.function_call_arguments.delta")
      .map((e) => e.delta)
      .join("");
    expect(JSON.parse(argsOut)).toEqual({ to: "citra@mail.com" });
  });

  it("Responses SSE: custom_tool_call_input.delta dan response.completed text penuh", async () => {
    const res = maskRequestBodyForYurShield(
      {
        model: "m",
        input: [
          { type: "custom_tool_call", call_id: "call_2", name: "f", input: "budi@mail.com" },
        ],
      },
      { nonce: NONCE }
    );
    const maskedInput = res.body.input[0].input;
    const events = [
      { type: "response.custom_tool_call_input.delta", item_id: "call_2", output_index: 0, delta: maskedInput.slice(0, 11) },
      { type: "response.custom_tool_call_input.delta", item_id: "call_2", output_index: 0, delta: maskedInput.slice(11) },
      {
        type: "response.completed",
        response: {
          output: [
            { type: "message", content: [{ type: "output_text", text: maskedInput }] },
          ],
          output_text: maskedInput,
        },
      },
    ];
    const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    const parsed = sseData(out);
    expect(
      parsed
        .filter((e) => e.type === "response.custom_tool_call_input.delta")
        .map((e) => e.delta)
        .join("")
    ).toBe("budi@mail.com");
    const completed = parsed.find((e) => e.type === "response.completed");
    expect(completed.response.output_text).toBe("budi@mail.com");
    expect(completed.response.output[0].content[0].text).toBe("budi@mail.com");
  });

  it("stream tanpa [DONE]: sisa pending di-flush lewat template event terakhir", async () => {
    const res = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "budi@mail.com" }] },
      { nonce: NONCE }
    );
    const ph = `[YS:${NONCE}:EMAIL:1]`;
    const events = [
      { choices: [{ index: 0, delta: { content: "awal " + ph.slice(0, 6) } }] },
      { choices: [{ index: 0, delta: { content: ph.slice(6, 12) } }] },
    ];
    const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    const combined = sseData(out).map((e) => e.choices[0].delta.content).join("");
    // stream ditutup di tengah placeholder: tidak kehilangan byte yang sudah dikirim
    expect(combined).toBe(`awal ${ph.slice(0, 12)}`);
  });

  it("stream tanpa placeholder (ctx kosong) adalah passthrough byte-exact", async () => {
    const input = "event: ping\ndata: {\"hello\":\"world\"}\n\n: komentar\n";
    const out = await pipeStream(createYurShieldUnmaskStream({ map: new Map(), maxPlaceholderLen: 0 }), [input]);
    expect(out).toBe(input);
  });

  it("event non-data (event:, id:, retry:, komentar) dipertahankan", async () => {
    const res = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "budi@mail.com" }] },
      { nonce: NONCE }
    );
    const ph = `[YS:${NONCE}:EMAIL:1]`;
    const sse =
      `event: message_start\nid: 1\n: komentar\n\n` +
      `event: message_delta\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: { content: ph } }] })}\n\n` +
      `data: [DONE]\n\n`;
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    expect(out).toContain("event: message_start\nid: 1\n: komentar\n\n");
    expect(out).toContain("event: message_delta\n");
    expect(sseData(out)[0].choices[0].delta.content).toBe("budi@mail.com");
  });

  it("path Windows di SSE tidak double-escape (JSON hasil parse memuat backslash tunggal)", async () => {
    const res = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "C:\\Users\\budi\\secret.txt" }] },
      { nonce: NONCE }
    );
    const ph = `[YS:${NONCE}:PATH:1]`;
    const sse =
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: ph.slice(0, 12) } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: ph.slice(12) } }] })}\n\n` +
      `data: [DONE]\n\n`;
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    const combined = sseData(out).map((e) => e.choices[0].delta.content).join("");
    expect(combined).toBe("C:\\Users\\budi\\secret.txt");
    expect(combined).not.toBe("C:\\\\Users\\\\budi\\\\secret.txt");
  });

  it("literal [EMAIL_1] dan [YS:...] pengguna tidak berubah di stream", async () => {
    const res = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "budi@mail.com" }] },
      { nonce: NONCE }
    );
    const ph = `[YS:${NONCE}:EMAIL:1]`;
    const sse =
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `literal [EMAIL_1] [YS:lain:EMAIL:1] ${ph}` } }] })}\n\n` +
      `data: [DONE]\n\n`;
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    expect(sseData(out)[0].choices[0].delta.content).toBe(
      "literal [EMAIL_1] [YS:lain:EMAIL:1] budi@mail.com"
    );
  });
});

describe("perf gate dan baseline legacy", () => {
  function p95(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
    return sorted[idx];
  }

  it("scan 64 KB tanpa '@' cepat (linear, bukan kuadratik)", () => {
    const text = "a".repeat(65536);
    // warmup
    for (let i = 0; i < 5; i += 1) detectSensitiveSpans(text);
    const times = [];
    for (let i = 0; i < 30; i += 1) {
      const t0 = performance.now();
      detectSensitiveSpans(text);
      times.push(performance.now() - t0);
    }
    expect(p95(times)).toBeLessThan(10);
  });

  it("scan ~288 KB kode p95 <= 10 ms per 100 KB", () => {
    const unit = [
      "export async function handleRequest(req, res) {",
      "  const apiKey = process.env.OPENAI_API_KEY;",
      "  const url = \"https://example.com/v1/chat/completions\";",
      "  const max_tokens = 4096;",
      "  const id = \"550e8400-e29b-41d4-a716-446655440000\";",
      "  const order = 1234567890123456;",
      "  return { req, res, apiKey, url, max_tokens, id, order };",
      "}",
      "",
    ].join("\n");
    const text = unit.repeat(Math.ceil((288 * 1024) / unit.length));
    const kb = Buffer.byteLength(text, "utf8") / 1024;
    expect(kb).toBeGreaterThan(280);
    for (let i = 0; i < 5; i += 1) detectSensitiveSpans(text);
    const times = [];
    for (let i = 0; i < 25; i += 1) {
      const t0 = performance.now();
      detectSensitiveSpans(text);
      times.push(performance.now() - t0);
    }
    const per100kb = p95(times) / (kb / 100);
    expect(per100kb).toBeLessThanOrEqual(10);
  });

  it("masking body kecil p95 <= 10 ms per 100 KB", () => {
    const text = "halo budi@mail.com ".repeat(2048); // ~40 KB
    const body = { model: "m", messages: [{ role: "user", content: text }] };
    for (let i = 0; i < 5; i += 1) maskRequestBodyForYurShield(body);
    const times = [];
    for (let i = 0; i < 25; i += 1) {
      const t0 = performance.now();
      maskRequestBodyForYurShield(body);
      times.push(performance.now() - t0);
    }
    const kb = Buffer.byteLength(text, "utf8") / 1024;
    const p95ms = p95(times);
    expect(p95ms / (kb / 100)).toBeLessThanOrEqual(10);
  });

  it("baseline legacy piiMasking tetap utuh (tool role dilewati, placeholder [TYPE_n])", () => {
    const body = {
      messages: [
        { role: "user", content: "budi@mail.com" },
        { role: "tool", content: "ani@mail.com" },
      ],
    };
    const ctx = legacyMaskRequestBody(body);
    expect(body.messages[0].content).toBe("hubungi [EMAIL_1]".replace("hubungi ", ""));
    expect(body.messages[1].content).toBe("ani@mail.com");
    expect(ctx.map.size).toBe(1);
    expect(legacyUnmaskText("[EMAIL_1]", ctx)).toBe("budi@mail.com");

    const legacyCtx = createMaskContext();
    expect(legacyMaskText("budi@mail.com", [], legacyCtx)).toBe("[EMAIL_1]");
    expect(legacyMaskText("budi@mail.com", [], legacyCtx)).toBe("[EMAIL_1]");
  });
});
