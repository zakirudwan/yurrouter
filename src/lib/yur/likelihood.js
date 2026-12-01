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
  const priorOdds = priorFake / (1 - priorFake);
  let logLR = 0;
  const contributions = [];
  for (const t of tests || []) {
    const lr = TEST_LR[t.lrKey];
    if (!lr) continue;
    if (t.result === "fail") {
      logLR += Math.log(lr.lrPlus);
      contributions.push({ test: t.name, result: "fail", lr: lr.lrPlus });
    } else if (t.result === "pass") {
      logLR += Math.log(lr.lrMinus);
      contributions.push({ test: t.name, result: "pass", lr: lr.lrMinus });
    }
    // inconclusive: tidak mengubah odds (bukan bukti).
  }
  const posteriorOdds = priorOdds * Math.exp(logLR);
  const posteriorFake = posteriorOdds / (1 + posteriorOdds);
  return {
    logLikelihoodRatio: Math.round(logLR * 100) / 100,
    priorFake,
    posteriorFake: Math.round(posteriorFake * 1000) / 1000,
    evidenceCount: contributions.length,
    contributions,
  };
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
  const rows = (labeled || []).filter((r) => typeof r.score === "number" && typeof r.fake === "boolean");
  const nFake = rows.filter((r) => r.fake).length;
  const nGenuine = rows.length - nFake;
  if (nFake === 0 || nGenuine === 0) return null;

  const thresholds = [...new Set(rows.map((r) => r.score))].sort((a, b) => a - b);
  // Kandidat ambang: tiap skor unik + 0/100 sebagai ujung.
  const candidates = [0, ...thresholds, 100];
  let best = null;
  const rocPoints = [];
  for (const th of candidates) {
    // Prediksi "palsu" bila skor < ambang (skor rendah = curiga).
    const tp = rows.filter((r) => r.fake && r.score < th).length;
    const fp = rows.filter((r) => !r.fake && r.score < th).length;
    const tpr = tp / nFake;
    const fpr = fp / nGenuine;
    rocPoints.push({ th, tpr, fpr });
    const j = tpr - fpr;
    if (!best || j > best.youdenJ || (j === best.youdenJ && th > best.threshold)) {
      best = { threshold: th, tpr: Math.round(tpr * 1000) / 1000, fpr: Math.round(fpr * 1000) / 1000, youdenJ: Math.round(j * 1000) / 1000 };
    }
  }
  // AUC: urutkan titik ROC berdasarkan FPR, lalu trapesium.
  const sorted = [...rocPoints].sort((a, b) => a.fpr - b.fpr || a.tpr - b.tpr);
  let auc = 0;
  for (let i = 1; i < sorted.length; i++) {
    const dx = sorted[i].fpr - sorted[i - 1].fpr;
    const avgY = (sorted[i].tpr + sorted[i - 1].tpr) / 2;
    auc += dx * avgY;
  }
  return { ...best, auc: Math.round(Math.max(0, Math.min(1, auc)) * 1000) / 1000, nFake, nGenuine };
}
