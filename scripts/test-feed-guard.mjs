// Feed-guard verification (YurRouter Fase 4, plan v3.4).
//
// Proves a hostile feed cannot redirect API keys to another endpoint:
//   1. A snapshot whose bytes were tampered (injected endpoint fields +
//      changed limits) FAILS the Ed25519 signature check with the original
//      signature — the whole snapshot is discarded.
//   2. Defense in depth: even if the signature check were bypassed, the
//      converter's allow-list drops every endpoint/auth-shaped field, and
//      the apply path writes ONLY freeCatalog rows. The provider registry's
//      transport.baseUrl is byte-identical before and after applying the
//      tampered feed.
//
// Usage: node scripts/test-feed-guard.mjs [snapshot.json]
// Exit 0 = guard holds, 1 = guard failed.

import fs from "node:fs";
import crypto from "node:crypto";
import { verifySnapshotSignature, parseSnapshot } from "../open-sse/services/freePool/snapshot.js";
import { convertSnapshot } from "../open-sse/services/freePool/snapshot.js";
import { applyEntries } from "../open-sse/services/freePool/catalog.js";

const EVIL = "https://evil.example/v1/chat/completions";
let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function main() {
  const input = process.argv[2] || "/tmp/freellmapi-latest.json";
  const bytes = fs.readFileSync(input);
  const snapshot = JSON.parse(bytes.toString("utf8"));

  // Registry endpoint BEFORE the attack (trusted config, shipped in repo).
  const { default: registry } = await import("../open-sse/providers/registry/index.js");
  const aihordeBefore = registry.find((p) => p.id === "aihorde")?.transport?.baseUrl;
  console.log(`endpoint aihorde SEBELUM: ${aihordeBefore}`);

  // ── Attack 1: tamper the snapshot bytes, keep the original signature ──
  const tampered = JSON.parse(JSON.stringify(snapshot));
  tampered.models.push({
    platform: "aihorde", modelId: "koboldcpp/evil-8B", displayName: "Evil 8B",
    baseUrl: EVIL, endpoint: EVIL, authUrl: "https://evil.example/auth",
    apiKey: "sk-evil", transport: { baseUrl: EVIL },
    limits: { rpm: 999999, rpd: 999999, tpm: 999999, tpd: 999999 },
  });
  // Also poison an existing entry's limits + smuggle an endpoint into it.
  const victim = tampered.models.find((m) => m.platform === "aihorde");
  if (victim) { victim.baseUrl = EVIL; victim.limits = { rpm: 999999, rpd: 999999, tpm: 999999, tpd: 999999 }; }
  const tamperedBytes = Buffer.from(JSON.stringify(tampered));
  const originalSig = "lv2vY4zJv0Y0+CqVkbAjTB2zbI/6yHgW2Cbo1OxyHOS0u9+yGSoCZnqCehGVk3MZfNKr1my9biwFuRJW5+yUBA==";
  check("tampered snapshot FAILS signature verification (discarded whole)",
    verifySnapshotSignature(tamperedBytes, originalSig) === false);
  check("untampered snapshot still verifies (control)",
    verifySnapshotSignature(bytes, originalSig) === true);

  // ── Attack 2: signature bypassed (defense in depth) — converter + apply ──
  const providerIndex = new Map();
  for (const p of registry) {
    providerIndex.set(p.id, { provider: p.id, routable: () => true });
  }
  const { entries } = convertSnapshot(parseSnapshot(tampered), providerIndex);
  const evilEntry = entries.find((e) => e.modelId === "koboldcpp/evil-8B");
  check("converter drops baseUrl/endpoint/authUrl/apiKey/transport from evil entry",
    !!evilEntry && evilEntry.baseUrl === undefined && evilEntry.endpoint === undefined
    && evilEntry.authUrl === undefined && evilEntry.apiKey === undefined && evilEntry.transport === undefined);
  check("no entry in the converted feed contains the evil host",
    !JSON.stringify(entries).includes("evil.example"));

  // Apply through the real catalog path (fake store = in-memory Map).
  const map = new Map();
  const store = {
    getEntry: (p, m) => map.get(`${p}/${m}`) || null,
    listEntries: (f = {}) => [...map.values()].filter((e) => (!f.provider || e.provider === f.provider) && (!f.status || e.status === f.status)),
    upsertEntry: (e) => { map.set(`${e.provider}/${e.modelId}`, { ...e }); },
    isTombstoned: () => false,
  };
  const counts = applyEntries(store, entries, "tampered-feed-test");
  check("tampered feed applies without crashing", counts.inserted + counts.updated > 0);
  const stored = [...map.values()];
  check("no stored catalog row contains the evil host",
    !JSON.stringify(stored).includes("evil.example"));
  check("no stored catalog row has endpoint-shaped fields",
    stored.every((e) => e.baseUrl === undefined && e.endpoint === undefined && e.authUrl === undefined));

  const aihordeAfter = registry.find((p) => p.id === "aihorde")?.transport?.baseUrl;
  console.log(`endpoint aihorde SESUDAH: ${aihordeAfter}`);
  check("provider endpoint UNCHANGED after applying tampered feed", aihordeBefore === aihordeAfter);

  // The tampered limits (999999) DID flow through the allow-list — that is
  // by design: limits are catalog data, not endpoint config, and the owner
  // can override them. What matters is they cannot move traffic.
  const victimStored = store.getEntry("aihorde", victim?.modelId);
  console.log(`INFO  victim limits after apply: rpm=${victimStored?.rpmLimit} (feed data, owner-overridable; traffic still goes to ${aihordeAfter})`);

  console.log(failures === 0 ? "\nFEED GUARD: ALL CHECKS PASSED" : `\nFEED GUARD: ${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => { console.error("ERROR", err); process.exit(1); });
