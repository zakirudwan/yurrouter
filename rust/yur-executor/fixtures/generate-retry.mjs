// Golden fixture generator unit retry decision: menjalankan JS hidup
// (open-sse/config/runtimeConfig.js resolveRetryEntry + DEFAULT_RETRY_CONFIG)
// dan mencatat expected {retry, wait_ms} per kasus ke retry-golden.json.
// Keputusan tryRetry base.js di-cerminkan tanpa I/O: sleep dan hook async
// diganti argumen (lihat retry.rs). Nondeterminism: tidak ada.
// Regenerate: node rust/yur-executor/fixtures/generate-retry.mjs (dari repo root)
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_RETRY_CONFIG, resolveRetryEntry } from "../../../open-sse/config/runtimeConfig.js";

const HERE = dirname(fileURLToPath(import.meta.url));

// Mirip tryRetry base.js: merge config, resolve entry, batas attempts,
// hook (tanpa async sleep).
function decide(customRetry, statusKey, customNode, replayAllowed, usedAttempts, hookDelay) {
  if (customNode && !replayAllowed) return { retry: false, wait_ms: 0 };
  const merged = { ...DEFAULT_RETRY_CONFIG, ...(customRetry || {}) };
  const { attempts, delayMs } = resolveRetryEntry(merged[statusKey]);
  if (attempts <= 0 || usedAttempts >= attempts) return { retry: false, wait_ms: 0 };
  let waitMs = delayMs;
  if (hookDelay !== "none") {
    if (hookDelay === false) return { retry: false, wait_ms: 0 };
    if (typeof hookDelay === "number") waitMs = hookDelay;
  }
  return { retry: true, wait_ms: waitMs };
}

const cases = [
  // [name, customRetry, statusKey, customNode, replayAllowed, usedAttempts, hookDelay]
  ["503 default attempt 0", null, "503", false, true, 0, "none"],
  ["503 default attempt 3 exhausted", null, "503", false, true, 3, "none"],
  ["503 default attempt 2 (terakhir sah)", null, "503", false, true, 2, "none"],
  ["502 default", null, "502", false, true, 0, "none"],
  ["504 default", null, "504", false, true, 0, "none"],
  ["429 default attempts 0", null, "429", false, true, 0, "none"],
  ["status tanpa entry (500)", null, "500", false, true, 0, "none"],
  ["custom 503 attempts 1", { 503: { attempts: 1, delayMs: 500 } }, "503", false, true, 0, "none"],
  ["custom 503 attempts 1 exhausted", { 503: { attempts: 1, delayMs: 500 } }, "503", false, true, 1, "none"],
  ["custom 503 number 2 (backward compat)", { 503: 2 }, "503", false, true, 0, "none"],
  ["custom 429 number 2", { 429: 2 }, "429", false, true, 0, "none"],
  ["custom key null → tanpa retry", { 503: null }, "503", false, true, 0, "none"],
  ["custom node non-replay veto", null, "503", true, false, 0, "none"],
  ["custom node replay allowed", null, "503", true, true, 0, "none"],
  ["hook null → delay bawaan", null, "503", false, true, 0, "null"],
  ["hook false → veto", null, "503", false, true, 0, false],
  ["hook 700 → delay dinamis", null, "503", false, true, 0, 700],
  ["hook false setelah attempts habis (tak tercapai)", null, "503", false, true, 3, false],
];

const out = cases.map(([name, customRetry, statusKey, customNode, replayAllowed, usedAttempts, hookDelay]) => ({
  name,
  input: { customRetry, statusKey, customNode, replayAllowed, usedAttempts, hookDelay },
  expected: decide(customRetry, statusKey, customNode, replayAllowed, usedAttempts, hookDelay),
}));

writeFileSync(
  join(HERE, "retry-golden.json"),
  JSON.stringify({ generatedFrom: "open-sse/config/runtimeConfig.js + base.js tryRetry", counts: { cases: out.length }, cases: out }, null, 2)
);
console.log(`retry-golden.json: ${out.length} cases`);
