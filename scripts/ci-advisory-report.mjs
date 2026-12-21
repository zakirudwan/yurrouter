#!/usr/bin/env node
// Advisory shard failure report for CI (21 Dec 2026).
//
// The advisory-unit-shards job is continue-on-error: a red shard must
// be visible and diagnosable without spamming the run with one
// annotation per failed test (GitHub caps annotations per run) and
// without ever changing the vitest exit code. Vitest runs with the
// JSON reporter into $RUNNER_TEMP; this zero-dep script turns that
// report into exactly ONE ::error annotation per failed shard
// (title=advisory shard N/8 FAIL, at most 8 redacted file:test
// entries, ~900 chars, +N overflow, marked non-blocking) plus a
// capped markdown table appended to $GITHUB_STEP_SUMMARY. A passing
// shard gets only the summary counts, no annotation.
//
// Failure text is untrusted (upstream errors, env, paths): every
// test name/message is sliced to ~600 chars BEFORE redaction (the
// redact regexes are superlinear on long input, so a 100k message
// must never reach them whole) and redacted (ANSI/control,
// Bearer/Basic bare+quoted with optional [:=] separator and
// backtick quotes, quoted+bare assignments incl. *_key, generic
// camelCase *Key and plain key in any case (KEY=/Key=/key=, but
// MONKEY/TURKEY stay intact), backtick-quoted assignment values,
// escaped quotes inside quoted values (the quoted-value
// alternation is disjoint -- \\. vs non-backslash -- so an
// unterminated value full of backslashes cannot backtrack
// exponentially), JWT + known token shapes, email, URL userinfo, file:
// URLs incl. file:C:/ and file:relative, and absolute paths)
// before it reaches an annotation or the summary. A purely
// numeric assignment like token:8192 is a count, not a secret,
// and stays intact; monkey=/turkey: (lowercase key inside a word)
// are not assignments either. Only a normalized
// tests/unit/*.test.js path is ever emitted as the annotation
// file= property. Summary counts are only shown when all three
// are finite numbers, summary cells escape markdown link/image
// syntax and neutralize www. autolinks, caps apply AFTER
// escaping (escapeData/escapeCell expansion cannot blow them),
// and fallback reasons are capped like any other untrusted text.
//
// The CLI ALWAYS exits 0; ci.yml invokes it with `|| true` and then
// exits with the exact vitest code. If vitest failed but the JSON
// report is missing/empty/invalid/oversize (>32MiB) or parses to
// zero failures, the single annotation says so (fallback reason)
// instead of guessing.
//
// Usage: node scripts/ci-advisory-report.mjs --shard N [--total 8]
//        --exit-code CODE --json PATH [--summary PATH]
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

export const MAX_JSON_BYTES = 32 * 1024 * 1024;
const MAX_ANNOTATION_ENTRIES = 8;
const MAX_ANNOTATION_CHARS = 900;
const MAX_SUMMARY_LINES = 50;
// Untrusted text cap applied BEFORE redact() on every path (test
// name, message, suite message, summary cell, fallback reason).
const MAX_TEXT_CHARS = 600;

const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
// Control chars except tab (normalized to space below).
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const ASSIGNMENT_KEYS =
  "api[-_]?key|secret[-_]?key|private[-_]?key|access[-_]?key|signing[-_]?key|encryption[-_]?key|master[-_]?key|(?:[A-Za-z][A-Za-z0-9]*[-_])key|access[-_]?token|refresh[-_]?token|auth[-_]?token|client[-_]?secret|password|passwd|secret|token|authorization|cookie|credential";
// Case-SENSITIVE key patterns (run without the i flag, unlike
// ASSIGNMENT_KEYS): generic camelCase *Key needs a capital K so
// monkey/turkey stay intact, and plain key needs a non-word char
// before it for the same reason ("monkey": ... is not "key": ...).
const CAMEL_KEY = "[A-Za-z][A-Za-z0-9]*Key";
const PLAIN_KEY = "(?<![A-Za-z0-9_])[Kk][Ee][Yy]";

/**
 * Quoted then bare assignment redaction for one key pattern.
 * Quoted first so a quoted value is consumed whole (backtick
 * quotes included: fooKey=`a b secret c`); an escaped quote
 * (\\") inside the value does not end it.
 * The value alternation is DISJOINT (\\. escape pair vs a single
 * non-backslash char): the overlapping (\\.|(?!\2).)* form
 * backtracks exponentially on an unterminated value full of
 * backslashes (password=" + \a x200 hung >25s). Purely numeric
 * values (token:8192) are counts and stay intact.
 */
function redactAssignments(out, keys, flags) {
  out = out.replace(
    new RegExp(
      `((?:["']?(?:${keys})["']?)\\s*[:=]\\s*)(["'\`])((?:\\\\.|(?!\\2)[^\\\\\\r\\n])*)\\2`,
      flags
    ),
    (m, prefix, quote, value) =>
      /^\d+$/.test(value) ? m : `${prefix}${quote}<redacted>${quote}`
  );
  out = out.replace(
    new RegExp(`((?:["']?(?:${keys})["']?)\\s*[:=]\\s*)([^\\s,;}\\])]+)`, flags),
    (m, prefix, value) => (/^\d+$/.test(value) ? m : `${prefix}<redacted>`)
  );
  return out;
}

/**
 * Redact secrets/PII from untrusted failure text. Order matters:
 * userinfo and auth schemes first, then assignments (quoted before
 * bare so a quoted value is consumed whole), then known token
 * shapes, email, and absolute paths. Numeric assignment values
 * (token:8192) are counts and are preserved.
 */
export function redact(text) {
  let out = String(text ?? "");
  out = out.replace(ANSI_RE, "");
  out = out.replace(CONTROL_RE, "");
  out = out.replace(/\t/g, " ");
  // file: URLs carry a local path in every form (file:///home/...,
  // file:/home/..., file:C:/Users/..., file:C:\..., and relative
  // file:relative/dir/...); the absolute path rule below cannot
  // see them (preceded by / or :).
  out = out.replace(/\bfile:[^\s"'`)\]}<>]+/gi, "<path>");
  // URL userinfo: scheme://user:pass@host -> scheme://<redacted>@host
  out = out.replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@]+(?::[^\s/@]*)?@/g, "$1<redacted>@");
  // Auth schemes, quoted first (Bearer "v" / Bearer 'v' / Bearer
  // `v`, optional [:=] separator, escaped quotes inside, including
  // a quote left unterminated by the pre-redact slice), then bare
  // (Bearer v / Bearer: v / Bearer=v).
  out = out.replace(
    /\b(Bearer|Basic)(?:\s*[:=]\s*|\s*)(["'`])(?:\\.|(?!\2)[^\\\r\n])*(?:\2|(?=\r?\n)|$)/gi,
    "$1 <redacted>"
  );
  out = out.replace(
    /\b(Bearer|Basic)(?:\s*[:=]\s*|\s+)[A-Za-z0-9._~+/=-]+/gi,
    "$1 <redacted>"
  );
  // Assignments, JSON or plain: "api_key": "v" / password='v' /
  // token=abc (numeric stays). Known keys case-insensitive, then
  // generic camelCase *Key (case-sensitive) and plain key in any
  // case behind a non-word lookbehind, so monkey=/MONKEY=/
  // turkey:/TURKEY: are never touched.
  out = redactAssignments(out, ASSIGNMENT_KEYS, "gi");
  out = redactAssignments(out, CAMEL_KEY, "g");
  out = redactAssignments(out, PLAIN_KEY, "g");
  // Known token shapes, wherever they appear bare. JWT: eyJ...
  // header with optional .payload/.signature (a bare eyJ fragment
  // left by the pre-redact slice is redacted too).
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,}){0,2}\b/g, "<redacted>");
  out = out.replace(/\bsk-(?:proj-)?[A-Za-z0-9_-]{8,}\b/g, "<redacted>");
  out = out.replace(/\bghp_[A-Za-z0-9]{8,}\b/g, "<redacted>");
  out = out.replace(/\bgithub_pat_[A-Za-z0-9_]{8,}\b/g, "<redacted>");
  out = out.replace(/\bAKIA[0-9A-Z]{16}\b/g, "<redacted>");
  out = out.replace(/\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, "<redacted>");
  // Email addresses.
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<redacted>");
  // Absolute paths (POSIX + Windows). Relative tests/unit/... paths
  // and URLs (preceded by / or a word char) are left alone.
  out = out.replace(/(?<![\w:/])\/(?:[\w.@-]+\/)+[\w.@-]*/g, "<path>");
  out = out.replace(/\b[A-Za-z]:\\(?:[\w.@-]+\\)*[\w.@-]*/g, "<path>");
  return out;
}

/**
 * Only tests/unit/<name>.test.js is safe to emit as file=. Accepts
 * absolute runner paths and unit/<name>.test.js; anything else
 * (src/, traversal, line:col suffixes, other extensions) is null.
 */
export function normalizePath(p) {
  if (typeof p !== "string") return null;
  const slash = p.replace(/\\/g, "/");
  const m = slash.match(/(?:^|\/)tests\/unit\/([A-Za-z0-9._-]+\.test\.js)$/);
  if (m && !m[1].includes("..")) return `tests/unit/${m[1]}`;
  const bare = slash.match(/^unit\/([A-Za-z0-9._-]+\.test\.js)$/);
  if (bare && !bare[1].includes("..")) return `tests/unit/${bare[1]}`;
  return null;
}

function firstLine(text) {
  // Slice BEFORE redact: redact() is superlinear on long input
  // (quoted-assignment / email scans), so a 100k first line must
  // never reach it whole. Slicing first also bounds the split.
  // The post-redact slice caps expansion (<redacted> replacements).
  return redact(String(text ?? "").slice(0, MAX_TEXT_CHARS).split(/\r?\n/)[0])
    .trim()
    .slice(0, MAX_TEXT_CHARS);
}

/**
 * Extract failures from a vitest JSON report: failed assertions,
 * plus suite-level failures (file failed with no failed assertion,
 * e.g. import errors). Deduped, sorted by file/test/message, test
 * names and first message lines redacted. file is the normalized
 * tests/unit path or null.
 */
export function extractFailures(report) {
  const failures = [];
  const results = Array.isArray(report?.testResults) ? report.testResults : [];
  for (const suite of results) {
    const file = normalizePath(suite?.name);
    const assertions = Array.isArray(suite?.assertionResults)
      ? suite.assertionResults
      : [];
    let failedAssertions = 0;
    for (const a of assertions) {
      if (a?.status !== "failed") continue;
      failedAssertions++;
      failures.push({
        file,
        test: firstLine(a.fullName || a.title || "(unnamed test)"),
        message: firstLine(
          Array.isArray(a.failureMessages) ? a.failureMessages[0] : ""
        ),
      });
    }
    if (suite?.status === "failed" && failedAssertions === 0) {
      failures.push({
        file,
        test: "(suite)",
        message: firstLine(suite.message || "suite failed"),
      });
    }
  }
  const seen = new Set();
  const deduped = failures.filter((f) => {
    const key = `${f.file ?? ""}\0${f.test}\0${f.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  deduped.sort((a, b) =>
    `${a.file ?? ""}\0${a.test}\0${a.message}`.localeCompare(
      `${b.file ?? ""}\0${b.test}\0${b.message}`
    )
  );
  return deduped;
}

// GitHub workflow-command escaping: data escapes %/CR/LF, property
// values additionally escape : and ,.
export function escapeData(text) {
  return String(text)
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}
export function escapeProperty(text) {
  return escapeData(text).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

function truncate(text, max) {
  const s = String(text);
  return s.length <= max ? s : `${s.slice(0, Math.max(0, max - 1))}…`;
}

/**
 * Exactly one ::error annotation line for a failed shard. With
 * failures: counts + at most 8 file:test entries + overflow, total
 * message capped near 900 chars. With fallbackReason (JSON report
 * unusable): the reason instead. Always marked (non-blocking).
 */
export function buildAnnotation({ shard, total = 8, exitCode, failures = [], fallbackReason = null }) {
  const title = `advisory shard ${shard}/${total} FAIL`;
  let message;
  if (fallbackReason) {
    message = truncate(
      `advisory shard ${shard}/${total} failed (exit ${exitCode}) (non-blocking): ` +
        `${redact(String(fallbackReason).slice(0, MAX_TEXT_CHARS))}; see log artifact`,
      MAX_ANNOTATION_CHARS
    );
  } else {
    const fileCount = new Set(failures.map((f) => f.file ?? "(unknown)")).size;
    const head =
      `advisory shard ${shard}/${total} failed (exit ${exitCode}) (non-blocking): ` +
      `${failures.length} failed test(s) in ${fileCount} file(s): `;
    const tail =
      failures.length > MAX_ANNOTATION_ENTRIES
        ? `; +${failures.length - MAX_ANNOTATION_ENTRIES} more`
        : "";
    const shown = failures.slice(0, MAX_ANNOTATION_ENTRIES);
    // Budget the entries so head + entries + tail stays ~900 chars.
    const budget = Math.max(
      0,
      MAX_ANNOTATION_CHARS - head.length - tail.length
    );
    const perEntry = shown.length
      ? Math.max(24, Math.floor(budget / shown.length) - 2)
      : 0;
    const entries = shown.map((f) =>
      truncate(
        `${String(f.file ?? "(unknown file)").slice(0, MAX_TEXT_CHARS)}:` +
          `${String(f.test ?? "").slice(0, MAX_TEXT_CHARS)}`,
        perEntry
      )
    );
    message = head + entries.join("; ") + tail;
    if (message.length > MAX_ANNOTATION_CHARS) {
      message = truncate(message, MAX_ANNOTATION_CHARS);
    }
  }
  const file = !fallbackReason && failures[0]?.file ? failures[0].file : null;
  const props = file
    ? `title=${escapeProperty(title)},file=${escapeProperty(file)}`
    : `title=${escapeProperty(title)}`;
  // Cap AFTER escapeData: % expands to %25, so truncating the raw
  // message first would let a %x600 test name emit ~1800 chars.
  return `::error ${props}::${truncate(escapeData(message), MAX_ANNOTATION_CHARS)}`;
}

function escapeCell(text) {
  // Slice before redact (same superlinear-input guard as
  // firstLine); escape table/HTML breaks plus markdown link/image
  // syntax ([x](url) / ![x](url)) and neutralize :// and www. so
  // a bare URL in a cell cannot autolink either.
  return redact(String(text ?? "").slice(0, MAX_TEXT_CHARS))
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "&#96;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/:\/\//g, ":&#47;&#47;")
    .replace(/\bwww\./gi, "www&#46;");
}

/**
 * Markdown for $GITHUB_STEP_SUMMARY (appended by the CLI). PASS:
 * counts only. FAIL: counts + File|Test|Error table, whole block
 * capped at 50 lines with an overflow line. Never an annotation.
 */
export function buildSummary({ shard, total = 8, exitCode, failures = [], report = null, fallbackReason = null }) {
  // Counts are untrusted JSON too: only show them when ALL three
  // are finite non-negative numbers, else fall back to the parsed
  // failure count (a string/Infinity count must not reach markdown).
  const counts =
    report &&
    [report.numTotalTests, report.numPassedTests, report.numFailedTests].every(
      (n) => Number.isFinite(n) && n >= 0
    )
      ? `${report.numPassedTests} passed, ${report.numFailedTests} failed, ${report.numTotalTests} total`
      : `${failures.length} failed test(s) parsed`;
  if (exitCode === 0) {
    return [
      `### Advisory shard ${shard}/${total}: PASS (non-blocking)`,
      "",
      counts,
      "",
    ].join("\n");
  }
  const lines = [
    `### Advisory shard ${shard}/${total}: FAIL (exit ${exitCode}, non-blocking)`,
    "",
    counts,
    "",
  ];
  if (fallbackReason) {
    lines.push(truncate(escapeCell(fallbackReason), MAX_TEXT_CHARS), "");
    return lines.join("\n");
  }
  lines.push("| File | Test | Error |", "| --- | --- | --- |");
  // Reserve one line for the overflow note + trailing blank.
  const maxRows = MAX_SUMMARY_LINES - lines.length - 2;
  const shown = failures.slice(0, Math.max(0, maxRows));
  for (const f of shown) {
    // Cell caps AFTER escapeCell: escapes expand (&#96; is 5 chars
    // for one backtick), so capping the raw text first would let
    // a cell emit several times its cap.
    lines.push(
      `| ${truncate(escapeCell(f.file ?? "(unknown file)"), 80)} | ${truncate(escapeCell(f.test), 160)} | ${truncate(escapeCell(f.message), 200)} |`
    );
  }
  if (failures.length > shown.length) {
    lines.push(`+${failures.length - shown.length} more failed test(s) in log artifact`);
  }
  lines.push("");
  return lines.join("\n");
}

function parseArgs(argv) {
  const args = { total: 8, exitCode: 0, shard: "?", json: null, summary: null };
  for (let i = 2; i < argv.length; i++) {
    const next = argv[i + 1];
    if (argv[i] === "--shard") args.shard = next, i++;
    else if (argv[i] === "--total") args.total = Number(next) || 8, i++;
    else if (argv[i] === "--exit-code") args.exitCode = Number(next) || 0, i++;
    else if (argv[i] === "--json") args.json = next, i++;
    else if (argv[i] === "--summary") args.summary = next, i++;
  }
  return args;
}

/**
 * Read the vitest JSON report, emit at most one annotation to
 * stdout, append the summary. Returns nothing; never throws for
 * report problems (they become the fallback annotation when vitest
 * failed). Caller (CLI) always exits 0.
 */
export function runReport({ shard, total, exitCode, json, summary }) {
  let report = null;
  let failures = [];
  let fallbackReason = null;
  if (!json) {
    fallbackReason = "vitest JSON report path not given";
  } else {
    let stat = null;
    try {
      stat = fs.statSync(json);
    } catch {
      fallbackReason = "vitest JSON report missing";
    }
    if (stat && stat.size === 0) fallbackReason = "vitest JSON report empty";
    else if (stat && stat.size > MAX_JSON_BYTES) {
      fallbackReason = "vitest JSON report oversize (>32MiB)";
    } else if (stat) {
      try {
        report = JSON.parse(fs.readFileSync(json, "utf-8"));
      } catch {
        fallbackReason = "vitest JSON report invalid";
      }
    }
  }
  if (report) {
    failures = extractFailures(report);
    if (exitCode !== 0 && failures.length === 0) {
      fallbackReason = "no failures parsed from vitest JSON report";
    }
  }
  if (exitCode === 0) {
    // Passing shard: summary counts only, never an annotation --
    // even if the JSON report is unusable.
    fallbackReason = null;
    failures = [];
  } else {
    console.log(
      buildAnnotation({ shard, total, exitCode, failures, fallbackReason })
    );
  }
  const summaryPath = summary || process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    try {
      fs.appendFileSync(
        summaryPath,
        buildSummary({ shard, total, exitCode, failures, report, fallbackReason })
      );
    } catch {
      // Summary is best-effort; the annotation already went out and
      // the CLI must still exit 0.
    }
  }
}

function main(argv) {
  try {
    runReport(parseArgs(argv));
  } catch (err) {
    // Last-resort single annotation; still exit 0 (ci.yml preserves
    // the vitest exit code itself).
    try {
      const args = parseArgs(argv);
      if (args.exitCode !== 0) {
        console.log(
          buildAnnotation({
            shard: args.shard,
            total: args.total,
            exitCode: args.exitCode,
            fallbackReason: `advisory report failed: ${err?.message || err}`,
          })
        );
      }
    } catch {
      // Nothing safe left to emit.
    }
  }
  return 0;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(main(process.argv));
