// Generate the committed FreeLLMAPI seed catalog for the YurRouter free pool.
//
// Reads a FreeLLMAPI monthly snapshot (public, no auth —
// https://api.freellmapi.co/v1/latest, MIT-licensed repo
// tashfeenahmed/freellmapi) and converts it to the compact seed file the
// router applies on first boot (scripts/freellmapi-seed.json).
//
// Usage:
//   node scripts/freellmapi-seed.mjs [snapshot.json]
//   (defaults to /tmp/freellmapi-latest.json; download it first with curl)
//
// NOTE: snapshot.js dynamically imports the bare specifier "open-sse/...",
// which only resolves under Next.js/jsconfig paths. Under plain node, create
// a temporary symlink first and remove it after the run:
//   ln -s ../open-sse node_modules/open-sse && node scripts/freellmapi-seed.mjs ...; rm node_modules/open-sse
//
// The conversion itself (allow-list mapping, platform mapping, power
// derivation) lives in open-sse/services/freePool/snapshot.js — the runtime
// snapshot refresh uses the exact same code, so the seed and the live
// refresh can never drift apart.

import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { convertSnapshot, buildProviderIndex, SNAPSHOT_URL } from "../open-sse/services/freePool/snapshot.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

export { convertSnapshot, buildProviderIndex, SNAPSHOT_URL };

async function main() {
  const input = process.argv[2] || "/tmp/freellmapi-latest.json";
  const snapshot = JSON.parse(fs.readFileSync(input, "utf8"));
  if (snapshot?.tier !== "monthly" && snapshot?.tier !== "live") {
    throw new Error(`unexpected snapshot tier: ${JSON.stringify(snapshot?.tier)}`);
  }
  const providerIndex = await buildProviderIndex();
  const { entries, skipped } = convertSnapshot(snapshot, providerIndex);
  const seed = {
    meta: {
      source: "freellmapi-monthly-snapshot",
      sourceUrl: SNAPSHOT_URL,
      sourceLicense: "MIT (tashfeenahmed/freellmapi)",
      snapshotVersion: snapshot.version || null,
      snapshotGeneratedAt: snapshot.generatedAt || null,
      snapshotTier: snapshot.tier || null,
      generatedAt: new Date().toISOString(),
      entries: entries.length,
    },
    entries,
  };
  // The checksum covers the entries array only, so verification is a plain
  // re-hash of the parsed entries (no key-order fragility).
  seed.meta.sha256 = crypto.createHash("sha256").update(JSON.stringify(entries)).digest("hex");
  const final = JSON.stringify(seed, null, 2);
  fs.writeFileSync(path.join(REPO, "scripts/freellmapi-seed.json"), final);
  const byReason = {};
  for (const s of skipped) byReason[s.reason] = (byReason[s.reason] || 0) + 1;
  const byPlatform = {};
  for (const s of skipped) byPlatform[s.platform] = (byPlatform[s.platform] || 0) + 1;
  const routable = entries.filter((e) => e.routable).length;
  const report = {
    snapshotVersion: snapshot.version || null,
    snapshotGeneratedAt: snapshot.generatedAt || null,
    snapshotModels: Array.isArray(snapshot.models) ? snapshot.models.length : 0,
    seedEntries: entries.length,
    routableEntries: routable,
    nonRoutableEntries: entries.length - routable,
    skipped: skipped.length,
    skippedByReason: byReason,
    skippedByPlatform: byPlatform,
    seedSha256: seed.meta.sha256,
    generatedAt: seed.meta.generatedAt,
  };
  fs.writeFileSync(path.join(REPO, "scripts/freellmapi-seed-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(HERE, "freellmapi-seed.mjs");
if (isMain) main().catch((err) => { console.error(err); process.exit(1); });
