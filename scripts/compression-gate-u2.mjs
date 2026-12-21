#!/usr/bin/env node
// CLI offline gate kompresi U2: baca event shadow JSONL + usage JSON
// + korpus sesi, tulis laporan verdict. READ-ONLY: satu-satunya
// tulisan adalah --out; nol DB, nol endpoint publik, nol jaringan.
//
//   node scripts/compression-gate-u2.mjs \
//     --events-dir <dir> --usage <usage.json> --corpus <dir> \
//     [--since <ISO> --until <ISO>] [--legacy-window-explicit] \
//     (--synthetic | --live) --out report.json
//
// Pilihan --synthetic/--live WAJIB eksplisit tepat satu: tanpa
// keduanya (atau keduanya) exit 1 — data sintetis tidak boleh
// menyelinap jadi GO penuh karena flag lupa. Penanda sintetis
// korpus di data juga memaksa synthetic di evaluator. inputHash
// mencakup mode + jendela selain byte input.
// Exit: 0 GO/CONDITIONAL_GO, 2 NO_GO, 3 INSUFFICIENT_DATA, 1 error.
// --since/--until wajib berpasangan; --legacy-window-explicit hanya
// sah bersama --since (caller menyatakan jendela eksplisit).
// Format korpus tertutup: sessions.json (array sesi) + manifest.json
// opsional; file lain/symlink di corpus dir ditolak, dan setiap file
// korpus wajib resolve di dalam corpus dir (anti traversal).
import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import { evaluateCompressionGateU2 } from "../src/lib/yur/compressionShadowGateU2.js";

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_LINE_BYTES = 256 * 1024;

function fail(message) {
  console.error(`compression-gate-u2: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = {};
  const flags = new Set(["legacy-window-explicit", "synthetic", "live"]);
  const valued = new Set(["events-dir", "usage", "corpus", "since", "until", "out"]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) fail(`argumen tidak dikenal: ${arg}`);
    const name = arg.slice(2);
    if (flags.has(name)) { args[name] = true; continue; }
    if (!valued.has(name)) fail(`opsi tidak dikenal: --${name}`);
    if (i + 1 >= argv.length) fail(`--${name} butuh nilai`);
    args[name] = argv[++i];
  }
  return args;
}

const hash = createHash("sha256");
function readCapped(file, label) {
  let stat;
  try { stat = fs.statSync(file); } catch { fail(`${label} tidak terbaca: ${file}`); }
  if (!stat.isFile()) fail(`${label} bukan file: ${file}`);
  if (stat.size > MAX_FILE_BYTES) fail(`${label} melebihi cap ${MAX_FILE_BYTES} byte: ${file}`);
  const bytes = fs.readFileSync(file);
  hash.update(label); hash.update("\0"); hash.update(bytes); hash.update("\0");
  return bytes;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!!args.synthetic === !!args.live) {
    fail("wajib tepat satu pilihan eksplisit: --synthetic atau --live");
  }
  const hasSince = !!args.since;
  const hasUntil = !!args.until;
  if (hasSince !== hasUntil) fail("--since dan --until wajib berpasangan");
  if (args["legacy-window-explicit"] && !hasSince) {
    fail("--legacy-window-explicit hanya sah bersama --since");
  }
  if (!args["events-dir"] && !args.usage && !args.corpus) {
    fail("butuh minimal satu input: --events-dir / --usage / --corpus");
  }
  let sinceMs; let untilMs;
  if (hasSince) {
    sinceMs = Date.parse(args.since);
    untilMs = Date.parse(args.until);
    if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || untilMs < sinceMs) {
      fail("jendela --since/--until tidak sah");
    }
  }

  const accounting = {
    eventFiles: 0, eventLines: 0, malformedLines: 0, oversizeLines: 0,
    usageRows: 0, corpusSessions: 0,
  };

  let events = [];
  if (args["events-dir"]) {
    const dir = path.resolve(args["events-dir"]);
    for (const name of ["events.jsonl.1", "events.jsonl"]) {
      const file = path.join(dir, name);
      if (!fs.existsSync(file)) continue;
      const text = readCapped(file, `events:${name}`).toString("utf8");
      accounting.eventFiles++;
      for (const line of text.split("\n")) {
        if (!line) continue;
        accounting.eventLines++;
        if (Buffer.byteLength(line) > MAX_LINE_BYTES) { accounting.oversizeLines++; continue; }
        try {
          const ev = JSON.parse(line);
          if (!ev || typeof ev !== "object" || Array.isArray(ev)) {
            accounting.malformedLines++; continue;
          }
          events.push(ev);
        } catch { accounting.malformedLines++; }
      }
    }
  }

  let usageRows = [];
  if (args.usage) {
    const text = readCapped(path.resolve(args.usage), "usage").toString("utf8");
    let parsed;
    try { parsed = JSON.parse(text); } catch { fail("usage JSON rusak"); }
    usageRows = Array.isArray(parsed) ? parsed
      : Array.isArray(parsed?.usageRows) ? parsed.usageRows
      : Array.isArray(parsed?.rows) ? parsed.rows : null;
    if (!usageRows) fail("usage harus array atau {usageRows:[...]}");
    accounting.usageRows = usageRows.length;
  }

  let corpusSessions = null;
  if (args.corpus) {
    const dir = path.resolve(args.corpus);
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { fail(`corpus dir tidak terbaca: ${dir}`); }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) fail(`symlink di corpus dir ditolak: ${entry.name}`);
      if (!["sessions.json", "manifest.json"].includes(entry.name)) {
        fail(`file korpus tidak dikenal ditolak: ${entry.name}`);
      }
      // Resolve + prefix: file korpus wajib di dalam corpus dir.
      const resolved = path.resolve(dir, entry.name);
      if (!resolved.startsWith(dir + path.sep)) fail(`path traversal ditolak: ${entry.name}`);
    }
    const sessionsFile = path.join(dir, "sessions.json");
    if (!fs.existsSync(sessionsFile)) fail("corpus dir tanpa sessions.json");
    if (fs.existsSync(path.join(dir, "manifest.json"))) {
      readCapped(path.join(dir, "manifest.json"), "corpus:manifest.json");
    }
    const text = readCapped(sessionsFile, "corpus:sessions.json").toString("utf8");
    let parsed;
    try { parsed = JSON.parse(text); } catch { fail("sessions.json rusak"); }
    if (!Array.isArray(parsed)) fail("sessions.json harus array sesi");
    corpusSessions = parsed;
    accounting.corpusSessions = parsed.length;
  }

  // Hash mencakup mode + jendela: laporan live vs synthetic atas
  // byte input sama tidak boleh ber-hash sama.
  hash.update(`mode:${args.synthetic ? "synthetic" : "live"}\0`);
  hash.update(`window:${hasSince ? `${args.since}/${args.until}` : "none"}\0`);
  hash.update(`legacy:${args["legacy-window-explicit"] ? "explicit" : "default"}\0`);
  let report;
  try {
    report = evaluateCompressionGateU2(
      { events, usageRows, corpusSessions },
      {
        sinceMs, untilMs,
        legacyWindowExplicit: args["legacy-window-explicit"] === true,
        synthetic: args.synthetic === true,
      });
  } catch {
    // Evaluator tidak boleh throw; bila tetap throw, CLI tetap
    // mengeluarkan verdict terstruktur, bukan stack trace.
    report = {
      v: 1, verdict: "INSUFFICIENT_DATA",
      synthetic: args.synthetic === true,
      reasons: ["evaluator_error"], conditionalReasons: [],
    };
  }
  const out = {
    ...report,
    inputHash: hash.digest("hex"),
    accounting,
    generatedBy: "compression-gate-u2-cli",
  };
  const serialized = JSON.stringify(out, null, 2) + "\n";
  if (args.out) fs.writeFileSync(path.resolve(args.out), serialized);
  else process.stdout.write(serialized);
  console.error(`verdict=${report.verdict} synthetic=${report.synthetic} `
    + `reasons=${report.reasons.join(",") || "-"} `
    + `conditional=${report.conditionalReasons.join(",") || "-"}`);
  process.exit(report.verdict === "GO" || report.verdict === "CONDITIONAL_GO" ? 0
    : report.verdict === "NO_GO" ? 2 : 3);
}

main();
