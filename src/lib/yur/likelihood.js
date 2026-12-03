// YurRouter Fase 8 — Kalibrasi: likelihood-ratio per tes + ambang ROC + veto.
//
// Review Claude: skor penjumlahan dengan ambang 80/50 itu sewenang-wenang.
// Bukti harus digabung sebagai likelihood ratio (LR) per tes, dengan
// keandalan tiap tes dikalibrasi dari data berlabel, lalu ambang ditentukan
// lewat kurva ROC. Veto: skor tinggi tapi satu tes kuat gagal = bukan ASLI.
//
// STATUS KALIBRASI (jujur): belum ada korpus berlabel (model asli vs
// pengganti) — nilai LR di bawah adalah PROVISIONAL dari desain AI kedua +
// review Claude (tes kemampuan paling dipercaya, identitas/bocoran lemah),
// BUKAN hasil pengukuran. Begitu korpus berlabel ada, ganti angka ini dari
// data dan jalankan calibrateRocThreshold() untuk ambang ROC. Fungsi
// combineEvidence() SUDAH memakai LR; aggregateVerdict() Fase 6 tetap jadi
// penentu verdict sampai kalibrasi berlabel tersedia (LR tampil sebagai
// bukti tambahan di hasil scan, bukan pengganti aturan PALSU-≥2-tes-kuat).

import {
  combineEvidence as nativeCombineEvidence,
  calibrateRocThreshold as nativeCalibrateRocThreshold,
} from "./native.js";

// LR+ = P(tes gagal | palsu) / P(tes gagal | asli)  — dipakai saat tes FAIL.
// LR- = P(tes lolos | palsu) / P(tes lolos | asli)  — dipakai saat tes PASS.
// Nilai provisional; lihat catatan di kepala file.
export const TEST_LR = {
  // Kemampuan tidak bisa dipalsukan lewat system prompt — tes terkuat.
  benchmark: { lrPlus: 8, lrMinus: 0.2 },
  // Kuat & murah, tapi buta bila masking sekeluarga + usage bisa dipalsukan.
  tokenizer: { lrPlus: 6, lrMinus: 0.25 },
  // Lemah: provider bisa menyuntik system prompt; model asli sering salah
  // menjawab soal dirinya sendiri.
  identity: { lrPlus: 2, lrMinus: 0.5 },
  // Kuat HANYA bila bocor dan menyebut keluarga lain; lolosnya hampir
  // tidak informatif (model yang menolak bukan bukti apa pun).
  leak: { lrPlus: 10, lrMinus: 0.9 },
  // Sedang-lemah: cutoff berubah tiap versi; soal faktual bisa dihafal.
  cutoff: { lrPlus: 3, lrMinus: 0.4 },
  // Sedang-lemah: gaya bisa ditiru; yang tidak selaras hanya sinyal keluarga.
  refusal: { lrPlus: 2.5, lrMinus: 0.6 },
  // Sedang: suntikan prompt kadang kontradiksi antar giliran.
  consistency: { lrPlus: 3, lrMinus: 0.5 },
  // Sedang: model besar vs kecil berbeda nyata di BI.
  indonesian: { lrPlus: 3, lrMinus: 0.5 },
};

// Prior: seberapa sering model yang di-scan itu palsu, SEBELUM bukti apa pun.
// 0.2 = 1 dari 5 (asumsi konservatif untuk model dari feed/pool gratis).
export const PRIOR_FAKE = 0.2;

/**
 * Gabungkan bukti tes menjadi posterior "model ini palsu".
 * @param {Array} tests — entri tes Fase 6/8 ({result, lrKey}).
 * @returns {{logLikelihoodRatio, priorFake, posteriorFake, evidenceCount, contributions}}
 */
export function combineEvidence(tests, priorFake = PRIOR_FAKE) {
  // Unit Rust R5 (native.js); fallback JS identik.
  return nativeCombineEvidence(tests, priorFake);
}

/**
 * Kalibrasi ambang ROC dari korpus berlabel.
 * @param {Array<{score: number, fake: boolean}>} labeled — skor scan + label benar.
 * @returns {null|{threshold, tpr, fpr, youdenJ, auc, nFake, nGenuine}}
 *   null bila korpus tidak punya kedua kelas (tidak bisa kalibrasi).
 * Ambang = skor yang memaksimalkan Youden J (TPR − FPR). AUC dihitung
 * dengan aturan trapesium pada kurva ROC.
 */
export function calibrateRocThreshold(labeled) {
  // Unit Rust R5 (native.js); fallback JS identik.
  return nativeCalibrateRocThreshold(labeled);
}
