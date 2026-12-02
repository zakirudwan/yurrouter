// YurRouter Fase C (item 24) — REGISTRY strategi routing.
//
// Dulu strategi adalah string lepas di 3 tempat (combo settings, smart
// hardcode, colorful). Registry ini satu-satunya sumber kebenaran:
// tiap strategi punya id, label, deskripsi, di mana ia berlaku
// (combo / smart), data apa yang ia butuhkan, dan flag kill-switch-nya
// (routing:config → strategiesEnabled, aktif secara bawaan; pilihan
// eksplisit per combo tidak digerbang flag). Strategi lama (fallback,
// round-robin, smart, fusion, smart-ladder) tetap jalan seperti dulu
// dan TIDAK masuk flag.
//
// ─── Kelompok strategi baru ─────────────────────────────────────────────
//   p2c             power of two choices: ambil 2 kandidat acak, pakai
//                     yang lebih sehat (successRate, lalu p95). Per
//                     request, jadi beban menyebar tanpa state.
//   least-used      urutkan dari yang paling JARANG dipakai 24 jam
//                     (health matrix item 19) — meratakan beban.
//   cost-optimized  urutkan dari yang paling murah (harga tangga);
//                     harga tak diketahui diurutkan TERAKHIR (bukan 0).
//   reset-aware     kuota free-pool: sisa kuota (fraksi) terbanyak dulu,
//                     tie-break reset terjauh (runway terpanjang).
//   expiry-first    kuota free-pool: jendela kuota yang PALING SEGERA
//                     berakhir dipakai dulu (use-it-or-lose-it).
//   headroom        latensi: p95 terendah dulu (ruang gerak terbesar);
//                     tanpa data latensi diurutkan terakhir.
//   quota-weighted  kuota free-pool: sisa token ABSOLUT terbanyak dulu
//                     (pool besar didahulukan; beda dengan reset-aware
//                     yang memakai fraksi + waktu reset).
//
// ─── excludedFromAuto ───────────────────────────────────────────────────
// Flag provider (tosAvoid / excludedFromAuto, Fase B) ditegakkan HANYA
// untuk kandidat yang DIPILIH OTOMATIS oleh router (source "auto":
// tangga smart, ekspansi free-pool/colorful). Anggota combo TIDAK
// disaring — pemilik sudah memilih mereka; strategi hanya mengurutkan.
// Owner bisa opt-in lewat routing:config allowExcludedFromAuto (untuk
// preview ini Antigravity satu-satunya koneksi yang jalan, jadi opt-in
// diperlukan bila strategi smart mau memakainya — keputusan pemilik).
// Bila penyaringan menghabiskan semua kandidat, fail-open: pakai semua.
//
// ─── Bentuk hasil pick (struct alasan item 23) ─────────────────────────
//   { strategy, ordered, reasons[], alternatives: [{model, whyNot}] }
// Tiap strategi WAJIB mengisinya. Combo biasa mencatatnya ke
// yurRoutingLog (mode "combo", kolom strategy) — lihat chat.js.

import REGISTRY from "open-sse/providers/registry/index.js";
import { isExcludedFromAuto } from "./providerMetadata.js";
import { getHealthMatrix } from "./healthCollector.js";
import { listFreeQuotaStates, listFreeCatalogEntries } from "@/lib/db/repos/freePoolRepo.js";
import { loadLadderEntries } from "./ladder.js";
import { canonicalProviderId } from "@/sse/services/comboSteps.js";
import { getRoutingConfig } from "./routingConfig.js";
import { getPoolReservedMap } from "./quotaPool.js";

// ─── Definisi ───────────────────────────────────────────────────────────

export const LEGACY_STRATEGIES = [
  { id: "fallback", label: "Fallback — try in order", appliesTo: ["combo"], description: "Coba anggota combo berurutan sampai ada yang berhasil." },
  { id: "round-robin", label: "Round Robin — rotate", appliesTo: ["combo"], description: "Gilir anggota combo tiap request (state in-memory)." },
  { id: "smart", label: "Smart Router — System One", appliesTo: ["combo"], description: "Router System One memilih anggota per sesi (sticky, threshold 0.8)." },
  { id: "fusion", label: "Fusion — panel + judge", appliesTo: ["combo"], description: "Panel paralel, lalu judge memilih jawaban terbaik." },
  { id: "smart-ladder", label: "Smart ladder — tangga default", appliesTo: ["smart"], description: "Tangga smart bawaan: tingkat sesuai skor, termurah dulu di tiap tingkat." },
];

export const NEW_ROUTING_STRATEGIES = [
  { id: "p2c", flag: "p2c", label: "P2C — power of two choices", appliesTo: ["combo"], needs: ["health"], description: "Ambil 2 kandidat acak, pakai yang lebih sehat (successRate, lalu p95 latensi)." },
  { id: "least-used", flag: "least-used", label: "Least-used — paling jarang dipakai", appliesTo: ["combo", "smart"], needs: ["health"], description: "Yang paling jarang dipakai 24 jam terakhir dicoba dulu — meratakan beban." },
  { id: "cost-optimized", flag: "cost-optimized", label: "Cost-optimized — paling murah", appliesTo: ["combo", "smart"], needs: ["cost"], description: "Yang paling murah dicoba dulu; harga tak diketahui diurutkan terakhir." },
  { id: "reset-aware", flag: "reset-aware", label: "Reset-aware — sisa kuota terbanyak", appliesTo: ["combo"], needs: ["quota"], description: "Kuota free-pool: sisa fraksi terbanyak dulu, tie-break reset terjauh." },
  { id: "expiry-first", flag: "expiry-first", label: "Expiry-first — jendela segera habis", appliesTo: ["combo"], needs: ["quota"], description: "Kuota free-pool: jendela kuota yang paling segera berakhir dipakai dulu." },
  { id: "headroom", flag: "headroom", label: "Headroom — p95 latensi terendah", appliesTo: ["combo", "smart"], needs: ["health"], description: "p95 latensi terendah dulu; tanpa data latensi diurutkan terakhir." },
  { id: "quota-weighted", flag: "quota-weighted", label: "Quota-weighted — sisa token terbanyak", appliesTo: ["combo"], needs: ["quota"], description: "Kuota free-pool: sisa token absolut terbanyak dulu (pool besar didahulukan)." },
  // Fase C (item 20): quota pool SEBAGAI strategi — sama seperti
  // reset-aware (sisa fraksi terbanyak dulu) DITAMBAH reservasi atomik
  // per percobaan (quotaPool.js): request paralel tidak over-commit
  // pool yang sama. Combo virtualnya: quotaShared-<provider>.
  { id: "quota-share", flag: "quota-share", label: "Quota-share — kuota bersama + reservasi", appliesTo: ["combo"], needs: ["quota"], description: "Kuota free-pool bersama: sisa terbanyak dulu (dikurangi reservasi aktif); tiap percobaan mereservasi token secara atomik." },
];

export const ROUTING_STRATEGY_DEFS = [...LEGACY_STRATEGIES, ...NEW_ROUTING_STRATEGIES];
export const NEW_STRATEGY_IDS = new Set(NEW_ROUTING_STRATEGIES.map((d) => d.id));
export const SMART_PATH_STRATEGIES = ["smart-ladder", "cost-optimized", "least-used", "headroom"];

export function getStrategyDef(id) {
  return ROUTING_STRATEGY_DEFS.find((d) => d.id === id) || null;
}
export function isNewRoutingStrategy(id) {
  return NEW_STRATEGY_IDS.has(id);
}
export function isStrategyEnabled(id, config) {
  const def = getStrategyDef(id);
  if (!def) return false;
  if (!NEW_STRATEGY_IDS.has(id)) return true; // strategi lama selalu aktif
  // Aktif secara bawaan: hanya penonaktifan eksplisit (false) yang
  // mematikan jalur auto/smart. Pilihan eksplisit per combo tidak
  // digerbang flag sama sekali (pickRoutingStrategy source "combo").
  return config?.strategiesEnabled?.[def.flag] !== false;
}

// ─── excludedFromAuto ───────────────────────────────────────────────────

const ENTRY_BY_ID = new Map();
for (const entry of REGISTRY || []) {
  ENTRY_BY_ID.set(entry.id, entry);
  if (entry.alias) ENTRY_BY_ID.set(entry.alias, entry);
  for (const a of entry.aliases || []) ENTRY_BY_ID.set(a, entry);
}

export function isProviderExcludedFromAuto(providerId) {
  const canon = canonicalProviderId(providerId);
  const entry = ENTRY_BY_ID.get(canon) || ENTRY_BY_ID.get(providerId);
  return entry ? isExcludedFromAuto(entry) : false;
}

/** Saring kandidat auto dari provider excludedFromAuto. {kept, dropped}. */
export function filterExcludedFromAuto(models, { allowExcluded = false } = {}) {
  if (allowExcluded) return { kept: [...models], dropped: [] };
  const kept = [];
  const dropped = [];
  for (const m of models) {
    const provider = String(m).split("/")[0];
    if (isProviderExcludedFromAuto(provider)) dropped.push(m);
    else kept.push(m);
  }
  return { kept, dropped };
}

// ─── Konteks data (health / biaya / kuota) ─────────────────────────────

function splitModel(modelStr) {
  const [provider, ...rest] = String(modelStr).split("/");
  return { provider, model: rest.join("/") || String(modelStr) };
}

const QUOTA_WINDOW_MS = { rpm: 60_000, rpd: 86_400_000, tpm: 60_000, tpd: 86_400_000 };

/** Sisa kuota pool: gabungan SEMUA koneksi (provider, model) + limit
 * katalog, dikurangi reservasi aktif (item 20).
 * @returns {{remainingFrac, remainingAbs, reserved, resetAtMs, resetSoonestMs, exhausted}|null} */
export function quotaSummary(states, limits, reservedTokens = 0) {
  if (!states?.length) return null;
  const fracs = [];
  let abs = 0;
  let absKnown = false;
  // Pemakaian dijumlahkan lintas koneksi; batas dari katalog (satu
  // baris per provider+model — itu anggaran pool-nya).
  for (const metric of ["rpm", "rpd", "tpm", "tpd"]) {
    const limit = limits?.[`${metric}Limit`];
    const used = states.reduce((n, s) => n + (s[`${metric}Used`] ?? 0), 0);
    if (typeof limit === "number" && limit > 0) {
      fracs.push(Math.max(0, (limit - used - (metric === "tpm" || metric === "tpd" ? reservedTokens : 0)) / limit));
      if (metric === "tpm" || metric === "tpd") { abs += Math.max(0, limit - used - reservedTokens); absKnown = true; }
    }
  }
  const now = Date.now();
  let resetAtMs = null;
  let resetSoonestMs = null;
  let exhausted = false;
  for (const state of states) {
    if (state.exhaustedUntil && state.exhaustedUntil > now) {
      exhausted = true;
      resetAtMs = resetAtMs === null ? state.exhaustedUntil : Math.max(resetAtMs, state.exhaustedUntil);
      resetSoonestMs = resetSoonestMs === null ? state.exhaustedUntil : Math.min(resetSoonestMs, state.exhaustedUntil);
    } else {
      for (const metric of ["rpm", "rpd", "tpm", "tpd"]) {
        const start = state[`${metric}WindowStart`];
        if (start) {
          const end = start + QUOTA_WINDOW_MS[metric];
          if (end > now) {
            resetAtMs = resetAtMs === null ? end : Math.max(resetAtMs, end);
            resetSoonestMs = resetSoonestMs === null ? end : Math.min(resetSoonestMs, end);
          }
        }
      }
    }
  }
  return {
    remainingFrac: fracs.length ? Math.min(...fracs) : null,
    remainingAbs: absKnown ? abs : null,
    reserved: reservedTokens,
    resetAtMs,
    resetSoonestMs,
    exhausted,
  };
}

async function loadStrategyContext(models) {
  const [healthMatrix, quotaStates, catalog, ladder, reservedMap] = await Promise.all([
    getHealthMatrix({ range: "24h" }).catch(() => null),
    listFreeQuotaStates().catch(() => []),
    listFreeCatalogEntries().catch(() => []),
    loadLadderEntries().catch(() => []),
    getPoolReservedMap().catch(() => new Map()),
  ]);
  const health = new Map();
  for (const p of healthMatrix?.providers || []) {
    for (const m of p.models || []) {
      health.set(`${m.provider}/${m.model}`, {
        requests: m.requests ?? 0,
        successes: m.successes ?? 0,
        successRate: typeof m.successRate === "number" ? m.successRate : null,
        p95LatencyMs: typeof m.p95LatencyMs === "number" ? m.p95LatencyMs : null,
        status: m.status || "idle",
      });
    }
  }
  const limitsByKey = new Map();
  for (const e of catalog || []) limitsByKey.set(`${e.provider}/${e.modelId}`, e);
  // Agregasi lintas koneksi: satu pool = satu (provider, model).
  const statesByKey = new Map();
  for (const s of quotaStates || []) {
    const key = `${s.provider}/${s.modelId}`;
    if (!statesByKey.has(key)) statesByKey.set(key, []);
    statesByKey.get(key).push(s);
  }
  const quota = new Map();
  for (const [key, states] of statesByKey) {
    quota.set(key, quotaSummary(states, limitsByKey.get(key), reservedMap.get(key) ?? 0));
  }
  const costs = new Map();
  for (const e of ladder || []) {
    const total = (e.costIn ?? null) !== null || (e.costOut ?? null) !== null
      ? (e.costIn ?? 0) + (e.costOut ?? 0) : null;
    costs.set(e.modelStr, { total, known: !!e.priceKnown || total !== null, costIn: e.costIn ?? null, costOut: e.costOut ?? null });
  }
  return { health, quota, costs };
}

// ─── Komparator (dipakai pick combo + urutan dalam tingkat di tangga) ───

function healthOf(ctx, m) {
  const { provider, model } = splitModel(m);
  return ctx.health.get(`${provider}/${model}`) || ctx.health.get(m) || { requests: 0, successes: 0, successRate: null, p95LatencyMs: null, status: "idle" };
}
function quotaOf(ctx, m) {
  const { provider, model } = splitModel(m);
  return ctx.quota.get(`${provider}/${model}`) || ctx.quota.get(m) || null;
}
function costOf(ctx, m) {
  return ctx.costs.get(m) || { total: null, known: false };
}
function fmtUsd(n) {
  return n === null || n === undefined ? "?" : `$${Number(n).toFixed(4)}`;
}
function fmtHours(ms) {
  if (ms === null || ms === undefined) return "?";
  const h = (ms - Date.now()) / 3_600_000;
  if (h < 1) return `${Math.max(0, Math.round(h * 60))} mnt`;
  return `${h.toFixed(1)} jam`;
}


const resetAwareCmp = (ctx) => (a, b) => {
  const qa = quotaOf(ctx, a); const qb = quotaOf(ctx, b);
  if ((qa === null) !== (qb === null)) return qa === null ? 1 : -1;
  if (qa) {
    const fa = qa.remainingFrac ?? -1; const fb = qb.remainingFrac ?? -1;
    if (fa !== fb) return fb - fa;
    const ra = qa.resetAtMs ?? -1; const rb = qb.resetAtMs ?? -1;
    if (ra !== rb) return rb - ra; // reset terjauh dulu
  }
  return 0;
};

const COMPARATORS = {
  "least-used": (ctx) => (a, b) => {
    const ha = healthOf(ctx, a); const hb = healthOf(ctx, b);
    return (ha.requests - hb.requests)
      || ((hb.successRate ?? 0) - (ha.successRate ?? 0))
      || 0;
  },
  "cost-optimized": (ctx) => (a, b) => {
    const ca = costOf(ctx, a); const cb = costOf(ctx, b);
    if (ca.known !== cb.known) return ca.known ? -1 : 1; // harga tak diketahui terakhir
    if (ca.known) return (ca.total - cb.total) || 0;
    return 0;
  },
  headroom: (ctx) => (a, b) => {
    const ha = healthOf(ctx, a); const hb = healthOf(ctx, b);
    const pa = ha.p95LatencyMs; const pb = hb.p95LatencyMs;
    if ((pa === null) !== (pb === null)) return pa === null ? 1 : -1; // tanpa data terakhir
    if (pa !== null) return (pa - pb) || ((hb.successRate ?? 0) - (ha.successRate ?? 0)) || 0;
    return ((hb.successRate ?? 0) - (ha.successRate ?? 0)) || 0;
  },
  // Item 20: quota-share memakai urutan yang sama dengan reset-aware
  // (sisa fraksi terbanyak dulu); bedanya ada di reservasi atomik per
  // percobaan (quotaPool.js), bukan di urutan.
  "reset-aware": resetAwareCmp,
  "quota-share": resetAwareCmp,
  "expiry-first": (ctx) => (a, b) => {
    const qa = quotaOf(ctx, a); const qb = quotaOf(ctx, b);
    if ((qa === null) !== (qb === null)) return qa === null ? 1 : -1;
    if (qa) {
      const ra = qa.resetSoonestMs ?? Infinity; const rb = qb.resetSoonestMs ?? Infinity;
      if (ra !== rb) return ra - rb; // jendela paling segera berakhir dulu
    }
    return 0;
  },
  "quota-weighted": (ctx) => (a, b) => {
    const qa = quotaOf(ctx, a); const qb = quotaOf(ctx, b);
    if ((qa === null) !== (qb === null)) return qa === null ? 1 : -1;
    if (qa) {
      const aa = qa.remainingAbs ?? -1; const ab = qb.remainingAbs ?? -1;
      if (aa !== ab) return ab - aa;
    }
    return 0;
  },
};

function whyNotFor(strategyId, model, first, ctx) {
  switch (strategyId) {
    case "least-used": {
      const h = healthOf(ctx, model); const hf = healthOf(ctx, first);
      return `least-used: dipakai ${h.requests}× 24 jam (pemenang ${hf.requests}×)`;
    }
    case "cost-optimized": {
      const c = costOf(ctx, model); const cf = costOf(ctx, first);
      return c.known ? `cost-optimized: ${fmtUsd(c.total)}/1jt token (pemenang ${fmtUsd(cf.total)})` : "cost-optimized: harga tidak diketahui";
    }
    case "headroom": {
      const h = healthOf(ctx, model); const hf = healthOf(ctx, first);
      return h.p95LatencyMs !== null ? `headroom: p95 ${h.p95LatencyMs} ms (pemenang ${hf.p95LatencyMs ?? "?"} ms)` : "headroom: tanpa data latensi";
    }
    case "reset-aware": {
      const q = quotaOf(ctx, model); const qf = quotaOf(ctx, first);
      return q ? `reset-aware: sisa ${(Math.round((q.remainingFrac ?? 0) * 100))}% (pemenang ${Math.round((qf?.remainingFrac ?? 0) * 100)}%), reset ${fmtHours(q.resetAtMs)}` : "reset-aware: tanpa data kuota";
    }
    case "quota-share": {
      const q = quotaOf(ctx, model); const qf = quotaOf(ctx, first);
      return q ? `quota-share: sisa ${(Math.round((q.remainingFrac ?? 0) * 100))}% (pemenang ${Math.round((qf?.remainingFrac ?? 0) * 100)}%)${q.reserved ? `, ${q.reserved} token direservasi` : ""}` : "quota-share: tanpa data kuota";
    }
    case "expiry-first": {
      const q = quotaOf(ctx, model);
      return q ? `expiry-first: jendela berakhir ${fmtHours(q.resetSoonestMs)}` : "expiry-first: tanpa data kuota";
    }
    case "quota-weighted": {
      const q = quotaOf(ctx, model); const qf = quotaOf(ctx, first);
      return q ? `quota-weighted: sisa ${q.remainingAbs ?? "?"} token (pemenang ${qf?.remainingAbs ?? "?"})` : "quota-weighted: tanpa data kuota";
    }
    default:
      return `${strategyId}: bukan pilihan pertama`;
  }
}

function buildPick(strategyId, ordered, ctx, extraReasons = []) {
  const first = ordered[0];
  const reasons = [...extraReasons];
  const alternatives = ordered.slice(1).map((m) => ({ model: m, whyNot: whyNotFor(strategyId, m, first, ctx) }));
  return { strategy: strategyId, ordered, reasons, alternatives };
}

// ─── Pick utama ───────────────────────────────────────────────────────────

/**
 * Pilih/urutan kandidat menurut strategi baru.
 * @param {string} strategyId
 * @param {string[]} models kandidat (urutan awal = urutan combo)
 * @param {{source?: "combo"|"auto", config?: object}} opts
 * @returns {Promise<{strategy, ordered, reasons, alternatives, disabled?}|null>}
 *   null = bukan strategi baru (serahkan ke jalur lama).
 */
export async function pickRoutingStrategy(strategyId, models, { source = "combo", config = null } = {}) {
  const def = getStrategyDef(strategyId);
  if (!def || !NEW_STRATEGY_IDS.has(strategyId)) return null;
  const cfg = config || (await getRoutingConfig());
  // Combo = pilihan eksplisit pemilik (sistem OmniRoute): strategi yang
  // dipilih di combo langsung jalan. Flag Routing hanya kill-switch
  // untuk pemilihan otomatis (source "auto").
  if (source !== "combo" && !isStrategyEnabled(strategyId, cfg)) {
    return { strategy: strategyId, ordered: [...models], reasons: [`strategi ${strategyId} nonaktif — pakai urutan combo apa adanya`], alternatives: [], disabled: true };
  }
  const ctx = await loadStrategyContext(models);
  let candidates = [...models];
  let excludedNote = null;
  if (source === "auto") {
    // Kandidat dipilih router → tegakkan excludedFromAuto (fail-open).
    const { kept, dropped } = filterExcludedFromAuto(candidates, { allowExcluded: !!cfg.allowExcludedFromAuto });
    if (dropped.length && kept.length) {
      candidates = kept;
      excludedNote = `excludedFromAuto: lewati ${dropped.join(", ")}`;
    } else if (dropped.length && !kept.length) {
      excludedNote = `excludedFromAuto: semua kandidat terlarang — fail-open, pakai semua`;
    }
  }
  if (strategyId === "p2c") {
    // Power of two choices: 2 sampel acak, yang lebih sehat menang.
    const pool = [...candidates];
    const i = Math.floor(Math.random() * pool.length);
    let j = Math.floor(Math.random() * pool.length);
    if (pool.length > 1) while (j === i) j = Math.floor(Math.random() * pool.length);
    const [a, b] = [pool[i], pool[j]].filter(Boolean);
    let winner = a; let loser = b;
    if (a && b) {
      const ha = healthOf(ctx, a); const hb = healthOf(ctx, b);
      const score = (h) => [(h.successRate ?? 0), -(h.p95LatencyMs ?? 1e9), h.requests];
      const [sa, sb] = [score(ha), score(hb)];
      const better = sa[0] !== sb[0] ? sa[0] > sb[0] : sa[1] !== sb[1] ? sa[1] > sb[1] : sa[2] >= sb[2];
      if (!better) { winner = b; loser = a; }
    }
    const rest = candidates.filter((m) => m !== winner && m !== loser);
    const ordered = [winner, ...(loser ? [loser] : []), ...rest].filter(Boolean);
    const ha = healthOf(ctx, winner); const hl = loser ? healthOf(ctx, loser) : null;
    const reasons = [
      `p2c: sampel ${winner} vs ${loser || "—"} — ${winner} menang (successRate ${ha.successRate === null ? "?" : `${Math.round(ha.successRate * 100)}%`}${ha.p95LatencyMs !== null ? `, p95 ${ha.p95LatencyMs} ms` : ""}${hl ? ` vs ${hl.successRate === null ? "?" : `${Math.round(hl.successRate * 100)}%`}` : ""})`,
      ...(excludedNote ? [excludedNote] : []),
    ];
    const pick = buildPick(strategyId, ordered, ctx, reasons);
    if (loser) pick.alternatives[0] = { model: loser, whyNot: `p2c: kalah dalam sampel dari ${winner}` };
    return pick;
  }
  const cmp = COMPARATORS[strategyId];
  if (!cmp) return { strategy: strategyId, ordered: [...models], reasons: [`strategi ${strategyId} belum punya pemilih — pakai urutan combo`], alternatives: [] };
  const ordered = [...candidates].sort(cmp(ctx));
  const first = ordered[0];
  const reasons = [];
  if (strategyId === "least-used") {
    const h = healthOf(ctx, first);
    reasons.push(`least-used: ${first} paling jarang dipakai 24 jam (${h.requests}×, successRate ${h.successRate === null ? "?" : `${Math.round(h.successRate * 100)}%`})`);
  } else if (strategyId === "cost-optimized") {
    const c = costOf(ctx, first);
    reasons.push(c.known ? `cost-optimized: ${first} paling murah (${fmtUsd(c.total)}/1jt token)` : `cost-optimized: harga ${first} tidak diketahui — urutan stabil`);
  } else if (strategyId === "headroom") {
    const h = healthOf(ctx, first);
    reasons.push(h.p95LatencyMs !== null ? `headroom: ${first} p95 latensi terendah (${h.p95LatencyMs} ms)` : `headroom: ${first} tanpa data latensi — urutan stabil`);
  } else if (strategyId === "reset-aware") {
    const q = quotaOf(ctx, first);
    reasons.push(q ? `reset-aware: ${first} sisa kuota terbanyak (${Math.round((q.remainingFrac ?? 0) * 100)}%, reset ${fmtHours(q.resetAtMs)})` : `reset-aware: tanpa data kuota free-pool — urutan stabil`);
  } else if (strategyId === "quota-share") {
    const q = quotaOf(ctx, first);
    reasons.push(q ? `quota-share: ${first} sisa kuota pool terbanyak (${Math.round((q.remainingFrac ?? 0) * 100)}%${q.reserved ? `, ${q.reserved} token sedang direservasi` : ""}) — tiap percobaan mereservasi token secara atomik` : `quota-share: tanpa data kuota free-pool — urutan stabil (tanpa reservasi)`);
  } else if (strategyId === "expiry-first") {
    const q = quotaOf(ctx, first);
    reasons.push(q ? `expiry-first: ${first} jendela kuota paling segera berakhir (${fmtHours(q.resetSoonestMs)})` : `expiry-first: tanpa data kuota free-pool — urutan stabil`);
  } else if (strategyId === "quota-weighted") {
    const q = quotaOf(ctx, first);
    reasons.push(q ? `quota-weighted: ${first} sisa token absolut terbanyak (${q.remainingAbs ?? "?"} token)` : `quota-weighted: tanpa data kuota free-pool — urutan stabil`);
  }
  if (excludedNote) reasons.push(excludedNote);
  return buildPick(strategyId, ordered, ctx, reasons);
}

/**
 * Resolusi strategi untuk SATU combo: strategi baru mengurutkan ulang
 * anggota (pick), lalu handleComboChat jalan dengan "fallback" mengikuti
 * urutan itu (ia hanya mengenal fallback/round-robin/smart/fusion).
 * Strategi lama dikembalikan apa adanya (pick null).
 * @returns {Promise<{ordered: string[], pick: object|null, effectiveStrategy: string}>}
 */
export async function resolveComboStrategy(strategyId, models, { source = "combo", config = null } = {}) {
  if (!isNewRoutingStrategy(strategyId)) return { ordered: [...models], pick: null, effectiveStrategy: strategyId };
  const pick = await pickRoutingStrategy(strategyId, models, { source, config });
  if (!pick) return { ordered: [...models], pick: null, effectiveStrategy: strategyId };
  return { ordered: pick.ordered, pick, effectiveStrategy: "fallback" };
}

/**
 * Urutkan ulang model dalam SATU tingkat tangga menurut strategi smart.
 * Dipakai buildTierGroups (dynamic import dari ladder.js supaya tidak
 * ada siklus statis strategies ↔ ladder). Hanya cost-optimized,
 * least-used, headroom yang berlaku di jalur smart; strategi lain
 * mengembalikan urutan apa adanya.
 */
export async function sortTierModelsByStrategy(strategyId, modelStrs, { costs = null } = {}) {
  if (!["cost-optimized", "least-used", "headroom"].includes(strategyId)) return [...modelStrs];
  const ctx = { health: new Map(), quota: new Map(), costs: new Map() };
  if (strategyId !== "cost-optimized") {
    // Peta health sinkron (yurModelHealth) tidak punya requests/p95 —
    // least-used/headroom butuh matrix 24 jam. Hanya dimuat bila perlu.
    const matrix = await getHealthMatrix({ range: "24h" }).catch(() => null);
    for (const p of matrix?.providers || []) {
      for (const m of p.models || []) {
        ctx.health.set(`${m.provider}/${m.model}`, {
          requests: m.requests ?? 0, successes: m.successes ?? 0,
          successRate: typeof m.successRate === "number" ? m.successRate : null,
          p95LatencyMs: typeof m.p95LatencyMs === "number" ? m.p95LatencyMs : null,
          status: m.status || "idle",
        });
      }
    }
  }
  if (costs) for (const [k, v] of costs) ctx.costs.set(k, v);
  return [...modelStrs].sort(COMPARATORS[strategyId](ctx));
}
