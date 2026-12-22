// Golden differential: JS (live) vs Rust yur-core example output.
// Usage: node scripts/golden-diff.mjs <rust-golden-output.txt>
import { readFileSync } from "node:fs";
import {
  getQuotaCooldown, checkFallbackError, classifyErrorScope, filterAvailableAccounts,
  getModelLockKey, isModelLockActive, getEarliestRateLimitedUntil, MODEL_LOCK_ALL,
} from "../../../open-sse/services/accountFallback.js";
import { getRotatedModels, resetComboRotation } from "../../../open-sse/services/combo.js";

const js = [];
for (const level of [0, 1, 2, 3, 5, 9, 15, 20]) js.push({ case: "cooldown", level, out: getQuotaCooldown(level) });
js.push({ case: "cooldown-base", out: getQuotaCooldown(3, 500) });
js.push({ case: "cooldown-badbase", out: getQuotaCooldown(3, 0) });

const cases = [
  [429, "Rate limit exceeded", 0, null], [429, null, 2, null], [401, "unauthorized", 0, null],
  [400, "context length exceeded", 0, null], [400, "quota exceeded", 1, null],
  [413, "rate_limit_exceeded", 0, null], [503, "overloaded", 3, null], [500, "boom", 0, null],
  [404, null, 0, null], [403, "request not allowed", 0, null],
  [400, "model degraded", 0, "nvidia"], [400, "model degraded", 0, null],
  [400, "model is not supported when using codex with a chatgpt account", 0, "codex"],
  [422, "validation", 0, null], [429, "too many requests", 15, null],
];
cases.forEach(([status, text, level, provider], i) => {
  const d = checkFallbackError(status, text, level, provider);
  js.push({ case: `fallback-${i}`, shouldFallback: d.shouldFallback, cooldownMs: d.cooldownMs,
    newBackoffLevel: d.newBackoffLevel ?? null, modelScoped: Boolean(d.modelScoped), requestScoped: Boolean(d.requestScoped) });
});

const scopes = [
  [429, "per-model rate limit", null], [401, "invalid api key", null],
  [429, "quota exceeded for this account", null], [429, "model not found", null],
  [503, "gpt-x is busy", "openai/gpt-x"],
  [429, '{"error":{"code":"insufficient_quota"}}', null],
  [429, '{"error":{"code":"model_rate_limit_exceeded"}}', null],
  [500, "boom", null],
  [429, "monkey quota exceeded", null],
  [429, "account quotas exceeded", null],
  [429, "key limits reached", null],
  [429, "account quota exceeded", null],
  [429, "api-key rate-limit hit", null],
  [429, "workspace budget exhausted", null],
  [429, "limit exceeded for your organization", null],
  [429, "quota for monkey", null],
  [429, "{\"error\":{\"detail\":{\"scope\":\"account\"}}}", null],
  [429, "{\"error\":{\"detail\":{\"code\":\"account_quota_exceeded\"}}}", null],
  [429, "{\"scope\":\"account\"}", null],
  [429, "{\"error\":{\"scope\":\"model\",\"code\":\"insufficient_quota\"}}", null],
  [429, "{\"error\":{\"code\":123,\"type\":\"insufficient_quota\"}}", null],
  [429, "prefix {\"scope\":\"account\"}", null],
  [429, "model quotas, account quota", null],
  [429, "for this model, account quota", null],
  [429, "{\"error\":{\"model\":\"gpt-x\",\"message\":\"account quota\"}}", "gpt-x"],
  [503, "{\"error\":{\"model\":\"gpt-x\",\"message\":\"account quota\"}}", "gpt-x"],
  [429, "apikey quota", null],
  [429, "api_key quota", null],
  [429, "per_model limit, account quota", null],
  [429, "xmodel quota, account quota", null],
  [429, "{\"error\":{\"scope\":[\"account\"]}}", null],
  [429, "{\"error\":{\"scope\":\"ACCOUNT\"}}", null],
  [429, "key limit.", null],
  [429, "all models rate limited", null],
  [429, "{\"error\":{\"code\":\"account_quota_exceeded\"}}", null],
  [429, "account_quota_exceeded", null],
];
scopes.forEach(([status, text, model], i) => js.push({ case: `scope-${i}`, out: classifyErrorScope(status, text, model) }));

resetComboRotation();
const models = ["a/m1", "b/m2", "c/m3"];
for (let i = 0; i < 7; i++) js.push({ case: `rotate-${i}`, out: getRotatedModels(models, "combo1", "round-robin", 2) });
js.push({ case: "rotate-fallback", out: getRotatedModels(models, "combo1", "fallback") });

const now = 1_000_000;
const accounts = [
  { id: "a1", rateLimitedUntil: new Date(now + 60_000).toISOString() },
  { id: "a2", rateLimitedUntil: new Date(now - 1).toISOString() },
  { id: "a3", rateLimitedUntil: null },
];
// filterAvailableAccounts uses Date.now(); shift fixtures relative to real now instead.
const realNow = Date.now();
accounts[0].rateLimitedUntil = new Date(realNow + 60_000).toISOString();
accounts[1].rateLimitedUntil = new Date(realNow - 1).toISOString();
js.push({ case: "filter", out: filterAvailableAccounts(accounts, "a3").map((a) => a.id) });
js.push({ case: "lockkey", out: getModelLockKey("gpt-x") });
js.push({ case: "lockkey-all", out: getModelLockKey(null) });

// --- Perluasan golden: credential filter + model lock ---
const ids = (list) => list.map((a) => a.id);
js.push({ case: "filter-no-exclude", out: ids(filterAvailableAccounts(accounts, null)) });
js.push({ case: "filter-empty-exclude", out: ids(filterAvailableAccounts(accounts, "")) });
js.push({ case: "filter-exclude-missing", out: ids(filterAvailableAccounts(accounts, "zzz")) });

const boundary = [
  { id: "b1", rateLimitedUntil: new Date(realNow).toISOString() },
  { id: "b2", rateLimitedUntil: new Date(realNow + 1).toISOString() },
  { id: "b3", rateLimitedUntil: null },
  { id: "b4", rateLimitedUntil: new Date(realNow - 1_000).toISOString() },
];
js.push({ case: "filter-boundary", out: ids(filterAvailableAccounts(boundary, null)) });

const inactive = [
  { id: "i1", rateLimitedUntil: null, isActive: false, status: "error" },
  { id: "i2", rateLimitedUntil: new Date(realNow + 60_000).toISOString() },
  { id: "i3", rateLimitedUntil: new Date(realNow - 1).toISOString(), status: "error" },
  { id: "i4", rateLimitedUntil: null },
];
js.push({ case: "filter-inactive-mixed", out: ids(filterAvailableAccounts(inactive, null)) });

js.push({ case: "lockkey-empty", out: getModelLockKey("") });
js.push({ case: "lockkey-slash", out: getModelLockKey("openai/gpt-4o") });
js.push({ case: "lockkey-space", out: getModelLockKey(" ") });
js.push({ case: "lockkey-prefix", out: getModelLockKey("modelLock_x") });

const iso = (offset) => new Date(realNow + offset).toISOString();
const activeConn = { [getModelLockKey("gpt-x")]: iso(60_000) };
const expiredConn = { [getModelLockKey("gpt-x")]: iso(-1) };
const nullConn = { [getModelLockKey("gpt-x")]: null };
const boundaryConn = { [getModelLockKey("gpt-x")]: iso(0) };
const allActiveConn = { [MODEL_LOCK_ALL]: iso(60_000) };
const allExpiredConn = { [MODEL_LOCK_ALL]: iso(-1) };
const siblingConn = { [getModelLockKey("other")]: iso(60_000) };
const expiredModelActiveAllConn = {
  [getModelLockKey("gpt-x")]: iso(-1),
  [MODEL_LOCK_ALL]: iso(60_000),
};
const nullModelActiveAllConn = {
  [getModelLockKey("gpt-x")]: null,
  [MODEL_LOCK_ALL]: iso(60_000),
};

js.push({ case: "lock-active", out: isModelLockActive(activeConn, "gpt-x") });
js.push({ case: "lock-expired", out: isModelLockActive(expiredConn, "gpt-x") });
js.push({ case: "lock-null", out: isModelLockActive(nullConn, "gpt-x") });
js.push({ case: "lock-boundary", out: isModelLockActive(boundaryConn, "gpt-x") });
js.push({ case: "lock-all-fallback", out: isModelLockActive(allActiveConn, "gpt-x") });
js.push({ case: "lock-all-expired", out: isModelLockActive(allExpiredConn, "gpt-x") });
js.push({ case: "lock-sibling", out: isModelLockActive(siblingConn, "gpt-x") });
js.push({ case: "lock-expired-model-vs-active-all", out: isModelLockActive(expiredModelActiveAllConn, "gpt-x") });
js.push({ case: "lock-null-model-vs-active-all", out: isModelLockActive(nullModelActiveAllConn, "gpt-x") });
js.push({ case: "lock-all-model-null", out: isModelLockActive(allActiveConn, null) });

const eaccounts = [
  { id: "e1", rateLimitedUntil: iso(60_000) },
  { id: "e2", rateLimitedUntil: iso(-1) },
  { id: "e3", rateLimitedUntil: iso(5_000) },
  { id: "e4", rateLimitedUntil: null },
];
const earliest = getEarliestRateLimitedUntil(eaccounts);
js.push({ case: "earliest", out: earliest ? new Date(earliest).getTime() - realNow : null });
const earliestNoneAccounts = [
  { id: "n1", rateLimitedUntil: iso(-1) },
  { id: "n2", rateLimitedUntil: null },
];
const earliestNone = getEarliestRateLimitedUntil(earliestNoneAccounts);
js.push({ case: "earliest-none", out: earliestNone ? new Date(earliestNone).getTime() - realNow : null });

const rust = readFileSync(process.argv[2], "utf8").trim().split("\n").map((l) => JSON.parse(l));
let fail = 0;
if (rust.length !== js.length) { console.error(`count rust=${rust.length} js=${js.length}`); fail++; }
js.forEach((expected, i) => {
  const got = rust[i];
  if (JSON.stringify(got) !== JSON.stringify(expected)) {
    console.error(`DIFF ${expected.case}: js=${JSON.stringify(expected)} rust=${JSON.stringify(got)}`);
    fail++;
  }
});
console.log(fail === 0 ? `golden differential OK ${js.length}/${js.length}` : `golden differential FAIL ${fail}`);
process.exit(fail === 0 ? 0 : 1);
