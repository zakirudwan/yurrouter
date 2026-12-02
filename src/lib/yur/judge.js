// YurRouter Fase 8 — Penilai zona abu-abu / gray-zone judge (Routing Fase 3).
//
// Bila skor aturan Fase 7 jatuh di zona abu-abu (±7 dari ambang ringan/berat),
// panggil SATU KALI model kecil termurah untuk mengklasifikasi RINGAN /
// MENENGAH / BERAT. Hasil di-cache dan panggilan tercatat di decision log.
//
// KEPUTUSAN CACHE (dicatat eksplisit, sesuai review Claude — BUKAN cache
// per sesi seperti draf desain kedua): cache per HASH FITUR prompt + TTL.
// Alasan: kesulitan tugas BERUBAH tiap giliran, jadi cache per sesi itu
// keliru — giliran ringan di sesi berat akan salah dikunci berat (atau
// sebaliknya). Hash fitur (panjang prompt dibulatkan, jumlah pesan, tool
// call, file, keyword yang kena, + 200 karakter awal prompt) membuat
// prompt yang praktis sama memakai hasil judge yang sama, sementara prompt
// berbeda diklasifikasi ulang. TTL default 30 menit membatasi keusangan.
// Cache disimpan di kv (persisten lintas restart), bukan in-memory.
//
// Anti-injection (review Claude): judge TIDAK menerima prompt mentah penuh
// — hanya ringkasan fitur + potongan prompt ≤300 karakter.

import crypto from "node:crypto";
import { yurKv } from "@/lib/db/index.js";
import { getRoutingConfig } from "./routingConfig.js";
import { probeChat } from "./probe.js";
import { buildTierGroups } from "./ladder.js";
import { getModelPricing, priceTokensMicroUsd } from "./savings.js";

export const JUDGE_CACHE_PREFIX = "judge-cache:";
export const JUDGE_TIERS = ["light", "medium", "heavy"];

/** Apakah skor berada di zona abu-abu (±halfWidth dari salah satu ambang)? */
export function isGrayZone(score, config = {}) {
  const s = Number(score);
  if (!Number.isFinite(s)) return false;
  const lightMax = Number(config.lightMax ?? 40);
  const heavyMin = Number(config.heavyMin ?? 70);
  const half = Number(config.judgeGrayHalfWidth ?? 7);
  return Math.abs(s - lightMax) <= half || Math.abs(s - heavyMin) <= half;
}

/**
 * Hash fitur prompt untuk cache judge (murni, bisa diuji).
 * Fitur: panjang prompt (dibulatkan ke 100), jumlah pesan, tool call,
 * file, keyword berat/ringan yang kena, + 200 karakter awal prompt.
 */
export function buildJudgeCacheKey({ signals, text, heavyHits = [], lightHits = [] } = {}) {
  const features = {
    promptCharsBucket: Math.round((signals?.promptChars ?? 0) / 100) * 100,
    messageCount: signals?.messageCount ?? 0,
    toolCallCount: signals?.toolCallCount ?? 0,
    fileCount: signals?.fileCount ?? 0,
    heavyHits: [...(heavyHits || [])].sort(),
    lightHits: [...(lightHits || [])].sort(),
    textHead: String(text || "").slice(0, 200),
  };
  return crypto.createHash("sha256").update(JSON.stringify(features)).digest("hex").slice(0, 32);
}

export async function getCachedJudge(key, now = Date.now()) {
  try {
    const entry = await yurKv.get(`${JUDGE_CACHE_PREFIX}${key}`, null);
    if (!entry || typeof entry !== "object") return null;
    if (entry.expiresAt && now > entry.expiresAt) return null;
    if (!JUDGE_TIERS.includes(entry.tier)) return null;
    return entry;
  } catch {
    return null;
  }
}

export async function setCachedJudge(key, { tier, model, score }, ttlMs) {
  try {
    await yurKv.set(`${JUDGE_CACHE_PREFIX}${key}`, {
      tier, model, score: score ?? null,
      cachedAt: new Date().toISOString(),
      expiresAt: Date.now() + ttlMs,
    });
  } catch { /* cache gagal = non-fatal */ }
}

/** Parse jawaban judge (satu kata) menjadi tingkat. */
export function parseJudgeAnswer(text) {
  const t = String(text || "").toLowerCase();
  if (/\bberat\b|\bheavy\b/.test(t)) return "heavy";
  if (/\bmenengah\b|\bmedium\b/.test(t)) return "medium";
  if (/\bringan\b|\blight\b/.test(t)) return "light";
  return null;
}

/**
 * Model judge: termurah yang sehat di tingkat ringan (atau config.judgeModel).
 * M3: key terbatas HANYA boleh dinilai judge dari model yang diizinkan
 * key itu — `keyRules` (allowModels / allowTiers / maxPower) difilter di
 * sini. Bila tidak ada model judge yang diizinkan, kembalikan null dan
 * pemanggil fail-open ke skor aturan (judge nonaktif untuk key itu).
 * Tanpa keyRules = perilaku lama (tidak berubah).
 */
export async function pickJudgeModel(config = null, { keyRules = null } = {}) {
  const cfg = config || (await getRoutingConfig());
  const hasAllowModels = Array.isArray(keyRules?.allowModels) && keyRules.allowModels.length > 0;
  const hasAllowTiers = Array.isArray(keyRules?.allowTiers) && keyRules.allowTiers.length > 0;
  const maxPower = (keyRules?.maxPower !== undefined && keyRules?.maxPower !== null) ? keyRules.maxPower : null;
  const restricted = hasAllowModels || hasAllowTiers || maxPower !== null;

  // Peta power model (dimuat sekali) — untuk cek maxPower/allowTiers.
  let powerByModel = null;
  const getPower = async (modelStr) => {
    if (!powerByModel) {
      powerByModel = new Map();
      try {
        const { loadLadderEntries } = await import("./ladder.js");
        for (const e of (await loadLadderEntries()) || []) {
          if (e?.modelStr) powerByModel.set(String(e.modelStr).toLowerCase(), e.power);
        }
      } catch { /* tangga gagal dibaca = power tak diketahui (fail-open) */ }
    }
    const p = powerByModel.get(String(modelStr).toLowerCase());
    return typeof p === "number" ? p : null;
  };

  const isAllowed = async (modelStr) => {
    if (!restricted) return true;
    // allowModels: exact + case-insensitive pada identitas ter-resolve
    // (alias provider dikanonikalisasi: ag/… → antigravity/…).
    if (hasAllowModels) {
      const norm = (s) => String(s || "").trim().toLowerCase();
      let ok = keyRules.allowModels.some((a) => norm(a) === norm(modelStr));
      if (!ok) {
        try {
          const { canonicalProviderId } = await import("@/sse/services/comboSteps.js");
          const [p, ...rest] = String(modelStr).split("/");
          const canon = rest.length ? `${canonicalProviderId(p)}/${rest.join("/")}` : String(modelStr);
          ok = keyRules.allowModels.some((a) => norm(a) === norm(canon));
        } catch { /* kanonikalisasi gagal = pakai hasil banding mentah */ }
      }
      if (!ok) return false;
    }
    // maxPower / allowTiers: butuh power model; model yang tidak ada di
    // tangga = fail-open (jangan blokir model tak dikenal).
    const power = await getPower(modelStr);
    if (power !== null) {
      if (maxPower !== null && power > maxPower) return false;
      if (hasAllowTiers) {
        const { tierOfPower } = await import("./scorer.js");
        if (!keyRules.allowTiers.includes(tierOfPower(power))) return false;
      }
    }
    return true;
  };

  if (cfg.judgeModel) {
    if (await isAllowed(cfg.judgeModel)) return cfg.judgeModel;
    // Judge config tidak diizinkan key ini — cari pengganti di tingkat ringan.
  }
  try {
    const { groups } = await buildTierGroups({ startTier: "light", requiredCaps: [], req: { forChat: true }, keyMaxPower: maxPower });
    const light = groups.find((g) => g.tier === "light");
    for (const m of light?.models || []) {
      if (await isAllowed(m)) return m;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Klasifikasi zona abu-abu (sekali per hash fitur + TTL).
 * M3: `keyRules` membatasi model judge yang boleh dipakai (lihat
 * pickJudgeModel); bila tidak diteruskan, aturan dimuat dari
 * `apiKeyHash` (sama seperti classifySmartRequest). Cache judge bersifat
 * bersama antar key (kunci = hash fitur saja), jadi untuk key TERBATAS
 * cache TIDAK dipakai — verdict dari model judge key lain tidak boleh
 * dipakai ulang oleh key ini.
 * @returns {Promise<null|{tier, model, cached, costMicroUsd, raw}>}
 *   null bila judge tidak bisa jalan (fail-open: pemanggil pakai skor aturan).
 */
export async function classifyWithJudge({ body, signals, score, heavyHits = [], lightHits = [], config = null, keyRules = null, apiKeyHash = "local" } = {}) {
  const cfg = config || (await getRoutingConfig());
  if (cfg.judgeEnabled === false) return null;
  // Aturan key efektif: diteruskan pemanggil bila sudah ada, kalau tidak
  // dimuat dari hash key (hanya bila flag penegakan aturan menyala).
  let effRules = keyRules || null;
  if (!effRules && apiKeyHash && apiKeyHash !== "local" && cfg.keyRoutingRulesEnabled === true) {
    try {
      const { getKeyRulesByHash } = await import("./keyRules.js");
      effRules = (await getKeyRulesByHash(apiKeyHash)).rules;
    } catch { effRules = null; }
  }
  const restricted = !!effRules && (
    (Array.isArray(effRules.allowModels) && effRules.allowModels.length > 0) ||
    (Array.isArray(effRules.allowTiers) && effRules.allowTiers.length > 0) ||
    (effRules.maxPower !== undefined && effRules.maxPower !== null)
  );
  const ttlMs = Number(cfg.judgeCacheTtlMs ?? 30 * 60 * 1000);
  const text = signals?.text || "";
  const key = buildJudgeCacheKey({ signals, text, heavyHits, lightHits });
  // Key terbatas = jangan baca/tulis cache bersama (lihat komentar di atas).
  const cached = restricted ? null : await getCachedJudge(key);
  if (cached) {
    return { tier: cached.tier, model: cached.model, cached: true, costMicroUsd: 0, raw: null };
  }
  const judgeModel = await pickJudgeModel(cfg, { keyRules: effRules });
  if (!judgeModel) return null;
  // Prompt judge: ringkasan fitur + potongan prompt ≤300 karakter.
  // TIDAK PERNAH prompt mentah penuh (anti prompt-injection, review Claude).
  const excerpt = text.slice(0, 300).replace(/\s+/g, " ").trim();
  const judgePrompt = [
    "Klasifikasikan tugas pengguna berikut: RINGAN, MENENGAH, atau BERAT.",
    "RINGAN = pertanyaan pendek / perbaikan kecil / penjelasan singkat.",
    "MENENGAH = fitur / tugas sedang, butuh beberapa langkah.",
    "BERAT = aplikasi / sistem / arsitektur / refactor besar.",
    `Sinyal: prompt ${signals?.promptChars ?? 0} karakter, ${signals?.messageCount ?? 0} pesan riwayat, ${signals?.toolCallCount ?? 0} tool call, ${signals?.fileCount ?? 0} file.`,
    `Keyword berat: ${heavyHits.join(", ") || "tidak ada"}. Keyword ringan: ${lightHits.join(", ") || "tidak ada"}.`,
    `Potongan prompt: "${excerpt}"`,
    "Jawab dengan SATU KATA saja: RINGAN, MENENGAH, atau BERAT.",
  ].join("\n");
  const r = await probeChat({
    model: judgeModel,
    messages: [{ role: "user", content: judgePrompt }],
    temperature: 0, maxTokens: 16, endpoint: "yur-judge", timeoutMs: 60000,
  });
  if (!r.ok) return null;
  const tier = parseJudgeAnswer(r.text);
  if (!tier) return null;
  let costMicroUsd = null;
  try {
    const pricing = await getModelPricing(judgeModel);
    if (pricing) costMicroUsd = priceTokensMicroUsd(pricing, 150, 10);
  } catch { /* biaya tak diketahui = null */ }
  if (!restricted) await setCachedJudge(key, { tier, model: judgeModel, score }, ttlMs);
  return { tier, model: judgeModel, cached: false, costMicroUsd, raw: (r.text || "").slice(0, 60) };
}
