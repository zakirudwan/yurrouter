// XP/Level engine taken from OmniRoute cc595e50
// (src/lib/gamification/xp.ts), MIT License, Copyright (c) 2026
// Cheaper Inference - Created by Diego Souza https://github.com/diegosouzapw
// — see LICENSE-OMNIROUTE. Type annotations stripped for YurRouter's
// JavaScript codebase; curve, titles, tiers, and rewards are OmniRoute's
// original system. Wired by gamification.js (poin -> level).
//
/**
 * XP/Level Engine for OmniRoute Gamification
 *
 * Pure functions for XP calculations, level progression, and reward definitions.
 * No side effects or DB calls — all stateful logic lives in the persistence layer.
 */

import {
  xpForLevel as nativeXpForLevel,
  cumulativeXpForLevel as nativeCumulativeXpForLevel,
  calculateLevel as nativeCalculateLevel,
  xpToNextLevel as nativeXpToNextLevel,
  getLevelTitle as nativeGetLevelTitle,
  getLevelTier as nativeGetLevelTier,
} from "./native.js";

// ─── XP Curve ────────────────────────────────────────────────────────────────

/**
 * XP required for a specific level (delta, not cumulative).
 * Polynomial curve: `xp_for_level(n) = floor(100 * n^1.5)`
 *
 * @param level - Target level (must be >= 1)
 * @returns XP needed to gain this level (0 for level 1)
 *
 * @example
 * xpForLevel(1)  // 0
 * xpForLevel(10) // 3162
 * xpForLevel(50) // 35355
 */
export function xpForLevel(level) {
  // Unit Rust R5 (native.js); fallback JS identik.
  return nativeXpForLevel(level);
}

/**
 * Cumulative XP required to reach a given level (sum of all prior level deltas).
 *
 * @param level - Target level (must be >= 1)
 * @returns Total XP accumulated by that level
 *
 * @example
 * cumulativeXpForLevel(1)  // 0
 * cumulativeXpForLevel(10) // sum of xpForLevel(2..10)
 */
export function cumulativeXpForLevel(level) {
  // Unit Rust R5 (native.js); fallback JS identik.
  return nativeCumulativeXpForLevel(level);
}

/**
 * Calculate the exact level from total XP.
 *
 * The inverse cumulative curve supplies a fast initial estimate. The result is
 * then reconciled against the exact floored thresholds from `xpForLevel`.
 *
 * @param totalXp - Total accumulated XP
 * @returns Current level (minimum 1)
 *
 * @example
 * calculateLevel(0)      // 1
 * calculateLevel(cumulativeXpForLevel(10)) // 10
 */
export function calculateLevel(totalXp) {
  // Unit Rust R5 (native.js); fallback JS identik.
  return nativeCalculateLevel(totalXp);
}

/**
 * Get XP needed to reach the next level from the current total XP.
 * Non-finite totals start at zero; positive totals share calculateLevel's safe
 * integer cap. Finite negative totals retain their existing XP debt.
 *
 * @param totalXp - Current total XP
 * @returns Remaining XP until next level-up
 *
 * @example
 * xpToNextLevel(0)    // XP needed to reach level 2
 * xpToNextLevel(5000) // XP needed from 5000 to next level
 */
export function xpToNextLevel(totalXp) {
  // Unit Rust R5 (native.js); fallback JS identik.
  return nativeXpToNextLevel(totalXp);
}

// ─── Level Titles & Tiers ────────────────────────────────────────────────────

/**
 * Get a human-readable title for a given level.
 *
 * @param level - Current level
 * @returns Level title string
 *
 * @example
 * getLevelTitle(5)   // "Beginner"
 * getLevelTitle(15)  // "Explorer"
 * getLevelTitle(30)  // "Expert"
 * getLevelTitle(60)  // "Master"
 * getLevelTitle(80)  // "Legend"
 */
export function getLevelTitle(level) {
  // Unit Rust R5 (native.js); fallback JS identik.
  return nativeGetLevelTitle(level);
}

/**
 * Get the badge tier for a given level.
 *
 * @param level - Current level
 * @returns Tier identifier suitable for badge display
 *
 * @example
 * getLevelTier(5)   // "bronze"
 * getLevelTier(20)  // "silver"
 * getLevelTier(40)  // "gold"
 * getLevelTier(60)  // "platinum"
 * getLevelTier(90)  // "diamond"
 */
export function getLevelTier(level) {
  // Unit Rust R5 (native.js); fallback JS identik.
  return nativeGetLevelTier(level);
}

// ─── XP Rewards ──────────────────────────────────────────────────────────────

/** Base XP rewards for each gamified action. */
export const XP_REWARDS = {
  /** Per API request routed through OmniRoute */
  request: 1,
  /** Switching to a different provider */
  provider_switch: 5,
  /** Switching to a different model */
  model_switch: 3,
  /** Creating a new combo */
  combo_create: 10,
  /** Using a combo for a request */
  combo_use: 2,
  /** Per 1 000 tokens shared with another user */
  token_share: 1,
  /** Redeeming an invite code */
  invite_redeem: 50,
  /** Daily active usage (once per day) */
  daily_login: 5,
  /** Per consecutive streak day (multiplied by streak length) */
  streak_bonus: 2,
  /** Unlocking a badge */
  badge_unlock: 10,
};

