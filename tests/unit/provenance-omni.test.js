// Provenance: kode/sistem asli OmniRoute cc595e50 (MIT) yang menggantikan
// tiruan-bikin-ulang — backupCodes, XP gamifikasi, tally test-all,
// klasifikasi health. Nilai acuan dari dokumentasi/contoh sumber OmniRoute.

import { describe, expect, it } from "vitest";
import {
  BACKUP_CODE_ALPHABET,
  generateBackupCode,
} from "@/lib/auth/backupCodes";
import {
  xpForLevel,
  cumulativeXpForLevel,
  calculateLevel,
  xpToNextLevel,
  getLevelTitle,
  getLevelTier,
  XP_REWARDS,
} from "@/lib/yur/gamificationXp.js";
import { buildGamificationData } from "@/lib/yur/gamification.js";
import {
  createTestAllTally,
  recordTestAllOutcome,
  testAllResultsText,
  testAllSummaryMessages,
} from "@/shared/utils/testAllSummary";
import { classifyModelHealth } from "@/lib/yur/healthCollector.js";

describe("backupCodes asli OmniRoute", () => {
  it("alfabet 30 karakter tanpa 0/O/1/I/L/U", () => {
    expect(BACKUP_CODE_ALPHABET).toBe("ABCDEFGHJKMNPQRSTVWXYZ23456789");
    expect(BACKUP_CODE_ALPHABET).toHaveLength(30);
    for (let i = 0; i < 50; i += 1) {
      expect(generateBackupCode()).toMatch(
        /^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{5}-[ABCDEFGHJKMNPQRSTVWXYZ23456789]{5}$/
      );
    }
  });
});

describe("XP engine asli OmniRoute (gamification/xp.ts)", () => {
  it("kurva polinomial floor(100 * n^1.5)", () => {
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(10)).toBe(3162);
    expect(xpForLevel(50)).toBe(35355);
    expect(cumulativeXpForLevel(1)).toBe(0);
    expect(calculateLevel(0)).toBe(1);
    expect(calculateLevel(cumulativeXpForLevel(10))).toBe(10);
    expect(xpToNextLevel(0)).toBe(xpForLevel(2));
  });

  it("title/tier/rewards sesuai sumber", () => {
    expect(getLevelTitle(5)).toBe("Beginner");
    expect(getLevelTitle(15)).toBe("Explorer");
    expect(getLevelTitle(30)).toBe("Expert");
    expect(getLevelTitle(60)).toBe("Master");
    expect(getLevelTitle(80)).toBe("Legend");
    expect(getLevelTier(5)).toBe("bronze");
    expect(getLevelTier(90)).toBe("diamond");
    expect(XP_REWARDS.request).toBe(1);
    expect(XP_REWARDS.combo_create).toBe(10);
  });

  it("buildGamificationData menyertakan level dari poin", () => {
    const data = buildGamificationData({ stats: {}, combos: [], modelStats: [] });
    expect(data.level.level).toBe(1);
    expect(data.level.title).toBe("Beginner");
    expect(data.level.xp).toBe(data.poin);
  });
});

describe("tally test-all asli OmniRoute (providerPageHelpers.ts)", () => {
  it("recordTestAllOutcome: skipped bukan ok/error, skipReason pertama", () => {
    const tally = createTestAllTally();
    recordTestAllOutcome(tally, { status: "ok" });
    recordTestAllOutcome(tally, { status: "error" });
    recordTestAllOutcome(tally, { status: "error", skipped: true }, "web-session");
    recordTestAllOutcome(tally, { status: "error", skipped: true }, "lainnya");
    expect(tally).toMatchObject({ ok: 1, error: 1, skipped: 2, skipReason: "web-session" });
  });

  it("testAllSummaryMessages: template {ok} of {total} + skipReason", () => {
    expect(testAllResultsText(null, 3, 5)).toBe("3 of 5 models working");
    const tally = { ok: 3, error: 2, skipped: 1, skipReason: "web-session" };
    expect(testAllSummaryMessages(null, tally)).toEqual([
      "3 of 5 models working",
      "web-session",
    ]);
    const onlySkipped = { ok: 0, error: 0, skipped: 2, skipReason: "web-session" };
    expect(testAllSummaryMessages(null, onlySkipped)).toEqual(["web-session"]);
  });
});

describe("klasifikasi health asli OmniRoute (providerHealthMatrix.ts)", () => {
  it("locked > idle > error > degraded (<95%) > healthy", () => {
    expect(classifyModelHealth({ requests: 10, successes: 10 }, true)).toBe("locked");
    expect(classifyModelHealth({ requests: 0 })).toBe("idle");
    expect(classifyModelHealth({ requests: 10, successes: 10, lastStatus: 503 })).toBe("error");
    expect(classifyModelHealth({ requests: 10, successes: 10, lastStatus: "error" })).toBe("error");
    expect(classifyModelHealth({ requests: 100, successes: 94, lastStatus: 200 })).toBe("degraded");
    expect(classifyModelHealth({ requests: 100, successes: 95, lastStatus: 200 })).toBe("healthy");
  });
});
