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
// - Parser provider lain (github/codex/kiro/qoder/claude/vercel-ai-
//   gateway/codebuddy/grok-cli/kimi/deepseek/cursor/groq/ollama/
//   clinepass/zed/minimax-code/opendesign-go/deeprelay/synthetic +
//   fallback generik) dan calculatePercentage/getRemainingPercentage:
//   port verbatim parseQuotaData dkk. dari utils.js yang sama.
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


// ─── Parser semua provider (port verbatim parseQuotaData legacy) ────

/**
 * Calculate remaining percentage
 * @param {number} used - Used amount
 * @param {number} total - Total amount
 * @returns {number} Remaining percentage (0-100)
 */
export function calculatePercentage(used, total) {
  if (!total || total === 0) return 0;
  if (!used || used < 0) return 100;
  if (used >= total) return 0;

  return Math.round(((total - used) / total) * 100);
}

/**
 * Get remaining percentage from a normalized quota row
 * @param {Object} quota - Normalized quota object
 * @returns {number} Remaining percentage (0-100)
 */
export function getRemainingPercentage(quota) {
  if (quota?.percentage !== undefined) {
    // Providers may report the used share; the UI renders the remaining one.
    const value = quota.percentageIsUsed === true ? 100 - quota.percentage : quota.percentage;
    return Math.max(0, Math.round(value));
  }

  if (quota?.remaining !== undefined) {
    return Math.max(0, Math.round(quota.remaining));
  }

  if (quota?.remainingPercentage !== undefined) {
    return Math.round(quota.remainingPercentage);
  }

  return calculatePercentage(quota?.used, quota?.total);
}

/**
 * Parse provider-specific quota structures into normalized array
 * @param {string} provider - Provider name (github, antigravity, codex, kiro, claude)
 * @param {Object} data - Raw quota data from provider
 * @returns {Array<Object>} Normalized quota objects with { name, used, total, resetAt }
 */
export function parseQuotaData(provider, data) {
  if (!data || typeof data !== "object") return [];

  const normalizedQuotas = [];

  try {
    switch (provider.toLowerCase()) {
      case "github":
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
            });
          });
        }
        break;

      case "antigravity":
        // Badan cabang ini sudah di-port verbatim sebagai
        // parseAntigravityQuotas di atas (termasuk urutan baris setara
        // sort registry legacy) — delegasi agar tidak ada dua salinan.
        normalizedQuotas.push(...parseAntigravityQuotas(data));
        break;

      case "codex":
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([quotaType, quota]) => {
            let displayName = quotaType;
            if (quotaType === "spark_session") displayName = "Spark (5h)";
            else if (quotaType === "spark_weekly") displayName = "Spark (Weekly)";
            else if (quotaType === "session") displayName = "5h";
            else if (quotaType === "weekly") displayName = "Weekly";
            else if (quotaType === "review_session") displayName = "Review (5h)";
            else if (quotaType === "review_weekly") displayName = "Review (Weekly)";

            normalizedQuotas.push({
              name: displayName,
              quotaType,
              used: quota.used || 0,
              total: quota.total || 0,
              remaining: quota.remaining,
              resetAt: quota.resetAt || null,
            });
          });
        }
        break;

      case "kiro":
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([quotaType, quota]) => {
            normalizedQuotas.push({
              name: quotaType,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
            });
          });
        }
        break;

      case "qoder":
      case "qoder-cn":
        // Qoder ships a `user` quota, an optional `organization` quota and —
        // when the account has redeemed a free-credit promo — an `addOn`
        // bucket. All share the shape {total, used, remaining, unit, resetAt}.
        // Skip any bucket whose total is 0: `personal_standard` accounts
        // report `user` as 0/0 (their grant lives in `addOn`) and most
        // accounts never have an organization bucket, so rendering "0/0"
        // rows is noise. Buckets holding an actual grant always have
        // total > 0 and are kept.
        // Don't forward Qoder's `remaining` field: it's an absolute credit
        // count, but getRemainingPercentage / QuotaTable interpret
        // `remaining` as a 0-100 percentage and would render 348 credits
        // as "348%". The percentage is computed from used/total instead.
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([quotaType, quota]) => {
            if (!quota || (Number(quota.total) || 0) === 0) {
              return;
            }
            normalizedQuotas.push({
              name:
                quotaType === "user"
                  ? "Personal"
                  : quotaType === "organization"
                    ? "Organization"
                    : quotaType === "addOn"
                      ? "Add-on"
                      : quotaType,
              used: quota.used || 0,
              total: quota.total || 0,
              unit: quota.unit,
              resetAt: quota.resetAt || null,
              // Qoder reports open-ended plans as a 9999 sentinel; the service
              // turns that into neverExpires so the row can read
              // "Never expires" instead of "N/A" or a year-9999 date.
              neverExpires: quota.neverExpires === true,
              // Present on add-on credits: links to Qoder's own usage page.
              detailUrl: quota.detailUrl || null,
            });
          });
        }
        break;

      case "claude":
        if (data.message) {
          // Handle error message case
          normalizedQuotas.push({
            name: "error",
            used: 0,
            total: 0,
            resetAt: null,
            message: data.message,
          });
        } else if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              remaining: quota.remaining !== undefined ? quota.remaining : Math.max(0, (quota.total || 100) - (quota.used || 0)),
              remainingPercentage: quota.remainingPercentage !== undefined ? quota.remainingPercentage : calculatePercentage(quota.used, quota.total),
              resetAt: quota.resetAt || null,
            });
          });
        }
        break;

      case "vercel-ai-gateway":
        // Vercel returns currency credit balance, not request quotas.
        // The 'Remaining (USD)' row needs explicit remainingPercentage because
        // its used/total values would otherwise compute the wrong direction
        // (e.g. used=95.5 / total=100 → 4% instead of 96%).
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
            });
          });
        }
        break;

      case "codebuddy-cn":
      case "codebuddy-intl":
        // CodeBuddy CN/Intl mix recurring refill packs ("Monthly"/"Weekly"/...)
        // with one-shot bonus packs ("Bonus Pack N"). Forward `recurring`
        // so the UI can show "Expires in" for bonus packs (whose resetAt is
        // a hard expiry, not a refresh) instead of "Reset in".
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              recurring: quota.recurring !== false,
            });
          });
        }
        break;

      case "grok-cli":
        // Grok Build credits (on-demand window + prepaid balance).
        // Do NOT forward absolute `remaining` — getRemainingPercentage treats
        // it as a 0–100 percentage (same as Qoder). Use remainingPercentage.
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
            });
          });
        }
        break;

      case "kimi":
        // Weekly / Ratelimit from /v1/usages. Prefer remainingPercentage only.
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
            });
          });
        }
        break;

      case "deepseek":
        // Credit balance — remainingPercentage only (no absolute remaining).
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
              isCreditBalance: quota.isCreditBalance ?? true,
              currency: quota.currency || (name.includes("(") ? name.slice(name.indexOf("(") + 1, name.indexOf(")")) : "USD"),
            });
          });
        }
        break;

      case "cursor":
        // Plan spend is USD (cents from GetCurrentPeriodUsage). Forward
        // remainingPercentage only — do not pass absolute remaining (UI treats it as %).
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
            });
          });
        }
        break;

      case "groq":
        // Requests/Tokens rate-limit windows from response headers — absolute
        // used/total (calculatePercentage derives the bar), like Codex/Kiro.
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
            });
          });
        }
        break;

      case "ollama":
        // Session (5h) / Weekly (7d) / Monthly usage % from ollama.com/api/balance (or /api/usage).
        // remainingPercentage only — no absolute remaining (UI treats remaining as %).
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
              isCreditBalance: quota.isCreditBalance,
              currency: quota.currency,
              unit: quota.unit,
              unlimited: quota.unlimited,
            });
          });
        }
        break;

      case "clinepass":
        // five_hour / weekly / monthly percentUsed windows from
        // /api/v1/users/me/plan/usage-limits. remainingPercentage only.
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
            });
          });
        }
        break;

      case "zed":
        // Edit predictions + optional hosted model_requests; unlimited uses remainingPercentage.
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
              unlimited: quota.unlimited,
            });
          });
        }
        break;

      case "minimax-code":
      case "minimax-code-global":
        // Service already returns dashboard-shaped rows: a credits balance
        // (isCreditBalance → 💰 with the amount as total) plus M Plan rate
        // windows as 0-100 percent rows. Pass through, preserving extras.
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              remaining: quota.remaining,
              remainingPercentage: quota.remainingPercentage,
              resetAt: quota.resetAt || null,
              message: quota.message,
              isCreditBalance: quota.isCreditBalance,
              currency: quota.currency,
            });
          });
        }
        break;

      case "opendesign-go":
      case "deeprelay":
      case "synthetic":
        // Gateway quota rows: windows carry remainingPercentage; wallet/spend
        // rows also carry a currency unit and an explicit unlimited flag.
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name: quota.name || name,
              used: quota.used || 0,
              total: quota.total || 0,
              remainingPercentage: quota.remainingPercentage,
              resetAt: quota.resetAt || null,
              unlimited: quota.unlimited,
              unit: quota.unit,
              windowStart: quota.windowStart,
            });
          });
        }
        break;

      default:
        // Generic fallback for unknown providers
        if (data.quotas) {
          Object.entries(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name: quota.name || name,
              used: quota.used || 0,
              total: quota.total || 0,
              percentage: quota.percentage,
              colorPercentage: quota.colorPercentage,
              percentageIsUsed: quota.percentageIsUsed === true,
              resetAt: quota.resetAt || null,
              emptyMessage: quota.emptyMessage || null,
            });
          });
        }
    }
  } catch (error) {
    console.error(`Error parsing quota data for ${provider}:`, error);
    return [];
  }

  if (provider?.toLowerCase() === "claude") {
    const CLAUDE_QUOTA_ORDER = {
      "session (5h)": 0,
      "weekly (7d)": 1,
      "weekly fable (7d)": 2,
      "weekly opus (7d)": 3,
      "weekly sonnet (7d)": 4,
    };
    normalizedQuotas.sort((a, b) => (CLAUDE_QUOTA_ORDER[a.name] ?? 99) - (CLAUDE_QUOTA_ORDER[b.name] ?? 99));
    return normalizedQuotas;
  }

  // Sort quotas according to PROVIDER_MODELS order — TIDAK di-port:
  // katalog model legacy (open-sse/config/providerModels.js) tidak bisa
  // diimpor ke build Svelte (bare specifier open-sse tanpa alias).
  // Pengecualian yang sudah setara: antigravity (antigravityRowRank di
  // parseAntigravityQuotas) dan claude (CLAUDE_QUOTA_ORDER di atas).
  // Provider lain: kunci kuota legacy umumnya bukan id model registry
  // (session/weekly/nama bucket), jadi sort legacy pun mempertahan-
  // kan urutan sisip (semua 999, sort stabil) — sama dengan di sini.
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
