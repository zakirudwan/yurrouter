// YurRouter Fase 8 — Scan berkala (Masking Fase 2).
//
// Jadwal per model di DB (yurScanSchedule): scan ringan tiap 7 hari, scan
// penuh tiap 30 hari untuk model aktif/terdaftar. Scheduler jalan di server
// (interval 1 jam, cek yang jatuh tempo, maks 5 scan per tick supaya tidak
// berebut CPU dengan trafik asli — review Claude). Bisa dipicu manual dari
// dashboard (tombol "Jalankan yang jatuh tempo" / "Scan sekarang").
// Fail-open: kegagalan satu scan tidak menghentikan jadwal lainnya, dan
// scheduler yang mati tidak pernah memblokir request.

import { listScanSchedules, upsertScanSchedule, getDueScanSchedules, updateScanScheduleAfterRun, deferScanSchedule } from "@/lib/db/index.js";
import { getRoutingConfig } from "./routingConfig.js";
import { runLightScan, runFullScan } from "./scan.js";

export const MAX_SCANS_PER_TICK = 5;
export const SCHEDULER_INTERVAL_MS = 60 * 60 * 1000; // 1 jam

let schedulerTimer = null;

/** Interval (hari) per jenis dari config (default ringan 7, penuh 30). */
export async function scanIntervals(config = null) {
  const cfg = config || (await getRoutingConfig().catch(() => null)) || {};
  return {
    light: Number(cfg.scanLightIntervalDays ?? 7) || 7,
    full: Number(cfg.scanFullIntervalDays ?? 30) || 30,
  };
}

function nextRunIso(days, from = new Date()) {
  return new Date(from.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Seed jadwal untuk model aktif di tangga (ladder). Idempotent: baris yang
 * sudah ada tidak diubah (nextRunAt pemilik tetap dihormati).
 * @returns {Promise<number>} jumlah jadwal baru yang dibuat.
 */
export async function seedSchedulesForActiveModels({ limit = 100 } = {}) {
  const { loadLadderEntries } = await import("./ladder.js");
  const intervals = await scanIntervals();
  const entries = await loadLadderEntries().catch(() => []);
  const existing = await listScanSchedules().catch(() => []);
  const have = new Set(existing.map((s) => `${s.provider}|${s.model}|${s.kind}`));
  let created = 0;
  for (const e of (entries || []).slice(0, Math.max(1, Math.min(500, Math.floor(Number(limit)) || 100)))) {
    for (const [kind, days] of [["light", intervals.light], ["full", intervals.full]]) {
      const key = `${e.provider}|${e.model}|${kind}`;
      if (have.has(key)) continue;
      await upsertScanSchedule({
        provider: e.provider, model: e.model, claimedModel: e.modelStr,
        kind, intervalDays: days, nextRunAt: nextRunIso(days), enabled: 1,
      }).catch(() => {});
      have.add(key);
      created++;
    }
  }
  return created;
}

/** Jalankan satu jadwal (ringan/pemuh) lalu majukan nextRunAt. */
export async function runOneScheduledScan(schedule) {
  const { provider, model, claimedModel, kind } = schedule;
  const started = Date.now();
  let result = null;
  let error = null;
  try {
    result = kind === "full"
      ? await runFullScan({ provider, model, claimedModel })
      : await runLightScan({ provider, model, claimedModel });
  } catch (e) {
    error = String(e?.message || e);
    // Sibuk (lock target 409 / cap global 429) bukan kegagalan scan:
    // tunda maks 1 jam, JANGAN majukan interval 7/30 hari dan jangan
    // timpa verdict/skor terakhir.
    if (e?.status === 409 || e?.status === 429) {
      const retrySec = Math.min(3600, Math.max(60, Number(e.retryAfterSec) || 900));
      const updated = await deferScanSchedule({
        provider, model, kind,
        nextRunAt: new Date(Date.now() + retrySec * 1000).toISOString(),
        error,
      }).catch(() => null);
      return {
        schedule, result: null, error, deferred: true,
        latencyMs: Date.now() - started, updated,
      };
    }
  }
  const intervals = await scanIntervals();
  const days = schedule.intervalDays || (kind === "full" ? intervals.full : intervals.light);
  const updated = await updateScanScheduleAfterRun({
    provider, model, kind,
    verdict: result?.verdict || "belum-terverifikasi",
    score: typeof result?.score === "number" ? result.score : null,
    nextRunAt: nextRunIso(days),
    error,
  }).catch(() => null);
  return { schedule, result, error, latencyMs: Date.now() - started, updated };
}

/**
 * Jalankan semua jadwal yang jatuh tempo (nextRunAt <= sekarang, enabled).
 * @returns {Promise<{ran: number, results: Array}>}
 */
let dueScansRunning = false;

export async function runDueScans({ limit = MAX_SCANS_PER_TICK } = {}) {
  // Reentrancy guard: tick manual + interval bersamaan tidak
  // menggandakan scan yang sama.
  if (dueScansRunning) return { ran: 0, results: [], skipped: true };
  dueScansRunning = true;
  try {
    limit = Math.max(1, Math.min(MAX_SCANS_PER_TICK, Math.floor(Number(limit)) || MAX_SCANS_PER_TICK));
    const due = await getDueScanSchedules(new Date().toISOString(), limit).catch(() => []);
    const results = [];
    for (const s of due || []) {
      try {
        results.push(await runOneScheduledScan(s));
      } catch (e) {
        results.push({ schedule: s, result: null, error: String(e?.message || e) });
      }
    }
    return { ran: results.length, results };
  } finally {
    dueScansRunning = false;
  }
}

/** Nyalakan scheduler di server (sekali; interval di-unref supaya tidak menahan shutdown). */
export function startScanScheduler({ intervalMs = SCHEDULER_INTERVAL_MS } = {}) {
  if (schedulerTimer) return schedulerTimer;
  const tick = async () => {
    try {
      const out = await runDueScans();
      if (out.ran > 0) console.log(`[yur-scan-schedule] ${out.ran} scan berkala jalan`);
    } catch (e) {
      console.log("[yur-scan-schedule] tick gagal:", e?.message || e);
    }
  };
  schedulerTimer = setInterval(tick, intervalMs);
  if (typeof schedulerTimer.unref === "function") schedulerTimer.unref();
  // Tick pertama ditunda 5 menit supaya boot tidak langsung membebani.
  const first = setTimeout(tick, 5 * 60 * 1000);
  if (typeof first.unref === "function") first.unref();
  console.log("[yur-scan-schedule] scheduler nyala (interval 1 jam)");
  return schedulerTimer;
}
