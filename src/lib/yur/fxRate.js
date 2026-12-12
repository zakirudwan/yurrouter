// YurRouter Fase 6 — kurs USD→IDR (Fitur 7.1).
//
// - Kurs diambil dari API publik gratis (open.er-api.com, tanpa key), di-cache
//   di kv scope "yur" + memori (TTL 6 jam). Gagal fetch = pakai cache lama.
// - TIDAK PERNAH menebak kurs: bila tidak ada cache sama sekali, rate = null
//   dan tampilan rupiah jadi "—".
// - Ledger menyimpan kurs per transaksi (micro-IDR per USD + tanggal kursnya);
//   tampilan memakai kurs terbaru yang diketahui + tanggalnya.

import { yurKv } from "@/lib/db/index.js";

const FX_URL = "https://open.er-api.com/v6/latest/USD";
const FX_CACHE_KEY = "fxRateUsdIdr";
const FX_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;

let memCache = { rate: null, date: null, fetchedAt: 0 };

export async function getFxOverride(){try{const o=await yurKv.get("fxRateOverride",null);return o?.rate>0?o:null;}catch{return null;}}
export async function setFxOverride(rate){if(rate===null){await yurKv.set("fxRateOverride",null);return null;}const n=Number(rate);if(!Number.isFinite(n)||n<=0||n>1e6)throw new Error("kurs manual tidak valid");const o={rate:n,setAt:new Date().toISOString()};await yurKv.set("fxRateOverride",o);return o;}
export async function getFxRate({ refresh = false } = {}) {
  const ov=await getFxOverride(); if(ov) return {rate:ov.rate,date:ov.setAt?.slice(0,10),source:"manual",fetchedAt:Date.parse(ov.setAt)||0};
  const now = Date.now();
  if (!refresh && memCache.rate && now - memCache.fetchedAt < FX_TTL_MS) {
    return { rate: memCache.rate, date: memCache.date, source: "cache", fetchedAt: memCache.fetchedAt };
  }
  if (!refresh) {
    try {
      const cached = await yurKv.get(FX_CACHE_KEY, null);
      if (cached?.rate && now - (cached.fetchedAt || 0) < FX_TTL_MS) {
        memCache = { rate: cached.rate, date: cached.date, fetchedAt: cached.fetchedAt };
        return { rate: cached.rate, date: cached.date, source: "cache", fetchedAt: cached.fetchedAt };
      }
    } catch { /* lanjut fetch */ }
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(FX_URL, { signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new Error(`FX HTTP ${res.status}`);
    const data = await res.json();
    const rate = data?.rates?.IDR;
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) throw new Error("FX rate invalid");
    const date = typeof data?.date === "string" ? data.date : new Date().toISOString().slice(0, 10);
    const entry = { rate, date, fetchedAt: now };
    memCache = { rate, date, fetchedAt: now };
    try { await yurKv.set(FX_CACHE_KEY, entry); } catch { /* cache gagal = non-fatal */ }
    return { rate, date, source: "live", fetchedAt: now };
  } catch {
    // Gagal fetch: pakai cache lama apa pun umurnya (lebih baik daripada menebak).
    try {
      const cached = await yurKv.get(FX_CACHE_KEY, null);
      if (cached?.rate) {
        memCache = { rate: cached.rate, date: cached.date, fetchedAt: cached.fetchedAt || 0 };
        return { rate: cached.rate, date: cached.date, source: "stale-cache", fetchedAt: cached.fetchedAt || 0 };
      }
    } catch { /* tidak ada cache */ }
    if (memCache.rate) return { rate: memCache.rate, date: memCache.date, source: "stale-memory", fetchedAt: memCache.fetchedAt };
    return { rate: null, date: null, source: "unknown", fetchedAt: 0 };
  }
}

/** Rate terakhir yang diketahui, sinkron dari memori (untuk hook ledger). */
export function getFxRateSync() {
  return memCache.rate ? { rate: memCache.rate, date: memCache.date, fetchedAt: memCache.fetchedAt } : null;
}

/** Micro-IDR per USD (integer) dari rate desimal. */
export function rateToMicro(rate) {
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) return null;
  return Math.round(rate * 1_000_000);
}

/** Format rupiah locale id-ID; null/undefined -> "—" (bukan Rp 0). */
export function formatIdr(amount) {
  if (amount === null || amount === undefined || (typeof amount === "number" && !Number.isFinite(amount))) return "—";
  try {
    return new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `Rp ${Math.round(amount).toLocaleString("id-ID")}`;
  }
}

/** Format USD dengan 2-6 desimal sesuai besarnya; null -> "—". */
export function formatUsd(amount) {
  if (amount === null || amount === undefined || (typeof amount === "number" && !Number.isFinite(amount))) return "—";
  if (Math.abs(amount) >= 1) return `$${amount.toFixed(2)}`;
  if (Math.abs(amount) >= 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(6)}`;
}
