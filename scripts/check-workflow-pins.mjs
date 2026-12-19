#!/usr/bin/env node
// Anti-floating gate for GitHub Actions workflows (20 Dec 2026).
//
// Every external `uses:` in .github/workflows/*.yml|yaml must be pinned
// to a full 40-hex commit SHA (e.g. actions/checkout@<40-hex> # v5).
// Floating tags/branches (@v4, @main) and ref-less uses are rejected:
// a moved tag silently changes what runs with this repo's token.
// Local reusable workflows (./.github/workflows/ci.yml) are allowed
// unpinned (same repo, same ref). docker:// actions must carry an
// @sha256:<64-hex> digest.
//
// Usage: node scripts/check-workflow-pins.mjs [workflow-dir]
// Exit 0 = clean, 1 = violations (listed as file:line), 2 = bad usage.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// Hex SHAs/digests are case-insensitive; GitHub accepts uppercase.
const SHA_RE = /^[0-9a-f]{40}$/i;
const DOCKER_DIGEST_RE = /@sha256:[0-9a-f]{64}$/i;

// Strip a trailing ` # comment` that is outside quotes, then strip one
// layer of surrounding single/double quotes.
function cleanValue(raw) {
  let value = raw.trim();
  const quote = value[0] === '"' || value[0] === "'" ? value[0] : null;
  if (quote) {
    const end = value.indexOf(quote, 1);
    if (end !== -1) return value.slice(1, end).trim();
    return value.slice(1).trim();
  }
  const commentAt = value.search(/\s#/);
  if (commentAt !== -1) value = value.slice(0, commentAt);
  // Flow-mapping remnants: `{uses: x@v5}` / `uses: x@v5, with: ...}`.
  value = value.split(/[\s,}\]]/)[0];
  return value.trim();
}

function checkRef(ref) {
  if (ref.startsWith("./") || ref.startsWith("../")) return null; // local
  if (ref.startsWith("docker://")) {
    return DOCKER_DIGEST_RE.test(ref)
      ? null
      : "docker:// action must be pinned by @sha256:<64-hex> digest";
  }
  const at = ref.lastIndexOf("@");
  if (at === -1) return "external action has no @ref (must pin a 40-hex SHA)";
  const pin = ref.slice(at + 1);
  return SHA_RE.test(pin)
    ? null
    : `external action pinned to "${pin}", not a full 40-hex commit SHA`;
}

/**
 * Scan one workflow file's text. Returns violation strings
 * "file:line: uses: <ref> -- <reason>". Commented-out lines and
 * `uses:` appearing inside ANY block scalar (`run: |`, `env: X: |`,
 * `name: >-`, ...) are ignored -- block content is plain text, not
 * YAML structure. All YAML spellings of the key are caught: plain,
 * quoted ("uses": / 'uses':), space before colon (`uses :`), and
 * flow mapping (`- {uses: x@v5}`, `ci: {uses: ./local.yml}`).
 */
export function checkWorkflowText(text, fileName) {
  const violations = [];
  const lines = text.split(/\r?\n/);
  // Indent of an open block scalar (`key: |`/`key: >`); lines
  // indented deeper than the key are scalar text, not structure.
  let blockIndent = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const indent = line.length - line.trimStart().length;
    if (blockIndent !== -1) {
      if (line.trim() === "" || indent > blockIndent) continue;
      blockIndent = -1; // dedented: block scalar ended, process line
    }
    const trimmed = line.trimStart();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const blockScalar = trimmed.match(
      /^(?:-\s+)?(?:"[^"]+"|'[^']+'|[\w][\w.-]*)\s*:\s*[|>][+-]?\d?\s*(?:#.*)?$/
    );
    const bareBlockScalar = trimmed.match(/^-\s*[|>][+-]?\d?\s*(?:#.*)?$/);
    if (blockScalar || bareBlockScalar) {
      blockIndent = indent;
      continue;
    }
    // Inline shell text is not YAML structure either.
    if (/^(?:-\s+)?["']?run["']?\s*:/.test(trimmed)) continue;
    // Flow mapping: `{uses: ...}`, `{"uses": "..."}`, `[{uses: ...}]`.
    const refs = [];
    const flowRe =
      /(?:[{,]\s*)["']?uses["']?\s*:\s*("[^"]*"|'[^']*'|[^,}\]\s]+)/g;
    let flow;
    while ((flow = flowRe.exec(trimmed)) !== null) refs.push(flow[1]);
    if (refs.length === 0) {
      const uses = trimmed.match(
        /^(?:-\s+)?["']?uses["']?\s*:\s*(.+)$/
      );
      if (uses) refs.push(uses[1]);
    }
    for (const raw of refs) {
      const ref = cleanValue(raw);
      if (!ref) continue;
      const problem = checkRef(ref);
      if (problem) {
        violations.push(`${fileName}:${i + 1}: uses: ${ref} -- ${problem}`);
      }
    }
  }
  return violations;
}

/** Scan every *.yml/*.yaml in a directory (non-recursive). */
export function checkWorkflowDir(dir) {
  const violations = [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .sort();
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), "utf-8");
    violations.push(...checkWorkflowText(text, file));
  }
  return violations;
}

function main(argv) {
  const dir = argv[2] || ".github/workflows";
  if (!fs.existsSync(dir)) {
    console.error(`check-workflow-pins: directory not found: ${dir}`);
    return 2;
  }
  const violations = checkWorkflowDir(dir);
  if (violations.length > 0) {
    console.error(
      `check-workflow-pins: ${violations.length} unpinned uses: found:`
    );
    for (const v of violations) console.error(`  ${v}`);
    console.error(
      "Pin external actions to a full 40-hex commit SHA " +
        "(keep a trailing '# vX' comment for readability)."
    );
    return 1;
  }
  console.log(`check-workflow-pins: OK, all uses: in ${dir} are SHA-pinned`);
  return 0;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(main(process.argv));
