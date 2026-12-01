/**
 * YurRouter Fase 7 — Smart + Colorful Routing.
 * Bagian murni: scorer, verifier, klasifikasi kegagalan, DAG resep,
 * validasi Remotion + durasi audio. Tidak butuh DB / server.
 */
import { describe, it, expect } from "vitest";
import { scoreRequest, tierOfPower, extractPromptText } from "../../src/lib/yur/scorer.js";
import { verifyChatOutput, classifyAttemptFailure } from "../../src/lib/yur/verifier.js";
import { topoSortSteps, validateRemotionCode, validateAudioDuration } from "../../src/lib/yur/jobs.js";
import { DEFAULT_CONFIG } from "../../src/lib/yur/routingConfig.js";

const body = (text) => ({ model: "auto/smart", messages: [{ role: "user", content: text }], stream: false });

describe("scorer: tiga contoh pemilik proyek ter-route ke tingkat berbeda", () => {
  it("ringan: betulin + prompt pendek -> skor <40", () => {
    const r = scoreRequest(body("Betulin fungsi ini, dia error pas input kosong:\nfunction tambah(a, b) { return a + b; }"), DEFAULT_CONFIG);
    expect(r.tier).toBe("light");
    expect(r.score).toBeLessThan(40);
    expect(r.reasons.join(" ")).toContain("betulin");
  });
  it("menengah: spesifikasi fitur ~1200 karakter -> 40-70", () => {
    const spec = "Tambahkan fitur export CSV ke aplikasi kasir. " +
      "Halaman laporan harus punya tombol export yang mengunduh semua transaksi pada rentang tanggal yang dipilih user. " +
      "Format CSV: kolom tanggal, nomor struk, nama kasir, total, metode bayar. " +
      "Bila transaksi kosong, tampilkan pesan 'tidak ada data' dan jangan mengunduh file kosong. " +
      "Tombol export nonaktif saat sedang memuat. Tambahkan juga filter berdasarkan metode bayar (tunai, QRIS, transfer) " +
      "dan pastikan file yang diunduh memakai nama laporan-kasir-YYYY-MM-DD.csv. " +
      "Tulis juga unit test untuk fungsi format tanggal dan pembuatan nama file. ".repeat(3);
    const r = scoreRequest(body(spec), DEFAULT_CONFIG);
    expect(r.tier).toBe("medium");
    expect(r.score).toBeGreaterThanOrEqual(40);
    expect(r.score).toBeLessThan(70);
  });
  it("berat: full stack + UI/UX + database + prompt panjang -> >70", () => {
    const heavy = "Buatkan aplikasi full-stack toko online dengan UI/UX modern, login, database. " +
      "Arsitektur: frontend React, backend Node.js, database PostgreSQL, deploy ke VPS. " +
      "Fitur: katalog produk, keranjang, checkout, pembayaran, dashboard admin, refactor struktur folder dari nol. ".repeat(8);
    const r = scoreRequest(body(heavy), DEFAULT_CONFIG);
    expect(r.tier).toBe("heavy");
    expect(r.score).toBeGreaterThan(70);
    expect(r.reasons.join(" ")).toContain("full-stack");
  });
  it("ambang bisa diubah pemilik", () => {
    const cfg = { ...DEFAULT_CONFIG, lightMax: 10, heavyMin: 20 };
    const r = scoreRequest(body("Kucing makan apa?"), cfg);
    expect(r.score).toBe(15);
    expect(r.tier).not.toBe("light");
  });
  it("konteks sesi + tool use menaikkan skor", () => {
    const base = scoreRequest(body("Jelasin fungsi ini"), DEFAULT_CONFIG);
    const withCtx = scoreRequest({
      model: "auto/smart",
      messages: [
        ...Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "pesan riwayat yang cukup panjang ".repeat(20) })),
        { role: "user", content: "Jelasin fungsi ini" },
      ],
      tools: [{ type: "function", function: { name: "baca_file" } }],
      stream: false,
    }, DEFAULT_CONFIG);
    expect(withCtx.score).toBeGreaterThan(base.score);
  });
});

describe("tierOfPower", () => {
  it("1-4 ringan, 5-7 menengah, 8-10 berat", () => {
    expect(tierOfPower(1)).toBe("light");
    expect(tierOfPower(4)).toBe("light");
    expect(tierOfPower(5)).toBe("medium");
    expect(tierOfPower(7)).toBe("medium");
    expect(tierOfPower(8)).toBe("heavy");
    expect(tierOfPower(10)).toBe("heavy");
  });
});

describe("extractPromptText", () => {
  it("ambil giliran user terakhir (OpenAI + Claude)", () => {
    expect(extractPromptText(body("halo"))).toBe("halo");
    expect(extractPromptText({ messages: [
      { role: "user", content: "pertama" },
      { role: "assistant", content: "jawaban" },
      { role: "user", content: [{ type: "text", text: "kedua" }] },
    ] })).toBe("kedua");
  });
});

describe("verifier", () => {
  it("output kosong -> gagal", () => {
    const v = verifyChatOutput({ json: { choices: [{ message: { content: "  " }, finish_reason: "stop" }] } });
    expect(v.ok).toBe(false);
    expect(v.failures.join(" ")).toContain("kosong");
  });
  it("refusal (ID + EN) -> gagal", () => {
    expect(verifyChatOutput({ json: { choices: [{ message: { content: "Maaf, saya tidak bisa membantu dengan itu." } }] } }).ok).toBe(false);
    expect(verifyChatOutput({ json: { choices: [{ message: { content: "I'm sorry, I can't help with that." } }] } }).ok).toBe(false);
  });
  it("JSON mode + output bukan JSON -> gagal", () => {
    const v = verifyChatOutput({ json: { choices: [{ message: { content: "bukan json" } }] }, expectsJson: true });
    expect(v.ok).toBe(false);
    expect(v.failures.join(" ")).toContain("JSON");
  });
  it("jawaban normal + tool call saja -> lolos", () => {
    expect(verifyChatOutput({ json: { choices: [{ message: { content: "Biru." } }] } }).ok).toBe(true);
    expect(verifyChatOutput({ json: { choices: [{ message: { content: "", tool_calls: [{ id: "1", function: { name: "f" } }] } }] } }).ok).toBe(true);
    expect(verifyChatOutput({ json: { choices: [{ message: { content: "{\"a\":1}" } }] }, expectsJson: true }).ok).toBe(true);
  });
});

describe("classifyAttemptFailure: sideways vs naik tingkat", () => {
  it("429 / 5xx -> sideways", () => {
    expect(classifyAttemptFailure({ status: 429 }).direction).toBe("sideways");
    expect(classifyAttemptFailure({ status: 503 }).direction).toBe("sideways");
    expect(classifyAttemptFailure({ status: 500 }).direction).toBe("sideways");
  });
  it("timeout / mutu -> up", () => {
    expect(classifyAttemptFailure({ timeout: true }).direction).toBe("up");
    expect(classifyAttemptFailure({ verifierFailures: ["output kosong"] }).direction).toBe("up");
    expect(classifyAttemptFailure({ status: 200, verifierFailures: ["model menolak (refusal terdeteksi)"] }).direction).toBe("up");
  });
  it("404 -> sideways (model mati, bukan request salah); 401/400 -> stop", () => {
    expect(classifyAttemptFailure({ status: 404 }).direction).toBe("sideways");
    expect(classifyAttemptFailure({ status: 401 }).direction).toBe("stop");
    expect(classifyAttemptFailure({ status: 400 }).direction).toBe("stop");
  });
});

describe("topoSortSteps: TTS dulu (durasi audio menentukan timing kode)", () => {
  it("mengurutkan dependsOn dengan benar", () => {
    const steps = [
      { id: "code", capability: "coding", dependsOn: ["tts"] },
      { id: "tts", capability: "tts" },
    ];
    expect(topoSortSteps(steps).map((s) => s.id)).toEqual(["tts", "code"]);
  });
  it("siklus -> throw", () => {
    expect(() => topoSortSteps([
      { id: "a", dependsOn: ["b"] },
      { id: "b", dependsOn: ["a"] },
    ])).toThrow(/siklus/);
  });
});

describe("validateRemotionCode", () => {
  const good = `
import { AbsoluteFill, Composition, Sequence } from "remotion";
export const RemotionRoot = () => (
  <AbsoluteFill>
    <Composition id="Video" component={Scene} durationInFrames={900} fps={30} width={720} height={1280} />
  </AbsoluteFill>
);
const Scene = () => <Sequence from={0} durationInFrames={900}><h1>Halo</h1></Sequence>;
`;
  it("kode Remotion valid -> lolos", () => {
    expect(validateRemotionCode(good).ok).toBe(true);
  });
  it("tanpa penanda / kurung tak seimbang / markdown -> gagal", () => {
    expect(validateRemotionCode("halo dunia").ok).toBe(false);
    expect(validateRemotionCode(good + "{").ok).toBe(false);
    expect(validateRemotionCode("```tsx\n" + good + "\n```").ok).toBe(false);
  });
});

describe("validateAudioDuration", () => {
  it("dalam toleransi -> lolos; di luar -> gagal", () => {
    expect(validateAudioDuration(29.5, 30).ok).toBe(true);
    expect(validateAudioDuration(20, 30).ok).toBe(false);
    expect(validateAudioDuration(5, null).ok).toBe(true);
  });
});
