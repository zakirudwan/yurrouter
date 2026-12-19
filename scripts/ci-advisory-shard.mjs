#!/usr/bin/env node
// Advisory unit-test sharding for CI (20 Dec 2026).
//
// The blocking `test` job runs an explicit allowlist of unit tests
// (the `for f in unit/...; do` list in .github/workflows/ci.yml).
// Everything else under tests/unit/*.test.js historically never ran in
// CI at all. The advisory-unit-shards job runs that remainder split
// deterministically into 8 shards (continue-on-error: failures are
// visible but never block merge/publish).
//
// The allowlist is parsed out of ci.yml -- ci.yml stays the single
// source of truth, the list is never duplicated here. Opt-in suites
// that vitest.config.js excludes by default (*.live.test.js hits real
// providers, *.cloud.test.js needs a cloud/ tree absent from this
// repo, db-benchmark.test.js needs an uninstalled package) are also
// excluded from advisory shards for the same reasons.
//
// Usage: node scripts/ci-advisory-shard.mjs <shard 1..8> [total=8]
// Prints one `unit/<file>.test.js` per line (paths relative to tests/).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const OPT_IN_RE = /(\.live\.test\.js|\.cloud\.test\.js)$/;
const OPT_IN_FILES = new Set(["unit/db-benchmark.test.js"]);

export function isOptIn(file) {
  return OPT_IN_RE.test(file) || OPT_IN_FILES.has(file);
}

/**
 * Extract the blocking allowlist from ci.yml text: the file list of
 * the `for f in unit/... unit/...; do` loop in the Unit tests step.
 * Throws if the loop cannot be found (fail loudly, never guess).
 */
export function parseAllowlist(ciYmlText) {
  const loop = ciYmlText.match(/for f in([\s\S]*?);\s*do/);
  if (!loop) {
    throw new Error(
      "ci-advisory-shard: allowlist `for f in ...; do` loop not found in ci.yml"
    );
  }
  const files = loop[1].match(/unit\/[A-Za-z0-9._-]+\.test\.js/g) || [];
  if (files.length === 0) {
    throw new Error("ci-advisory-shard: allowlist loop in ci.yml is empty");
  }
  return files;
}

/**
 * Deterministic round-robin partition of the non-allowlist,
 * non-opt-in files into `total` shards; returns shard `shard`
 * (1-based). Input order does not matter (sorted first), shard sizes
 * differ by at most one, shards are disjoint and their union is the
 * full non-allowlist set.
 */
export function shardFiles(allFiles, allowlist, shard, total = 8) {
  if (!Number.isInteger(total) || total < 1) {
    throw new Error(`ci-advisory-shard: invalid total "${total}"`);
  }
  if (!Number.isInteger(shard) || shard < 1 || shard > total) {
    throw new Error(
      `ci-advisory-shard: invalid shard "${shard}" (expected 1..${total})`
    );
  }
  const allowed = new Set(allowlist);
  const rest = [...new Set(allFiles)]
    .filter((f) => !allowed.has(f) && !isOptIn(f))
    .sort();
  return rest.filter((_, i) => i % total === shard - 1);
}

function main(argv) {
  const shard = Number(argv[2]);
  const total = argv[3] === undefined ? 8 : Number(argv[3]);
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const ciYml = fs.readFileSync(
    path.join(repoRoot, ".github/workflows/ci.yml"),
    "utf-8"
  );
  const allowlist = parseAllowlist(ciYml);
  const onDisk = fs
    .readdirSync(path.join(repoRoot, "tests/unit"))
    .filter((f) => f.endsWith(".test.js"))
    .map((f) => `unit/${f}`);
  let files;
  try {
    files = shardFiles(onDisk, allowlist, shard, total);
  } catch (err) {
    console.error(err.message);
    console.error("Usage: node scripts/ci-advisory-shard.mjs <shard> [total]");
    return 2;
  }
  if (files.length === 0) {
    // Explicit error, never empty-stdout success: an empty list
    // reaching `vitest run` unfiltered would run the whole suite.
    console.error(
      `ci-advisory-shard: shard ${shard}/${total} is empty (no non-allowlist unit tests)`
    );
    return 2;
  }
  for (const f of files) console.log(f);
  return 0;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(main(process.argv));
