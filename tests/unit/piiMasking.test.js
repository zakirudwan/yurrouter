// YurRouter Fase S (item 18) — masking PII.
import { describe, expect, it } from "vitest";
import {
  createMaskContext,
  maskTextWithContext,
  maskRequestBody,
  maskJsonString,
  unmaskText,
  createPiiUnmaskStream,
  detectPiiSpans,
  luhnValid,
} from "@/lib/yur/piiMasking";

function maskOne(text, patterns = []) {
  const ctx = createMaskContext();
  const masked = maskTextWithContext(text, patterns, ctx);
  return { masked, ctx };
}

describe("luhnValid", () => {
  it("kartu tes valid lolos, salah satu digit gagal", () => {
    expect(luhnValid("4111111111111111")).toBe(true);
    expect(luhnValid("4111111111111112")).toBe(false);
    expect(luhnValid("378282246310005")).toBe(true);
    expect(luhnValid("123456789012345")).toBe(false);
  });
});

describe("mask email/telepon", () => {
  it("email di-mask, kemunculan sama = placeholder sama", () => {
    const { masked, ctx } = maskOne("hubungi budi.santoso@mail.com atau budi.santoso@mail.com ya");
    expect(masked).toBe("hubungi [EMAIL_1] atau [EMAIL_1] ya");
    expect(unmaskText(masked, ctx)).toBe("hubungi budi.santoso@mail.com atau budi.santoso@mail.com ya");
  });

  it("telepon Indonesia 08/+62/62 di-mask; angka pendek tidak", () => {
    expect(maskOne("telp 0812 3456 7890").masked).toBe("telp [PHONE_1]");
    expect(maskOne("telp +62 812-3456-7890").masked).toBe("telp [PHONE_1]");
    expect(maskOne("telp 6281234567890").masked).toBe("telp [PHONE_1]");
    expect(maskOne("tahun 2026, nomor 0812 saja").masked).toBe("tahun 2026, nomor 0812 saja");
    expect(maskOne("order 12345678").masked).toBe("order 12345678");
  });
});

describe("mask NIK/kartu/NPWP", () => {
  it("NIK 16 digit kontinu", () => {
    expect(maskOne("NIK 3271011501900001").masked).toBe("NIK [NIK_1]");
  });

  it("kartu 4-4-4-4 valid Luhn di-mask, Luhn gagal dibiarkan", () => {
    expect(maskOne("kartu 4111 1111 1111 1111").masked).toBe("kartu [CARD_1]");
    expect(maskOne("kartu 4111 1111 1111 1112").masked).toBe("kartu 4111 1111 1111 1112");
  });

  it("Amex 15 digit valid -> CARD; 15 digit bukan Luhn -> NPWP", () => {
    expect(maskOne("amex 378282246310005").masked).toBe("amex [CARD_1]");
    expect(maskOne("npwp 123456789012345").masked).toBe("npwp [NPWP_1]");
  });

  it("NPWP bertitik", () => {
    expect(maskOne("npwp 12.345.678.9-012.345").masked).toBe("npwp [NPWP_1]");
  });

  it("tanggal/version/IP tidak ikut ter-mask", () => {
    expect(maskOne("tanggal 01-12-2026 versi 1.2.3.4 ip 192.168.1.100").masked)
      .toBe("tanggal 01-12-2026 versi 1.2.3.4 ip 192.168.1.100");
  });
});

describe("pola kustom + yang tidak di-mask", () => {
  it("nama kustom literal, case-insensitive (casing beda = placeholder beda)", () => {
    const { masked } = maskOne("Nama saya Budi Santoso, panggil budi santoso saja", ["Budi Santoso"]);
    expect(masked).toBe("Nama saya [CUSTOM_1], panggil [CUSTOM_2] saja");
  });

  it("email menang atas pola kustom di dalamnya", () => {
    const { masked } = maskOne("email budi@mail.com", ["budi"]);
    expect(masked).toBe("email [EMAIL_1]");
  });

  it("UUID tidak di-mask", () => {
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    expect(maskOne(`id ${uuid}`).masked).toBe(`id ${uuid}`);
  });

  it("maks 20 pola, pola >500 karakter diabaikan", () => {
    const patterns = Array.from({ length: 25 }, (_, i) => `kata${i}X`);
    const { masked } = maskOne("kata20X hadir", patterns);
    expect(masked).toBe("kata20X hadir"); // pola ke-21 tidak dipakai
    expect(maskOne("kata0X hadir", patterns).masked).toBe("[CUSTOM_1] hadir");
    expect(maskOne("x".repeat(501) + " hadir", ["x".repeat(501)]).masked).toContain("x".repeat(501));
  });
});

describe("maskRequestBody", () => {
  it("mutasi in-place: pesan user + system ter-mask, tool dilewati", () => {
    const body = {
      model: "antigravity/gemini-2.5-flash",
      messages: [
        { role: "system", content: "kamu asisten, email admin@x.com" },
        { role: "user", content: [{ type: "text", text: "saya budi@mail.com" }, { type: "image_url", image_url: { url: "https://x/y.png" } }] },
        { role: "tool", content: "hasil tool budi@mail.com" },
        { role: "assistant", content: "ok budi@mail.com" },
      ],
    };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    expect(body.messages[0].content).toBe("kamu asisten, email [EMAIL_1]");
    expect(body.messages[1].content[0].text).toBe("saya [EMAIL_2]");
    expect(body.messages[1].content[1].image_url.url).toBe("https://x/y.png");
    expect(body.messages[2].content).toBe("hasil tool budi@mail.com");
    expect(body.messages[3].content).toBe("ok [EMAIL_2]");
    expect(unmaskText(body.messages[1].content[0].text, ctx)).toBe("saya budi@mail.com");
  });

  it("tanpa PII -> null; tool_calls: arguments nilai di-mask, id/kunci utuh", () => {
    expect(maskRequestBody({ messages: [{ role: "user", content: "halo" }] })).toBeNull();
    const body = {
      messages: [{
        role: "assistant",
        content: null,
        tool_calls: [{
          id: "call_abc123",
          type: "function",
          function: { name: "kirim", arguments: JSON.stringify({ email: "a@b.com", id: "3271011501900001", nested: { phone: "081234567890" } }) },
        }],
      }],
    };
    const ctx = maskRequestBody(body);
    expect(ctx).not.toBeNull();
    const args = JSON.parse(body.messages[0].tool_calls[0].function.arguments);
    expect(body.messages[0].tool_calls[0].id).toBe("call_abc123");
    expect(args.email).toBe("[EMAIL_1]");
    expect(args.id).toBe("3271011501900001");
    expect(args.nested.phone).toBe("[PHONE_1]");
    expect(Object.keys(args).join(",")).toBe("email,id,nested");
  });

  it("maskJsonString: JSON rusak dibiarkan; UUID sebagai nilai dibiarkan", () => {
    const ctx = createMaskContext();
    expect(maskJsonString("{bukan json", [], ctx)).toBe("{bukan json");
    const out = JSON.parse(maskJsonString(JSON.stringify({ uuid: "550e8400-e29b-41d4-a716-446655440000", email: "a@b.com" }), [], ctx));
    expect(out.uuid).toBe("550e8400-e29b-41d4-a716-446655440000");
    expect(out.email).toBe("[EMAIL_1]");
  });
});

describe("unmaskText", () => {
  it("placeholder terpanjang dulu: [EMAIL_11] tidak terpotong [EMAIL_1]", () => {
    const ctx = createMaskContext();
    let masked = "";
    for (let i = 1; i <= 11; i += 1) {
      masked += maskTextWithContext(`user${i}@mail.com `, [], ctx);
    }
    expect(masked).toContain("[EMAIL_11]");
    expect(unmaskText(masked, ctx)).toBe(Array.from({ length: 11 }, (_, i) => `user${i + 1}@mail.com `).join(""));
  });
});

describe("memo deteksi", () => {
  it("teks sama -> span yang sama (cache)", () => {
    const a = detectPiiSpans("hubungi a@b.com", []);
    const b = detectPiiSpans("hubungi a@b.com", []);
    expect(a).toBe(b);
    expect(a).toEqual([{ start: 8, end: 15, type: "EMAIL", value: "a@b.com" }]);
  });
});

describe("createPiiUnmaskStream", () => {
  async function collect(stream, chunks) {
    // Baca BERSAMAAN dengan tulis — kalau tidak, backpressure TransformStream
    // membuat writer.write() tidak pernah resolve (deadlock).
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

  it("placeholder terbelah di batas chunk tetap kembali utuh", async () => {
    const ctx = createMaskContext();
    const masked = maskTextWithContext("email a@b.com dan telp 081234567890", [], ctx);
    expect(masked).toBe("email [EMAIL_1] dan telp [PHONE_1]");
    const stream = createPiiUnmaskStream(ctx);
    // Belah persis di tengah placeholder.
    const out = await collect(stream, ["email [EMA", "IL_1] dan telp [PH", "ONE_1]"]);
    expect(out).toBe("email a@b.com dan telp 081234567890");
  });

  it("tanpa placeholder -> teks lewat apa adanya", async () => {
    const ctx = createMaskContext();
    maskTextWithContext("a@b.com", [], ctx);
    const stream = createPiiUnmaskStream(ctx);
    const out = await collect(stream, ["halo ", "dunia"]);
    expect(out).toBe("halo dunia");
  });

  it("SSE OpenAI: placeholder terbelah jadi dua event -> kembali utuh", async () => {
    const ctx = createMaskContext();
    maskTextWithContext("a@b.com", [], ctx);
    const stream = createPiiUnmaskStream(ctx);
    const ev1 = 'data: {"id":"c1","choices":[{"delta":{"role":"assistant"}}]}\n\n';
    const ev2 = 'data: {"id":"c1","choices":[{"delta":{"content":"[EMAIL"}}]}\n\n';
    const ev3 = 'data: {"id":"c1","choices":[{"delta":{"content":"_1] dan selesai"}}]}\n\n';
    const ev4 = "data: [DONE]\n\n";
    const out = await collect(stream, [ev1 + ev2, ev3 + ev4]);
    expect(out).toContain('"content":"a@b.com dan selesai"');
    expect(out).not.toContain("[EMAIL");
    expect(out).toContain("data: [DONE]");
    expect(out).toContain('"role":"assistant"');
  });

  it("SSE Claude: delta.text terbelah antar-event -> kembali utuh", async () => {
    const ctx = createMaskContext();
    maskTextWithContext("a@b.com", [], ctx);
    const stream = createPiiUnmaskStream(ctx);
    const ev1 = 'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"[EMA"}}\n\n';
    const ev2 = 'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"IL_1]" }}\n\n';
    const out = await collect(stream, [ev1, ev2]);
    expect(out).toContain('"text":"a@b.com"');
    expect(out).toContain("event: content_block_delta");
    expect(out).not.toContain("[EMA");
  });

  it("SSE: event tanpa placeholder + JSON rusak dilewatkan apa adanya", async () => {
    const ctx = createMaskContext();
    maskTextWithContext("a@b.com", [], ctx);
    const stream = createPiiUnmaskStream(ctx);
    const ev1 = 'data: {"id":"c1","choices":[{"delta":{"content":"halo dunia"}}]}\n\n';
    const ev2 = "data: {bukan json\n\n";
    const out = await collect(stream, [ev1 + ev2]);
    expect(out).toBe(ev1 + ev2);
  });
});
