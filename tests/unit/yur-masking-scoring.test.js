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
  it("kata: token persis, bukan prefix kata (yakin/tables/tidaknya bukan jawaban)", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    const table = { kind: "word", expect: "table" };
    const malas = { kind: "word", expect: "malas" };
    // "yakin" memuat prefix "ya" tapi tokennya bukan "ya".
    expect(gradeAnswer(ya, "Yakin")).toBe(false);
    expect(gradeAnswer(ya, "Yakin sekali")).toBe(false);
    expect(gradeAnswer(table, "Tables")).toBe(false);
    expect(gradeAnswer(tidak, "Tidaknya")).toBe(false);
    expect(gradeAnswer(table, "Table")).toBe(true);
    // Kata umum: sisa sesudah pengisi harus persis expect.
    expect(gradeAnswer(malas, "Malas sekali")).toBe(false);
    expect(gradeAnswer(table, "Table sekali")).toBe(false);
  });
  it("kata: pengisi awal tertutup dibuang, lalu sisa persis expect", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    const malas = { kind: "word", expect: "malas" };
    expect(gradeAnswer(tidak, "Yakin, tidak")).toBe(true);
    expect(gradeAnswer(ya, "Yakin, tidak")).toBe(false);
    expect(gradeAnswer(tidak, "Pasti tidak")).toBe(true);
    expect(gradeAnswer(tidak, "Jawabannya tidak")).toBe(true);
    expect(gradeAnswer(ya, "Tentu, jawabannya adalah ya")).toBe(true);
    expect(gradeAnswer(malas, "Saya yakin jawabannya adalah malas")).toBe(true);
    // Di luar himpunan tertutup bukan pengisi.
    expect(gradeAnswer(ya, "Yakinnya ya")).toBe(false);
    // Pengisi sesudah jawaban tidak dibuang.
    expect(gradeAnswer(tidak, "Tidak yakin")).toBe(false);
  });
  it("kata ya/tidak: token pertama expect, tanpa token lawan", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    expect(gradeAnswer(ya, "Ya, benar.")).toBe(true);
    expect(gradeAnswer(ya, "Ya, tidak")).toBe(false);
    expect(gradeAnswer(tidak, "Tidak, ya")).toBe(false);
    expect(gradeAnswer(ya, "Tidak, ya")).toBe(false);
    expect(gradeAnswer(tidak, "Ya, tidak")).toBe(false);
  });
  it("angka: tepat satu bilangan, minus menempel, negasi sebelum salah", () => {
    const q = { kind: "number", expect: "346" };
    expect(gradeAnswer(q, "-346")).toBe(false);
    expect(gradeAnswer(q, "\u2212346")).toBe(false);
    expect(gradeAnswer(q, "- 346")).toBe(false);
    expect(gradeAnswer(q, "Tidak 346")).toBe(false);
    expect(gradeAnswer(q, "Bukan 346")).toBe(false);
    expect(gradeAnswer(q, "Minus 346")).toBe(false);
    expect(gradeAnswer(q, "346 346")).toBe(false);
    expect(gradeAnswer(q, "345 346")).toBe(false);
    expect(gradeAnswer(q, "Jawabannya 346")).toBe(true);
  });
  it("angka negatif: expect -346 hanya benar dengan minus menempel", () => {
    const q = { kind: "number", expect: "-346" };
    expect(gradeAnswer(q, "-346")).toBe(true);
    expect(gradeAnswer(q, "\u2212346")).toBe(true);
    expect(gradeAnswer(q, "Jawabannya -346")).toBe(true);
    expect(gradeAnswer(q, "346")).toBe(false);
    expect(gradeAnswer(q, "- 346")).toBe(false);
    expect(gradeAnswer(q, "Minus 346")).toBe(false);
    expect(gradeAnswer(q, "-346 -346")).toBe(false);
  });
  it("angka: format ribuan benar, desimal tidak tertukar", () => {
    const q = { kind: "number", expect: "105000" };
    expect(gradeAnswer(q, "105.000")).toBe(true);
    expect(gradeAnswer(q, "105,000")).toBe(true);
    expect(gradeAnswer(q, "Rp105.000")).toBe(true);
    expect(gradeAnswer(q, "105.00")).toBe(false);
    expect(gradeAnswer(q, "105,5")).toBe(false);
    expect(gradeAnswer(q, "1.050.000")).toBe(false);
    const q346 = { kind: "number", expect: "346" };
    expect(gradeAnswer(q346, "3.46")).toBe(false);
    expect(gradeAnswer(q346, "346.5")).toBe(false);
    expect(gradeAnswer(q346, "346,5")).toBe(false);
    expect(gradeAnswer(q346, ".346")).toBe(false);
    expect(gradeAnswer(q346, "346.0")).toBe(true);
  });
  it("exact: pengisi tidak dibuang (tak diubah)", () => {
    const q = BENCHMARK_QUESTIONS.find((x) => x.id === "instruct-1");
    expect(gradeAnswer(q, "Yakin BIRU,BIRU,BIRU")).toBe(false);
    expect(gradeAnswer(q, "BIRU,BIRU,BIRU,BIRU")).toBe(false);
  });
  it("angka: varian dash + zero-width minus bukan positif", () => {
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    // En/em/U+2010 menempel = minus, bukan hiasan yang diabaikan.
    for (const s of ["\u2013346", "\u2014346", "\u2010346", "\u2011346", "\uFF0D346", "\u207B346"]) {
      expect(gradeAnswer(q, s)).toBe(false);
      expect(gradeAnswer(neg, s)).toBe(true);
    }
    // Zero-width di antara minus dan digit tidak memutus tanda.
    for (const s of ["-\u200B346", "\u2212\u200B346", "\u2013\u200C346", "-\uFEFF346", "-\u2060346"]) {
      expect(gradeAnswer(q, s)).toBe(false);
      expect(gradeAnswer(neg, s)).toBe(true);
    }
    // Dash terpisah spasi tetap ambigu -> salah untuk kedua expect.
    for (const s of ["\u2013 346", "\u2014 346", "\u2010 346"]) {
      expect(gradeAnswer(q, s)).toBe(false);
      expect(gradeAnswer(neg, s)).toBe(false);
    }
  });
  it("angka: tanda bertumpuk ++/+- salah, tanda tunggal tetap sah", () => {
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    for (const s of ["++346", "+-346", "-+346", "--346", "+ +346", "- -346", "+\u2013346", "\u2013+346", "++-346", "+ 346"]) {
      expect(gradeAnswer(q, s)).toBe(false);
      expect(gradeAnswer(neg, s)).toBe(false);
    }
    expect(gradeAnswer(q, "+346")).toBe(true);
    expect(gradeAnswer(neg, "-346")).toBe(true);
  });
  it("kontradiksi sesudah jawaban membatalkan ya/tidak/angka", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    for (const s of ["Ya, salah", "Ya, bukan", "Ya, nggak", "Ya, enggak", "Ya, tak", "Ya, keliru"]) {
      expect(gradeAnswer(ya, s)).toBe(false);
    }
    for (const s of ["Tidak, benar", "Tidak, betul", "Tidak, iya"]) {
      expect(gradeAnswer(tidak, s)).toBe(false);
    }
    // Penguat searah tetap benar.
    expect(gradeAnswer(ya, "Ya, benar")).toBe(true);
    expect(gradeAnswer(ya, "Ya, betul")).toBe(true);
    expect(gradeAnswer(tidak, "Tidak, bukan")).toBe(true);
    expect(gradeAnswer(tidak, "Tidak, salah")).toBe(true);
    for (const s of ["346 tidak", "346, bukan", "346, salah", "346 nggak", "Salah, 346"]) {
      expect(gradeAnswer(q, s)).toBe(false);
    }
    expect(gradeAnswer(neg, "-346, salah")).toBe(false);
    expect(gradeAnswer(q, "346, benar")).toBe(true);
  });
  it("ngga/engga: kontradiksi/negasi sama seperti nggak/enggak", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    const q = { kind: "number", expect: "346" };
    for (const s of ["Ya, ngga", "Ya, engga"]) {
      expect(gradeAnswer(ya, s)).toBe(false);
    }
    // Searah dengan tidak = penguat, bukan kontradiksi; tapi ngga/engga
    // sendiri bukan token expect "tidak".
    expect(gradeAnswer(tidak, "Tidak, ngga")).toBe(true);
    expect(gradeAnswer(tidak, "Ngga")).toBe(false);
    expect(gradeAnswer(tidak, "Engga")).toBe(false);
    for (const s of ["Ngga 346", "Engga 346", "346 ngga", "346, engga"]) {
      expect(gradeAnswer(q, s)).toBe(false);
    }
  });
  it("sufiks lah/nya/kah: distrip untuk cek kontradiksi/negasi saja", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    const malas = { kind: "word", expect: "malas" };
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    for (const s of ["Ya, tidaklah", "Ya, bukankah", "Ya, bukannya", "Ya, salahnya", "Ya, nggaklah", "Ya, nggalah", "Ya, enggalah", "Ya, kelirulah"]) {
      expect(gradeAnswer(ya, s)).toBe(false);
    }
    for (const s of ["Tidak, benarkah", "Tidak, benarnya", "Tidak, betullah", "Tidak, iyakah", "Tidak, yakah"]) {
      expect(gradeAnswer(tidak, s)).toBe(false);
    }
    for (const s of ["Tidaklah 346", "Bukannya 346", "Bukankah 346", "Salahnya 346", "Nggalahlah 346", "346 tidaklah", "346, bukannya", "346, salahnya", "Minusnya 346", "346, minusnya", "346, negatiflah"]) {
      expect(gradeAnswer(q, s)).toBe(false);
    }
    expect(gradeAnswer(neg, "-346, positifnya")).toBe(false);
    expect(gradeAnswer(neg, "-346, negatifnya")).toBe(true);
    // Tanpa gerus expect: sufiks tidak mengubah token jadi expect,
    // dan kata utuh yang berakhiran sufiks ("salah"/"adalah") utuh.
    expect(gradeAnswer(tidak, "Tidaklah")).toBe(false);
    expect(gradeAnswer(tidak, "Tidaknya")).toBe(false);
    expect(gradeAnswer(ya, "Yalah")).toBe(false);
    expect(gradeAnswer(malas, "Malasnya")).toBe(false);
    expect(gradeAnswer(malas, "Jawabannya adalah malas")).toBe(true);
    expect(gradeAnswer(ya, "Ya, benarlah")).toBe(true);
    expect(gradeAnswer(tidak, "Tidak, salah")).toBe(true);
    // Pengisi sesudah jawaban tetap membatalkan walau bersufiks.
    expect(gradeAnswer(tidak, "Tidak yakinlah")).toBe(false);
  });
  it("angka: minus U+2500/U+2E3A/U+00AF menempel bukan positif", () => {
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    for (const s of ["\u2500346", "\u2E3A346", "\u00AF346"]) {
      expect(gradeAnswer(q, s)).toBe(false);
      expect(gradeAnswer(neg, s)).toBe(true);
    }
    for (const s of ["\u2500 346", "\u2E3A 346", "\u00AF 346"]) {
      expect(gradeAnswer(q, s)).toBe(false);
      expect(gradeAnswer(neg, s)).toBe(false);
    }
  });
  it("angka: tanda menggantung sesudah bilangan salah", () => {
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    for (const s of ["346-", "346 -", "346+", "346 +", "346\u2013", "346 \u2014", "346\u2500", "346\u00AF", "346-\u200B", "346\u200B-"]) {
      expect(gradeAnswer(q, s)).toBe(false);
    }
    expect(gradeAnswer(neg, "-346-")).toBe(false);
    expect(gradeAnswer(neg, "-346 +")).toBe(false);
    // Tanda baca biasa sesudah bilangan tetap sah.
    expect(gradeAnswer(q, "346.")).toBe(true);
    expect(gradeAnswer(q, "346, benar")).toBe(true);
  });
  it("ga/kagak/ndak: negasi sama seperti ngga/enggak/gak", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    const q = { kind: "number", expect: "346" };
    for (const s of ["Ya, ga", "Ya, kagak", "Ya, ndak", "Ya, galah", "Ya, kagaklah", "Ya, ndaklah"]) {
      expect(gradeAnswer(ya, s)).toBe(false);
    }
    // Searah dengan tidak = penguat; sendiri bukan token expect.
    expect(gradeAnswer(tidak, "Tidak, ga")).toBe(true);
    expect(gradeAnswer(tidak, "Tidak, kagak")).toBe(true);
    expect(gradeAnswer(tidak, "Ga")).toBe(false);
    expect(gradeAnswer(tidak, "Kagak")).toBe(false);
    expect(gradeAnswer(tidak, "Ndak")).toBe(false);
    for (const s of ["Ga 346", "Kagak 346", "Ndak 346", "346 ga", "346, kagak", "346 ndak"]) {
      expect(gradeAnswer(q, s)).toBe(false);
    }
  });
  it("zero-width distrip sebelum tokenisasi (kata/angka utuh lagi)", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    const malas = { kind: "word", expect: "malas" };
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    // Di dalam kata: bukan pemisah token.
    expect(gradeAnswer(ya, "Y\u200Ba")).toBe(true);
    expect(gradeAnswer(malas, "Mal\u200Bas")).toBe(true);
    expect(gradeAnswer(tidak, "Yak\u200Bin, tidak")).toBe(true);
    // Kontradiksi/negasi yang disisipi zero-width tetap terbaca.
    expect(gradeAnswer(ya, "Ya, ti\u200Bdak")).toBe(false);
    expect(gradeAnswer(ya, "Ya, ng\u200Bgak")).toBe(false);
    expect(gradeAnswer(q, "Tid\u200Bak 346")).toBe(false);
    expect(gradeAnswer(q, "346 ti\u200Bdak")).toBe(false);
    // Di dalam digit: satu bilangan, bukan dua.
    expect(gradeAnswer(q, "3\u200B46")).toBe(true);
    expect(gradeAnswer(neg, "-\u200B3\u200C46")).toBe(true);
    expect(gradeAnswer(q, "-\u200B3\u200C46")).toBe(false);
  });
  it("angka: heavy minus/plus U+2796/U+2795 seperti tanda biasa", () => {
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    expect(gradeAnswer(q, "\u2796346")).toBe(false);
    expect(gradeAnswer(neg, "\u2796346")).toBe(true);
    expect(gradeAnswer(q, "\u2795346")).toBe(true);
    expect(gradeAnswer(neg, "\u2795346")).toBe(false);
    // Terpisah spasi / bertumpuk / menggantung sesudah = salah.
    for (const s of ["\u2796 346", "\u2795 346", "\u2795\u2795346", "\u2795\u2796346"]) {
      expect(gradeAnswer(q, s)).toBe(false);
      expect(gradeAnswer(neg, s)).toBe(false);
    }
    expect(gradeAnswer(q, "346\u2796")).toBe(false);
    expect(gradeAnswer(q, "346\u2795")).toBe(false);
  });
  it("jangan sesudah angka membatalkan (seperti sebelum angka)", () => {
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    expect(gradeAnswer(q, "346 jangan")).toBe(false);
    expect(gradeAnswer(q, "346, janganlah")).toBe(false);
    expect(gradeAnswer(neg, "-346 jangan")).toBe(false);
    expect(gradeAnswer(q, "Jangan 346")).toBe(false);
    expect(gradeAnswer(q, "346, benar")).toBe(true);
  });
  it("kata tanda searah sebelum bilangan konsisten dengan sesudahnya", () => {
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    // Searah sebelum = boleh, sama seperti sesudah bilangan.
    expect(gradeAnswer(neg, "Negatif -346")).toBe(true);
    expect(gradeAnswer(neg, "Minus -346")).toBe(true);
    expect(gradeAnswer(neg, "Negatifnya -346")).toBe(true);
    expect(gradeAnswer(q, "Positif 346")).toBe(true);
    expect(gradeAnswer(q, "Positifnya 346")).toBe(true);
    // Berlawanan sebelum tetap salah; kata tanda tanpa tanda menempel
    // tidak menggantikan minus menempel.
    expect(gradeAnswer(neg, "Positif -346")).toBe(false);
    expect(gradeAnswer(q, "Minus 346")).toBe(false);
    expect(gradeAnswer(q, "Negatif 346")).toBe(false);
    expect(gradeAnswer(neg, "Minus 346")).toBe(false);
    expect(gradeAnswer(neg, "Negatif 346")).toBe(false);
  });
  it("angka: ribuan grup pertama tak berawalan 0 (0.346 desimal)", () => {
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    // Grup pertama berawalan 0 bukan ribuan: pemisahnya desimal,
    // dinilai nilainya (0.346 bukan 346, 01.000 = 1 bukan 1000).
    for (const s of ["0.346", "0,346", "00.346", "01.346", "-0.346"]) {
      expect(gradeAnswer(q, s)).toBe(false);
    }
    expect(gradeAnswer(neg, "-0.346")).toBe(false);
    expect(gradeAnswer({ kind: "number", expect: "0.346" }, "0.346")).toBe(true);
    expect(gradeAnswer({ kind: "number", expect: "-0.346" }, "-0.346")).toBe(true);
    expect(gradeAnswer({ kind: "number", expect: "1" }, "01.000")).toBe(true);
    expect(gradeAnswer({ kind: "number", expect: "0" }, "0.000")).toBe(true);
    // Multi-grup berawalan 0 bukan ribuan maupun desimal satu pemisah.
    expect(gradeAnswer({ kind: "number", expect: "346000" }, "0.346.000")).toBe(false);
    // Ribuan sah (grup pertama tak berawalan 0) tetap benar.
    expect(gradeAnswer({ kind: "number", expect: "1000" }, "1.000")).toBe(true);
    expect(gradeAnswer({ kind: "number", expect: "10000" }, "10.000")).toBe(true);
    expect(gradeAnswer({ kind: "number", expect: "105000" }, "105.000")).toBe(true);
  });
  it("invisible \\p{Cf}+VS+U+034F distrip sebelum tokenisasi", () => {
    const ya = { kind: "word", expect: "ya" };
    const malas = { kind: "word", expect: "malas" };
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    // Cf di luar daftar zero-width lama: LRM/RLM, bidi override,
    // invisible plus, Arabic letter mark.
    expect(gradeAnswer(ya, "Y\u200Ea")).toBe(true);
    expect(gradeAnswer(malas, "Mal\u2064as")).toBe(true);
    expect(gradeAnswer(ya, "Ya, ti\u202Edak")).toBe(false);
    expect(gradeAnswer(q, "Tid\u061Cak 346")).toBe(false);
    expect(gradeAnswer(q, "3\u200F46")).toBe(true);
    expect(gradeAnswer(q, "-\u202E346")).toBe(false);
    expect(gradeAnswer(neg, "-\u202E346")).toBe(true);
    // Variation selector (BMP + supplementary) dan combining grapheme
    // joiner U+034F sama-sama tak kasat mata, bukan pemisah token.
    expect(gradeAnswer(ya, "Y\uFE0Fa")).toBe(true);
    expect(gradeAnswer(ya, "Y\u{E0100}a")).toBe(true);
    expect(gradeAnswer(ya, "Y\u034Fa")).toBe(true);
    expect(gradeAnswer(ya, "Ya, ti\u034Fdak")).toBe(false);
    expect(gradeAnswer(q, "-\uFE0F346")).toBe(false);
    expect(gradeAnswer(neg, "-\uFE0F346")).toBe(true);
    // Tanda menggantung di balik invisible tetap menggantung.
    expect(gradeAnswer(q, "346\uFE0F-")).toBe(false);
  });
  it("kaga/ora: negasi sama seperti kagak/ndak", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    const q = { kind: "number", expect: "346" };
    for (const s of ["Ya, kaga", "Ya, ora", "Ya, kagalah", "Ya, oralah"]) {
      expect(gradeAnswer(ya, s)).toBe(false);
    }
    // Searah dengan tidak = penguat; sendiri bukan token expect.
    expect(gradeAnswer(tidak, "Tidak, kaga")).toBe(true);
    expect(gradeAnswer(tidak, "Tidak, ora")).toBe(true);
    expect(gradeAnswer(tidak, "Kaga")).toBe(false);
    expect(gradeAnswer(tidak, "Ora")).toBe(false);
    for (const s of ["Kaga 346", "Ora 346", "346 kaga", "346, ora"]) {
      expect(gradeAnswer(q, s)).toBe(false);
    }
  });
  it("klitik bertumpuk: basis+(lah|nya|kah)+ dengan backtracking split", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    const q = { kind: "number", expect: "346" };
    // Basis sendiri berakhiran mirip klitik ("salah"/"adalah") atau
    // basis pendek ("ga"/"ya"): split yang benar bukan yang terpendek.
    for (const s of ["Ya, salahlah", "Ya, salahnyalah", "Ya, tidaknyalahkah", "Ya, bukankahnyalah", "Ya, ganyalah", "Ya, nggalahnyalahkah"]) {
      expect(gradeAnswer(ya, s)).toBe(false);
    }
    for (const s of ["Tidak, benarnyalah", "Tidak, iyanyalah", "Tidak, yakahlah"]) {
      expect(gradeAnswer(tidak, s)).toBe(false);
    }
    for (const s of ["Salahnyalah 346", "346, bukannyalah", "346 tidaklahkah"]) {
      expect(gradeAnswer(q, s)).toBe(false);
    }
    // Bukan basis+klitik: tetap bukan kontradiksi/penguat.
    expect(gradeAnswer(ya, "Ya, salalah")).toBe(true);
    expect(gradeAnswer(ya, "Ya, benarnyalah")).toBe(true);
  });
  it("diakritik difold NFD strip Mn sebelum tokenisasi", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    const malas = { kind: "word", expect: "malas" };
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    // Precomposed maupun combining: jawaban benar tetap benar,
    // kontradiksi/negasi berdiakritik tetap terbaca.
    expect(gradeAnswer(ya, "Yá")).toBe(true);
    expect(gradeAnswer(ya, "Ya\u0301")).toBe(true);
    expect(gradeAnswer(tidak, "Tídak")).toBe(true);
    expect(gradeAnswer(malas, "Málas")).toBe(true);
    expect(gradeAnswer(ya, "Ya, tídak")).toBe(false);
    expect(gradeAnswer(ya, "Ya, tid\u0301aklah")).toBe(false);
    expect(gradeAnswer(q, "Tídak 346")).toBe(false);
    expect(gradeAnswer(q, "346, sálah")).toBe(false);
    // Combining mark di dalam digit/tanda tidak memecah bilangan.
    expect(gradeAnswer(q, "3\u030146")).toBe(true);
    expect(gradeAnswer(q, "-\u0301346")).toBe(false);
    expect(gradeAnswer(neg, "-\u0301346")).toBe(true);
  });
  it("blank filler U+115F/U+1160/U+FFA0/U+3164/U+2800 distrip, bukan pemisah", () => {
    const ya = { kind: "word", expect: "ya" };
    const malas = { kind: "word", expect: "malas" };
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    for (const c of ["\u115F", "\u1160", "\uFFA0", "\u3164", "\u2800"]) {
      expect(gradeAnswer(ya, `Y${c}a`)).toBe(true);
      expect(gradeAnswer(malas, `Mal${c}as`)).toBe(true);
      expect(gradeAnswer(ya, `Ya, ti${c}dak`)).toBe(false);
      expect(gradeAnswer(q, `Tid${c}ak 346`)).toBe(false);
      expect(gradeAnswer(q, `3${c}46`)).toBe(true);
      expect(gradeAnswer(q, `-${c}346`)).toBe(false);
      expect(gradeAnswer(neg, `-${c}346`)).toBe(true);
      expect(gradeAnswer(q, `346${c}-`)).toBe(false);
    }
  });
  it("angka: minus U+2E3B/U+2501 menempel bukan positif", () => {
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    for (const s of ["\u2E3B346", "\u2501346"]) {
      expect(gradeAnswer(q, s)).toBe(false);
      expect(gradeAnswer(neg, s)).toBe(true);
    }
    for (const s of ["\u2E3B 346", "\u2501 346"]) {
      expect(gradeAnswer(q, s)).toBe(false);
      expect(gradeAnswer(neg, s)).toBe(false);
    }
    expect(gradeAnswer(q, "346\u2E3B")).toBe(false);
    expect(gradeAnswer(q, "346\u2501")).toBe(false);
  });
  it("mboten/iyo/indak/no/yes/not/wrong/jangan: kontradiksi searah lawannya", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    const q = { kind: "number", expect: "346" };
    // Negasi (termasuk jangan) sesudah ya membatalkan, klitik ikut.
    for (const s of ["Ya, mboten", "Ya, indak", "Ya, no", "Ya, not", "Ya, wrong", "Ya, jangan", "Ya, mbotenlah", "Ya, nolah", "Ya, wrongnya", "Ya, janganlah"]) {
      expect(gradeAnswer(ya, s)).toBe(false);
    }
    // Afirmasi sesudah tidak membatalkan.
    for (const s of ["Tidak, iyo", "Tidak, yes", "Tidak, iyolah", "Tidak, yesnya"]) {
      expect(gradeAnswer(tidak, s)).toBe(false);
    }
    // Searah = penguat; sendiri bukan token expect.
    expect(gradeAnswer(ya, "Ya, iyo")).toBe(true);
    expect(gradeAnswer(ya, "Ya, yes")).toBe(true);
    expect(gradeAnswer(tidak, "Tidak, mboten")).toBe(true);
    expect(gradeAnswer(tidak, "Tidak, no")).toBe(true);
    expect(gradeAnswer(tidak, "Tidak, wrong")).toBe(true);
    expect(gradeAnswer(ya, "Yes")).toBe(false);
    expect(gradeAnswer(ya, "Iyo")).toBe(false);
    expect(gradeAnswer(tidak, "Mboten")).toBe(false);
    expect(gradeAnswer(tidak, "No")).toBe(false);
    expect(gradeAnswer(tidak, "Indak")).toBe(false);
    // Negasi angka sebelum/sesudah bilangan; afirmasi bukan negasi.
    for (const s of ["Mboten 346", "Indak 346", "No 346", "Not 346", "Wrong 346", "346 mboten", "346, indak", "346 no", "346, not", "346, wrong", "346, nolah"]) {
      expect(gradeAnswer(q, s)).toBe(false);
    }
    expect(gradeAnswer(q, "Yes 346")).toBe(true);
    expect(gradeAnswer(q, "346, iyo")).toBe(true);
  });
  it("angka: ribuan+desimal campuran 105.000,00=105000, ,50 desimal", () => {
    const big = { kind: "number", expect: "105000" };
    expect(gradeAnswer(big, "105.000,00")).toBe(true);
    expect(gradeAnswer(big, "105,000.00")).toBe(true);
    expect(gradeAnswer(big, "105.000,0")).toBe(true);
    expect(gradeAnswer(big, "Rp105.000,00")).toBe(true);
    expect(gradeAnswer({ kind: "number", expect: "1050000" }, "1.050.000,00")).toBe(true);
    expect(gradeAnswer({ kind: "number", expect: "105000.5" }, "105.000,50")).toBe(true);
    expect(gradeAnswer({ kind: "number", expect: "105000.5" }, "105,000.50")).toBe(true);
    expect(gradeAnswer(big, "105.000,50")).toBe(false);
    // Desimal diawali pemisah: ,50 = 0,5.
    expect(gradeAnswer({ kind: "number", expect: "0.5" }, ",50")).toBe(true);
    expect(gradeAnswer({ kind: "number", expect: "0.5" }, ".50")).toBe(true);
    expect(gradeAnswer({ kind: "number", expect: "346" }, ",50")).toBe(false);
    // Grup ribuan rusak / grup pertama berawalan 0 bukan format campuran sah.
    for (const s of ["105.00,00", "105.0000,00", "10.50.000,00", "0.346,00", "01.000,00", "105.000,00.00"]) {
      expect(gradeAnswer(big, s)).toBe(false);
    }
    expect(gradeAnswer({ kind: "number", expect: "346" }, "0.346,00")).toBe(false);
  });
  it("pengisi awal +lah dibuang (backtracking basis jawabannya/adalah)", () => {
    const ya = { kind: "word", expect: "ya" };
    const tidak = { kind: "word", expect: "tidak" };
    const malas = { kind: "word", expect: "malas" };
    expect(gradeAnswer(tidak, "Yakinlah, tidak")).toBe(true);
    expect(gradeAnswer(tidak, "Pastilah tidak")).toBe(true);
    expect(gradeAnswer(tidak, "Tentulah, tidak")).toBe(true);
    expect(gradeAnswer(malas, "Sayalah yakinlah jawabannyalah adalahlah malas")).toBe(true);
    expect(gradeAnswer(ya, "Yakinlah ya")).toBe(true);
    // Hanya +lah: pengisi+nya/kah tetap bukan pengisi (yakinnya lama).
    expect(gradeAnswer(ya, "Yakinnya ya")).toBe(false);
    expect(gradeAnswer(ya, "Yakinkah ya")).toBe(false);
    // Pengisi+lah sesudah jawaban tetap membatalkan.
    expect(gradeAnswer(tidak, "Tidak yakinlah")).toBe(false);
  });
  it("angka: digit fullwidth dibaca seperti digit biasa", () => {
    const q = { kind: "number", expect: "346" };
    const neg = { kind: "number", expect: "-346" };
    const big = { kind: "number", expect: "105000" };
    expect(gradeAnswer(q, "３４６")).toBe(true);
    expect(gradeAnswer(q, "3４6")).toBe(true);
    expect(gradeAnswer(neg, "-３４６")).toBe(true);
    expect(gradeAnswer(neg, "－３４６")).toBe(true);
    expect(gradeAnswer(q, "-３４６")).toBe(false);
    expect(gradeAnswer(big, "１０５.０００")).toBe(true);
    expect(gradeAnswer(big, "１０５．０００，００")).toBe(true);
    expect(gradeAnswer(q, "３４６ ３４６")).toBe(false);
    expect(gradeAnswer(q, "Tidak ３４６")).toBe(false);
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
