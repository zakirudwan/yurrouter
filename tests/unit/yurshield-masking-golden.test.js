// YurShield Batch 1 — golden 144 kasus (36 sampel × 4 format) + behavior/streaming.
//
// Setiap kasus golden memverifikasi:
//   input body (tidak dimutasi) → masked body (rahasia hilang) → unmasked body
//   byte-exact deep-equal dengan input.
import { describe, expect, it } from "vitest";
import { DECISIONS, REASON_CODES } from "@/lib/yur/yurshield/constants.js";
import {
  createYurShieldMaskContext,
  maskRequestBodyForYurShield,
  maskTextWithYurShieldCtx,
} from "@/lib/yur/yurshield/masking.js";
import {
  createYurShieldUnmaskStream,
  unmaskJsonTextWithCtx,
  unmaskTextWithCtx,
} from "@/lib/yur/yurshield/unmask.js";

const NONCE = "0123456789abcdef0123456789abcdef";

const CREDENTIAL_TYPES = new Set(["SECRET", "API_KEY", "TOKEN", "PASSWORD"]);

function unmaskDeep(value, ctx, keyName = "") {
  if (typeof value === "string") {
    return unmaskTextWithCtx(value, ctx, {
      jsonEscape: keyName === "arguments" || keyName === "partial_json",
    });
  }
  if (Array.isArray(value)) return value.map((v) => unmaskDeep(v, ctx, keyName));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = unmaskDeep(v, ctx, k);
    return out;
  }
  return value;
}

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

const SAMPLES = [
  // PII
  { type: "EMAIL", raw: "budi.santoso@mail.com", text: "hubungi budi.santoso@mail.com" },
  { type: "EMAIL", raw: "a.b+c@sub.example.co.id", text: "email a.b+c@sub.example.co.id" },
  { type: "EMAIL", raw: "Admin.User@Example.COM", text: "email Admin.User@Example.COM" },
  { type: "PHONE", raw: "081234567890", text: "telp 081234567890" },
  { type: "PHONE", raw: "+62 812-3456-7890", text: "telp +62 812-3456-7890" },
  { type: "PHONE", raw: "6281234567890", text: "wa 6281234567890" },
  { type: "NIK", raw: "3201010101010001", text: "NIK 3201010101010001" },
  { type: "NIK", raw: "3201410101010001", text: "NIK 3201410101010001" },
  { type: "CARD", raw: "4111111111111111", text: "kartu 4111111111111111" },
  { type: "CARD", raw: "4111 1111 1111 1111", text: "kartu 4111 1111 1111 1111" },
  { type: "CARD", raw: "378282246310005", text: "amex 378282246310005" },
  { type: "NPWP", raw: "01.234.567.8-901.000", text: "NPWP 01.234.567.8-901.000" },
  { type: "NPWP", raw: "123456789012345", text: "NPWP 123456789012345" },
  { type: "CUSTOM", raw: "Kampung Melati", text: "tinggal di Kampung Melati", customPatterns: ["Kampung Melati"] },
  // SECRET / kredensial
  {
    type: "SECRET",
    raw: "-----BEGIN RSA PRIVATE KEY-----",
    text: "-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwgg\n-----END RSA PRIVATE KEY-----",
  },
  {
    type: "SECRET",
    raw: "-----BEGIN PRIVATE KEY-----",
    text: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwgg\n-----END PRIVATE KEY-----",
  },
  {
    type: "SECRET",
    raw: "postgres://user:pass123@db.example.com:5432/app",
    text: "db postgres://user:pass123@db.example.com:5432/app",
  },
  { type: "SECRET", raw: "topsecret123", text: 'secret = "topsecret123"' },
  { type: "API_KEY", raw: "sk-ant-abcdefghijklmnop", text: "key sk-ant-abcdefghijklmnop" },
  { type: "API_KEY", raw: "sk-proj-abcdefghijklmnop", text: "key sk-proj-abcdefghijklmnop" },
  { type: "API_KEY", raw: "sk_live_abcdefghijklmnop1234", text: "key sk_live_abcdefghijklmnop1234" },
  { type: "API_KEY", raw: "AKIAIOSFODNN7EXAMPLE", text: "aws AKIAIOSFODNN7EXAMPLE" },
  { type: "API_KEY", raw: "ghp_abcdefghijklmnopqrstuvwxyz0123456789", text: "gh ghp_abcdefghijklmnopqrstuvwxyz0123456789" },
  { type: "API_KEY", raw: "AIzaSyA1234567890abcdefghijklmnopqrstuvw", text: "gcp AIzaSyA1234567890abcdefghijklmnopqrstuvw" },
  { type: "API_KEY", raw: "ABCDEF123456", text: 'api_key = "ABCDEF123456"' },
  { type: "TOKEN", raw: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop", text: "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop" },
  { type: "TOKEN", raw: "abcdef1234567890", text: "Authorization: Bearer abcdef1234567890" },
  { type: "TOKEN", raw: "abc12345", text: 'token = "abc12345"' },
  { type: "PASSWORD", raw: "hunter2", text: 'password = "hunter2"' },
  { type: "PASSWORD", raw: "supersecret1", text: "DB_PASSWORD=supersecret1" },
  { type: "PASSWORD", raw: "correct horse", text: 'passphrase = "correct horse"' },
  // Lokasi / proyek
  { type: "PATH", raw: "/home/budi/secret.txt", text: "baca /home/budi/secret.txt" },
  { type: "PATH", raw: "C:\\Users\\budi\\secret.txt", text: "baca C:\\Users\\budi\\secret.txt" },
  { type: "PATH", raw: "~/projects/private/notes.md", text: "baca ~/projects/private/notes.md" },
  { type: "PROJECT", raw: "merger-alpha", text: 'project: "merger-alpha"' },
  { type: "PROJECT", raw: "internal-finance", text: 'repo = "internal-finance"' },
  { type: "PROJECT", raw: "secret-sauce", text: 'projectName = "secret-sauce"' },
];

const FORMATS = ["openai", "anthropic", "responses", "gemini"];

function buildBody(format, text) {
  switch (format) {
    case "openai":
      return {
        model: "gpt-golden",
        messages: [
          { role: "system", content: `system ${text}` },
          { role: "user", content: `user ${text}` },
          { role: "tool", tool_call_id: "call_1", content: `tool ${text}` },
          {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "echo", arguments: JSON.stringify({ query: text }) },
              },
            ],
          },
        ],
      };
    case "anthropic":
      return {
        model: "claude-golden",
        system: [{ type: "text", text: `system ${text}` }],
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: `user ${text}` },
              { type: "tool_result", tool_use_id: "toolu_1", content: `tool ${text}` },
            ],
          },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: `thinking ${text}` },
              {
                type: "tool_use",
                id: "toolu_2",
                name: "echo",
                input: { query: text },
              },
            ],
          },
        ],
      };
    case "responses":
      return {
        model: "gpt-golden",
        instructions: `instructions ${text}`,
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: `user ${text}` }],
          },
          {
            type: "reasoning",
            summary: [{ type: "summary_text", text: `reasoning ${text}` }],
          },
          {
            type: "function_call",
            call_id: "call_1",
            name: "echo",
            arguments: JSON.stringify({ query: text }),
          },
          { type: "function_call_output", call_id: "call_1", output: `output ${text}` },
        ],
      };
    case "gemini":
      return {
        model: "gemini-golden",
        systemInstruction: { parts: [{ text: `system ${text}` }] },
        contents: [
          { role: "user", parts: [{ text: `user ${text}` }] },
          {
            role: "model",
            parts: [
              { functionCall: { name: "echo", args: { query: text } } },
              { functionResponse: { name: "echo", response: { result: `output ${text}` } } },
            ],
          },
        ],
      };
    default:
      throw new Error(`format tidak dikenal: ${format}`);
  }
}

function occurrencesFor(format) {
  // openai: system/user/tool/arguments = 4; anthropic: system/user/tool_result/
  // thinking/tool_use.input = 5; responses: instructions/message/reasoning/
  // arguments/output = 5; gemini: system/user/functionCall/functionResponse = 4.
  if (format === "openai" || format === "gemini") return 4;
  return 5;
}

describe("YurShield golden: 36 sampel × 4 format = 144 kasus", () => {
  for (const sample of SAMPLES) {
    for (const format of FORMATS) {
      it(`${format}: ${sample.type} → mask → unmask byte-exact`, () => {
        const original = buildBody(format, sample.text);
        const before = JSON.stringify(original);
        const opts = { nonce: NONCE, ...(sample.customPatterns ? { customPatterns: sample.customPatterns } : {}) };
        const res = maskRequestBodyForYurShield(original, opts);

        // 1. body asli tidak dimutasi
        expect(JSON.stringify(original)).toBe(before);

        // 2. tipe terdeteksi dan jumlah kemunculan sesuai
        expect(res.detectedTypes).toContain(sample.type);
        expect(res.detectedCounts[sample.type]).toBe(occurrencesFor(format));
        expect(res.maskedCount).toBe(occurrencesFor(format));

        // 3. keputusan: kredensial → blocked_credential, lainnya → masked
        if (CREDENTIAL_TYPES.has(sample.type)) {
          expect(res.decision).toBe(DECISIONS.BLOCKED);
          expect(res.reasonCode).toBe(REASON_CODES.BLOCKED_CREDENTIAL);
        } else {
          expect(res.decision).toBe(DECISIONS.MASKED);
          expect(res.reasonCode).toBe(REASON_CODES.MASKED);
        }
        expect(res.blockedMedia).toBe(false);

        // 4. rahasia asli tidak muncul di body bermask
        const maskedJson = JSON.stringify(res.body);
        expect(maskedJson).not.toContain(JSON.stringify(sample.raw).slice(1, -1));
        expect(maskedJson).toContain(`[YS:${NONCE}:${sample.type}:1]`);
        expect(res.ctx.map.size).toBeGreaterThan(0);

        // 5. unmask deep-equal byte-exact ke input
        expect(unmaskDeep(res.body, res.ctx)).toEqual(original);
        expect(JSON.stringify(unmaskDeep(res.body, res.ctx))).toBe(before);
      });
    }
  }
});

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

describe("YurShield behavior & streaming (15+ kasus)", () => {
  it("B01: body bersih di semua format → allow/allowed_clean tanpa ubah isi", () => {
    for (const format of FORMATS) {
      const body = buildBody(format, "tidak ada rahasia di sini");
      const res = maskRequestBodyForYurShield(body, { nonce: NONCE });
      expect(res.decision).toBe("allow");
      expect(res.reasonCode).toBe("allowed_clean");
      expect(res.maskedCount).toBe(0);
      expect(res.body).toEqual(body);
      expect(res.ctx.map.size).toBe(0);
    }
  });

  it("B02: role tool di OpenAI Chat Completions IKUT di-mask (strict, beda dari legacy)", () => {
    const body = {
      model: "m",
      messages: [{ role: "tool", tool_call_id: "c1", content: "budi@mail.com" }],
    };
    const res = maskRequestBodyForYurShield(body, { nonce: NONCE });
    expect(res.body.messages[0].content).toBe(`[YS:${NONCE}:EMAIL:1]`);
    expect(res.decision).toBe("masked");
  });

  it("B03: banyak tipe dalam satu teks → detectedTypes urut kemunculan dan counts akurat", () => {
    const text = "budi@mail.com 081234567890 /home/budi/x.txt";
    const body = { model: "m", messages: [{ role: "user", content: text }] };
    const res = maskRequestBodyForYurShield(body, { nonce: NONCE });
    expect(res.detectedTypes).toEqual(["EMAIL", "PHONE", "PATH"]);
    expect(res.detectedCounts).toEqual({ EMAIL: 1, PHONE: 1, PATH: 1 });
    expect(res.maskedCount).toBe(3);
    expect(unmaskTextWithCtx(res.body.messages[0].content, res.ctx)).toBe(text);
  });

  it("B04: nilai sama berulang → satu placeholder, counts = jumlah kemunculan", () => {
    const text = "a@b.com dan a@b.com dan a@b.com";
    const res = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: text }] },
      { nonce: NONCE }
    );
    expect(res.body.messages[0].content).toBe(
      `[YS:${NONCE}:EMAIL:1] dan [YS:${NONCE}:EMAIL:1] dan [YS:${NONCE}:EMAIL:1]`
    );
    expect(res.ctx.map.size).toBe(1);
    expect(res.detectedCounts.EMAIL).toBe(3);
    expect(res.maskedCount).toBe(3);
  });

  it("B05: customPatterns bekerja di semua format", () => {
    for (const format of FORMATS) {
      const body = buildBody(format, SAMPLES.find((s) => s.type === "CUSTOM").text);
      const res = maskRequestBodyForYurShield(body, {
        nonce: NONCE,
        customPatterns: ["Kampung Melati"],
      });
      expect(res.detectedTypes).toEqual(["CUSTOM"]);
      expect(res.detectedCounts.CUSTOM).toBe(occurrencesFor(format));
      expect(JSON.stringify(res.body)).not.toContain("Kampung Melati");
      expect(unmaskDeep(res.body, res.ctx)).toEqual(body);
    }
  });

  it("B06: nonce acak berbeda tiap pemanggilan untuk body sama", () => {
    const body = { model: "m", messages: [{ role: "user", content: "budi@mail.com" }] };
    const r1 = maskRequestBodyForYurShield(body);
    const r2 = maskRequestBodyForYurShield(body);
    expect(r1.ctx.nonce).not.toBe(r2.ctx.nonce);
    expect(r1.body.messages[0].content).not.toBe(r2.body.messages[0].content);
    expect(r1.body.messages[0].content).toMatch(/^\[YS:[0-9a-f]{32}:EMAIL:1\]$/);
  });

  it("B07: body yang di-freeze dalam tidak diutak-atik dan tidak throw", () => {
    for (const format of FORMATS) {
      const body = buildBody(format, SAMPLES[0].text);
      deepFreeze(body);
      const before = JSON.stringify(body);
      const res = maskRequestBodyForYurShield(body, { nonce: NONCE });
      expect(JSON.stringify(body)).toBe(before);
      expect(res.maskedCount).toBe(occurrencesFor(format));
    }
  });

  it("B08: media part di semua format → blocked_media dan teks tetap bermask", () => {
    const bodies = [
      {
        format: "openai",
        body: {
          model: "m",
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "budi@mail.com" },
                { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
              ],
            },
          ],
        },
      },
      {
        format: "anthropic",
        body: {
          model: "claude-x",
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "budi@mail.com" },
                { type: "document", source: { type: "base64", media_type: "application/pdf", data: "AAAA" } },
              ],
            },
          ],
        },
      },
      {
        format: "responses",
        body: {
          model: "m",
          input: [
            {
              type: "message",
              role: "user",
              content: [
                { type: "input_text", text: "budi@mail.com" },
                { type: "input_image", image_url: "data:image/png;base64,AAAA" },
              ],
            },
          ],
        },
      },
      {
        format: "gemini",
        body: {
          model: "gemini-x",
          contents: [
            {
              role: "user",
              parts: [
                { text: "budi@mail.com" },
                { inlineData: { mimeType: "image/png", data: "AAAA" } },
              ],
            },
          ],
        },
      },
    ];
    for (const { format, body } of bodies) {
      const res = maskRequestBodyForYurShield(body, { nonce: NONCE });
      expect(res.blockedMedia, format).toBe(true);
      expect(res.decision, format).toBe("blocked");
      expect(res.reasonCode, format).toBe("blocked_media");
      expect(JSON.stringify(res.body), format).not.toContain("budi@mail.com");
      expect(res.maskedCount, format).toBe(1);
    }
  });

  it("B09: JSON arguments rusak di OpenAI/Anthropic/Responses tetap di-mask", () => {
    const broken = '{"to":"budi@mail.com","key":"sk-ant-abcdefghijklmnop"';
    const bodies = [
      {
        model: "m",
        messages: [
          {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: broken } }],
          },
        ],
      },
      {
        model: "claude-x",
        messages: [
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "t1", name: "f", input: broken }],
          },
        ],
      },
      {
        model: "m",
        input: [
          { type: "function_call", call_id: "c1", name: "f", arguments: broken },
        ],
      },
    ];
    for (const body of bodies) {
      const res = maskRequestBodyForYurShield(body, { nonce: NONCE });
      const json = JSON.stringify(res.body);
      expect(json).not.toContain("budi@mail.com");
      expect(json).not.toContain("sk-ant-abcdefghijklmnop");
      expect(json).toContain(`[YS:${NONCE}:EMAIL:1]`);
      expect(json).toContain(`[YS:${NONCE}:API_KEY:1]`);
      expect(res.decision).toBe("blocked");
      expect(res.reasonCode).toBe("blocked_credential");
      expect(unmaskDeep(res.body, res.ctx)).toEqual(body);
    }
  });

  it("B10: kredensial di system/instructions/thinking → blocked_credential", () => {
    const bodies = [
      { model: "m", messages: [{ role: "system", content: "password = \"hunter2\"" }] },
      { model: "m", instructions: "password = \"hunter2\"", input: "hi" },
      {
        model: "claude-x",
        messages: [{ role: "assistant", content: [{ type: "thinking", thinking: "password = \"hunter2\"" }] }],
      },
      {
        model: "gemini-x",
        contents: [{ role: "user", parts: [{ text: "password = \"hunter2\"" }] }],
      },
    ];
    for (const body of bodies) {
      const res = maskRequestBodyForYurShield(body, { nonce: NONCE });
      expect(res.decision).toBe("blocked");
      expect(res.reasonCode).toBe("blocked_credential");
      expect(res.detectedTypes).toEqual(["PASSWORD"]);
    }
  });

  it("B11: scan limit string/body → YurShieldScanError blocked_scan_limit", () => {
    try {
      maskRequestBodyForYurShield(
        { model: "m", messages: [{ role: "user", content: "0123456789" }] },
        { maxStringBytes: 5 }
      );
      expect.unreachable();
    } catch (err) {
      expect(err.name).toBe("YurShieldScanError");
      expect(err.reasonCode).toBe("blocked_scan_limit");
    }
    try {
      maskRequestBodyForYurShield(
        { model: "m", messages: [{ role: "user", content: "budi@mail.com" }] },
        { maxBodyBytes: 10 }
      );
      expect.unreachable();
    } catch (err) {
      expect(err.name).toBe("YurShieldScanError");
      expect(err.reasonCode).toBe("blocked_scan_limit");
    }
  });

  it("B12: scan error → YurShieldScanError blocked_scan_error (fail-closed)", () => {
    try {
      maskRequestBodyForYurShield({ model: "m", n: 1n });
      expect.unreachable();
    } catch (err) {
      expect(err.name).toBe("YurShieldScanError");
      expect(err.reasonCode).toBe("blocked_scan_error");
    }
  });

  it("B13: streaming placement per-index: choice 0 dan 1 tidak mencemari pending satu sama lain", async () => {
    const r0 = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "budi@mail.com" }] },
      { nonce: "11111111111111111111111111111111" }
    );
    const r1 = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "citra@mail.com" }] },
      { nonce: "22222222222222222222222222222222" }
    );
    const ctx = {
      map: new Map([...r0.ctx.map, ...r1.ctx.map]),
      maxPlaceholderLen: Math.max(r0.ctx.maxPlaceholderLen, r1.ctx.maxPlaceholderLen),
    };
    const p0 = "[YS:11111111111111111111111111111111:EMAIL:1]";
    const p1 = "[YS:22222222222222222222222222222222:EMAIL:1]";
    const sse =
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: p0.slice(0, 10) } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ index: 1, delta: { content: p1.slice(0, 10) } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ index: 1, delta: { content: p1.slice(10) } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: p0.slice(10) } }] })}\n\n` +
      "data: [DONE]\n\n";
    const out = await pipeStream(createYurShieldUnmaskStream(ctx), [sse]);
    const ev = sseData(out);
    const c0 = ev.filter((e) => e.choices[0].index === 0).map((e) => e.choices[0].delta.content).join("");
    const c1 = ev.filter((e) => e.choices[0].index === 1).map((e) => e.choices[0].delta.content).join("");
    expect(c0).toBe("budi@mail.com");
    expect(c1).toBe("citra@mail.com");
  });

  it("B14: Claude SSE input_json_delta terbelah → JSON valid setelah di-assemble", async () => {
    const expected = { file: "C:\\Users\\budi\\secret.txt", contact: "budi@mail.com" };
    const res = maskRequestBodyForYurShield(
      {
        model: "claude-x",
        messages: [
          { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "f", input: expected }] },
        ],
      },
      { nonce: NONCE }
    );
    const json = JSON.stringify(res.body.messages[0].content[0].input);
    const chunks = [json.slice(0, 9), json.slice(9, 23), json.slice(23, 40), json.slice(40)];
    const sse =
      chunks
        .map((partial) =>
          `data: ${JSON.stringify({
            type: "content_block_delta",
            index: 3,
            delta: { type: "input_json_delta", partial_json: partial },
          })}\n\n`
        )
        .join("") + `data: ${JSON.stringify({ type: "content_block_stop", index: 3 })}\n\n`;
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    const assembled = sseData(out)
      .filter((e) => e.type === "content_block_delta")
      .map((e) => e.delta.partial_json)
      .join("");
    expect(JSON.parse(assembled)).toEqual(expected);
  });

  it("B15: Responses SSE function_call_arguments.delta + .done terpisah per item_id", async () => {
    const res = maskRequestBodyForYurShield(
      {
        model: "m",
        input: [
          { type: "function_call", call_id: "call_1", name: "f", arguments: '{"to":"budi@mail.com"}' },
          { type: "function_call", call_id: "call_2", name: "g", arguments: '{"to":"citra@mail.com"}' },
        ],
      },
      { nonce: NONCE }
    );
    const a1 = res.body.input[0].arguments;
    const a2 = res.body.input[1].arguments;
    const events = [
      { type: "response.function_call_arguments.delta", item_id: "call_1", delta: a1.slice(0, 8) },
      { type: "response.function_call_arguments.delta", item_id: "call_2", delta: a2.slice(0, 8) },
      { type: "response.function_call_arguments.delta", item_id: "call_1", delta: a1.slice(8) },
      { type: "response.function_call_arguments.delta", item_id: "call_2", delta: a2.slice(8) },
      { type: "response.function_call_arguments.done", item_id: "call_1", arguments: a1 },
      { type: "response.function_call_arguments.done", item_id: "call_2", arguments: a2 },
    ];
    const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    const parsed = sseData(out);
    const d1 = parsed
      .filter((e) => e.type === "response.function_call_arguments.delta" && e.item_id === "call_1")
      .map((e) => e.delta)
      .join("");
    const d2 = parsed
      .filter((e) => e.type === "response.function_call_arguments.delta" && e.item_id === "call_2")
      .map((e) => e.delta)
      .join("");
    expect(JSON.parse(d1)).toEqual({ to: "budi@mail.com" });
    expect(JSON.parse(d2)).toEqual({ to: "citra@mail.com" });
    for (const done of parsed.filter((e) => e.type === "response.function_call_arguments.done")) {
      expect(JSON.parse(done.arguments)).toEqual({
        to: done.item_id === "call_1" ? "budi@mail.com" : "citra@mail.com",
      });
    }
  });

  it("B16: stream ditutup tanpa [DONE] → pending tidak hilang", async () => {
    const res = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "budi@mail.com" }] },
      { nonce: NONCE }
    );
    const ph = `[YS:${NONCE}:EMAIL:1]`;
    const sse =
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `debu ${ph.slice(0, 5)}` } }] })}\n\n`;
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    const combined = sseData(out).map((e) => e.choices[0].delta.content).join("");
    expect(combined).toBe(`debu ${ph.slice(0, 5)}`);
  });

  it("B17: placeholder pengguna dengan nonce lain dan [EMAIL_1] tidak tersentuh (non-stream & stream)", async () => {
    const text = "saya punya [EMAIL_1] dan [YS:ffffffffffffffffffffffffffffffff:EMAIL:1] plus budi@mail.com";
    const res = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: text }] },
      { nonce: NONCE }
    );
    expect(res.body.messages[0].content).toBe(
      `saya punya [EMAIL_1] dan [YS:ffffffffffffffffffffffffffffffff:EMAIL:1] plus [YS:${NONCE}:EMAIL:1]`
    );
    expect(unmaskTextWithCtx(res.body.messages[0].content, res.ctx)).toBe(text);
    const sse =
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: res.body.messages[0].content } }] })}\n\n` +
      "data: [DONE]\n\n";
    const out = await pipeStream(createYurShieldUnmaskStream(res.ctx), [sse]);
    expect(sseData(out)[0].choices[0].delta.content).toBe(text);
  });

  it("B18: unmask JSON non-streaming tidak double-escape path Windows", () => {
    const original = { path: "C:\\Users\\budi\\secret.txt", email: "budi@mail.com" };
    const res = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: JSON.stringify(original) }] },
      { nonce: NONCE }
    );
    const rawJson = JSON.stringify({ content: res.body.messages[0].content });
    const unmasked = JSON.parse(unmaskJsonTextWithCtx(rawJson, res.ctx));
    expect(JSON.parse(unmasked.content)).toEqual(original);
    // Escape JSON tepat satu kali (sama dengan JSON.stringify asli), tanpa double-escape.
    expect(unmasked.content).toBe(JSON.stringify(original));
    expect(unmasked.content.match(/\\\\/g)?.length).toBe(3);
  });

  it("B19: nonce default per-context dan maskTextWithYurShieldCtx konsisten memakai ctx yang sama", () => {
    const ctx = createYurShieldMaskContext();
    const a = maskTextWithYurShieldCtx("budi@mail.com", ctx);
    const b = maskTextWithYurShieldCtx("lagi budi@mail.com", ctx);
    expect(a).toBe(`[YS:${ctx.nonce}:EMAIL:1]`);
    expect(b).toBe(`lagi [YS:${ctx.nonce}:EMAIL:1]`);
    expect(ctx.map.size).toBe(1);
    expect(ctx.detectedCounts.EMAIL).toBe(2);
  });

  it("B20: unmasking memakai ctx request yang benar (dua request paralel tidak bertukar nilai)", () => {
    const r1 = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "budi@mail.com" }] },
      { nonce: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
    );
    const r2 = maskRequestBodyForYurShield(
      { model: "m", messages: [{ role: "user", content: "citra@mail.com" }] },
      { nonce: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }
    );
    expect(unmaskTextWithCtx(r1.body.messages[0].content, r1.ctx)).toBe("budi@mail.com");
    expect(unmaskTextWithCtx(r2.body.messages[0].content, r2.ctx)).toBe("citra@mail.com");
    // ctx r1 tidak mengenal placeholder r2
    expect(unmaskTextWithCtx(r2.body.messages[0].content, r1.ctx)).toBe(
      "[YS:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:EMAIL:1]"
    );
  });
});
