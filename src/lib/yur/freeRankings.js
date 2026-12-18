// YurRouter Fase D (item 14) — layanan peringkat penyedia gratis.
//
// TAMPILAN di atas health matrix (item 19): modul ini TIDAK punya collector
// sendiri — semua angka kesehatan dibaca dari yurHealthRollup lewat
// listHealthRollup + aggregateDecayedRollupRows (freeScore.js), lalu
// diskorkan scoreFreeModel(). Dipakai API GET /api/yur/free-rankings dan
// halaman /dashboard/free-rankings.
//
// Sumber data (sudah dipetakan dari kode, bukan asumsi review Claude):
// - Kesehatan (S, L, A): yurHealthRollup, satu baris per
//   (provider, model, connectionId, bucketHour, source). S memakai baris
//   source='traffic' SAJA (perbaikan L8 — baris probe hanya untuk A).
//   A (probe liveness)
//   diturunkan dari baris source='probe' — TIDAK ADA kolom
//   probesOk/probesTotal tersimpan.
// - Keaslian (Q): yurMaskingStatus.verdict (asli/lolos-ringan/curiga/
//   belum-terverifikasi/palsu) — pemetaan di mapAuthenticityVerdict();
//   tanpa baris status = belum pernah discan = 0.5. 'palsu' → gerbang
//   keluar (masuk daftar `excluded`, bukan `rankings`).
// - Kapasitas (C): quotaSummary() (strategies.js) dari freeQuota states +
//   limit freeCatalog + reservasi aktif. Tanpa state/limit → null →
//   komponen dibuang, bobot dinormalisasi ulang.
// - Cakupan (hanya model gratis): gabungan (a) entri freeCatalog berstatus
//   'active', (b) model yang punya baris rollup dalam rentang dan
//   providernya gratis menurut isFreeProvider (registry), dan (c) model
//   statis provider free no-auth LLM (opencode, devin-cli, pollinations
//   — terdaftar walau belum ada data/katalog; deactivated tersingkir).
//
// Batasan yang didokumentasikan (bukan bug):
// - p95 adalah ESTIMASI batas-atas bucket, bukan p95 eksak; bucket terbuka
//   >=15000 dilaporkan sebagai 15000.
// - n (sampel efektif) tertimbang peluruhan 0.5^(umur/12 jam): model yang
//   datanya sudah lama bisa turun di bawah ambang 20 walau total mentahnya
//   besar — itu perilaku yang diinginkan (data lama tidak boleh meranking).
// - Bobot/konstanta skor BELUM dikalibrasi — tuning setelah ada data nyata.

import {
  listHealthRollup,
  listMaskingStatus,
  listFreeCatalogEntries,
  listFreeQuotaStates,
  getProviderConnections,
} from "@/lib/db/index.js";
import { listFreeNoAuthLlmProviders } from "./freeNoAuth.js";
import { HEALTH_RANGES, sinceBucketHourOf } from "./healthCollector.js";
import {
  aggregateDecayedRollupRows,
  scoreFreeModel,
  INSUFFICIENT_LABEL,
} from "./freeScore.js";
import { quotaSummary } from "./strategies.js";
import { getPoolReservedMap } from "./quotaPool.js";
import { getProviderCatalog } from "@/shared/constants/providers.js";
import { canonicalProviderId } from "@/sse/services/comboSteps.js";

/**
 * Kunci join ternormalisasi "provider/model": provider di-kanonikkan
 * (alias registry -> id, mis. "ag" -> "antigravity") supaya baris dari
 * sumber berbeda (katalog kadang alias, rollup/masking/kuota id kanonis)
 * bertemu di kunci yang sama. Model tidak diubah (id model case-sensitive).
 */
export function normalizeFreeRankingKey(provider, model) {
  const p = canonicalProviderId(String(provider ?? "").trim()) || "";
  return `${p}/${String(model ?? "").trim()}`;
}

function normalizePoolKey(poolKey) {
  const s = String(poolKey ?? "");
  const slash = s.indexOf("/");
  if (slash === -1) return s.trim();
  return normalizeFreeRankingKey(s.slice(0, slash), s.slice(slash + 1));
}

function round(v, digits = 1) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
}

/**
 * Peringkat model gratis dalam satu rentang.
 * @param {{ range?: "1h"|"24h"|"7d"|"30d" }} opts
 * @returns {Promise<{ checkedAt, range, summary, rankings, excluded }>}
 *   rankings terurut: yang cukup data dulu (skor desc), lalu yang
 *   "data belum cukup" (n desc, lalu skor desc). `rank` hanya diisi untuk
 *   yang ranked; yang lain rank null.
 */
export async function getFreeRankings({ range = "24h" } = {}) {
  const r = HEALTH_RANGES[range] ? range : "24h";
  const sinceBucketHour = sinceBucketHourOf(r);
  const nowMs = Date.now();

  const [rows, catalog, maskingRows, quotaStates, reservedMap, connections] = await Promise.all([
    listHealthRollup({ sinceBucketHour }).catch(() => []),
    listFreeCatalogEntries().catch(() => []),
    listMaskingStatus().catch(() => []),
    listFreeQuotaStates().catch(() => []),
    getPoolReservedMap().catch(() => new Map()),
    getProviderConnections().catch(() => []),
  ]);

  // Provider free no-auth LLM (opencode, devin-cli, pollinations) tidak
  // punya baris koneksi dan belum tentu ada di katalog free / rollup —
  // model statisnya tetap didaftarkan ke universe peringkat (data
  // kosong = "data belum cukup", bukan hilang). Yang semua koneksinya
  // nonaktif tersingkir (freeNoAuth.js).
  const noAuthModels = listFreeNoAuthLlmProviders({ allConnections: connections })
    .flatMap((p) => p.models.map((m) => ({
      provider: p.id,
      model: m.id,
      displayName: m.name || null,
    })));

  // Provider gratis menurut registry, di-kanonikkan (alias -> id) supaya
  // cocok dengan kunci join ternormalisasi di buildFreeRankings.
  const freeProviders = new Set();
  try {
    for (const p of getProviderCatalog()) {
      if (p?.isFree) {
        if (p.id) freeProviders.add(canonicalProviderId(String(p.id)));
        if (p.alias) freeProviders.add(canonicalProviderId(String(p.alias)));
      }
    }
  } catch {
    // Registry gagal dibaca: universe tinggal entri freeCatalog.
  }

  return buildFreeRankings({ rows, catalog, maskingRows, quotaStates, reservedMap, freeProviders, noAuthModels, nowMs, range: r });
}

/**
 * Gabungan murni (tanpa I/O) peringkat gratis dari potongan data yang
 * sudah diambil. SEMUA join memakai normalizeFreeRankingKey: katalog,
 * rollup, masking, state kuota, dan reservasi pool bisa menyimpan
 * provider sebagai alias atau id kanonis — tanpa normalisasi model yang
 * sama pecah jadi dua entri dan data kesehatannya tidak bertemu katalog.
 */
export function buildFreeRankings({ rows, catalog, maskingRows, quotaStates, reservedMap, freeProviders, noAuthModels = [], nowMs, range: r }) {
  const reservedByKey = new Map();
  for (const [poolKey, reserved] of reservedMap || []) {
    const key = normalizePoolKey(poolKey);
    reservedByKey.set(key, (reservedByKey.get(key) ?? 0) + (reserved ?? 0));
  }

  const catalogByKey = new Map();
  for (const e of catalog || []) {
    if (e?.status === "active") catalogByKey.set(normalizeFreeRankingKey(e.provider, e.modelId), e);
  }

  const maskingByKey = new Map();
  // Baris duplikat kunci ternormalisasi (alias + kanonik): verdict terberat
  // menang — PALSU tidak boleh kalah oleh baris asli/lolos yang kebetulan
  // diproses terakhir (urutan listMaskingStatus = terbaru dulu).
  // "belum-terverifikasi" = tanpa bukti, paling rendah: tidak boleh
  // menimpa asli/lolos-ringan yang punya bukti nyata.
  const VERDICT_SEVERITY = { palsu: 4, curiga: 3, "lolos-ringan": 2, asli: 1, "belum-terverifikasi": 0 };
  for (const m of maskingRows || []) {
    const key = normalizeFreeRankingKey(m.provider, m.model);
    const prev = maskingByKey.get(key);
    if (!prev || (VERDICT_SEVERITY[m.verdict] ?? -1) > (VERDICT_SEVERITY[prev.verdict] ?? -1)) {
      maskingByKey.set(key, m);
    }
  }

  const quotaStatesByKey = new Map();
  for (const s of quotaStates || []) {
    const key = normalizeFreeRankingKey(s.provider, s.modelId);
    if (!quotaStatesByKey.has(key)) quotaStatesByKey.set(key, []);
    quotaStatesByKey.get(key).push(s);
  }

  // Kelompokkan baris rollup per model (Fase F item 32: baris chaos
  // dibuang di sini supaya model yang HANYA muncul lewat tes chaos
  // tidak masuk universe peringkat sama sekali).
  const rowsByKey = new Map();
  for (const row of rows || []) {
    if (row?.source === "chaos") continue;
    const key = normalizeFreeRankingKey(row.provider, row.model);
    if (!rowsByKey.has(key)) rowsByKey.set(key, []);
    rowsByKey.get(key).push(row);
  }

  // Universe: entri katalog aktif ∪ model berdata yang providernya gratis
  // ∪ model statis provider free no-auth (terdaftar walau data kosong).
  const keys = new Set(catalogByKey.keys());
  for (const [key, modelRows] of rowsByKey) {
    const provider = String(key).split("/")[0];
    if (freeProviders.has(provider)) keys.add(key);
  }
  const noAuthByKey = new Map();
  for (const m of noAuthModels || []) {
    if (!m?.provider || !m?.model) continue;
    const key = normalizeFreeRankingKey(m.provider, m.model);
    keys.add(key);
    if (!noAuthByKey.has(key)) noAuthByKey.set(key, m);
  }

  const rankings = [];
  const excluded = [];

  for (const key of keys) {
    const [provider, ...rest] = String(key).split("/");
    const model = rest.join("/");
    const modelRows = rowsByKey.get(key) || [];
    const probeRows = modelRows.filter((row) => row.source === "probe");

    const agg = aggregateDecayedRollupRows(modelRows, nowMs);
    const probeAgg = aggregateDecayedRollupRows(probeRows, nowMs);
    // Perbaikan L8: komponen S (sukses) dihitung HANYA dari baris
    // source='traffic'. Sebelumnya agg mencakup semua source termasuk
    // 'probe', sehingga baris probe yang sama dihitung ganda — sekali di S
    // (lewat agg) dan sekali di A (lewat probeAgg). Latensi (L) dan angka
    // tampilan (requests/successes/successRate) tetap memakai agg semua
    // source; hanya masukan S (successes/failures → sekaligus n/confidence
    // di scoreFreeModel) yang memakai traffic saja.
    const trafficRows = modelRows.filter((row) => row.source === "traffic");
    const trafficAgg = aggregateDecayedRollupRows(trafficRows, nowMs);

    const entry = catalogByKey.get(key) || null;
    const states = quotaStatesByKey.get(key) || [];
    const quota = states.length
      ? quotaSummary(states, entry || null, reservedByKey.get(key) ?? 0)
      : null;
    const quotaHeadroom = quota?.remainingFrac ?? null;

    const verdict = maskingByKey.get(key)?.verdict ?? null;
    const scored = scoreFreeModel({
      successes: trafficAgg.successes,
      failures: trafficAgg.failures,
      p95LatencyMs: agg.p95LatencyMs,
      probesOk: probeAgg.successes,
      probesTotal: probeAgg.requests,
      authenticityVerdict: verdict,
      quotaHeadroom,
    });

    const item = {
      provider,
      model,
      displayName: entry?.displayName || noAuthByKey.get(key)?.displayName || null,
      inCatalog: !!entry,
      catalogStatus: entry?.status || null,
      score: round(scored.score, 1),
      confidence: round(scored.confidence, 3),
      ranked: scored.ranked,
      rank: null, // diisi setelah pengurutan
      label: scored.ranked ? null : INSUFFICIENT_LABEL,
      n: round(scored.n, 1),
      requests: round(agg.requests, 1),
      successes: round(agg.successes, 1),
      failures: round(agg.failures, 1),
      successRate: round(agg.successRate, 3),
      p95LatencyMs: agg.p95LatencyMs,
      probesOk: round(probeAgg.successes, 1),
      probesTotal: round(probeAgg.requests, 1),
      authenticityVerdict: verdict,
      quotaHeadroom: round(quotaHeadroom, 3),
      quotaExhausted: quota?.exhausted ?? null,
      breakdown: {
        s: round(scored.breakdown.s, 3),
        l: round(scored.breakdown.l, 3),
        a: round(scored.breakdown.a, 3),
        q: round(scored.breakdown.q, 3),
        c: round(scored.breakdown.c, 3),
      },
      weights: {
        s: round(scored.weights.s, 3),
        l: round(scored.weights.l, 3),
        a: round(scored.weights.a, 3),
        q: round(scored.weights.q, 3),
        c: round(scored.weights.c, 3),
      },
    };

    if (scored.gated) {
      excluded.push({ ...item, gateReason: scored.gateReason });
    } else {
      rankings.push(item);
    }
  }

  // Urutan: cukup data dulu (skor desc); lalu belum cukup data (n desc,
  // lalu skor desc). Deterministik: tie-break provider/model.
  rankings.sort((x, y) => {
    if (x.ranked !== y.ranked) return x.ranked ? -1 : 1;
    if (x.ranked) return (y.score ?? -1) - (x.score ?? -1) || `${x.provider}/${x.model}`.localeCompare(`${y.provider}/${y.model}`);
    return (y.n ?? 0) - (x.n ?? 0) || (y.score ?? -1) - (x.score ?? -1) || `${x.provider}/${x.model}`.localeCompare(`${y.provider}/${y.model}`);
  });
  let rank = 0;
  for (const item of rankings) {
    if (item.ranked) item.rank = ++rank;
  }
  excluded.sort((x, y) => `${x.provider}/${x.model}`.localeCompare(`${y.provider}/${y.model}`));

  return {
    checkedAt: new Date(nowMs).toISOString(),
    range: r,
    summary: {
      total: rankings.length + excluded.length,
      rankedCount: rank,
      insufficientCount: rankings.length - rank,
      excludedCount: excluded.length,
    },
    rankings,
    excluded,
  };
}
