// Parity fixture: parser kuota Svelte (svelte-dashboard/src/lib/quota.js)
// vs parser legacy (ProviderLimits/utils.js parseQuotaData) untuk semua
// cabang provider, plus wiring profile Svelte (impor DB plaintext +
// bahasa) terhadap sistem legacy yang sama.
//
// Catatan sort: legacy mengurutkan hasil menurut urutan model registry
// (getModelsByProviderId) yang tidak bisa diimpor ke build Svelte.
// Fixture di sini memakai kunci kuota label bucket seperti service
// usage asli (session/weekly/nama bucket — bukan id model), sehingga
// sort legacy mempertahankan urutan sisip; antigravity (rank
// direplikasi) dan claude (CLAUDE_QUOTA_ORDER) tetap terverifikasi.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  calculatePercentage as legacyCalculatePercentage,
  getRemainingPercentage as legacyGetRemainingPercentage,
  parseQuotaData as legacyParseQuotaData,
} from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";
import {
  calculatePercentage,
  getRemainingPercentage,
  parseQuotaData,
} from "../../svelte-dashboard/src/lib/quota.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const RESET = "2026-12-03T00:00:00.000Z";

const FIXTURES = [
  ["github", { quotas: {
    premium_requests: { used: 120, total: 300, resetAt: RESET },
    chat: { used: 0, total: 0 },
  } }],
  ["antigravity", { quotas: {
    gemini_session: { displayName: "Gemini Session", used: 10, total: 100, remainingPercentage: 90, resetAt: RESET },
    gemini_weekly: { displayName: "Gemini Weekly", used: 40, total: 100, remainingPercentage: 60, resetAt: RESET },
    gemini_argon_session: { displayName: "Argon Session", used: 5, total: 100, remainingPercentage: 95, resetAt: RESET },
    claude_gpt_session: { displayName: "Claude & GPT Session", used: 70, total: 100, remainingPercentage: 30, resetAt: RESET },
    claude_gpt_weekly: { displayName: "Claude & GPT Weekly", used: 80, total: 100, remainingPercentage: 20, resetAt: RESET },
    "gemini-3.1-flash-image": { used: 2, total: 10, remainingPercentage: 80, resetAt: RESET },
    "gpt-oss-120b-medium": { used: 1, total: 100, remainingPercentage: 99, resetAt: RESET },
  } }],
  ["antigravity", { quotas: {
    "gemini-3.8-flash-high": { used: 30, total: 100, remainingPercentage: 70, resetAt: RESET },
    "gemini-3.1-pro-high": { used: 60, total: 100, remainingPercentage: 40, resetAt: RESET },
    "claude-sonnet-4-6": { used: 10, total: 100, remainingPercentage: 90, resetAt: RESET },
    "gpt-oss-120b-medium": { used: 1, total: 100, remainingPercentage: 99, resetAt: RESET },
  } }],
  ["codex", { quotas: {
    session: { used: 25, total: 100, remaining: 75, resetAt: RESET },
    weekly: { used: 50, total: 100, remaining: 50, resetAt: RESET },
    spark_session: { used: 1, total: 10, remaining: 90, resetAt: RESET },
    spark_weekly: { used: 2, total: 10, remaining: 80, resetAt: RESET },
    review_session: { used: 3, total: 10, remaining: 70, resetAt: RESET },
    review_weekly: { used: 4, total: 10, remaining: 60, resetAt: RESET },
    other_window: { used: 5, total: 10, resetAt: RESET },
  } }],
  ["kiro", { quotas: {
    credits: { used: 12.5, total: 50, resetAt: RESET },
  } }],
  ["qoder", { quotas: {
    user: { total: 0, used: 0, remaining: 0, unit: "credits", resetAt: RESET },
    organization: { total: 1000, used: 250, remaining: 750, unit: "credits", resetAt: RESET },
    addOn: { total: 348, used: 0, remaining: 348, unit: "credits", neverExpires: true, detailUrl: "https://qoder.example/usage" },
  } }],
  ["qoder-cn", { quotas: {
    user: { total: 200, used: 200, remaining: 0, unit: "credits", resetAt: RESET },
  } }],
  ["claude", { message: "Rate limited" }],
  ["claude", { quotas: {
    "weekly sonnet (7d)": { used: 10, total: 100, resetAt: RESET },
    "session (5h)": { used: 30, total: 100, remaining: 70, remainingPercentage: 70, resetAt: RESET },
    "weekly (7d)": { used: 40, total: 100, resetAt: RESET },
    "weekly opus (7d)": { used: 5, total: 100, resetAt: RESET },
    "weekly fable (7d)": { used: 1, total: 100, resetAt: RESET },
  } }],
  ["vercel-ai-gateway", { quotas: {
    "Remaining (USD)": { used: 4.5, total: 100, remainingPercentage: 95.5, resetAt: RESET },
  } }],
  ["codebuddy-cn", { quotas: {
    Monthly: { used: 10, total: 100, resetAt: RESET },
    "Bonus Pack 1": { used: 0, total: 50, resetAt: RESET, recurring: false },
  } }],
  ["codebuddy-intl", { quotas: {
    Weekly: { used: 90, total: 100, resetAt: RESET, recurring: true },
    "Bonus Pack 1": { used: 50, total: 50, resetAt: RESET, recurring: false },
  } }],
  ["grok-cli", { quotas: {
    "On-demand": { used: 20, total: 100, remainingPercentage: 80, resetAt: RESET },
    Prepaid: { used: 0, total: 25, remainingPercentage: 100 },
  } }],
  ["kimi", { quotas: {
    Weekly: { used: 60, total: 100, remainingPercentage: 40, resetAt: RESET },
    Ratelimit: { used: 5, total: 100, remainingPercentage: 95, resetAt: RESET },
  } }],
  ["deepseek", { quotas: {
    "Balance (CNY)": { used: 0, total: 88.5, remainingPercentage: 100 },
    "Balance (USD)": { used: 0, total: 12.25, remainingPercentage: 100, isCreditBalance: true, currency: "USD" },
    Wallet: { used: 0, total: 3, remainingPercentage: 100, isCreditBalance: false },
  } }],
  ["cursor", { quotas: {
    "Plan (USD)": { used: 1500, total: 2000, remainingPercentage: 25, resetAt: RESET },
    "Auto models (%)": { used: 30, total: 100, remainingPercentage: 70, resetAt: RESET },
  } }],
  ["groq", { quotas: {
    "Requests (day)": { used: 100, total: 1000, resetAt: RESET },
    "Tokens (minute)": { used: 500, total: 6000, resetAt: RESET },
  } }],
  ["ollama", { quotas: {
    "Session (5h)": { used: 10, total: 100, remainingPercentage: 90, resetAt: RESET },
    Balance: { used: 0, total: 5, remainingPercentage: 100, isCreditBalance: true, currency: "USD", unit: "USD", unlimited: false },
    Unlimited: { used: 999, total: 0, remainingPercentage: 100, unlimited: true },
  } }],
  ["clinepass", { quotas: {
    "5-hour": { used: 45, total: 100, remainingPercentage: 55, resetAt: RESET },
    Weekly: { used: 10, total: 100, remainingPercentage: 90, resetAt: RESET },
    Monthly: { used: 5, total: 100, remainingPercentage: 95, resetAt: RESET },
  } }],
  ["zed", { quotas: {
    "Edit predictions": { used: 100, total: 0, remainingPercentage: 100, unlimited: true },
    model_requests: { used: 20, total: 50, remainingPercentage: 60, resetAt: RESET },
  } }],
  ["minimax-code", { quotas: {
    Credits: { used: 0, total: 42.5, remaining: 42.5, remainingPercentage: 100, isCreditBalance: true, currency: "USD", message: null },
    "M Plan (5h)": { used: 70, total: 100, remaining: 30, remainingPercentage: 30, resetAt: RESET },
  } }],
  ["minimax-code-global", { quotas: {
    Credits: { used: 0, total: 10, remainingPercentage: 100, isCreditBalance: true, currency: "USD" },
  } }],
  ["opendesign-go", { quotas: {
    wallet: { name: "Wallet (USD)", used: 2, total: 20, remainingPercentage: 90, unit: "USD", unlimited: false, windowStart: RESET },
    window: { used: 50, total: 100, remainingPercentage: 50, resetAt: RESET },
  } }],
  ["deeprelay", { quotas: {
    "Spend (30d)": { used: 8, total: 50, remainingPercentage: 84, unit: "USD", windowStart: RESET },
  } }],
  ["synthetic", { quotas: {
    Subscription: { used: 0, total: 0, remainingPercentage: 100, unlimited: true },
  } }],
  // Fallback generik provider tak dikenal (commandcode dsb.)
  ["commandcode", { quotas: {
    "Session (5h)": { name: "5-hour limit", used: 30, total: 100, percentage: 30, percentageIsUsed: true, resetAt: RESET },
    Empty: { used: 0, total: 0, percentage: 0, colorPercentage: 0, emptyMessage: "No usage yet" },
  } }],
  ["unknown-provider", { quotas: {
    Bucket: { used: 1, total: 4, percentage: 75, resetAt: RESET },
  } }],
  // Edge cases
  ["codex", null],
  ["codex", {}],
  ["claude", {}],
  ["github", { quotas: {} }],
  [null, { quotas: { a: { used: 1, total: 2 } } }],
];

describe("parseQuotaData Svelte == legacy (fixture semua provider)", () => {
  it.each(FIXTURES.map(([provider, data], i) => [i, provider, data]))(
    "fixture #%i provider=%s",
    (_i, provider, data) => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const clone = () => (data == null ? data : structuredClone(data));
        expect(parseQuotaData(provider, clone())).toEqual(
          legacyParseQuotaData(provider, clone())
        );
      } finally {
        spy.mockRestore();
      }
    }
  );

  it("data rusak (quota null) -> [] sama seperti legacy", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const broken = { quotas: { session: null } };
      expect(parseQuotaData("codex", structuredClone(broken))).toEqual(
        legacyParseQuotaData("codex", structuredClone(broken))
      );
      expect(parseQuotaData("codex", structuredClone(broken))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("calculatePercentage + getRemainingPercentage sama seperti legacy", () => {
    for (const [used, total] of [[0, 100], [25, 100], [100, 100], [150, 100], [5, 0], [null, 100], [10, null]]) {
      expect(calculatePercentage(used, total)).toBe(legacyCalculatePercentage(used, total));
    }
    const rows = [
      { percentage: 30, percentageIsUsed: true },
      { percentage: 80 },
      { remaining: 42.4 },
      { remainingPercentage: 33.6 },
      { used: 25, total: 100 },
      { used: 0, total: 0 },
      {},
      null,
    ];
    for (const row of rows) {
      expect(getRemainingPercentage(row)).toBe(legacyGetRemainingPercentage(row));
    }
  });
});

describe("profile Svelte: impor DB plaintext + bahasa (sistem legacy)", () => {
  const profileDb = readFileSync(
    path.join(REPO, "svelte-dashboard/src/lib/components/ProfileSsoAlertDb.svelte"),
    "utf8"
  );
  const profilePage = readFileSync(
    path.join(REPO, "svelte-dashboard/src/routes/profile/+page.svelte"),
    "utf8"
  );

  it("impor DB: file -> modal kata sandi -> POST /api/settings/database {…payload, password}", () => {
    expect(profileDb).toContain('accept="application/json,.json"');
    expect(profileDb).toContain("pendingImportFile = file");
    expect(profileDb).toContain('dbMode = "import"');
    expect(profileDb).toContain('fetch("/api/settings/database", {');
    expect(profileDb).toContain('method: "POST"');
    expect(profileDb).toContain("JSON.stringify({ ...payload, password })");
    expect(profileDb).toContain('"Database imported successfully"');
    expect(profileDb).toContain('"Failed to import database"');
    expect(profileDb).toContain('"Invalid backup file"');
    // Ekspor tetap header kata sandi legacy.
    expect(profileDb).toContain('"x-9r-password": password');
    expect(profileDb).toContain('"Database backup downloaded"');
  });

  it("bahasa: cookie locale en/id + POST /api/locale seperti LanguageSwitcher legacy", () => {
    expect(profilePage).toContain('const LOCALES = ["en", "id"]');
    expect(profilePage).toContain('const LOCALE_COOKIE = "locale"');
    expect(profilePage).toContain("getLocaleFromCookie()");
    expect(profilePage).toContain('fetch("/api/locale", {');
    expect(profilePage).toContain("JSON.stringify({ locale: nextLocale })");
    expect(profilePage).toContain('"English"');
    expect(profilePage).toContain('"Indonesia"');
    expect(profilePage).not.toContain("Impor database plaintext dan bahasa masih diatur");
  });
});
