// Kuota v2 — port dari dashboard legacy (atribusi sumber):
// - Parser antigravity: cabang "antigravity" parseQuotaData di
//   src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js
//   (ringkasan keluarga Gemini/Argon/Claude&GPT, dedup weekly/session,
//   GPT-OSS ikut pool Claude&GPT bila ringkasan ada). Legacy mengurutkan
//   hasil menurut urutan model registry antigravity
//   (open-sse/providers/registry/antigravity.js) lewat
//   getModelsByProviderId; katalog itu tidak bisa diimpor ke build Svelte
//   (bare specifier open-sse tanpa alias), jadi urutan relatif baris yang
//   bisa dihasilkan parser direplikasi di antigravityRowRank.
// - Visibilitas baris: getQuotaVisibilityKey/trimHiddenQuotaKeys/
//   filterQuotasByVisibility/getHiddenQuotaRows dari utils.js yang sama.
// - Jadwal auto-ping: getLocalTimezone/PING_SCHEDULE_DEFAULTS/parseAnchor/
//   maxSlotsPerDay/normalizePingSchedule/getScheduleSlotLabels dari
//   src/shared/services/quotaPingSchedule.js (sistem yang sama yang
//   dijalankan scheduler server quotaAutoPing.js).


// Urutan relatif setara sort legacy (indeks registry antigravity):
// sesi Argon (anchor gemini-4-argon-high) < sesi Gemini
// (gemini-3.8-flash-high) < sesi Claude (claude-sonnet-4-6) <
// model lain terdaftar (gpt-oss-120b-medium) < model image
// (gemini-3.1-flash-image) < baris weekly/kunci tak dikenal (999,
// urutan sisip dipertahankan sort stabil).
function antigravityRowRank(quota) {
  const key = quota.modelKey || quota.name || "";
  if (key === "gemini_argon" || key === "gemini_argon_session") return 0;
  if (key === "gemini" || key === "gemini_session") return 1;
  if (key === "claude" || key === "claude_gpt_session") return 2;
  if (key.startsWith("gpt-oss")) return 3;
  if (key.includes("image")) return 4;
  return 5;
}

/**
 * Parse kuota antigravity jadi baris ternormalisasi
 * { name, modelKey, used, total, resetAt, remainingPercentage } —
 * sama persis cabang antigravity parseQuotaData legacy.
 */
export function parseAntigravityQuotas(data) {
  if (!data || typeof data !== "object") return [];
  const normalizedQuotas = [];
  try {
    if (data.quotas) {
      const entries = Object.entries(data.quotas);
      const weeklyKeys = new Set(["gemini_weekly", "claude_gpt_weekly", "gemini_argon_weekly"]);
      const sessionKeys = new Set(["gemini_session", "claude_gpt_session", "gemini_argon_session"]);
      const summaryKeys = new Set([...weeklyKeys, ...sessionKeys]);
      const argonModels = entries.filter(([k]) => k.startsWith("gemini-") && k.includes("argon"));
      const geminiModels = entries.filter(([k]) => k.startsWith("gemini-") && !k.includes("image") && !k.includes("argon"));
      const claudeModels = entries.filter(([k]) => k.startsWith("claude-"));
      const imageModels = entries.filter(([k]) => k.includes("image"));
      const summaryModels = entries.filter(([k]) => summaryKeys.has(k));
      const otherModels = entries.filter(([k]) => !k.startsWith("gemini-") && !k.startsWith("claude-") && !k.includes("image") && !summaryKeys.has(k));

      // Summary keys from retrieveUserQuotaSummary
      const hasGeminiWeekly = Boolean(data.quotas.gemini_weekly);
      const hasGeminiSession = Boolean(data.quotas.gemini_session);
      const hasArgonWeekly = Boolean(data.quotas.gemini_argon_weekly);
      const hasArgonSession = Boolean(data.quotas.gemini_argon_session);
      const hasClaudeWeekly = Boolean(data.quotas.claude_gpt_weekly);
      const hasClaudeSession = Boolean(data.quotas.claude_gpt_session);

      // 1. Gemini Family (Flash / Pro):
      if (hasGeminiSession) {
        summaryModels.filter(([k]) => k === "gemini_session").forEach(([modelKey, quota]) => {
          normalizedQuotas.push({
            name: quota.displayName || modelKey,
            modelKey,
            used: quota.used || 0,
            total: quota.total || 0,
            resetAt: quota.resetAt || null,
            remainingPercentage: quota.remainingPercentage,
          });
        });
      } else if (geminiModels.length > 0) {
        const rep = geminiModels.reduce((min, cur) =>
          (cur[1].remainingPercentage ?? 100) < (min[1].remainingPercentage ?? 100) ? cur : min
        )[1];
        // Only show synthesized Gemini row if its resetAt differs from weekly (i.e. it represents a separate 5h window)
        const weeklyResetAt = data.quotas.gemini_weekly?.resetAt;
        const isDuplicateOfWeekly = hasGeminiWeekly && rep.resetAt === weeklyResetAt && (rep.remainingPercentage ?? 0) === 0;

        if (!isDuplicateOfWeekly) {
          normalizedQuotas.push({
            name: "Gemini (Flash / Pro)",
            modelKey: "gemini",
            used: rep.used || 0,
            total: rep.total || 0,
            resetAt: rep.resetAt || null,
            remainingPercentage: rep.remainingPercentage,
          });
        }
      }

      // Show Gemini weekly row if present
      if (hasGeminiWeekly) {
        summaryModels.filter(([k]) => k === "gemini_weekly").forEach(([modelKey, quota]) => {
          normalizedQuotas.push({
            name: quota.displayName || modelKey,
            modelKey,
            used: quota.used || 0,
            total: quota.total || 0,
            resetAt: quota.resetAt || null,
            remainingPercentage: quota.remainingPercentage,
          });
        });
      }

      // 1b. Gemini 4 Argon Family (separate quota bucket on Pro plans):
      if (hasArgonSession) {
        summaryModels.filter(([k]) => k === "gemini_argon_session").forEach(([modelKey, quota]) => {
          normalizedQuotas.push({
            name: quota.displayName || modelKey,
            modelKey,
            used: quota.used || 0,
            total: quota.total || 0,
            resetAt: quota.resetAt || null,
            remainingPercentage: quota.remainingPercentage,
          });
        });
      } else if (!hasArgonWeekly && argonModels.length > 0) {
        const rep = argonModels.reduce((min, cur) =>
          (cur[1].remainingPercentage ?? 100) < (min[1].remainingPercentage ?? 100) ? cur : min
        )[1];
        const geminiSessionResetAt = data.quotas.gemini_session?.resetAt;
        const geminiWeeklyResetAt = data.quotas.gemini_weekly?.resetAt;
        const sharesMainGeminiPool =
          (hasGeminiSession && rep.resetAt === geminiSessionResetAt && rep.remainingPercentage === data.quotas.gemini_session?.remainingPercentage) ||
          (hasGeminiWeekly && rep.resetAt === geminiWeeklyResetAt && rep.remainingPercentage === data.quotas.gemini_weekly?.remainingPercentage);

        if (!sharesMainGeminiPool) {
          normalizedQuotas.push({
            name: "Gemini 4 Argon",
            modelKey: "gemini_argon",
            used: rep.used || 0,
            total: rep.total || 0,
            resetAt: rep.resetAt || null,
            remainingPercentage: rep.remainingPercentage,
          });
        }
      }

      if (hasArgonWeekly) {
        summaryModels.filter(([k]) => k === "gemini_argon_weekly").forEach(([modelKey, quota]) => {
          normalizedQuotas.push({
            name: quota.displayName || modelKey,
            modelKey,
            used: quota.used || 0,
            total: quota.total || 0,
            resetAt: quota.resetAt || null,
            remainingPercentage: quota.remainingPercentage,
          });
        });
      }

      // 2. Claude & GPT Family:
      if (hasClaudeSession) {
        summaryModels.filter(([k]) => k === "claude_gpt_session").forEach(([modelKey, quota]) => {
          normalizedQuotas.push({
            name: quota.displayName || modelKey,
            modelKey,
            used: quota.used || 0,
            total: quota.total || 0,
            resetAt: quota.resetAt || null,
            remainingPercentage: quota.remainingPercentage,
          });
        });
      } else if (claudeModels.length > 0) {
        const rep = claudeModels.reduce((min, cur) =>
          (cur[1].remainingPercentage ?? 100) < (min[1].remainingPercentage ?? 100) ? cur : min
        )[1];
        const weeklyResetAt = data.quotas.claude_gpt_weekly?.resetAt;
        const isDuplicateOfWeekly = hasClaudeWeekly && rep.resetAt === weeklyResetAt && (rep.remainingPercentage ?? 0) === 0;

        if (!isDuplicateOfWeekly) {
          normalizedQuotas.push({
            name: "Claude (Sonnet / Opus)",
            modelKey: "claude",
            used: rep.used || 0,
            total: rep.total || 0,
            resetAt: rep.resetAt || null,
            remainingPercentage: rep.remainingPercentage,
          });
        }
      }

      // Show Claude & GPT weekly row if present
      if (hasClaudeWeekly) {
        summaryModels.filter(([k]) => k === "claude_gpt_weekly").forEach(([modelKey, quota]) => {
          normalizedQuotas.push({
            name: quota.displayName || modelKey,
            modelKey,
            used: quota.used || 0,
            total: quota.total || 0,
            resetAt: quota.resetAt || null,
            remainingPercentage: quota.remainingPercentage,
          });
        });
      }

      // 3. Standalone Image Generation Models (unique usage)
      imageModels.forEach(([modelKey, quota]) => {
        normalizedQuotas.push({
          name: quota.displayName || modelKey,
          modelKey,
          used: quota.used || 0,
          total: quota.total || 0,
          resetAt: quota.resetAt || null,
          remainingPercentage: quota.remainingPercentage,
        });
      });

      // 4. Other models:
      // In Antigravity, GPT-OSS is explicitly documented by Google as part of the "Claude and GPT models" group:
      // ("Models within this group: Claude Opus, Claude Sonnet, GPT-OSS").
      // When summary quotas (claude_gpt_session / claude_gpt_weekly) are present, GPT-OSS is already represented
      // by the "Claude & GPT" family rows. We only include otherModels if no summary exists for that pool.
      if (!hasClaudeWeekly && !hasClaudeSession) {
        otherModels.forEach(([modelKey, quota]) => {
          normalizedQuotas.push({
            name: quota.displayName || modelKey,
            modelKey,
            used: quota.used || 0,
            total: quota.total || 0,
            resetAt: quota.resetAt || null,
            remainingPercentage: quota.remainingPercentage,
          });
        });
      }
    }
  } catch {
    // Sama seperti legacy: data rusak -> tidak ada baris.
    return [];
  }
  normalizedQuotas.sort((a, b) => antigravityRowRank(a) - antigravityRowRank(b));
  return normalizedQuotas;
}

export function getQuotaVisibilityKey(quota) {
  if (!quota || typeof quota !== "object") return "";
  return String(quota.modelKey || quota.name || "").trim();
}

/**
 * Trim hidden quota keys to only those matching currently valid quotas.
 * Stale or obsolete model keys are dropped.
 */
export function trimHiddenQuotaKeys(hidden = [], quotas = []) {
  if (!Array.isArray(hidden) || hidden.length === 0) return [];
  const validKeys = new Set(quotas.map(getQuotaVisibilityKey).filter(Boolean));
  return [...new Set(hidden.map((k) => String(k).trim()).filter((k) => validKeys.has(k)))];
}

function getProviderHiddenQuotaSet(provider, quotaVisibility, quotas = []) {
  const hidden = quotaVisibility?.[provider]?.hidden;
  if (!Array.isArray(hidden) || hidden.length === 0) return new Set();
  const trimmed = quotas.length > 0 ? trimHiddenQuotaKeys(hidden, quotas) : hidden;
  return new Set(trimmed.map(String));
}

export function filterQuotasByVisibility(provider, quotas = [], quotaVisibility = {}) {
  if (!Array.isArray(quotas) || quotas.length === 0) return [];
  const hidden = getProviderHiddenQuotaSet(provider, quotaVisibility, quotas);
  if (hidden.size === 0) return quotas;
  return quotas.filter((quota) => !hidden.has(getQuotaVisibilityKey(quota)));
}

export function getHiddenQuotaRows(provider, quotas = [], quotaVisibility = {}) {
  if (!Array.isArray(quotas) || quotas.length === 0) return [];
  const hidden = getProviderHiddenQuotaSet(provider, quotaVisibility, quotas);
  if (hidden.size === 0) return [];
  return quotas.filter((quota) => hidden.has(getQuotaVisibilityKey(quota)));
}

// ─── Jadwal auto-ping (port quotaPingSchedule.js) ───────────────────

export function getLocalTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export const PING_SCHEDULE_DEFAULTS = {
  anchor: "09:30",
  timezone: getLocalTimezone(),
  windowHours: 5,
  slotsPerDay: 3,
};

function isValidTimezone(timezone) {
  if (!timezone || typeof timezone !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function parseAnchor(anchor) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(anchor || "").trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

export function maxSlotsPerDay(windowHours) {
  return Math.max(1, Math.floor(24 / windowHours));
}

function clampNumber(value, fallback, min, max) {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

// Returns a fully-defaulted schedule, or null when it is absent/disabled/invalid.
export function normalizePingSchedule(raw) {
  if (!raw || raw.enabled !== true) return null;

  const anchorParts = parseAnchor(raw.anchor) || parseAnchor(PING_SCHEDULE_DEFAULTS.anchor);
  const anchor = `${String(anchorParts.hour).padStart(2, "0")}:${String(anchorParts.minute).padStart(2, "0")}`;
  const timezone = isValidTimezone(raw.timezone) ? raw.timezone : PING_SCHEDULE_DEFAULTS.timezone;
  const windowHours = clampNumber(raw.windowHours, PING_SCHEDULE_DEFAULTS.windowHours, 0.5, 24);
  const slotsPerDay = Math.round(
    clampNumber(raw.slotsPerDay, PING_SCHEDULE_DEFAULTS.slotsPerDay, 1, maxSlotsPerDay(windowHours))
  );

  return { enabled: true, anchor, timezone, windowHours, slotsPerDay };
}

// "09:30 → 14:30 → 19:30" preview for the UI; window end of the last slot included by caller.
export function getScheduleSlotLabels(schedule) {
  const normalized = normalizePingSchedule(schedule);
  if (!normalized) return [];
  const { hour, minute } = parseAnchor(normalized.anchor);
  const startMinutes = hour * 60 + minute;

  return Array.from({ length: normalized.slotsPerDay }, (_, index) => {
    const total = Math.round(startMinutes + index * normalized.windowHours * 60) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  });
}

/**
 * Ringkasan mode auto-ping satu koneksi untuk label/tooltip tombol —
 * logika yang sama dengan tombol bolt ProviderLimits legacy:
 * reactive (connections[id]) dan/atau schedule.enabled.
 */
export function autoPingState(cfg, connectionId) {
  const reactive = cfg?.connections?.[connectionId] === true;
  const schedule = cfg?.schedules?.[connectionId] || null;
  const scheduled = schedule?.enabled === true;
  const modes = [];
  if (reactive) modes.push("saat reset");
  if (scheduled) {
    const summary = getScheduleSlotLabels(schedule).join(" / ");
    modes.push(`terjadwal (${summary || "aktif"})`);
  }
  return { reactive, schedule, scheduled, active: reactive || scheduled, modes };
}
