// YurRouter Fase 3 (item 20) — Web Executors: pool sesi executor web,
// port perilaku 9RouterX internal/webexec (MIT). Flag `webExecutors`
// default OFF.
//
// Sama seperti sumbernya, pool ini murni PEMBUKUAN sesi: tidak ada browser
// di belakang slot. Yang nyata: batas sesi bersamaan, idle TTL, cooldown
// provider setelah validasi gagal, rate limit per akun, health-check
// lewat validateFn suntikan, snapshot status. Executor provider-nya
// sendiri (yang benar-benar memanggil situs web) ada di webCookie.js
// sebagai executor generik; modul ini tidak membawa executor per-situs.
// WIRING (2 Des 2026): pool ter-wire ke chatPipeline.js (flag
// `webExecutors` + opt-in combo pipeline.webExecutors): slot diambil
// sebelum dispatch, dilepas sesudahnya, pool penuh = target 503.

import { isEnabled } from "./featureFlags.js";

export function webExecutorsEnabled(opts = {}) {
  if (typeof opts.enabled === "boolean") return opts.enabled;
  return isEnabled("webExecutors", opts);
}

export const WEB_EXECUTOR_DEFAULTS = Object.freeze({
  maxSessions: 16,
  idleTtlMs: 10 * 60 * 1000,
  cooldownMs: 15 * 60 * 1000,
  maxReqPerMin: 0, // 0 = tanpa batas
});

export class WebExecutorRateLimiter {
  constructor(maxPerMin = 0, windowMs = 60 * 1000) {
    this.max = maxPerMin;
    this.windowMs = windowMs;
    this.hits = new Map();
  }
  #window(accountId, now) {
    const list = (this.hits.get(accountId) || []).filter((t) => now - t < this.windowMs);
    this.hits.set(accountId, list);
    return list;
  }
  allow(accountId, now = Date.now()) {
    if (this.max <= 0) return true;
    const list = this.#window(accountId, now);
    if (list.length >= this.max) return false;
    list.push(now);
    return true;
  }
  remaining(accountId, now = Date.now()) {
    if (this.max <= 0) return Infinity;
    return Math.max(0, this.max - this.#window(accountId, now).length);
  }
  reset(accountId) { this.hits.delete(accountId); }
}

export class WebExecutorPool {
  constructor(opts = {}) {
    this.maxSessions = opts.maxSessions ?? WEB_EXECUTOR_DEFAULTS.maxSessions;
    this.idleTtlMs = opts.idleTtlMs ?? WEB_EXECUTOR_DEFAULTS.idleTtlMs;
    this.cooldownMs = opts.cooldownMs ?? WEB_EXECUTOR_DEFAULTS.cooldownMs;
    this.now = opts.now || (() => Date.now());
    this.enabledOverride = typeof opts.enabled === "boolean" ? opts.enabled : undefined;
    this.slots = new Map();
    this.cooldowns = new Map();
    this.limiter = new WebExecutorRateLimiter(opts.maxReqPerMin ?? WEB_EXECUTOR_DEFAULTS.maxReqPerMin);
  }
  #key(provider, accountId) { return `${provider}\n${accountId || "default"}`; }
  #enabled() {
    return this.enabledOverride !== undefined
      ? this.enabledOverride
      : webExecutorsEnabled();
  }
  sweepIdle() {
    const now = this.now();
    for (const [key, s] of this.slots) {
      if (s.inUse === 0 && now - s.lastUsed > this.idleTtlMs) this.slots.delete(key);
    }
  }
  cooldownActive(provider) {
    const until = this.cooldowns.get(provider);
    return !!until && this.now() < until;
  }
  /**
   * Ambil slot sesi. Hasil berkode, bukan throw:
   * {ok:true, slot} | {ok:false, code:"flag-off"|"cooldown"|"rate-limited"|"pool-full"}
   */
  acquire(provider, accountId) {
    if (!this.#enabled()) return { ok: false, code: "flag-off" };
    this.sweepIdle();
    if (this.cooldownActive(provider)) return { ok: false, code: "cooldown" };
    const key = this.#key(provider, accountId);
    let s = this.slots.get(key);
    if (!s) {
      if (this.slots.size >= this.maxSessions) return { ok: false, code: "pool-full" };
      s = { provider, accountId: accountId || "default", inUse: 0, lastUsed: this.now(), lastCheckAt: 0, checkOk: null };
      this.slots.set(key, s);
    }
    if (!this.limiter.allow(s.accountId, this.now())) {
      return { ok: false, code: "rate-limited" };
    }
    s.inUse++;
    s.lastUsed = this.now();
    return { ok: true, slot: { provider: s.provider, accountId: s.accountId, acquiredAt: this.now() } };
  }
  release(slot) {
    if (!slot) return false;
    const s = this.slots.get(this.#key(slot.provider, slot.accountId));
    if (!s) return false;
    s.inUse = Math.max(0, s.inUse - 1);
    s.lastUsed = this.now();
    return true;
  }
  /** Validasi sesi lewat validateFn(provider, accountId); gagal = cooldown. */
  async healthCheck(provider, accountId, validateFn) {
    if (!this.#enabled()) return { ok: false, code: "flag-off" };
    const key = this.#key(provider, accountId);
    let s = this.slots.get(key);
    if (!s) {
      s = { provider, accountId: accountId || "default", inUse: 0, lastUsed: this.now(), lastCheckAt: 0, checkOk: null };
      this.slots.set(key, s);
    }
    try {
      await validateFn(provider, s.accountId);
      s.checkOk = true;
      s.lastCheckAt = this.now();
      this.cooldowns.delete(provider);
      return { ok: true };
    } catch (error) {
      s.checkOk = false;
      s.lastCheckAt = this.now();
      this.cooldowns.set(provider, this.now() + this.cooldownMs);
      return { ok: false, code: "validation-failed", error: String(error?.message || error) };
    }
  }
  snapshot(provider) {
    this.sweepIdle();
    const sessions = [...this.slots.values()]
      .filter((s) => !provider || s.provider === provider)
      .map((s) => ({
        provider: s.provider, accountId: s.accountId, inUse: s.inUse,
        lastUsed: s.lastUsed, lastCheckAt: s.lastCheckAt, checkOk: s.checkOk,
      }));
    return {
      enabled: this.#enabled(),
      maxSessions: this.maxSessions,
      activeSessions: sessions.length,
      cooldowns: [...this.cooldowns.entries()]
        .filter(([, until]) => this.now() < until)
        .map(([p, until]) => ({ provider: p, until })),
      sessions,
    };
  }
}

export const defaultWebExecutorPool = new WebExecutorPool();
