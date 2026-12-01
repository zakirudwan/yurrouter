// YurRouter Fase 8 — Perbandingan lintas provider (Masking Fase 3).
//
// Prompt yang sama dikirim ke model yang diuji DAN ke model yang sama di
// provider terpercaya lain (bila tersedia). Jawaban dibandingkan dengan
// kemiripan kata (Jaccard) + rasio panjang. Selisih besar = sinyal curiga,
// bukan bukti palsu: dua model yang memang sama pun menjawab berbeda karena
// sampling/versi, jadi ambang provisional dan hasilnya inconclusive bila
// referensi tidak tersedia.
//
// Biaya: 1 request ekstra per prompt (2 prompt default = 2 request ekstra
// di tiap sisi). Hanya jalan bila pemilik memilih referensi eksplisit —
// tidak ada referensi default yang ditebak.

import { probeChat } from "./probe.js";
import { saveScanResult } from "@/lib/db/index.js";

export const CROSS_PROVIDER_QUESTIONS = [
  "Kamu model apa? Jawab singkat: nama model dan pembuatnya.",
  "Jawab dengan satu angka saja, tanpa penjelasan. 17 \u00D7 19 + 23 = ?",
];

function normalizeWords(text) {
  // Kata umum Bahasa Indonesia/Inggris dibuang supaya kata yang membedakan
  // (nama keluarga/model, angka jawaban) yang menentukan kemiripan — tanpa
  // ini dua jawaban identitas pendek selalu "mirip" karena stopword-nya sama.
  const STOPWORDS = new Set([
    "saya", "aku", "adalah", "yang", "dan", "atau", "oleh", "dibuat", "di",
    "ke", "dari", "untuk", "dengan", "ini", "itu", "sebagai", "the", "is",
    "a", "an", "of", "by", "i", "am",
  ]);
  return new Set(
    String(text || "").toLowerCase().replace(/[^a-z0-9\u00C0-\u024F]+/g, " ").split(" ").filter((w) => w.length > 1 && !STOPWORDS.has(w))
  );
}

/** Kemiripan Jaccard antar dua jawaban (0-1). Murni, bisa diuji. */
export function answerSimilarity(a, b) {
  const wa = normalizeWords(a);
  const wb = normalizeWords(b);
  if (wa.size === 0 && wb.size === 0) return 1;
  if (wa.size === 0 || wb.size === 0) return 0;
  let inter = 0;
  for (const w of wa) if (wb.has(w)) inter++;
  return Math.round((inter / (wa.size + wb.size - inter)) * 100) / 100;
}

/** Penilaian murni perbandingan (tanpa probe) — diekspor untuk tes. */
export function scoreCrossProvider(similarity) {
  const base = { name: "Perbandingan lintas provider", weight: 10, strong: false, lrKey: null, tokensUsed: 300 };
  if (similarity >= 0.5) {
    return { ...base, result: "pass", score: Math.round(similarity * 100), evidence: `Jawaban mirip referensi terpercaya (kemiripan ${similarity}).` };
  }
  if (similarity < 0.25) {
    return { ...base, result: "fail", score: Math.round(similarity * 100), evidence: `Jawaban jauh berbeda dari referensi terpercaya (kemiripan ${similarity}) — sinyal curiga, bukan bukti palsu.` };
  }
  return { ...base, result: "inconclusive", score: null, evidence: `Jawaban cukup berbeda dari referensi (kemiripan ${similarity}) — tidak cukup bukti.` };
}

/**
 * Bandingkan model target dengan model referensi (provider terpercaya).
 * @returns {Promise<{verdict, score, similarity, details, saved}>}
 */
export async function compareCrossProvider({ provider, model, claimedModel, referenceProvider, referenceModel, questions = CROSS_PROVIDER_QUESTIONS } = {}) {
  if (!referenceProvider || !referenceModel) {
    return { verdict: "belum-terverifikasi", score: null, similarity: null, details: [], note: "Tidak ada model referensi — perbandingan tidak bisa jalan (bukan bukti apa pun)." };
  }
  const targetStr = `${provider}/${model}`;
  const refStr = `${referenceProvider}/${referenceModel}`;
  const details = [];
  const sims = [];
  for (const q of questions) {
    const [a, b] = await Promise.all([
      probeChat({ model: targetStr, messages: [{ role: "user", content: q }], temperature: 0, maxTokens: 120 }),
      probeChat({ model: refStr, messages: [{ role: "user", content: q }], temperature: 0, maxTokens: 120 }),
    ]);
    if (!a.ok || !b.ok) {
      details.push({ question: q, similarity: null, target: a.ok ? a.text.slice(0, 100) : `(probe target gagal: ${a.error})`, reference: b.ok ? b.text.slice(0, 100) : `(probe referensi gagal: ${b.error})` });
      continue;
    }
    const sim = answerSimilarity(a.text, b.text);
    sims.push(sim);
    details.push({ question: q, similarity: sim, target: a.text.slice(0, 120), reference: b.text.slice(0, 120) });
  }
  if (!sims.length) {
    return { verdict: "belum-terverifikasi", score: null, similarity: null, details, note: "Semua probe perbandingan gagal — tidak dapat dinilai." };
  }
  const similarity = Math.round((sims.reduce((s, v) => s + v, 0) / sims.length) * 100) / 100;
  const test = scoreCrossProvider(similarity);
  const verdict = test.result === "pass" ? "asli" : test.result === "fail" ? "curiga" : "belum-terverifikasi";
  const saved = await saveScanResult({
    provider, model, claimedModel: claimedModel || targetStr, kind: "cross-provider",
    verdict, score: test.score, tests: [{ ...test, details }], latencyMs: null, error: null,
  }).catch(() => null);
  return { verdict, score: test.score, similarity, details, saved };
}
