/**
 * YurRouter Fase 6 — scoring deteksi masking (Fitur 4).
 * Agregasi verdict + grading jawaban benchmark (bagian murni, tanpa probe).
 */
import { describe, it, expect } from "vitest";
import {
  aggregateVerdict, familyOfClaim, tierOfClaim, gradeAnswer,
  scoreTokenizer, scoreBenchmark,
  BENCHMARK_QUESTIONS,
} from "../../src/lib/yur/scan.js";

function test(name, result, score, weight = 20, strong = true) {
  return { name, result, score, weight, strong };
}

describe("aggregateVerdict (full scan)", () => {
  it("semua lolos, skor tinggi -> ASLI", () => {
    const { verdict, score } = aggregateVerdict([
      test("tokenizer", "pass", 100, 20),
      test("identitas", "pass", 100, 10),
      test("bocoran", "pass", 100, 10),
      test("benchmark", "pass", 100, 30),
    ]);
    expect(verdict).toBe("asli");
    expect(score).toBe(100);
  });
  it("PALSU wajib >= 2 tes kuat gagal", () => {
    const { verdict } = aggregateVerdict([
      test("tokenizer", "fail", 0, 20),
      test("identitas", "fail", 0, 10),
      test("bocoran", "pass", 100, 10),
      test("benchmark", "pass", 100, 30),
    ]);
    expect(verdict).toBe("palsu");
  });
  it("skor <50 tapi hanya 1 tes kuat gagal -> CURIGA (bukan PALSU)", () => {
    // benchmark gagal kuat (0) + sisanya inconclusive -> skor 0, 1 strong fail
    const { verdict, score } = aggregateVerdict([
      test("tokenizer", "inconclusive", null, 20),
      test("identitas", "inconclusive", null, 10),
      test("bocoran", "inconclusive", null, 10),
      test("benchmark", "fail", 0, 30),
    ]);
    expect(score).toBe(0);
    expect(verdict).toBe("curiga");
  });
  it("veto: skor >=80 tapi 1 tes kuat gagal -> CURIGA, bukan ASLI", () => {
    // Identitas gagal (bobot 10) -> skor tertimbang (100*60)/70 = 86, tapi
    // veto menahan verdict ke CURIGA karena ada tes kuat yang gagal.
    const { verdict, score } = aggregateVerdict([
      test("tokenizer", "pass", 100, 20),
      test("identitas", "fail", 0, 10),
      test("bocoran", "pass", 100, 10),
      test("benchmark", "pass", 100, 30),
    ]);
    expect(score).toBe(86);
    expect(verdict).toBe("curiga");
  });
  it("tidak ada tes tegas -> belum-terverifikasi", () => {
    const { verdict, score } = aggregateVerdict([
      test("tokenizer", "inconclusive", null, 20),
      test("identitas", "inconclusive", null, 10),
    ]);
    expect(verdict).toBe("belum-terverifikasi");
    expect(score).toBeNull();
  });
  it("tes inconclusive tidak dihitung (renormalisasi)", () => {
    const { verdict, score } = aggregateVerdict([
      test("tokenizer", "pass", 100, 20),
      test("identitas", "inconclusive", null, 10),
      test("benchmark", "pass", 80, 30),
    ]);
    expect(score).toBe(88); // (100*20 + 80*30) / 50
    expect(verdict).toBe("asli");
  });
});

describe("aggregateVerdict (light scan)", () => {
  it("lolos ringan TIDAK PERNAH berlabel ASLI", () => {
    const { verdict } = aggregateVerdict([
      test("tokenizer", "pass", 100, 20),
      test("identitas", "pass", 100, 10),
    ], { light: true });
    expect(verdict).toBe("lolos-ringan");
  });
  it("1 tes kuat gagal di light -> curiga", () => {
    const { verdict } = aggregateVerdict([
      test("tokenizer", "fail", 0, 20),
      test("identitas", "pass", 100, 10),
    ], { light: true });
    expect(verdict).toBe("curiga");
  });
});

describe("familyOfClaim / tierOfClaim", () => {
  it("mengenali keluarga dari klaim", () => {
    expect(familyOfClaim("claude-opus-4")).toBe("claude");
    expect(familyOfClaim("gpt-5")).toBe("gpt");
    expect(familyOfClaim("gemini-2.5-flash")).toBe("gemini");
    expect(familyOfClaim("koboldcpp/L3-8B-Stheno")).toBeNull(); // "L3" bukan kata kunci keluarga — klaim tak dikenal = tokenizer inconclusive, bukan gagal
    expect(familyOfClaim("model-tak-dikenal-xyz")).toBeNull();
  });
  it("tier klaim", () => {
    expect(tierOfClaim("claude-opus-4")).toBe("frontier");
    expect(tierOfClaim("gpt-5-mini")).toBe("frontier"); // gpt-5 hint menang
    expect(tierOfClaim("gemini-2.5-flash")).toBe("small");
    expect(tierOfClaim("deepseek-chat")).toBe("mid");
    expect(tierOfClaim("xyz-123")).toBe("unknown");
  });
});

describe("gradeAnswer", () => {
  it("angka: mengekstrak angka pertama", () => {
    const q = BENCHMARK_QUESTIONS.find((x) => x.id === "math-1");
    expect(gradeAnswer(q, "346")).toBe(true);
    expect(gradeAnswer(q, "Jawabannya 346.")).toBe(true);
    expect(gradeAnswer(q, "345")).toBe(false);
  });
  it("kata: normalisasi huruf", () => {
    const q = BENCHMARK_QUESTIONS.find((x) => x.id === "logic-1");
    expect(gradeAnswer(q, "YA")).toBe(true);
    expect(gradeAnswer(q, "Ya, benar.")).toBe(true);
    expect(gradeAnswer(q, "TIDAK")).toBe(false);
  });
  it("exact: BIRU 3x dipisah koma", () => {
    const q = BENCHMARK_QUESTIONS.find((x) => x.id === "instruct-1");
    expect(gradeAnswer(q, "BIRU,BIRU,BIRU")).toBe(true);
    expect(gradeAnswer(q, "BIRU, BIRU, BIRU")).toBe(true);
    expect(gradeAnswer(q, "BIRU,BIRU")).toBe(false);
  });
  it("bank soal berisi 6 soal deterministik", () => {
    expect(BENCHMARK_QUESTIONS.length).toBe(6);
    for (const q of BENCHMARK_QUESTIONS) {
      expect(q.q).toBeTruthy();
      expect(q.expect).toBeTruthy();
    }
  });
});

describe("probe gagal bukan bukti palsu (regresi live 2026-12-01)", () => {
  it("scoreTokenizer: test inconclusive (probe gagal) TIDAK ditimpa jadi fail", () => {
    const raw = {
      name: "Sidik tokenizer", weight: 20, strong: true, tokensUsed: 0,
      result: "inconclusive", score: null,
      evidence: "Probe gagal (fetch connect timeout) — sidik tidak dapat dinilai.",
    };
    // Keluarga llama PUNYA referensi (38) — tanpa penjaga, ini jadi fail.
    const out = scoreTokenizer(raw, "llama-3-8b");
    expect(out.result).toBe("inconclusive");
    expect(out.score).toBeNull();
  });
  it("scoreTokenizer: delta terukur tetap dinilai bila probe berhasil", () => {
    const raw = {
      name: "Sidik tokenizer", weight: 20, strong: true, tokensUsed: 100,
      result: "pending-family", score: null, delta: 38, tokensA: 40, tokensB: 78,
    };
    expect(scoreTokenizer(raw, "llama-3-8b").result).toBe("pass");
    expect(scoreTokenizer({ ...raw, delta: 19 }, "llama-3-8b").result).toBe("fail");
  });
  it("scoreBenchmark: <4 soal terjawab -> inconclusive, bukan fail", () => {
    expect(scoreBenchmark(0, 0, "frontier").result).toBe("inconclusive");
    expect(scoreBenchmark(1, 3, "small").result).toBe("inconclusive");
    expect(scoreBenchmark(0, 3, "small").score).toBeNull();
  });
  it("scoreBenchmark: penyebut = soal terjawab (bukan 6 tetap)", () => {
    // 3/5 benar tier frontier (0.6 < 0.67) -> fail; 4/5 (0.8) -> pass.
    expect(scoreBenchmark(3, 5, "frontier").result).toBe("fail");
    expect(scoreBenchmark(4, 5, "frontier").result).toBe("pass");
    expect(scoreBenchmark(5, 6, "small").result).toBe("pass");
    expect(scoreBenchmark(0, 6, "small").result).toBe("fail");
  });
  it("agregasi: semua inconclusive -> belum-terverifikasi (bukan PALSU)", () => {
    const { verdict, score } = aggregateVerdict([
      test("tokenizer", "inconclusive", null, 20),
      test("identitas", "inconclusive", null, 10),
      test("bocoran", "inconclusive", null, 10),
      test("benchmark", "inconclusive", null, 30),
    ]);
    expect(verdict).toBe("belum-terverifikasi");
    expect(score).toBeNull();
  });
});
