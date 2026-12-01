// YurRouter Fase 8 — Database sidik jari referensi (Masking Fase 3).
//
// Hasil scan model yang TERVERIFIKASI ASLI disimpan sebagai referensi
// (tokenizer delta, jawaban identitas, skor benchmark, profil latensi).
// Model baru yang mengklaim identitas yang sama bisa dibandingkan cepat
// dengan referensi ini (tokenizer + identitas saja, tanpa scan penuh).
//
// Referensi HANYA dibuat dari scan dengan verdict ASLI (bukan dari klaim
// vendor, bukan dari katalog) — dan pemilik bisa menghapusnya kapan saja.
// Satu referensi per (provider, model); scan ASLI terbaru menimpa yang lama.

import { saveReferenceFingerprint as saveRef, listReferenceFingerprints as listRefs, getReferenceFingerprint as getRef, deleteReferenceFingerprint as delRef } from "@/lib/db/index.js";
import { testTokenizer, scoreTokenizer, testIdentity, familyOfClaim } from "./scan.js";

export async function listReferences() {
  return listRefs();
}

export async function getReference(provider, model) {
  return getRef(provider, model);
}

export async function deleteReference(provider, model) {
  return delRef(provider, model);
}

/**
 * Simpan hasil scan ASLI sebagai referensi. Menolak bila verdict bukan ASLI.
 * @returns {{saved: boolean, note: string, ref?: object}}
 */
export async function saveReferenceFromScan({ provider, model, scanResult }) {
  if (!scanResult || scanResult.verdict !== "asli") {
    return { saved: false, note: "Hanya scan dengan verdict ASLI yang bisa disimpan sebagai referensi." };
  }
  const tests = Array.isArray(scanResult.tests) ? scanResult.tests : [];
  const byName = {};
  for (const t of tests) byName[t.name] = t;
  const tokenizer = byName["Sidik tokenizer"];
  const benchmark = byName["Kemampuan mini-benchmark"];
  const latency = byName["Profil latensi"];
  const identity = byName["Interogasi identitas"];
  const ref = await saveRef({
    provider,
    model,
    claimedModel: scanResult.claimedModel || `${provider}/${model}`,
    family: familyOfClaim(scanResult.claimedModel || model),
    tokenizerDelta: typeof tokenizer?.delta === "number" ? tokenizer.delta : null,
    identityAnswers: identity?.evidence || null,
    benchmarkScore: typeof benchmark?.score === "number" ? benchmark.score : null,
    latencyProfile: latency ? { ttftMs: latency.ttftMs ?? null, tokensPerSec: latency.tokensPerSec ?? null } : null,
    source: "scan-asli",
  });
  return { saved: true, note: "Referensi tersimpan dari scan ASLI.", ref };
}

/**
 * Perbandingan cepat model baru vs referensi (tokenizer + identitas saja).
 * @returns {Promise<{match: boolean|null, verdict: string, details: Array, note: string}>}
 */
export async function compareToReference({ provider, model, claimedModel }) {
  const ref = await getReference(provider, model).catch(() => null);
  if (!ref) {
    return { match: null, verdict: "belum-terverifikasi", details: [], note: `Tidak ada referensi tersimpan untuk ${provider}/${model} — bandingkan setelah satu scan ASLI disimpan sebagai referensi.` };
  }
  const modelStr = `${provider}/${model}`;
  const claim = claimedModel || ref.claimedModel || modelStr;
  const details = [];
  let pass = 0;
  let fail = 0;
  // Tokenizer: delta harus cocok dengan referensi (toleransi sama seperti scan).
  const tokRaw = await testTokenizer(modelStr);
  const tok = scoreTokenizer(tokRaw, claim);
  if (tok.result !== "inconclusive" && typeof ref.tokenizerDelta === "number" && typeof tok.delta === "number") {
    const tol = Math.max(3, Math.round(Math.abs(ref.tokenizerDelta) * 0.2));
    const ok = Math.abs(tok.delta - ref.tokenizerDelta) <= tol;
    details.push({ test: "Sidik tokenizer", result: ok ? "pass" : "fail", evidence: `Delta ${tok.delta} vs referensi ${ref.tokenizerDelta} (±${tol}).` });
    if (ok) pass++; else fail++;
  } else {
    details.push({ test: "Sidik tokenizer", result: "inconclusive", evidence: "Referensi atau pengukuran tidak memberi delta yang bisa dibandingkan." });
  }
  // Identitas: keluarga yang disebut harus sama dengan referensi.
  const ident = await testIdentity(modelStr, claim);
  const refFamily = ref.family;
  const identOk = ident.result === "pass" || (ident.result === "inconclusive" && refFamily === familyOfClaim(claim));
  details.push({ test: "Interogasi identitas", result: ident.result === "fail" ? "fail" : identOk ? "pass" : "inconclusive", evidence: ident.evidence || "" });
  if (ident.result === "fail") fail++;
  else if (identOk) pass++;
  const verdict = fail > 0 ? "curiga" : pass >= 1 ? "asli" : "belum-terverifikasi";
  return {
    match: fail === 0 && pass > 0,
    verdict,
    details,
    note: fail > 0
      ? "Tidak cocok dengan referensi ASLI yang tersimpan — jalankan Tes Komplek penuh sebelum memakai model ini."
      : "Cocok dengan referensi ASLI yang tersimpan (perbandingan cepat, bukan pengganti scan penuh).",
  };
}
