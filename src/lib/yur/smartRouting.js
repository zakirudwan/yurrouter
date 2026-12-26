// YurRouter Fase 7 — Smart Routing (Fitur 5) + Shadow Mode.
//
// Alur per request ke combo virtual `auto/smart`:
//   1. Rules scorer (gratis, instan) -> skor 0-100 + tingkat + alasan.
//   2. Constraint KERAS dulu (context window, modalitas, tool calling,
//      JSON mode) — baru power.
//   3. Pilih model termurah yang SEHAT di tingkat itu dan punya capability
//      yang dibutuhkan (label Fase 3 + kesehatan Fase 6); bila tidak ada
//      yang sehat, naik satu tingkat.
//   4. Eksekusi + verifier (timeout/HTTP mudah; mutu: kosong, refusal,
//      JSON tak valid). Gagal -> eskalasi maks 2x; 429/5xx -> geser
//      MENYAMPING ke model setingkat di provider lain, BUKAN naik tingkat.
//   5. Stickiness: sesi yang sudah naik tingkat tetap di tingkat itu sampai
//      sesi berakhir (naik gampang, turun susah — hysteresis, supaya prompt
//      cache provider tidak rusak).
//   6. Idempotent: header Idempotency-Key diulang (non-streaming) mengem-
//      balikan respons yang sama tanpa memanggil upstream lagi.
//   7. Budget cap per request + per API key per bulan; batas power maks
//      per API key; override manual (header tier / default per key).
//   8. LOGGING + SHADOW MODE: tiap keputusan dicatat dengan alasannya;
//      shadow merekam apa yang AKAN dipilih smart routing vs yang
//      benar-benar jalan — sebelum ambang disetel.
//
// Penilai zona abu-abu (±7) = Routing Fase 3, dibangun di FASE 8
// (judge.js: SATU panggilan model kecil termurah, cache per hash fitur +
// TTL, tercatat di decision log). Eskalasi dinamis tengah sesi +
// auto-tune ambang + integrasi masking juga Fase 8.

import crypto from "node:crypto";
import { getRoutingConfig } from "./routingConfig.js";
import { scoreRequest, tierOfPower, TIER_LABEL } from "./scorer.js";
import { verifyChatOutput, classifyAttemptFailure } from "./verifier.js";
import { buildTierGroups, loadLadderEntries } from "./ladder.js";
import { resolveCapabilities, detectMediaNeeds, modelCovers } from "./capabilities.js";
import { getModelPricing, priceTokensMicroUsd } from "./savings.js";
import { saveRoutingDecision, getRoutingBudget, addRoutingSpend } from "@/lib/db/index.js";
import { getModelHealthMapSync } from "@/lib/db/index.js";
import { detectRequiredCapabilities } from "open-sse/services/combo.js";
import { isGrayZone, classifyWithJudge } from "./judge.js";
import { checkMidSessionEscalation } from "./sessionGrowth.js";
import { maybeSampleTraffic } from "./sampling.js";
import { estimateTokens } from "./native.js";

export const SMART_COMBO = "auto/smart";
export const IMAGE_COMBO = "auto/image";
export const TTS_COMBO = "auto/tts";

const SESSION_PIN_TTL_MS = 2 * 60 * 60 * 1000; // seperti Fase 2 (MEMORY_CONFIG.sessionTtlMs)
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
// L15: batas KERAS jumlah entri cache idempotency (lihat cacheIdempotent).
const IDEMPOTENCY_MAX_ENTRIES = 200;
const PEEK_TIMEOUT_MS = 30 * 1000;

// sessionId -> { tier, power, expiresAt } (in-memory, seperti pin Fase 2).
const sessionPins = new Map();
// idempotencyKey -> { status, bodyText, contentType, expiresAt } (non-streaming saja).
const idempotencyCache = new Map();

export function hashApiKey(apiKey) {
  if (!apiKey) return "local";
  return crypto.createHash("sha256").update(String(apiKey)).digest("hex").slice(0, 16);
}

function monthKey(date = new Date()) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function tierRank(tier) {
  return tier === "heavy" ? 2 : tier === "medium" ? 1 : 0;
}

/**
 * Fase C (item 23) — whyNot tiap alternatif smart: kenapa kandidat lain
 * tidak dipilih. Dipakai recordDecision (live) + evaluateShadow (shadow).
 * @returns {Array<{tier, model, reason}>} — `reason` = whyNot.
 */
export function smartCandidatesWithWhyNot(groups, { chosenModel = null, finalTier = null, strategy = "smart-ladder", outcome = null, score = null } = {}) {
  const list = (groups || []).flatMap((g) => (g.models || []).map((m) => ({ tier: g.tier, model: m })));
  return list.map((c) => {
    let reason;
    if (!chosenModel) {
      reason = `tidak dicoba — keputusan dibatalkan sebelum percobaan (${outcome || "dibatalkan"})`;
    } else if (c.model === chosenModel) {
      reason = null; // pemenang — bukan alternatif (difilter di route-explain)
    } else if (finalTier && tierRank(c.tier) > tierRank(finalTier)) {
      reason = `tingkat ${c.tier} di atas kebutuhan (${finalTier}) — skor ${score ?? "—"} cukup di ${finalTier}`;
    } else if (finalTier && tierRank(c.tier) < tierRank(finalTier)) {
      reason = `tingkat ${c.tier} di bawah kebutuhan (${finalTier}) — tidak memenuhi skor ${score ?? "—"}`;
    } else {
      reason = `bukan urutan pertama strategi ${strategy} di tingkat ${c.tier}`;
    }
    return { ...c, reason };
  });
}

function getSessionPin(sessionId) {
  if (!sessionId) return null;
  const pin = sessionPins.get(sessionId);
  if (!pin) return null;
  if (Date.now() > pin.expiresAt) {
    sessionPins.delete(sessionId);
    return null;
  }
  return pin;
}

export function setSessionPin(sessionId, tier) {
  if (!sessionId) return;
  sessionPins.set(sessionId, { tier, expiresAt: Date.now() + SESSION_PIN_TTL_MS });
}

/**
 * Estimasi token dari karakter (~4 karakter/token, heuristik umum).
 * Fase D (rust-anything, end state bindings): satu unit di native.js —
 * addon Rust bila ada, fallback JS identik bila tidak. Korpus diff di
 * tests/unit/native-tokenizer.test.js.
 */
export { estimateTokens };

async function estimateCostMicroUsd(modelStr, promptTokens, completionTokens, priceByModel = null) {
  // Harga entri tangga DIDAHULUKAN: model owner-added (ladderExtra) punya
  // costIn/costOut di entri — tabel pricing tidak mengenalnya, jadi tanpa
  // fallback ini biaya mereka selalu null dan budget bulanan tidak jalan.
  // (buildTierGroups menyimpan models sebagai STRING, jadi peta harga
  // dibangun dari loadLadderEntries di handleSmartChat, bukan dari plan.)
  try {
    const entry = priceByModel?.get?.(modelStr);
    if (entry && (entry.costIn !== null && entry.costIn !== undefined || entry.costOut !== null && entry.costOut !== undefined)) {
      return priceTokensMicroUsd({ input: entry.costIn ?? 0, output: entry.costOut ?? 0 }, promptTokens, completionTokens);
    }
  } catch { /* lanjut ke tabel pricing */ }
  try {
    const pricing = await getModelPricing(modelStr);
    if (!pricing) return null;
    return priceTokensMicroUsd(pricing, promptTokens, completionTokens);
  } catch {
    return null;
  }
}

/**
 * Klasifikasi + rencana kandidat untuk satu request chat.
 * @returns {Promise<{score, tier, effectiveTier, reasons, groups, skippedUnhealthy, signals, mediaCaps, constraints}>}
 */
export async function classifySmartRequest({ body, sessionId = null, headers = {}, config = null, apiKeyHash = "local", endpoint = "", allowJudge = true, keyRules: keyRulesOverride = null } = {}) {
  const cfg = config || (await getRoutingConfig());
  const scored = scoreRequest(body, cfg);
  let tier = scored.tier;
  const reasons = [...scored.reasons];
  let manualOverride = false;

  // Fase C (item 25): intent classifier berbasis aturan — jalan SEBELUM
  // pemilihan tingkat, menyesuaikan skor/tingkat dari MAKSUD request
  // (bukan dari skor — tidak menduplikasi scorer). Hanya bila master
  // flag varian + flag classifier menyala (keduanya default mati).
  let intent = null;
  if (cfg.routingVariantsEnabled && cfg.intentClassifierEnabled) {
    try {
      const { classifyIntent } = await import("./intentClassifier.js");
      intent = classifyIntent(scored.signals.text);
      if (intent && intent.intent !== "general") {
        const lightMax = Number(cfg.lightMax ?? 40);
        const heavyMin = Number(cfg.heavyMin ?? 70);
        scored.score = Math.max(0, Math.min(100, Math.round(scored.score + (intent.scoreDelta || 0))));
        let newTier = scored.score < lightMax ? "light" : scored.score < heavyMin ? "medium" : "heavy";
        if (intent.tierFloor && tierRank(intent.tierFloor) > tierRank(newTier)) newTier = intent.tierFloor;
        if (intent.tierCap && tierRank(intent.tierCap) < tierRank(newTier)) newTier = intent.tierCap;
        scored.tier = newTier;
        tier = newTier;
        reasons.push(...intent.reasons);
      }
    } catch { /* classifier gagal = pakai skor aturan apa adanya */ }
  }

  // Override manual: header per request menang atas skor.
  const headerTier = String(headers["x-yurrouter-tier"] || headers["X-YurRouter-Tier"] || "").toLowerCase();
  const headerPower = Number(headers["x-yurrouter-power"] || headers["X-YurRouter-Power"]);
  if (["light", "medium", "heavy"].includes(headerTier)) {
    tier = headerTier;
    manualOverride = true;
    reasons.push(`override header X-YurRouter-Tier: ${TIER_LABEL[tier]}`);
  } else if (Number.isFinite(headerPower) && headerPower >= 1 && headerPower <= 10) {
    tier = tierOfPower(headerPower);
    manualOverride = true;
    reasons.push(`override header X-YurRouter-Power: ${headerPower} → ${TIER_LABEL[tier]}`);
  }
  // Fase C (item 28+30): aturan routing key (templat + routingRules,
  // flag keyRoutingRulesEnabled). Dibaca SEBELUM default legacy supaya
  // defaultTier aturan menang atas config lama. Pemanggil (chat.js) boleh
  // meneruskan aturan yang sudah dimuat (keyAccess.rules) supaya tidak
  // dibaca ulang dari DB.
  let keyRules = keyRulesOverride || null;
  if (!keyRules && cfg.keyRoutingRulesEnabled === true) {
    try {
      const { getKeyRulesByHash } = await import("./keyRules.js");
      const eff = await getKeyRulesByHash(apiKeyHash);
      keyRules = eff.rules;
    } catch { /* aturan gagal dibaca = pakai config lama */ }
  }
  // Default per API key (dashboard). Aturan menang atas config lama.
  const keyTier = keyRules?.defaultTier || cfg.keyDefaultTier?.[apiKeyHash];
  if (["light", "medium", "heavy"].includes(keyTier) && !headerTier && !Number.isFinite(headerPower)) {
    tier = keyTier;
    manualOverride = true;
    reasons.push(`default tingkat key ini: ${TIER_LABEL[tier]}${keyRules?.defaultTier ? " (aturan key)" : ""}`);
  }
  // Stickiness sesi: naik gampang, turun susah (hysteresis).
  const pin = getSessionPin(sessionId);
  if (pin && tierRank(pin.tier) > tierRank(tier)) {
    tier = pin.tier;
    reasons.push(`sesi sudah naik ke ${TIER_LABEL[tier]} — tetap di tingkat itu (stickiness)`);
  }
  // Fase 8 — Eskalasi dinamis di tengah sesi: konteks membesar melewati
  // ambang → naik satu tingkat (naik gampang, turun susah).
  let midSessionEscalation = null;
  try {
    const esc = checkMidSessionEscalation({ sessionId, totalChars: scored.signals.totalChars, tier, config: cfg });
    if (esc) {
      midSessionEscalation = { ...esc, at: new Date().toISOString() };
      tier = esc.to;
      reasons.push(`eskalasi tengah sesi: ${esc.reason} → naik ke ${TIER_LABEL[tier]}`);
    }
  } catch { /* eskalasi gagal = lanjut tanpa eskalasi */ }
  // Fase 8 — Penilai zona abu-abu: skor di ±7 dari ambang + tidak ada
  // override manual → SATU panggilan model kecil termurah (cache per hash
  // fitur + TTL, lihat judge.js). Gagal / tidak ada model judge = fail-open
  // ke skor aturan.
  let judge = null;
  if (allowJudge && !manualOverride && isGrayZone(scored.score, cfg)) {
    try {
      // M3: teruskan konteks key — judge hanya boleh memakai model yang
      // diizinkan key ini (atau nonaktif bila tidak ada yang diizinkan).
      judge = await classifyWithJudge({ body, signals: scored.signals, score: scored.score, heavyHits: scored.heavyHits, lightHits: scored.lightHits, config: cfg, keyRules, apiKeyHash });
      if (judge) {
        if (judge.tier !== tier) {
          reasons.push(`penilai zona abu-abu (${judge.model}${judge.cached ? ", dari cache" : ""}): ${TIER_LABEL[tier]} → ${TIER_LABEL[judge.tier]}`);
          tier = judge.tier;
        } else {
          reasons.push(`penilai zona abu-abu (${judge.model}${judge.cached ? ", dari cache" : ""}): setuju ${TIER_LABEL[tier]}`);
        }
      } else {
        reasons.push("penilai zona abu-abu tidak jalan (tidak ada model judge / gagal) — pakai skor aturan");
      }
    } catch {
      reasons.push("penilai zona abu-abu gagal — pakai skor aturan");
    }
  }

  // Fase C (item 28+30): allowTiers aturan key membatasi tingkat AKHIR —
  // setelah judge (aturan key tidak boleh diakali judge), sebelum tangga
  // dibangun. Turun ke tingkat terdekat yang diizinkan; bila semua
  // tingkat yang diizinkan LEBIH TINGGI dari yang dipilih, naik ke
  // terendah yang diizinkan.
  if (keyRules?.allowTiers?.length && !keyRules.allowTiers.includes(tier)) {
    const order = ["light", "medium", "heavy"];
    const below = order.filter((t) => keyRules.allowTiers.includes(t) && order.indexOf(t) < order.indexOf(tier));
    const above = order.filter((t) => keyRules.allowTiers.includes(t) && order.indexOf(t) > order.indexOf(tier));
    const next = below.length ? below[below.length - 1] : above[0];
    reasons.push(`aturan key membatasi tingkat ke [${keyRules.allowTiers.join(", ")}] — ${TIER_LABEL[tier]} → ${TIER_LABEL[next]}`);
    tier = next;
  }

  // Kebutuhan capability: endpoint + header + keyword/intent.
  const media = detectMediaNeeds({ endpoint, body, headers });
  const requiredCaps = ["chat"];
  for (const c of media.caps) if (!requiredCaps.includes(c)) requiredCaps.push(c);
  if (media.caps.length) reasons.push(`butuh capability: ${media.caps.join(", ")} (${media.reasons.join("; ")})`);

  // Constraint keras dari body.
  const required = detectRequiredCapabilities(body);
  const signals = scored.signals;
  const estPromptTokens = estimateTokens(signals.totalChars);
  const constraints = {
    forChat: true,
    estPromptTokens,
    estCompletionTokens: typeof body?.max_tokens === "number" ? body.max_tokens : 1024,
    needsTools: signals.hasTools || signals.toolCallCount > 0,
    needsVision: required.has("vision"),
    needsAudioInput: required.has("audioInput"),
    needsJson: body?.response_format?.type === "json_object",
  };
  if (constraints.needsTools) reasons.push("constraint keras: butuh tool calling");
  if (constraints.needsVision) reasons.push("constraint keras: butuh vision");
  if (constraints.needsJson) reasons.push("constraint keras: butuh JSON mode");
  if (constraints.estPromptTokens > 0) reasons.push(`constraint keras: konteks ~${constraints.estPromptTokens} token prompt`);

  // Batas power per key: config lama + aturan key (flag menyala) —
  // yang paling ketat yang menang.
  const cfgMaxPower = cfg.keyMaxPower?.[apiKeyHash] ?? null;
  const ruleMaxPower = keyRules?.maxPower ?? null;
  const keyMaxPower = [cfgMaxPower, ruleMaxPower].filter((p) => p !== null).length
    ? Math.min(...[cfgMaxPower, ruleMaxPower].filter((p) => p !== null))
    : null;
  if (keyMaxPower !== null) reasons.push(`batas power key ini: maks ${keyMaxPower}${ruleMaxPower !== null ? " (aturan key)" : ""}`);

  const capResolver = async (provider, model) => {
    const caps = await resolveCapabilities(provider, model);
    return new Set([...caps.keys()]);
  };
  const { groups, skippedUnhealthy, skippedMasking, skippedExcluded, excludedFailOpen, offlineOnly, subscriptionFirstApplied, total } = await buildTierGroups({
    startTier: tier,
    requiredCaps: requiredCaps.filter((c) => c !== "chat"),
    req: constraints,
    keyMaxPower,
    config: cfg,
    capResolver,
  });
  if (skippedUnhealthy.length) {
    reasons.push(`lewati model bermasalah: ${skippedUnhealthy.slice(0, 5).join(", ")}${skippedUnhealthy.length > 5 ? ` (+${skippedUnhealthy.length - 5})` : ""}`);
  }
  // Fase C (item 24): penegakan excludedFromAuto di tangga smart.
  // Kedua catatan independen: ada model yang dilewati DI TINGKAT LAIN,
  // dan ada tingkat yang fail-open karena semua kandidatnya terlarang.
  if (skippedExcluded?.length) {
    reasons.push(`lewati provider excludedFromAuto: ${skippedExcluded.slice(0, 5).join(", ")}${skippedExcluded.length > 5 ? ` (+${skippedExcluded.length - 5})` : ""}`);
  }
  if (excludedFailOpen) {
    reasons.push("excludedFromAuto: satu tingkat semua kandidatnya terlarang — fail-open, pakai semua");
  }
  // Fase 8: model PALSU (masking) dilewati otomatis; CURIGA tetap boleh
  // dipakai bila tidak ada alternatif (sudah ditangani fail-open di ladder).
  if (skippedMasking?.length) {
    reasons.push(`lewati model PALSU (masking): ${skippedMasking.slice(0, 5).join(", ")}${skippedMasking.length > 5 ? ` (+${skippedMasking.length - 5})` : ""}`);
  }
  // Fase C (item 25): preset offline + subscription-first.
  if (offlineOnly) {
    reasons.push("offline: hanya model lokal (preset offline)");
  }
  if (subscriptionFirstApplied) {
    reasons.push("subscription-first: model dari provider langganan (OAuth aktif) didahulukan");
  }
  if (!total) reasons.push("tidak ada kandidat di tangga — fallback ke model yang diminta gagal, kembalikan 503");
  return {
    score: scored.score, tier, effectiveTier: tier, reasons, groups,
    skippedUnhealthy, skippedMasking: skippedMasking || [], signals, mediaCaps: media.caps, constraints, keyMaxPower,
    judge, midSessionEscalation,
  };
}

/** Baca error dari Response gagal tanpa merusaknya (clone). */
async function readErrorBody(res) {
  try {
    const data = await res.clone().json();
    const rawCode = (data?.error && typeof data.error === "object"
      ? data.error.code : null) ?? data?.code;
    return {
      message: data?.error?.message || data?.error || data?.message || "",
      code: typeof rawCode === "string" ? rawCode : null,
      status: res.status,
    };
  } catch {
    try {
      const t = await res.clone().text();
      return { message: (t || "").slice(0, 300), status: res.status };
    } catch {
      return { message: "", status: res.status };
    }
  }
}

/**
 * Peek stream SSE: cari konten nyata sebelum commit. Mengembalikan
 * { outcome: 'content' | 'empty' | 'timeout', response } — response yang
 * dikembalikan adalah cabang tee yang belum dibaca.
 */
async function peekStream(res, timeoutMs = PEEK_TIMEOUT_MS) {
  if (!res.body || typeof res.body.tee !== "function") return { outcome: "content", response: res };
  let branchA, branchB;
  try {
    [branchA, branchB] = res.body.tee();
  } catch {
    return { outcome: "content", response: res };
  }
  const rebuilt = new Response(branchB, { status: res.status, headers: res.headers });
  const reader = branchA.getReader();
  let buf = "";
  const deadline = Date.now() + timeoutMs;
  const hasContent = (s) =>
    /"(content|text)"\s*:\s*"[^"]+/.test(s) || /"output_text"\s*:\s*"[^"]+/.test(s);
  // PENTING (1 Des 2026, diverifikasi): JANGAN panggil reader.cancel() /
  // branch.cancel() di runtime ini — keduanya menggantung selamanya pada
  // cabang tee dari body fetch undici. releaseLock() saja sudah cukup:
  // cabang A berhenti dibaca dan sisa stream ter-buffer di memori (satu
  // respons chat, terbatas), cabang B mengalir utuh ke klien.
  try {
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) return { outcome: "timeout", response: rebuilt };
      const { done, value } = await Promise.race([
        reader.read(),
        new Promise((resolve) => setTimeout(() => resolve({ done: false, value: null, __timeout: true }), left)),
      ]);
      if (value?.__timeout) {
        return { outcome: "timeout", response: rebuilt };
      }
      if (done) return { outcome: hasContent(buf) ? "content" : "empty", response: rebuilt };
      if (value) {
        buf += new TextDecoder().decode(value, { stream: true });
        if (buf.length > 65536) buf = buf.slice(-65536);
        if (hasContent(buf)) {
          return { outcome: "content", response: rebuilt };
        }
        if (/data:\s*\[DONE\]/.test(buf) && !hasContent(buf)) {
          return { outcome: "empty", response: rebuilt };
        }
      }
    }
  } catch {
    return { outcome: "content", response: rebuilt };
  } finally {
    try { reader.releaseLock(); } catch { /* abaikan */ }
  }
}

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ __timeout: true, __label: label }), ms);
  });
  return Promise.race([promise.then((v) => ({ __ok: true, value: v })), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Jalankan satu request lewat `auto/smart`.
 * @param {object} opts
 * @param {Function} opts.callModel - (body, modelStr) => Promise<Response>,
 *   disuntik dari chat.js (hindari import siklik ke handleChat).
 */
export async function handleSmartChat({
  body, request, clientRawRequest, apiKey, sessionId = null, callModel, log, keyRules = null, yurshieldBypassCache = false,
} = {}) {
  const started = Date.now();
  const cfg = await getRoutingConfig();
  const apiKeyHash = hashApiKey(apiKey);
  const headers = {};
  try {
    for (const [k, v] of Object.entries(request?.headers || {})) headers[k.toLowerCase()] = v;
    if (typeof request?.headers?.get === "function") {
      for (const k of ["x-yurrouter-tier", "x-yurrouter-power", "x-yurrouter-capabilities", "idempotency-key"]) {
        const v = request.headers.get(k);
        if (v) headers[k] = v;
      }
    }
  } catch { /* header tak terbaca = lanjut tanpa override */ }
  const endpoint = clientRawRequest?.endpoint || "";

  // Idempotency: pengulangan dengan kunci yang sama (non-streaming) tidak
  // memanggil upstream lagi.
  const idemKey = headers["idempotency-key"];
  const isStreaming = body?.stream !== false;
  if (idemKey && !isStreaming && !yurshieldBypassCache) {
    const hit = idempotencyCache.get(`${apiKeyHash}|${idemKey}`);
    if (hit && Date.now() < hit.expiresAt) {
      return new Response(hit.bodyText, { status: hit.status, headers: { "Content-Type": hit.contentType || "application/json", "x-yurrouter-idempotent-replay": "true" } });
    }
  }

  const plan = await classifySmartRequest({ body, sessionId, headers, config: cfg, apiKeyHash, endpoint, keyRules });
  const attempts = [];
  const escalations = [];
  // Fase 8: eskalasi tengah sesi (konteks membesar) tercatat seperti eskalasi biasa.
  if (plan.midSessionEscalation) escalations.push(plan.midSessionEscalation);
  let decisionId = null;
  let outcome = "error";
  let chosenModel = null;
  let finalTier = plan.effectiveTier;
  let totalCostMicroUsd = null;
  // Peta harga entri tangga (untuk estimasi biaya model ladderExtra —
  // lihat estimateCostMicroUsd).
  let priceByModel = null;
  try {
    priceByModel = new Map((await loadLadderEntries(cfg)).map((e) => [e.modelStr, e]));
  } catch { priceByModel = null; }

  const recordDecision = async (extra = {}) => {
    try {
      const attemptNotes = (extra.attempts || []).map(
        (a) => `percobaan ${a.model} (${a.tier}): ${a.ok ? "sukses" : `gagal ${a.status ?? ""} — ${a.reason}`}`
      );
      // Fase C (item 23): langkah percobaan + strategi eksplisit + whyNot
      // alternatif — supaya route-explain complete=true.
      const smartStrategy = cfg.smartStrategy || "smart-ladder";
      const attemptSteps = (extra.attempts || []).map((a) => ({
        type: "attempt",
        model: a.model,
        tier: a.tier ?? null,
        outcome: a.ok ? "success" : "failed",
        reason: a.ok ? null : `${a.status ?? ""} — ${a.reason || ""}`.trim(),
      }));
      // Fase 8: biaya judge ikut tercatat (bukan gratis) supaya budget jujur.
      const judgeCost = plan.judge?.costMicroUsd ?? 0;
      const decisionCost = (totalCostMicroUsd ?? 0) + judgeCost || null;
      const row = await saveRoutingDecision({
        mode: "live", sessionId, apiKeyHash,
        promptChars: plan.signals.promptChars, score: plan.score, tier: finalTier,
        strategy: smartStrategy,
        reasons: [...plan.reasons, ...attemptNotes], steps: attemptSteps,
        chosenModel, actualModel: chosenModel,
        candidates: smartCandidatesWithWhyNot(plan.groups, { chosenModel, finalTier, strategy: smartStrategy, outcome, score: plan.score }),
        escalations, outcome, latencyMs: Date.now() - started,
        costMicroUsd: decisionCost, judge: plan.judge || null, ...extra,
      });
      decisionId = row?.id ?? null;
    } catch { /* log gagal = non-fatal */ }
  };

  // Budget bulanan per key (peringatan di 80%, tolak di 100%).
  // TRADE-OFF TERDOKUMENTASI (TOCTOU — check-then-spend): cek di sini,
  // spend baru dicatat belakangan (recordSpendSafe, setelah upstream
  // menjawab). Dua request bersamaan bisa sama-sama lolos cek lalu
  // dua-duanya tercatat, sehingga pemakaian bulanan bisa melewati batas
  // sedikit. DITERIMA dengan sadar: menutupnya butuh reservasi atomik
  // per request di jalur panas, dan konsekuensi kelebihan kecil (overrun,
  // bukan kebocoran keamanan) tidak sebanding dengan kompleksitasnya.
  try {
    const spent = await getRoutingBudget(apiKeyHash, monthKey());
    const used = spent?.spentMicroUsd || 0;
    if (used >= cfg.monthlyBudgetMicroUsd) {
      outcome = "budget_exceeded";
      await recordDecision();
      return new Response(JSON.stringify({ error: { message: `Budget bulanan key ini habis ($${(cfg.monthlyBudgetMicroUsd / 1e6).toFixed(2)}). Naikkan dari dashboard Routing.`, code: "yurrouter_budget_exceeded" } }), { status: 402, headers: { "Content-Type": "application/json" } });
    }
    if (used >= cfg.monthlyBudgetMicroUsd * cfg.monthlyWarnRatio) {
      plan.reasons.push(`peringatan budget: sudah $${(used / 1e6).toFixed(2)} dari $${(cfg.monthlyBudgetMicroUsd / 1e6).toFixed(2)} bulan ini`);
    }
  } catch { /* budget tak terbaca = fail-open */ }

  if (!plan.groups.length) {
    outcome = "no_candidate";
    await recordDecision();
    return new Response(JSON.stringify({ error: { message: "Smart routing: tidak ada model sehat di tangga untuk tugas ini.", code: "yurrouter_no_candidate" } }), { status: 503, headers: { "Content-Type": "application/json" } });
  }

  // Urutan percobaan: grup per tingkat; di tiap tingkat maks N menyamping.
  const maxEscalations = cfg.maxEscalations ?? 2;
  const maxAttempts = cfg.maxAttempts ?? 6;
  const maxSideways = cfg.maxSidewaysPerTier ?? 2;
  let tierIdx = 0;
  let idxInTier = 0;
  let sidewaysUsed = 0;
  let escalationCount = 0;
  let lastError = { message: "semua kandidat gagal", status: 503 };
  let permanentError = null;
  const attemptTimeoutMs = 120_000;

  while (attempts.length < maxAttempts) {
    const group = plan.groups[tierIdx];
    if (!group) break;
    const candidate = group.models[idxInTier];
    if (!candidate) {
      // Tingkat habis -> naik satu tingkat (eskalasi).
      if (tierIdx + 1 >= plan.groups.length) break;
      if (escalationCount >= maxEscalations) break;
      tierIdx++;
      idxInTier = 0;
      sidewaysUsed = 0;
      escalationCount++;
      escalations.push({ from: plan.groups[tierIdx - 1].tier, to: plan.groups[tierIdx].tier, reason: "tingkat sebelumnya habis", at: new Date().toISOString() });
      finalTier = plan.groups[tierIdx].tier;
      continue;
    }
    const attemptStarted = Date.now();
    const attemptBody = { ...body, model: candidate };
    let res = null;
    let timedOut = false;
    try {
      const raced = await withTimeout(callModel(attemptBody, candidate), attemptTimeoutMs, candidate);
      if (raced.__timeout) timedOut = true;
      else res = raced.value;
    } catch (e) {
      lastError = { message: String(e?.message || e), status: 0 };
      res = null;
    }
    if (timedOut) {
      const f = classifyAttemptFailure({ timeout: true });
      attempts.push({ model: candidate, tier: group.tier, ok: false, status: null, latencyMs: Date.now() - attemptStarted, reason: f.reason });
      lastError = { message: "timeout upstream", status: 504 };
      const moved = advanceAfterFailure({ direction: f.direction, group, escalations, plan });
      if (moved === "stop") break;
      ({ tierIdx, idxInTier, sidewaysUsed, escalationCount } = moved);
      finalTier = plan.groups[tierIdx]?.tier || finalTier;
      continue;
    }
    if (!res) {
      attempts.push({ model: candidate, tier: group.tier, ok: false, status: null, latencyMs: Date.now() - attemptStarted, reason: lastError.message });
      const moved = advanceAfterFailure({ direction: "up", group, escalations, plan });
      if (moved === "stop") break;
      ({ tierIdx, idxInTier, sidewaysUsed, escalationCount } = moved);
      finalTier = plan.groups[tierIdx]?.tier || finalTier;
      continue;
    }

    if (!res.ok) {
      const err = await readErrorBody(res);
      const f = classifyAttemptFailure({ status: res.status, errorText: err.message, errorCode: err.code });
      attempts.push({ model: candidate, tier: group.tier, ok: false, status: res.status, latencyMs: Date.now() - attemptStarted, reason: f.reason });
      lastError = { message: err.message || `HTTP ${res.status}`, status: res.status, code: err.code || null, permanent: f.kind === "permanent_model_denied" };
      if (lastError.permanent && !permanentError) permanentError = lastError;
      const moved = advanceAfterFailure({ direction: f.direction, group, escalations, plan });
      if (moved === "stop") {
        // Tidak ada kandidat tersisa (auth/request error atau semua tingkat
        // habis): kembalikan error yang SUDAH DISANITASI — bukan body
        // upstream verbatim (lihat sanitizeUpstreamErrorMessage) — TAPI
        // tetap catat keputusannya supaya kegagalan bisa diaudit dari
        // dashboard.
        outcome = "all_failed";
        await recordDecision({ attempts });
        const sanitized = new Response(
          JSON.stringify({ error: { message: sanitizeUpstreamErrorMessage(lastError.message, res.status), code: "yurrouter_upstream_error" } }),
          { status: res.status, headers: { "Content-Type": "application/json" } }
        );
        return tagResponse(sanitized, decisionId);
      }
      ({ tierIdx, idxInTier, sidewaysUsed, escalationCount } = moved);
      finalTier = plan.groups[tierIdx]?.tier || finalTier;
      continue;
    }

    // 2xx: catat spend estimasi (usage bila terbaca, kalau tidak estimasi).
    const stream = body?.stream !== false;
    if (!stream) {
      let parsed = null;
      try { parsed = await res.clone().json(); } catch { parsed = null; }
      const expectsJson = plan.constraints.needsJson;
      const v = verifyChatOutput({ json: parsed, expectsJson, promptChars: plan.signals.promptChars });
      if (!v.ok) {
        const f = classifyAttemptFailure({ verifierFailures: v.failures });
        attempts.push({ model: candidate, tier: group.tier, ok: false, status: 200, latencyMs: Date.now() - attemptStarted, reason: f.reason });
        lastError = { message: f.reason, status: 200 };
        const moved = advanceAfterFailure({ direction: f.direction, group, escalations, plan });
        if (moved === "stop") break;
        ({ tierIdx, idxInTier, sidewaysUsed, escalationCount } = moved);
        finalTier = plan.groups[tierIdx]?.tier || finalTier;
        continue;
      }
      // Sukses non-streaming.
      chosenModel = candidate;
      outcome = "success";
      const usage = parsed?.usage;
      const pt = usage?.prompt_tokens ?? usage?.input_tokens ?? plan.constraints.estPromptTokens;
      const ct = usage?.completion_tokens ?? usage?.output_tokens ?? 0;
      totalCostMicroUsd = await estimateCostMicroUsd(candidate, pt, ct, priceByModel);
      await recordSpendSafe(apiKeyHash, totalCostMicroUsd);
      pinSessionIfEscalated(sessionId, plan.effectiveTier, group.tier);
      await recordDecision({ attempts });
      // Fase 8: sampling acak traffic nyata (fire-and-forget, ~1/100).
      maybeSampleTraffic({ modelStr: candidate, config: cfg }).catch(() => {});
      const out = tagResponse(res, decisionId);
      if (!yurshieldBypassCache) cacheIdempotent(idemKey, apiKeyHash, isStreaming, res);
      return out;
    }

    // Streaming: peek konten dulu sebelum commit.
    const peeked = await peekStream(res);
    if (peeked.outcome === "empty") {
      attempts.push({ model: candidate, tier: group.tier, ok: false, status: 200, latencyMs: Date.now() - attemptStarted, reason: "output kosong (stream tanpa konten)" });
      lastError = { message: "output kosong", status: 200 };
      // Respons dibuang begitu saja (tanpa body.cancel() — cancel pada
      // cabang tee menggantung di runtime ini, lihat peekStream).
      const moved = advanceAfterFailure({ direction: "up", group, escalations, plan });
      if (moved === "stop") break;
      ({ tierIdx, idxInTier, sidewaysUsed, escalationCount } = moved);
      finalTier = plan.groups[tierIdx]?.tier || finalTier;
      continue;
    }
    // Sukses streaming (content atau timeout-peek -> commit).
    chosenModel = candidate;
    outcome = "success";
    totalCostMicroUsd = await estimateCostMicroUsd(candidate, plan.constraints.estPromptTokens, plan.constraints.estCompletionTokens, priceByModel);
    await recordSpendSafe(apiKeyHash, totalCostMicroUsd);
    pinSessionIfEscalated(sessionId, plan.effectiveTier, group.tier);
    await recordDecision({ attempts });
    // Fase 8: sampling acak traffic nyata (fire-and-forget, ~1/100).
    maybeSampleTraffic({ modelStr: candidate, config: cfg }).catch(() => {});
    return tagResponse(peeked.response, decisionId);
  }

  outcome = "all_failed";
  await recordDecision({ attempts });
  // Penolakan permanen dikembalikan apa adanya (403 + kode), bukan
  // dibungkus envelope semua-gagal.
  if (permanentError) {
    return new Response(JSON.stringify({ error: { message: permanentError.message, code: permanentError.code, attempts } }), { status: permanentError.status, headers: { "Content-Type": "application/json" } });
  }
  const status = lastError.status && lastError.status >= 400 ? lastError.status : 503;
  return new Response(JSON.stringify({ error: { message: `Smart routing: semua kandidat gagal. Terakhir: ${lastError.message}`, code: "yurrouter_all_failed", attempts } }), { status, headers: { "Content-Type": "application/json" } });

  // ── helper lokal (closure di atas state loop) ──
  function advanceAfterFailure({ direction, group, escalations: esc, plan: pl }) {
    if (direction === "stop") return "stop";
    if (direction === "sideways") {
      if (sidewaysUsed + 1 < maxSideways && idxInTier + 1 < group.models.length) {
        sidewaysUsed++;
        return { tierIdx, idxInTier: idxInTier + 1, sidewaysUsed, escalationCount };
      }
      // Menyamping habis di tingkat ini -> naik tingkat.
      if (tierIdx + 1 >= pl.groups.length) return "stop";
      if (escalationCount >= maxEscalations) return "stop";
      esc.push({ from: group.tier, to: pl.groups[tierIdx + 1].tier, reason: "model setingkat habis (429/5xx)", at: new Date().toISOString() });
      return { tierIdx: tierIdx + 1, idxInTier: 0, sidewaysUsed: 0, escalationCount: escalationCount + 1 };
    }
    // "up": langsung ke tingkat berikut.
    if (tierIdx + 1 >= pl.groups.length) return "stop";
    if (escalationCount >= maxEscalations) return "stop";
    esc.push({ from: group.tier, to: pl.groups[tierIdx + 1].tier, reason: "eskalasi (gagal mutu/timeout)", at: new Date().toISOString() });
    return { tierIdx: tierIdx + 1, idxInTier: 0, sidewaysUsed: 0, escalationCount: escalationCount + 1 };
  }
}

function pinSessionIfEscalated(sessionId, startTier, finalTier) {
  if (!sessionId) return;
  if (tierRank(finalTier) > tierRank(startTier)) {
    setSessionPin(sessionId, finalTier);
  } else if (tierRank(finalTier) > 0) {
    // Sesi yang sukses di tingkat menengah/berat tetap di sana.
    const pin = getSessionPin(sessionId);
    if (!pin) setSessionPin(sessionId, finalTier);
  }
}

async function recordSpendSafe(apiKeyHash, microUsd) {
  if (microUsd === null || microUsd === undefined) return;
  try {
    await addRoutingSpend({ apiKeyHash, month: monthKey(), microUsd });
  } catch { /* budget gagal dicatat = non-fatal */ }
}

function tagResponse(res, decisionId) {
  if (!decisionId) return res;
  try {
    res.headers.set("x-yurrouter-decision-id", String(decisionId));
  } catch { /* header tak bisa disetel = abaikan */ }
  return res;
}

async function cacheIdempotent(idemKey, apiKeyHash, isStreaming, res) {
  if (!idemKey || isStreaming) return;
  try {
    const clone = res.clone();
    const bodyText = await clone.text();
    // L15: BATAS KERAS jumlah entri — bersih-bersih kedaluwarsa saja tidak
    // cukup: bila semua entri masih dalam TTL, cache tumbuh tanpa batas.
    // Map menjaga urutan sisip, jadi entri terlama = yang pertama keluar.
    if (idempotencyCache.size >= IDEMPOTENCY_MAX_ENTRIES) {
      const now = Date.now();
      for (const [k, v] of idempotencyCache) {
        if (now > v.expiresAt) idempotencyCache.delete(k);
      }
      while (idempotencyCache.size >= IDEMPOTENCY_MAX_ENTRIES) {
        const oldest = idempotencyCache.keys().next().value;
        if (oldest === undefined) break;
        idempotencyCache.delete(oldest);
      }
    }
    idempotencyCache.set(`${apiKeyHash}|${idemKey}`, {
      status: res.status,
      bodyText,
      contentType: res.headers.get("content-type") || "application/json",
      expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
    });
  } catch { /* cache gagal = non-fatal */ }
}

/**
 * L15 — sanitasi pesan error upstream sebelum diteruskan ke klien.
 * Body error upstream TIDAK PERNAH diteruskan verbatim: bisa berisi
 * potongan key/token, URL internal, atau detail akun provider. Yang
 * diteruskan hanya pesan singkat yang sudah dibersihkan dari pola
 * rahasia umum + dipotong 300 karakter.
 */
export function sanitizeUpstreamErrorMessage(message, status) {
  const fallback = `Upstream error (HTTP ${status ?? "?"})`;
  let text = String(message || "").replace(/[\x00-\x1f\x7f]/g, " ").trim();
  if (!text) return fallback;
  text = text
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, "[redacted]")
    .replace(/\b(Bearer\s+)\S+/gi, "$1[redacted]")
    .replace(/\b(api[_-]?key\s*[:=]\s*)\S+/gi, "$1[redacted]")
    .replace(/\b(xox[baprs]-[A-Za-z0-9-]{8,})\b/g, "[redacted]");
  return text.slice(0, 300).trim() || fallback;
}

// ─── Shadow mode ────────────────────────────────────────────────────────────

/**
 * Evaluasi shadow (fire-and-forget, tanpa memengaruhi request): apa yang
 * AKAN dipilih smart routing untuk request ini vs yang benar-benar jalan.
 */
export async function evaluateShadow({ body, actualModel, sessionId = null, apiKeyHash = "local", endpoint = "", headers = {} } = {}) {
  try {
    const cfg = await getRoutingConfig();
    if (!cfg.shadowMode) return null;
    // Shadow TIDAK memanggil judge (harus gratis — hanya logging).
    const plan = await classifySmartRequest({ body, sessionId, headers, config: cfg, apiKeyHash, endpoint, allowJudge: false });
    const pick = plan.groups[0]?.models?.[0] || null;
    const differs = !!pick && pick !== actualModel;
    let savingMicroUsd = null;
    if (differs && pick && actualModel && actualModel.includes("/")) {
      try {
        const estTokens = estimateTokens(plan.signals.totalChars);
        const [pickCost, actualCost] = await Promise.all([
          estimateCostMicroUsd(pick, estTokens, 512),
          estimateCostMicroUsd(actualModel, estTokens, 512),
        ]);
        if (pickCost !== null && actualCost !== null) savingMicroUsd = actualCost - pickCost;
      } catch { /* estimasi gagal = null */ }
    }
    const row = await saveRoutingDecision({
      mode: "shadow", sessionId, apiKeyHash,
      promptChars: plan.signals.promptChars, score: plan.score, tier: plan.effectiveTier,
      strategy: "shadow",
      reasons: plan.reasons, chosenModel: pick, actualModel,
      candidates: smartCandidatesWithWhyNot(plan.groups, { chosenModel: pick, finalTier: plan.effectiveTier, strategy: cfg.smartStrategy || "smart-ladder", outcome: differs ? "would_differ" : "would_same", score: plan.score }),
      escalations: [], outcome: differs ? "would_differ" : "would_same",
      latencyMs: null, costMicroUsd: savingMicroUsd, shadowDiffers: differs,
    });
    return row;
  } catch {
    return null;
  }
}

// ─── Combo virtual ──────────────────────────────────────────────────────────

/** Buat combo virtual routing bila belum ada (dipanggil saat boot). */
export async function ensureRoutingCombos() {
  try {
    const { getComboByName, createCombo } = await import("@/lib/localDb.js");
    for (const [name, kind] of [[SMART_COMBO, "smart"], [IMAGE_COMBO, "colorful"], [TTS_COMBO, "colorful"]]) {
      const existing = await getComboByName(name).catch(() => null);
      if (!existing) {
        await createCombo({ name, kind, models: [] });
        console.log(`[yur-routing] created combo ${name} (kind ${kind})`);
      }
    }
  } catch (e) {
    console.log("[yur-routing] ensure combos failed:", e?.message || e);
  }
}

/** Kandidat colorful untuk satu capability (dipakai getComboModels). */
export async function getColorfulModels(capability, { keyMaxPower = null } = {}) {
  try {
    const cfg = await getRoutingConfig();
    const entries = await loadLadderEntries(cfg);
    let healthMap = null;
    try { healthMap = getModelHealthMapSync(); } catch { healthMap = new Map(); }
    // Fase 8: model PALSU (masking) tidak boleh jadi kandidat colorful.
    let maskingMap = null;
    try { const { getMaskingStatusMapSync } = await import("@/lib/db/index.js"); maskingMap = getMaskingStatusMapSync(); } catch { maskingMap = new Map(); }
    const { isRoutable, isMaskingBlocked } = await import("./modelHealth.js");
    const covering = [];
    for (const e of entries) {
      if (keyMaxPower !== null && e.power > keyMaxPower) continue;
      if (!isRoutable(e.providerCanon || e.provider, e.model, healthMap)) continue;
      if (maskingMap && isMaskingBlocked(e.providerCanon || e.provider, e.model, maskingMap)) continue;
      if (await modelCovers(e.provider, e.model, [capability], cfg.capabilityMinLevel ?? 5)) covering.push(e);
    }
    if (!covering.length) return [];
    const { sortCheapestFirst } = await import("./ladder.js");
    return sortCheapestFirst(covering).map((e) => e.modelStr);
  } catch {
    return [];
  }
}
