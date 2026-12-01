// YurRouter Fase F (item 34) — kompresi konteks minimal.
import { describe, expect, it } from "vitest";
import {
  compressMessages,
  compressChatBody,
  resolveContextCompression,
  liteText,
  CONTEXT_COMPRESSION_MODES,
  PROTECTED_TAIL_MESSAGES,
  DEDUP_MIN_BLOCK_CHARS,
  TRIM_THRESHOLD_CHARS,
  TRIM_HEAD_CHARS,
  TRIM_TAIL_CHARS,
} from "@/lib/yur/contextCompression";

// Riwayat panjang supaya pesan lama keluar dari 4 pesan terakhir.
function history(oldUserText, tail = null) {
  return [
    { role: "system", content: "Kamu asisten yang   membantu.\n\n\nJangan ubah." },
    { role: "user", content: oldUserText },
    { role: "assistant", content: "Baik, dicatat." },
    ...(tail || [
      { role: "user", content: "lanjut" },
      { role: "assistant", content: "Siap." },
      { role: "user", content: "oke" },
      { role: "assistant", content: "Baik." },
    ]),
  ];
}

describe("lite: hanya whitespace, kata tidak berubah", () => {
  it("menggabungkan baris kosong berulang + spasi ganda, kata tetap sama", () => {
    const text = "halo   dunia\n\n\n\napa kabar   semua  ";
    const out = liteText(text);
    expect(out).toBe("halo dunia\n\napa kabar semua");
    expect(out.split(/\s+/)).toEqual(text.trim().split(/\s+/));
  });

  it("tidak mengubah kata pada pesan lama", () => {
    const { messages, changed } = compressMessages(history("kata   satu\n\n\n\nkata dua"), { mode: "lite" });
    expect(changed).toBe(true);
    expect(messages[1].content).toBe("kata satu\n\nkata dua");
  });
});

describe("dedup: hanya blok identik persis", () => {
  it("kemunculan kedua blok besar diganti referensi eksplisit, pertama utuh", () => {
    const block = `Hasil analisis panjang: ${"x".repeat(DEDUP_MIN_BLOCK_CHARS)}`;
    const msgs = [
      { role: "user", content: `pertama\n\n${block}` },
      { role: "assistant", content: "dicatat" },
      { role: "user", content: `kedua\n\n${block}` },
      { role: "assistant", content: "ok" },
      { role: "user", content: "t1" },
      { role: "assistant", content: "t2" },
      { role: "user", content: "t3" },
      { role: "assistant", content: "t4" },
    ];
    const { messages, changed } = compressMessages(msgs, { mode: "dedup" });
    expect(changed).toBe(true);
    expect(messages[0].content).toContain(block); // pertama utuh
    expect(messages[2].content).not.toContain("x".repeat(DEDUP_MIN_BLOCK_CHARS));
    expect(messages[2].content).toMatch(/\[duplikat dari pesan #1 — /);
    expect(messages[2].content).toContain("kedua");
  });

  it("blok yang hampir sama (satu kata beda) TIDAK di-dedup", () => {
    const a = `Blok A: ${"a".repeat(DEDUP_MIN_BLOCK_CHARS)}`;
    const b = `Blok A: ${"a".repeat(DEDUP_MIN_BLOCK_CHARS - 1)}b`;
    const msgs = [
      { role: "user", content: a },
      { role: "assistant", content: "ok" },
      { role: "user", content: b },
      { role: "assistant", content: "ok" },
      { role: "user", content: "t1" },
      { role: "assistant", content: "t2" },
      { role: "user", content: "t3" },
      { role: "assistant", content: "t4" },
    ];
    const { messages } = compressMessages(msgs, { mode: "dedup" });
    expect(messages[2].content).toBe(b);
  });

  it("blok pendek (< ambang) tidak di-dedup", () => {
    const small = "blok pendek yang sama";
    const msgs = [
      { role: "user", content: small },
      { role: "assistant", content: "ok" },
      { role: "user", content: small },
      { role: "assistant", content: "ok" },
      { role: "user", content: "t1" },
      { role: "assistant", content: "t2" },
      { role: "user", content: "t3" },
      { role: "assistant", content: "t4" },
    ];
    const { messages } = compressMessages(msgs, { mode: "dedup" });
    expect(messages[2].content).toBe(small);
  });
});

describe("trim: head+tail + penanda eksplisit", () => {
  it("hasil tool panjang dipotong tengahnya, head+tail utuh", () => {
    const head = `AWAL-${"H".repeat(TRIM_HEAD_CHARS - 10)}`;
    const tail = `AKHIR-${"T".repeat(TRIM_TAIL_CHARS - 10)}`;
    const middle = "M".repeat(TRIM_THRESHOLD_CHARS);
    const content = head + middle + tail;
    const msgs = [
      { role: "user", content: "jalankan tool" },
      { role: "tool", content },
      { role: "assistant", content: "diterima" },
      { role: "user", content: "t1" },
      { role: "assistant", content: "t2" },
      { role: "user", content: "t3" },
      { role: "assistant", content: "t4" },
    ];
    const { messages, changed, stats } = compressMessages(msgs, { mode: "trim" });
    expect(changed).toBe(true);
    expect(messages[1].content.startsWith(head.slice(0, 100))).toBe(true);
    expect(messages[1].content.endsWith(tail.slice(-100))).toBe(true);
    expect(messages[1].content).toMatch(/\[\.\.\. [\d,.]+ karakter dipotong \.\.\.\]/);
    expect(messages[1].content.length).toBeLessThan(content.length);
    expect(stats.savedChars).toBeGreaterThan(0);
    expect(stats.estTokensAfter).toBeLessThan(stats.estTokensBefore);
  });

  it("hasil tool pendek tidak di-trim", () => {
    const msgs = history("x");
    msgs[1] = { role: "tool", content: "hasil singkat" };
    const { messages, changed } = compressMessages(msgs, { mode: "trim" });
    expect(changed).toBe(false);
    expect(messages[1].content).toBe("hasil singkat");
  });
});

describe("aturan keselamatan: yang dilindungi tidak tersentuh", () => {
  it("system prompt tidak tersentuh di semua mode", () => {
    for (const mode of CONTEXT_COMPRESSION_MODES) {
      const { messages } = compressMessages(history("kata   satu\n\n\n\nkata dua"), { mode });
      expect(messages[0].content).toBe("Kamu asisten yang   membantu.\n\n\nJangan ubah.");
    }
  });

  it(`${PROTECTED_TAIL_MESSAGES} pesan terakhir tidak tersentuh`, () => {
    const tail = [
      { role: "user", content: "ekor   satu\n\n\n\nberantakan" },
      { role: "assistant", content: "ekor dua   " },
      { role: "user", content: "ekor tiga" },
      { role: "assistant", content: "ekor empat" },
    ];
    const { messages } = compressMessages(history("lama   sekali\n\n\n\nbanget", tail), { mode: "trim" });
    expect(messages[1].content).toBe("lama sekali\n\nbanget"); // lama tersentuh
    expect(messages.slice(-4)).toEqual(tail); // ekor utuh persis
  });

  it("blok kode fenced tidak tersentuh (lite hanya di luar fence)", () => {
    const code = "```js\nconst  x   =   1;\n\n\n\nconsole.log( x );\n```";
    const msgs = [
      { role: "user", content: `jelaskan   ini\n\n\n\n${code}\n\n\n\nterima kasih` },
      { role: "assistant", content: "ok" },
      { role: "user", content: "t1" },
      { role: "assistant", content: "t2" },
      { role: "user", content: "t3" },
      { role: "assistant", content: "t4" },
    ];
    const { messages } = compressMessages(msgs, { mode: "lite" });
    expect(messages[0].content).toContain(code);
    expect(messages[0].content).toContain("jelaskan ini\n\n");
  });

  it("pesan dengan tool_calls dan isi tool JSON tidak tersentuh", () => {
    const args = JSON.stringify({ query: "cari   sesuatu", limit: 5 });
    const jsonResult = JSON.stringify({ data: "x".repeat(TRIM_THRESHOLD_CHARS + 100), ok: true });
    const msgs = [
      { role: "assistant", content: "", tool_calls: [{ id: "call_123", type: "function", function: { name: "cari", arguments: args } }] },
      { role: "tool", tool_call_id: "call_123", content: jsonResult },
      { role: "assistant", content: "ok" },
      { role: "user", content: "t1" },
      { role: "assistant", content: "t2" },
      { role: "user", content: "t3" },
      { role: "assistant", content: "t4" },
    ];
    const { messages, changed } = compressMessages(msgs, { mode: "trim" });
    expect(messages[0].tool_calls[0].function.arguments).toBe(args);
    expect(messages[0].tool_calls[0].id).toBe("call_123");
    expect(messages[1].content).toBe(jsonResult);
    expect(messages[1].tool_call_id).toBe("call_123");
    expect(changed).toBe(false);
  });

  it("content non-string (array parts) dilewatkan utuh", () => {
    const parts = [{ type: "text", text: "halo   dunia" }];
    const msgs = [
      { role: "user", content: parts },
      { role: "assistant", content: "ok" },
      { role: "user", content: "t1" },
      { role: "assistant", content: "t2" },
      { role: "user", content: "t3" },
      { role: "assistant", content: "t4" },
    ];
    const { messages } = compressMessages(msgs, { mode: "lite" });
    expect(messages[0].content).toBe(parts);
  });
});

describe("determinisme + flag mati", () => {
  it("input sama dua kali → output sama persis", () => {
    const block = `Blok: ${"z".repeat(DEDUP_MIN_BLOCK_CHARS)}`;
    const msgs = [
      { role: "user", content: `a\n\n${block}` },
      { role: "assistant", content: "ok" },
      { role: "user", content: `b\n\n${block}` },
      { role: "assistant", content: "ok" },
      { role: "user", content: "t1" },
      { role: "assistant", content: "t2" },
      { role: "user", content: "t3" },
      { role: "assistant", content: "t4" },
    ];
    const r1 = compressMessages(structuredClone(msgs), { mode: "trim" });
    const r2 = compressMessages(structuredClone(msgs), { mode: "trim" });
    expect(r1).toEqual(r2);
  });

  it("input tidak dimutasi", () => {
    const msgs = history("kata   satu\n\n\n\nkata dua");
    const snapshot = structuredClone(msgs);
    compressMessages(msgs, { mode: "lite" });
    expect(msgs).toEqual(snapshot);
  });

  it("flag mati → resolve disabled; body tidak berubah", () => {
    const eff = resolveContextCompression({ config: { contextCompressionEnabled: false, contextCompressionMode: "trim" } });
    expect(eff.enabled).toBe(false);
    const body = { model: "x", messages: history("kata   satu\n\n\n\nkata dua") };
    const before = structuredClone(body);
    // Pemanggil (handleChat) hanya memanggil compressChatBody bila eff.enabled.
    if (eff.enabled) compressChatBody(body, eff);
    expect(body).toEqual(before);
  });

  it("precedence: combo > key > global; 'off' mematikan", () => {
    const cfg = { contextCompressionEnabled: true, contextCompressionMode: "lite" };
    expect(resolveContextCompression({ config: cfg })).toEqual({ enabled: true, mode: "lite", source: "global" });
    expect(resolveContextCompression({ config: cfg, keyRules: { contextCompression: "trim" } }))
      .toEqual({ enabled: true, mode: "trim", source: "key" });
    expect(resolveContextCompression({ config: cfg, keyRules: { contextCompression: "trim" }, comboName: "Ny-b", comboStrategies: { "Ny-b": { contextCompression: "dedup" } } }))
      .toEqual({ enabled: true, mode: "dedup", source: "combo" });
    expect(resolveContextCompression({ config: cfg, comboName: "Ny-b", comboStrategies: { "Ny-b": { contextCompression: "off" } } }).enabled).toBe(false);
    expect(resolveContextCompression({ config: cfg, keyRules: { contextCompression: "off" } }).enabled).toBe(false);
    expect(resolveContextCompression({ config: { contextCompressionEnabled: true, contextCompressionMode: "ngawur" } }).mode).toBe("lite");
  });
});
