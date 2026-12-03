// YurRouter Fase 3 (kandidat 15) — fairshare: jatah pemakaian per
// client-key per bucket waktu, diadaptasi dari sistem fairshare 9RouterX
// (internal/fairshare, MIT — atribusi di NOTICE).
//
// Ledger bergulir in-memory: 12 bucket × 5 menit token yang dilayani per
// client-key; share = jumlah jendela. Cukup untuk menjawab "siapa yang
// menghabiskan pool belakangan ini" dan mengurutkan admission ke kunci
// yang paling sedikit dilayani, tanpa baca DB di hot path. Restart
// melupakan share — ini petunjuk penjadwalan, bukan ledger tagihan.
//
// Identitas kunci di-hash SHA-256 sebelum disimpan: modul ini tidak
// pernah memegang client-key mentah (pemanggil tetap sebaiknya mengirim
// hash/mask). Gerbang: flag "fairshare" (default OFF). Ter-wire
// Fase 4 lewat chatPipeline.js (per API key, default shadow).
// Modul server-only (node:crypto).

import { isEnabled } from "./featureFlags.js";
import {
  sha256Hex,
  fairshareWindowSum,
  fairshareAddSlot,
  fairshareCheckCore,
  fairshareOrderByShare,
  fairshareSnapshotOrder,
} from "./native.js";

export const FAIRSHARE_FLAG = "fairshare";

export function isFairShareEnabled(opts = {}) {
  return isEnabled(FAIRSHARE_FLAG, opts);
}

function resolveEnabled(opts) {
  if (typeof opts.enabled === "function") return opts.enabled;
  if (opts.enabled !== undefined) return () => Boolean(opts.enabled);
  return () => isFairShareEnabled(opts.flagOpts || {});
}

export const FAIRSHARE_DEFAULTS = Object.freeze({
  bucketCount: 12,
  bucketMs: 5 * 60 * 1000,
  maxKeys: 4096,
  limitTokensPerWindow: null, // null = tanpa batas keras, hanya share
});

function hashKey(clientKey) {
  // Hash unit Rust R2 (native.js); fallback JS identik.
  return sha256Hex(String(clientKey));
}

/**
 * Ledger fairshare. add() mengkredit token ke bucket berjalan;
 * share() jumlah jendela bergulir; check()/admit() menerapkan batas
 * opsional per jendela; orderByShare() mengurutkan kunci dari yang
 * paling sedikit dilayani.
 */
export function createFairShare(opts = {}) {
  const bucketCount = Number.isFinite(opts.bucketCount) && opts.bucketCount > 0
    ? Math.trunc(opts.bucketCount) : FAIRSHARE_DEFAULTS.bucketCount;
  const bucketMs = Number.isFinite(opts.bucketMs) && opts.bucketMs > 0
    ? opts.bucketMs : FAIRSHARE_DEFAULTS.bucketMs;
  const maxKeys = Number.isFinite(opts.maxKeys) && opts.maxKeys > 0
    ? Math.trunc(opts.maxKeys) : FAIRSHARE_DEFAULTS.maxKeys;
  const defaultLimit = Number.isFinite(opts.limitTokensPerWindow) && opts.limitTokensPerWindow > 0
    ? opts.limitTokensPerWindow : null;
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const enabled = resolveEnabled(opts);

  // hash -> { slots: [{epoch, tokens}], touchedAt } ; urutan Map = LRU sentuh
  const store = new Map();

  function ledgerFor(hash, t) {
    let l = store.get(hash);
    if (l) {
      store.delete(hash);
      store.set(hash, l);
      return l;
    }
    if (store.size >= maxKeys) store.delete(store.keys().next().value);
    l = {
      slots: Array.from({ length: bucketCount }, () => ({ epoch: -1, tokens: 0 })),
      touchedAt: t,
    };
    store.set(hash, l);
    return l;
  }

  function windowSum(l, t) {
    // Inti Rust R5 (native.js); fallback JS identik.
    return fairshareWindowSum(
      l.slots.map((slot) => slot.epoch),
      l.slots.map((slot) => slot.tokens),
      t,
      bucketMs,
      bucketCount,
    );
  }

  function add(clientKey, tokens) {
    if (!enabled() || !clientKey || !(tokens > 0)) return 0;
    const t = now();
    const l = ledgerFor(hashKey(clientKey), t);
    // Inti kredit Rust R5 (native.js); fallback JS identik.
    const result = fairshareAddSlot(
      l.slots.map((slot) => slot.epoch),
      l.slots.map((slot) => slot.tokens),
      t,
      bucketMs,
      bucketCount,
      tokens,
    );
    const slot = l.slots[result.slotIndex];
    slot.epoch = result.slotEpoch;
    slot.tokens = result.slotTokens;
    l.touchedAt = t;
    return result.windowSum;
  }

  function share(clientKey) {
    if (!enabled() || !clientKey) return 0;
    const l = store.get(hashKey(clientKey));
    return l ? windowSum(l, now()) : 0;
  }

  /**
   * Cek jatah tanpa mengkredit: { allowed, share, limit, remaining }.
   * Tanpa batas (limit null) selalu allowed — fairshare murni petunjuk.
   * Flag mati = fail-open.
   */
  function check(clientKey, { estimatedTokens = 0, limit = defaultLimit } = {}) {
    const current = share(clientKey);
    // Keputusan Rust R5 (native.js); fallback JS identik.
    return fairshareCheckCore(enabled(), current, estimatedTokens, limit);
  }

  /** Cek + kredit sekaligus bila diizinkan. */
  function admit(clientKey, tokens, opts2 = {}) {
    const verdict = check(clientKey, { estimatedTokens: tokens, ...opts2 });
    if (verdict.allowed && tokens > 0) add(clientKey, tokens);
    return { ...verdict, share: share(clientKey) };
  }

  /** Urutkan client-key dari share terkecil (paling sedikit dilayani). */
  function orderByShare(clientKeys) {
    const list = Array.isArray(clientKeys) ? [...clientKeys] : [];
    // Urutan Rust R5 (native.js); fallback JS identik.
    const shares = list.map((key) => share(key));
    return fairshareOrderByShare(shares).map((i) => list[i]);
  }

  /** Snapshot share per kunci (keyRef = 8 hex pertama hash, bukan kunci). */
  function snapshot() {
    const t = now();
    const rows = [...store.entries()]
      .map(([hash, l]) => ({ keyRef: hash.slice(0, 8), share: windowSum(l, t) }))
      .filter((x) => x.share > 0);
    // Urutan Rust R5 (native.js); fallback JS identik.
    return fairshareSnapshotOrder(rows.map((x) => x.share)).map((i) => rows[i]);
  }

  return {
    add, share, check, admit, orderByShare, snapshot,
    reset: () => store.clear(),
    get size() { return store.size; },
    windowMs: bucketCount * bucketMs,
  };
}

// ─── Singleton default (digerbang flag) ──────────────────────────────────

export const defaultFairShare = createFairShare();

export function fairShareAdd(clientKey, tokens) {
  return defaultFairShare.add(clientKey, tokens);
}

export function fairShareShare(clientKey) {
  return defaultFairShare.share(clientKey);
}

export function fairShareCheck(clientKey, opts) {
  return defaultFairShare.check(clientKey, opts);
}
