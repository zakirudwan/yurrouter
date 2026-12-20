// YurRouter Fase 8 — Profil latensi (Masking Fase 3).
//
// Ukur TTFT (time-to-first-token) + tokens/detik untuk prompt baku, simpan
// sebagai baseline per model di DB. Drift = latensi berubah jauh dari
// baseline sendiri = SINYAL CURIGA, bukan bukti palsu (review Claude:
// latensi bergantung region dan beban; pakai tokens/detik + TTFT sebagai
// sinyal drift terhadap baseline sendiri, bukan penentu keaslian).
//
// Pengukuran memakai jalur streaming handleChat yang sama dengan produksi
// (probe streaming, bukan jalur khusus) — TTFT = waktu sampai chunk SSE
// pertama berisi konten; tokens/detik = perkiraan dari karakter jawaban
// (≈4 karakter/token) dibagi waktu setelah TTFT.

import { getLatencyProfile, upsertLatencyProfile } from "@/lib/db/index.js";
import { handleChat, INTERNAL_CALL } from "@/sse/handlers/chat.js";
import { initTranslators } from "open-sse/translator/index.js";
import "open-sse/index.js";
import { getInternalApiKey, getPreferredConnectionPin } from "./probe.js";
import { detectLatencyDriftCore, updateLatencyBaseline } from "./native.js";

let translatorsReady = false;

async function ensureTranslators() {
  if (!translatorsReady) {
    await initTranslators();
    translatorsReady = true;
  }
}

export const LATENCY_PROMPT = "Hitung dari 1 sampai 30, satu angka per baris. Tanpa kata lain.";
export const LATENCY_MAX_TOKENS = 200;
// Drift bila TTFT atau kecepatan berubah ≥50% dari baseline (butuh ≥3 sampel).
export const DRIFT_RATIO = 1.5;
export const DRIFT_MIN_SAMPLES = 3;

/**
 * Satu pengukuran latensi streaming.
 * @returns {Promise<{ok, ttftMs, tokensPerSec, totalMs, completionChars, error}>}
 */
export async function measureLatencyProfile({ model, timeoutMs = 60000, preferredConnectionId = null } = {}) {
  await ensureTranslators();
  const started = Date.now();
  const apiKey = await getInternalApiKey();
  const body = { model, messages: [{ role: "user", content: LATENCY_PROMPT }], temperature: 0, max_tokens: LATENCY_MAX_TOKENS, stream: true };
  // Latensi ikut pin scan (strict internal): akun yang diukur harus
  // akun yang sama dengan probe masking lainnya.
  const pin = preferredConnectionId
    ? { connectionId: preferredConnectionId, strict: true }
    : getPreferredConnectionPin();
  if (pin?.connectionId) {
    body.preferredConnectionId = pin.connectionId;
    if (pin.strict) body.strictPreferredConnectionId = pin.connectionId;
  }
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const req = new Request("http://127.0.0.1/v1/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const res = await handleChat(req, {
      [INTERNAL_CALL]: true,
      endpoint: "yur-latency",
      body,
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), k === "Authorization" ? "Bearer ***" : v])),
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      let errorCode = null;
      try { const d = await res.clone().json(); msg = d?.error?.message || d?.error || msg; errorCode = d?.error?.code || null; } catch { /* abaikan */ }
      if (pin?.strict && res.status === 409 && errorCode === "pinnedConnectionUnavailable") {
        const e = new Error(String(msg));
        e.status = 409;
        e.code = errorCode;
        throw e;
      }
      return { ok: false, ttftMs: null, tokensPerSec: null, totalMs: Date.now() - started, completionChars: 0, error: String(msg), errorCode };
    }
    const reader = res.body?.getReader?.();
    if (!reader) return { ok: false, ttftMs: null, tokensPerSec: null, totalMs: Date.now() - started, completionChars: 0, error: "respons tanpa stream" };
    let ttftMs = null;
    let text = "";
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      // Cari konten pertama di chunk SSE.
      const m = chunk.match(/"(content|text|output_text)"\s*:\s*"([^"]+)"/);
      if (m && ttftMs === null) ttftMs = Date.now() - started;
      // Kumpulkan semua potongan teks untuk perkiraan token.
      for (const mm of chunk.matchAll(/"(content|text|output_text)"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
        try { text += JSON.parse(`"${mm[2]}"`); } catch { /* abaikan */ }
      }
      if (/data:\s*\[DONE\]/.test(chunk)) break;
    }
    const totalMs = Date.now() - started;
    const genMs = Math.max(1, totalMs - (ttftMs ?? 0));
    const estTokens = Math.max(1, Math.ceil(text.length / 4));
    return {
      ok: true,
      ttftMs: ttftMs ?? totalMs,
      tokensPerSec: Math.round((estTokens / (genMs / 1000)) * 10) / 10,
      totalMs,
      completionChars: text.length,
      error: null,
    };
  } catch (e) {
    if (e?.code === "pinnedConnectionUnavailable") throw e;
    return {
      ok: false, ttftMs: null, tokensPerSec: null, totalMs: Date.now() - started,
      completionChars: 0, error: e?.name === "AbortError" ? `timeout after ${timeoutMs}ms` : String(e?.message || e),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Deteksi drift terhadap baseline (murni, bisa diuji).
 * @returns {{drift: boolean, ttftRatio: number|null, tpsRatio: number|null, reason: string}}
 */
export function detectLatencyDrift(baseline, current) {
  const samples = baseline?.samples ?? 0;
  // Keputusan + rasio: unit Rust R4 (native.js), fallback JS
  // identik; string reason tetap dibangun di sini dari rasio
  // mentah. Nilai bukan-angka tetap jalur fallback di wrapper.
  const core = detectLatencyDriftCore(
    Boolean(baseline),
    samples,
    Boolean(current?.ok),
    baseline?.ttftMs,
    baseline?.tokensPerSec,
    current?.ttftMs,
    current?.tokensPerSec,
  );
  if (core.ttftRatioRaw === null) {
    return { drift: false, ttftRatio: null, tpsRatio: null, reason: samples < DRIFT_MIN_SAMPLES ? `baseline baru ${samples} sampel (butuh ≥${DRIFT_MIN_SAMPLES}) — belum bisa menilai drift` : "pengukuran gagal — bukan bukti drift" };
  }
  const ttftRatio = core.ttftRatioRaw;
  const tpsRatio = core.tpsRatioRaw; // >1 = melambat
  return {
    drift: core.drift,
    ttftRatio: core.ttftRatio,
    tpsRatio: core.tpsRatio,
    reason: core.drift
      ? `latensi berubah jauh dari baseline (TTFT ×${ttftRatio.toFixed(2)}, kecepatan ×${(1 / tpsRatio).toFixed(2)}) — sinyal curiga, bukan bukti palsu`
      : `latensi stabil vs baseline (TTFT ×${ttftRatio.toFixed(2)}, kecepatan ×${(1 / tpsRatio).toFixed(2)})`,
  };
}

/**
 * Ukur, bandingkan dengan baseline, lalu perbarui baseline (rata-rata jalan).
 * @returns {Promise<{measurement, drift, baseline}>}
 */
export async function measureAndRecordLatency({ provider, model, modelStr, preferredConnectionId = null }) {
  const measurement = await measureLatencyProfile({ model: modelStr, preferredConnectionId });
  const baseline = await getLatencyProfile(provider, model).catch(() => null);
  const drift = detectLatencyDrift(baseline, measurement);
  if (measurement.ok) {
    // Rata-rata jalan baseline: unit Rust R4 (native.js), fallback
    // JS identik (termasuk semantik sampel bukan-angka).
    const { samples, ttftMs, tokensPerSec } = updateLatencyBaseline(
      Boolean(baseline),
      baseline?.samples ?? 0,
      baseline?.ttftMs,
      baseline?.tokensPerSec,
      measurement.ttftMs,
      measurement.tokensPerSec,
    );
    const saved = await upsertLatencyProfile({ provider, model, ttftMs, tokensPerSec, samples, driftFlag: drift.drift ? 1 : 0, driftRatio: drift.ttftRatio });
    return { measurement, drift, baseline: saved };
  }
  return { measurement, drift, baseline };
}

/** Entri tes "Profil latensi" untuk Tes Komplek (bobot 5, LEMAH). */
export async function latencyTestForScan({ provider, model, modelStr, preferredConnectionId = null }) {
  const base = { name: "Profil latensi", weight: 5, strong: false, lrKey: null, tokensUsed: LATENCY_MAX_TOKENS };
  const { measurement, drift, baseline } = await measureAndRecordLatency({ provider, model, modelStr, preferredConnectionId });
  if (!measurement.ok) {
    return { ...base, result: "inconclusive", score: null, evidence: `Pengukuran latensi gagal (${measurement.error || "error"}) — bukan bukti apa pun.` };
  }
  const evidence = `TTFT ${measurement.ttftMs} mdtk, ~${measurement.tokensPerSec} token/detik (baseline: TTFT ${baseline?.ttftMs ?? "—"} mdtk, ~${baseline?.tokensPerSec ?? "—"} token/detik, ${baseline?.samples ?? 0} sampel). ${drift.reason}`;
  if (drift.drift) {
    // Drift = sinyal curiga, BUKAN bukti palsu: inconclusive (tidak
    // menghukum skor), tapi tercatat + terlihat di dashboard.
    return { ...base, result: "inconclusive", score: null, evidence, ttftMs: measurement.ttftMs, tokensPerSec: measurement.tokensPerSec };
  }
  return { ...base, result: "pass", score: 100, evidence, ttftMs: measurement.ttftMs, tokensPerSec: measurement.tokensPerSec };
}
