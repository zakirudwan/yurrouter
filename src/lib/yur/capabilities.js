// YurRouter Fase 7 — label capability BERTINGKAT (Fitur 6, Colorful Routing).
//
// Bukan boolean: tiap (model, capability) punya level 1-10 + detail media
// (durasi maks, resolusi, bahasa + suara TTS). Sumber label dicatat jujur:
//   - 'catalog'  : provisional, dari katalog free / registry (klaim katalog)
//   - 'scan'     : dikonfirmasi tes onboarding Fase 6
//   - 'owner'    : dikoreksi pemilik dari dashboard
// Tabel yurCapabilityLabels adalah sumber kebenaran saat routing; bila belum
// ada barisnya, label diturunkan (derive) dari katalog + registry lalu
// disimpan sebagai provisional — jadi routing tidak pernah menebak diam-diam.
//
// CATATAN JUJUR (Fase 6 Q31): kalibrasi level dari tes onboarding belum ada
// korpus berlabelnya — level awal = 5 provisional. Pemilik mengoreksi dari
// dashboard; Fase 8 bisa menaikkan level yang terbukti lewat scan kapabilitas.

import { getFreeCatalogEntry, listCapabilityLabels, setCapabilityLabel } from "@/lib/db/index.js";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";

// Registry (open-sse) -> nama capability YurRouter.
const REGISTRY_CAP_MAP = {
  vision: "vision",
  pdf: "pdf",
  audioInput: "audioInput",
  videoInput: "videoInput",
  imageOutput: "image",
  audioOutput: "tts",
  tools: "tools",
  reasoning: "reasoning",
  search: "search",
};

export const CAPABILITY_NAMES = [
  "chat", "coding", "vision", "tools", "reasoning", "search",
  "image", "tts", "video", "embedding", "audioInput", "videoInput", "pdf",
  "long-context",
];

/** Normalisasi nama capability dari berbagai sumber ke kanonik. */
export function normalizeCapability(name) {
  const n = String(name || "").trim().toLowerCase().replace(/[_\s]+/g, "-");
  const map = {
    "tool-use": "tools", "tool-calling": "tools", "function-calling": "tools",
    "image-generation": "image", "image-output": "image",
    "audio-output": "tts", "text-to-speech": "tts", "speech": "tts",
    "video-generation": "video", "video-output": "video",
    "thinking": "reasoning", "long-context": "long-context",
  };
  return map[n] || n;
}

function defaultDetails(capability) {
  if (capability === "tts") return { languages: ["id", "en"], voices: [] };
  if (capability === "image") return { maxResolution: null };
  if (capability === "video") return { maxDurationSec: null };
  return {};
}

/**
 * Turunkan label dari katalog + registry (provisional, level 5) dan simpan
 * bila belum ada baris label untuk model ini.
 * @returns {Promise<Map<string, {level, details, source}>>}
 */
export async function resolveCapabilities(provider, model) {
  const existing = await listCapabilityLabels({ provider, model }).catch(() => []);
  if (existing.length) {
    const out = new Map();
    for (const r of existing) out.set(r.capability, { level: r.level, details: r.details || {}, source: r.source });
    return out;
  }
  // Derive: katalog free dulu, lalu registry.
  const derived = new Map();
  try {
    const entry = await getFreeCatalogEntry(provider, model).catch(() => null);
    for (const c of entry?.capabilities || []) {
      const cap = normalizeCapability(c);
      if (CAPABILITY_NAMES.includes(cap)) derived.set(cap, { level: 5, details: defaultDetails(cap), source: "catalog" });
    }
    if (entry?.contextWindow && entry.contextWindow >= 128000 && !derived.has("long-context")) {
      derived.set("long-context", { level: 5, details: { contextWindow: entry.contextWindow }, source: "catalog" });
    }
  } catch { /* katalog gagal = lanjut registry */ }
  try {
    const reg = getCapabilitiesForModel(provider, model);
    if (reg) {
      for (const [key, cap] of Object.entries(REGISTRY_CAP_MAP)) {
        if (reg[key] === true && !derived.has(cap)) {
          derived.set(cap, { level: 5, details: defaultDetails(cap), source: "catalog" });
        }
      }
      if (reg.contextWindow && reg.contextWindow >= 128000 && !derived.has("long-context")) {
        derived.set("long-context", { level: 5, details: { contextWindow: reg.contextWindow }, source: "catalog" });
      }
    }
  } catch { /* registry gagal = label seadanya */ }
  if (!derived.size) derived.set("chat", { level: 5, details: {}, source: "catalog" });
  // Simpan sebagai provisional supaya dashboard menampilkannya + pemilik
  // bisa mengoreksi (bukan menebak ulang tiap request).
  for (const [cap, v] of derived) {
    try {
      await setCapabilityLabel({ provider, model, capability: cap, level: v.level, details: v.details, source: "catalog" });
    } catch { /* gagal simpan = tetap pakai hasil derive di memori */ }
  }
  return derived;
}

/** Apakah model menutup SEMUA capability yang dibutuhkan (level >= minLevel)? */
export async function modelCovers(provider, model, requiredCaps, minLevel = 5) {
  const caps = await resolveCapabilities(provider, model);
  return (requiredCaps || []).every((c) => {
    const v = caps.get(normalizeCapability(c));
    return v && v.level >= minLevel;
  });
}

/**
 * Jalan pintas single-model: model termurah yang SEHAT dan menutup SEMUA
 * kebutuhan. Mengembalikan modelStr atau null.
 */
export async function findSingleModelCover({ requiredCaps, entries, healthMap, maskingMap = null, minLevel = 5, keyMaxPower = null }) {
  const { isRoutable, isMaskingBlocked } = await import("./modelHealth.js");
  const need = (requiredCaps || []).map(normalizeCapability);
  const covering = [];
  for (const e of entries || []) {
    if (keyMaxPower !== null && keyMaxPower !== undefined && e.power > keyMaxPower) continue;
    if (!isRoutable(e.providerCanon || e.provider, e.model, healthMap)) continue;
    // Fase 8: model PALSU tidak boleh jadi jalan pintas single-model.
    if (maskingMap && isMaskingBlocked(e.providerCanon || e.provider, e.model, maskingMap)) continue;
    if (await modelCovers(e.provider, e.model, need, minLevel)) covering.push(e);
  }
  if (!covering.length) return null;
  const { sortCheapestFirst } = await import("./ladder.js");
  return sortCheapestFirst(covering)[0];
}

/** Model terbaik per SATU capability (level tertinggi, lalu termurah). */
export async function findBestForCapability({ capability, entries, healthMap, maskingMap = null, minLevel = 1, keyMaxPower = null }) {
  const { isRoutable, isMaskingBlocked } = await import("./modelHealth.js");
  const cap = normalizeCapability(capability);
  let best = null;
  for (const e of entries || []) {
    if (keyMaxPower !== null && keyMaxPower !== undefined && e.power > keyMaxPower) continue;
    if (!isRoutable(e.providerCanon || e.provider, e.model, healthMap)) continue;
    // Fase 8: model PALSU tidak boleh dipilih untuk satu capability.
    if (maskingMap && isMaskingBlocked(e.providerCanon || e.provider, e.model, maskingMap)) continue;
    const caps = await resolveCapabilities(e.provider, e.model);
    const v = caps.get(cap);
    if (!v || v.level < minLevel) continue;
    if (!best || v.level > best.level || (v.level === best.level && (e.costIn ?? 0) + (e.costOut ?? 0) < (best.entry.costIn ?? 0) + (best.entry.costOut ?? 0))) {
      best = { entry: e, level: v.level, details: v.details || {} };
    }
  }
  return best;
}

// ─── Deteksi kebutuhan capability ─────────────────────────────────────────

const KEYWORD_CAPS = [
  { re: /\b(buatkan|buat|generate|gambarkan|gambar)\b.{0,50}\b(gambar|image|ilustrasi|foto)\b/i, caps: ["image"] },
  { re: /\bgambar\b/i, caps: ["image"] },
  { re: /\b(suara|narasi|bacakan|ucapkan|text.to.speech|\btts\b|voice.?over|sulih suara)\b/i, caps: ["tts"] },
  { re: /\bremotion\b/i, caps: ["video", "coding"] },
  { re: /\b(buatkan|buat|generate)\b.{0,40}\bvideo\b/i, caps: ["video"] },
];

/**
 * Kebutuhan capability dari: jenis endpoint, header client, keyword/intent.
 * @param {{endpoint?: string, body?: object, headers?: object}} args
 * @returns {{caps: string[], reasons: string[]}}
 */
export function detectMediaNeeds({ endpoint = "", body = null, headers = {} } = {}) {
  const caps = new Set();
  const reasons = [];
  const ep = String(endpoint || "");
  if (/\/v1\/images/.test(ep)) { caps.add("image"); reasons.push("endpoint /v1/images → image"); }
  if (/\/v1\/audio\/speech/.test(ep)) { caps.add("tts"); reasons.push("endpoint /v1/audio/speech → tts"); }
  if (/\/v1\/videos/.test(ep)) { caps.add("video"); reasons.push("endpoint /v1/videos → video"); }
  if (/\/v1\/embeddings/.test(ep)) { caps.add("embedding"); reasons.push("endpoint /v1/embeddings → embedding"); }

  const headerCaps = headers["x-yurrouter-capabilities"] || headers["X-YurRouter-Capabilities"];
  if (headerCaps) {
    for (const c of String(headerCaps).split(",")) {
      const cap = normalizeCapability(c);
      if (CAPABILITY_NAMES.includes(cap)) { caps.add(cap); reasons.push(`header X-YurRouter-Capabilities: ${cap}`); }
    }
  }

  // Keyword/intent di chat (teks giliran user terakhir).
  let text = "";
  try {
    const msgs = body?.messages || body?.input || [];
    if (Array.isArray(msgs)) {
      const lastUser = [...msgs].reverse().find((m) => m?.role === "user");
      const c = lastUser?.content;
      text = typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b?.text || "").join(" ") : "";
    } else if (typeof body?.prompt === "string") text = body.prompt;
  } catch { /* abaikan */ }
  if (text) {
    for (const { re, caps: cs } of KEYWORD_CAPS) {
      if (re.test(text)) {
        for (const c of cs) caps.add(c);
        reasons.push(`keyword/intent di chat → ${cs.join("+")}`);
      }
    }
  }
  return { caps: [...caps], reasons };
}
