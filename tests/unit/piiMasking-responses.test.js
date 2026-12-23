// YurRouter Fase S (item 18) — masking PII untuk Responses API
// (request input/instructions/function_call/custom_tool_call/refusal dan
// event SSE Responses: delta/done/content_part/output_item/completed).
import { describe, expect, it } from "vitest";
import {
  createMaskContext,
  maskTextWithContext,
  maskRequestBody,
  unmaskText,
  createPiiUnmaskStream,
} from "@/lib/yur/piiMasking";

describe("maskRequestBody — Responses API", () => {
  it("input string di-mask", () => {
    const body = { input: "email saya a@b.com" };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    expect(body.input).toBe("email saya [EMAIL_1]");
  });

  it("input[] message content string (dengan atau tanpa type) di-mask", () => {
    const body = {
      input: [
        { type: "message", role: "user", content: "hubungi a@b.com" },
        { role: "user", content: "telepon 081234567890" },
      ],
    };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    expect(body.input[0].content).toBe("hubungi [EMAIL_1]");
    expect(body.input[1].content).toBe("telepon [PHONE_1]");
  });

  it("part input_text/output_text/text di-mask; gambar tidak disentuh", () => {
    const body = {
      input: [
        {
          type: "message",
          role: "user",
          content: [
            { type: "input_text", text: "a@b.com" },
            { type: "output_text", text: "c@d.com" },
            { type: "text", text: "081234567890" },
            { type: "input_image", image_url: "https://x/y.png" },
          ],
        },
      ],
    };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    expect(body.input[0].content[0].text).toBe("[EMAIL_1]");
    expect(body.input[0].content[1].text).toBe("[EMAIL_2]");
    expect(body.input[0].content[2].text).toBe("[PHONE_1]");
    expect(body.input[0].content[3].image_url).toBe("https://x/y.png");
  });

  it("function_call.arguments: nilai JSON di-mask, call_id/name utuh; JSON rusak dibiarkan", () => {
    const body = {
      input: [
        {
          type: "function_call",
          call_id: "call_1",
          name: "kirim",
          arguments: JSON.stringify({ email: "a@b.com", id: "3271011501900001" }),
        },
        { type: "function_call", call_id: "call_2", name: "rusak", arguments: "{bukan json a@b.com" },
      ],
    };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    const args = JSON.parse(body.input[0].arguments);
    expect(args.email).toBe("[EMAIL_1]");
    expect(args.id).toBe("3271011501900001");
    expect(body.input[0].call_id).toBe("call_1");
    expect(body.input[0].name).toBe("kirim");
    expect(body.input[1].arguments).toBe("{bukan json a@b.com");
  });

  it("custom_tool_call.input di-mask; function_call_output tidak disentuh (verbatim)", () => {
    const body = {
      input: [
        { type: "custom_tool_call", call_id: "c1", name: "exec", input: "kirim ke a@b.com" },
        { type: "function_call_output", call_id: "c1", output: "hasil tool a@b.com" },
      ],
    };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    expect(body.input[0].input).toBe("kirim ke [EMAIL_1]");
    expect(body.input[1].output).toBe("hasil tool a@b.com");
  });

  it("refusal part + reasoning summary di-mask", () => {
    const body = {
      input: [
        { type: "message", role: "assistant", content: [{ type: "refusal", refusal: "tidak bisa a@b.com" }] },
        { type: "reasoning", summary: [{ type: "summary_text", text: "pikir a@b.com" }] },
      ],
    };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    expect(body.input[0].content[0].refusal).toBe("tidak bisa [EMAIL_1]");
    expect(body.input[1].summary[0].text).toBe("pikir [EMAIL_1]");
  });

  it("reasoning content part reasoning_text di-mask (tidak bocor plaintext)", () => {
    const body = {
      input: [
        { type: "reasoning", id: "rs_1", content: [{ type: "reasoning_text", text: "hubungi a@b.com" }] },
      ],
    };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    expect(body.input[0].content[0].text).toBe("hubungi [EMAIL_1]");
  });

  it("chat message.refusal di-mask", () => {
    const body = { messages: [{ role: "assistant", content: null, refusal: "maaf a@b.com" }] };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    expect(body.messages[0].refusal).toBe("maaf [EMAIL_1]");
  });

  it("tanpa PII -> null", () => {
    expect(maskRequestBody({ input: "halo", instructions: "tanpa pii" })).toBeNull();
  });
});

describe("createPiiUnmaskStream — Responses API", () => {
  async function collect(stream, chunks) {
    const reader = stream.readable.getReader();
    const readPromise = (async () => {
      let out = "";
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        out += decoder.decode(value, { stream: true });
      }
      out += decoder.decode();
      return out;
    })();
    const writer = stream.writable.getWriter();
    for (const c of chunks) await writer.write(new TextEncoder().encode(c));
    await writer.close();
    return readPromise;
  }

  function makeCtx() {
    const ctx = createMaskContext();
    expect(maskTextWithContext("a@b.com", [], ctx)).toBe("[EMAIL_1]");
    return ctx;
  }

  const sse = (type, payload) => `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`;

  it("response.output_text.delta: placeholder terbelah antar-event kembali utuh", async () => {
    const ctx = makeCtx();
    const stream = createPiiUnmaskStream(ctx);
    const ev1 = sse("response.output_text.delta", { item_id: "msg_1", output_index: 0, content_index: 0, delta: "halo [EMA" });
    const ev2 = sse("response.output_text.delta", { item_id: "msg_1", output_index: 0, content_index: 0, delta: "IL_1] selesai" });
    const out = await collect(stream, [ev1, ev2]);
    expect(out).toContain('"delta":"halo "');
    expect(out).toContain('"delta":"a@b.com selesai"');
    expect(out).not.toContain("[EMA");
    expect(out).toContain("event: response.output_text.delta");
  });

  it("output_text.done, content_part.done, output_item.done di-unmask", async () => {
    const ctx = makeCtx();
    const stream = createPiiUnmaskStream(ctx);
    const chunks = [
      sse("response.output_text.done", { item_id: "msg_1", output_index: 0, content_index: 0, text: "halo [EMAIL_1]" }),
      sse("response.content_part.done", { item_id: "msg_1", output_index: 0, content_index: 0, part: { type: "output_text", text: "halo [EMAIL_1]" } }),
      sse("response.output_item.done", {
        output_index: 0,
        item: { id: "msg_1", type: "message", role: "assistant", content: [{ type: "output_text", text: "halo [EMAIL_1]" }] },
      }),
    ];
    const out = await collect(stream, chunks);
    expect(out).not.toContain("[EMAIL_1]");
    expect((out.match(/halo a@b\.com/g) || []).length).toBe(3);
  });

  it("response.completed: output items (message/function_call/reasoning) + output_text di-unmask", async () => {
    const ctx = makeCtx();
    const stream = createPiiUnmaskStream(ctx);
    const ev = sse("response.completed", {
      response: {
        id: "resp_1",
        output: [
          { id: "msg_1", type: "message", role: "assistant", content: [{ type: "output_text", text: "halo [EMAIL_1]" }] },
          { id: "fc_1", type: "function_call", call_id: "c1", name: "kirim", arguments: '{"email":"[EMAIL_1]"}' },
          { id: "rs_1", type: "reasoning", summary: [{ type: "summary_text", text: "pikir [EMAIL_1]" }] },
        ],
        output_text: "halo [EMAIL_1]",
      },
    });
    const out = await collect(stream, [ev]);
    expect(out).not.toContain("[EMAIL_1]");
    expect(out).toContain('"text":"halo a@b.com"');
    expect(out).toContain('"arguments":"{\\"email\\":\\"a@b.com\\"}"');
    expect(out).toContain('"text":"pikir a@b.com"');
    expect(out).toContain('"output_text":"halo a@b.com"');
  });

  it("reasoning_summary_text dan refusal: delta/done kembali utuh", async () => {
    const ctx = makeCtx();
    const stream = createPiiUnmaskStream(ctx);
    const chunks = [
      sse("response.reasoning_summary_text.delta", { output_index: 0, summary_index: 0, delta: "[EMA" }),
      sse("response.reasoning_summary_text.delta", { output_index: 0, summary_index: 0, delta: "IL_1]" }),
      sse("response.reasoning_summary_text.done", { output_index: 0, summary_index: 0, text: "pikir [EMAIL_1]" }),
      sse("response.refusal.delta", { output_index: 0, content_index: 0, delta: "[EM" }),
      sse("response.refusal.delta", { output_index: 0, content_index: 0, delta: "AIL_1]" }),
      sse("response.refusal.done", { output_index: 0, content_index: 0, refusal: "tidak [EMAIL_1]" }),
    ];
    const out = await collect(stream, chunks);
    expect(out).not.toContain("[EMAIL_1]");
    expect(out).not.toContain("[EMA");
    expect(out).toContain('"delta":"a@b.com"');
    expect(out).toContain('"text":"pikir a@b.com"');
    expect(out).toContain('"refusal":"tidak a@b.com"');
  });

  it("function_call_arguments: delta terbelah + done kembali utuh", async () => {
    const ctx = makeCtx();
    const stream = createPiiUnmaskStream(ctx);
    const masked = JSON.stringify({ email: "[EMAIL_1]" });
    const cut = masked.indexOf("[EMAIL_1]") + 3; // "[EM" | "AIL_1]"
    const chunks = [
      sse("response.function_call_arguments.delta", { output_index: 0, delta: masked.slice(0, cut) }),
      sse("response.function_call_arguments.delta", { output_index: 0, delta: masked.slice(cut) }),
      sse("response.function_call_arguments.done", { output_index: 0, arguments: masked }),
    ];
    const out = await collect(stream, chunks);
    expect(out).not.toContain("[EMAIL_1]");
    expect(out).toContain('"delta":"a@b.com\\"}"');
    expect(out).toContain('"arguments":"{\\"email\\":\\"a@b.com\\"}"');
  });

  it("channel terpisah: pending output_text tidak bocor ke reasoning; done membersihkan pending", async () => {
    const ctx = makeCtx();
    const stream = createPiiUnmaskStream(ctx);
    const chunks = [
      sse("response.output_text.delta", { output_index: 0, content_index: 0, delta: "halo [EMA" }),
      sse("response.reasoning_summary_text.delta", { output_index: 0, summary_index: 0, delta: "[EMAIL_1]" }),
      sse("response.output_text.done", { output_index: 0, content_index: 0, text: "halo [EMAIL_1]" }),
      sse("response.output_text.delta", { output_index: 0, content_index: 0, delta: " akhir" }),
    ];
    const out = await collect(stream, chunks);
    expect(out).not.toContain("[EMA");
    expect(out).toContain('"delta":"a@b.com"');
    expect(out).toContain('"text":"halo a@b.com"');
    expect(out).toContain('"delta":" akhir"');
  });

  it("flush tanpa [DONE] mengirim pending SEMUA channel, bukan hanya channel terakhir", async () => {
    const ctx = makeCtx();
    const stream = createPiiUnmaskStream(ctx);
    const chunks = [
      sse("response.output_text.delta", { item_id: "m1", output_index: 0, content_index: 0, delta: "halo [EMA" }),
      sse("response.reasoning_summary_text.delta", { output_index: 0, summary_index: 0, delta: "[EMAIL_1]" }),
    ];
    const out = await collect(stream, chunks);
    // tidak ada [DONE] — fragmen output_text "[EMA" tetap harus di-flush
    expect(out).toContain('"type":"response.output_text.delta"');
    expect(out).toContain('"delta":"[EMA"');
  });

  it("reasoning_text: output_item.done membersihkan pending reasoning_text, delta berikutnya bersih", async () => {
    const ctx = makeCtx();
    const stream = createPiiUnmaskStream(ctx);
    const chunks = [
      sse("response.reasoning_text.delta", { item_id: "r1", delta: "pikir [EMA" }),
      sse("response.output_item.done", {
        output_index: 0,
        item: { id: "r1", type: "reasoning", content: [{ type: "reasoning_text", text: "pikir [EMAIL_1]" }] },
      }),
      sse("response.reasoning_text.delta", { item_id: "r1", delta: " lagi [EMAIL_1]" }),
    ];
    const out = await collect(stream, chunks);
    expect(out).not.toContain("[EMA");
    expect(out).toContain('"delta":" lagi a@b.com"');
  });

  it("non-streaming: unmaskText pada JSON Responses API lengkap", () => {
    const ctx = makeCtx();
    const json = JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: "halo [EMAIL_1]" }] }] });
    expect(unmaskText(json, ctx)).toBe(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: "halo a@b.com" }] }] }));
  });
});
