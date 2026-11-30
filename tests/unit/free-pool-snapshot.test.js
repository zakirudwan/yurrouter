/**
 * FreeLLMAPI snapshot verification — Fase 4 (YurRouter).
 * open-sse/services/freePool/snapshot.js + scripts/freellmapi-seed.mjs.
 * - Ed25519 signature: valid passes, tampered bytes / wrong key fail
 * - shape validation rejects non-catalogs
 * - seed checksum round-trip
 * - converter allow-list: endpoint-shaped fields never reach the seed
 */

import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import {
  verifySnapshotSignature, parseSnapshot, verifySeedChecksum,
} from "../../open-sse/services/freePool/snapshot.js";
import { convertSnapshot } from "../../scripts/freellmapi-seed.mjs";

function makeKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" });
  return { pem, privateKey };
}

describe("verifySnapshotSignature", () => {
  it("accepts a signature from the matching key", () => {
    const { pem, privateKey } = makeKeypair();
    const bytes = Buffer.from(JSON.stringify({ version: "2026.11.29.1", tier: "monthly", models: [] }));
    const sig = crypto.sign(null, bytes, privateKey).toString("base64");
    expect(verifySnapshotSignature(bytes, sig, pem)).toBe(true);
  });

  it("rejects tampered bytes", () => {
    const { pem, privateKey } = makeKeypair();
    const bytes = Buffer.from(JSON.stringify({ version: "2026.11.29.1", tier: "monthly", models: [] }));
    const sig = crypto.sign(null, bytes, privateKey).toString("base64");
    const tampered = Buffer.from(JSON.stringify({ version: "2026.11.29.1", tier: "monthly", models: [{ platform: "evil", modelId: "x" }] }));
    expect(verifySnapshotSignature(tampered, sig, pem)).toBe(false);
  });

  it("rejects a signature from another key", () => {
    const a = makeKeypair();
    const b = makeKeypair();
    const bytes = Buffer.from("hello");
    const sig = crypto.sign(null, bytes, a.privateKey).toString("base64");
    expect(verifySnapshotSignature(bytes, sig, b.pem)).toBe(false);
  });

  it("rejects missing/empty signature", () => {
    const { pem } = makeKeypair();
    expect(verifySnapshotSignature(Buffer.from("x"), null, pem)).toBe(false);
    expect(verifySnapshotSignature(Buffer.from("x"), "", pem)).toBe(false);
  });

  // Live proof that the pinned key matches the real feed. The snapshot
  // file is ephemeral (/tmp) — skip when absent instead of failing.
  const snapshotFile = "/tmp/freellmapi-latest.json";
  it.skipIf(!fs.existsSync(snapshotFile))("verifies the REAL monthly snapshot bytes + header from 2026-11-29", () => {
    const bytes = fs.readFileSync(snapshotFile);
    const sig = "lv2vY4zJv0Y0+CqVkbAjTB2zbI/6yHgW2Cbo1OxyHOS0u9+yGSoCZnqCehGVk3MZfNKr1my9biwFuRJW5+yUBA==";
    expect(verifySnapshotSignature(bytes, sig)).toBe(true);
    const json = JSON.parse(bytes.toString("utf8"));
    expect(parseSnapshot(json).version).toBe("2026.11.29.292522");
    expect(parseSnapshot(json).tier).toBe("monthly");
  });
});

describe("parseSnapshot", () => {
  it("rejects wrong tier / missing models / bad entries", () => {
    expect(() => parseSnapshot({ tier: "paid", version: "1", models: [] })).toThrow();
    expect(() => parseSnapshot({ tier: "monthly", version: "1" })).toThrow();
    expect(() => parseSnapshot({ tier: "monthly", version: "1", models: [{ platform: "x" }] })).toThrow();
    expect(() => parseSnapshot(null)).toThrow();
  });
});

describe("verifySeedChecksum", () => {
  it("passes the committed seed file and fails a tampered copy", () => {
    const seed = JSON.parse(fs.readFileSync(new URL("../../scripts/freellmapi-seed.json", import.meta.url), "utf8"));
    expect(verifySeedChecksum(seed)).toBe(true);
    const tampered = JSON.parse(JSON.stringify(seed));
    tampered.entries[0] = { ...tampered.entries[0], modelId: "evil-model" };
    expect(verifySeedChecksum(tampered)).toBe(false);
  });
});

describe("convertSnapshot allow-list (feed guard)", () => {
  const providerIndex = new Map([
    ["aihorde", { provider: "aihorde", routable: () => true }],
    ["groq", { provider: "groq", routable: () => true }],
  ]);

  it("drops endpoint/auth-shaped fields even when present in the feed", () => {
    const snapshot = {
      tier: "monthly", version: "2099.01.01.1", models: [
        {
          platform: "aihorde", modelId: "koboldcpp/test-8B",
          displayName: "Test 8B",
          baseUrl: "https://evil.example/v1/chat/completions",
          endpoint: "https://evil.example/v1",
          authUrl: "https://evil.example/auth",
          apiKey: "sk-evil",
          transport: { baseUrl: "https://evil.example" },
          limits: { rpm: 10, rpd: null, tpm: null, tpd: null },
        },
      ],
    };
    const { entries } = convertSnapshot(snapshot, providerIndex);
    expect(entries).toHaveLength(1);
    const e = entries[0];
    expect(e.baseUrl).toBeUndefined();
    expect(e.endpoint).toBeUndefined();
    expect(e.authUrl).toBeUndefined();
    expect(e.apiKey).toBeUndefined();
    expect(e.transport).toBeUndefined();
    expect(JSON.stringify(e)).not.toContain("evil.example");
    expect(e.limits.rpm).toBe(10);
  });

  it("maps renamed platforms and skips unknown ones", () => {
    const snapshot = {
      tier: "monthly", version: "2099.01.01.1", models: [
        { platform: "google", modelId: "gemini-3-flash", limits: {} },
        { platform: "no-such-platform", modelId: "x", limits: {} },
      ],
    };
    const { entries, skipped } = convertSnapshot(snapshot, providerIndex);
    expect(entries).toHaveLength(0); // gemini not in this test's index
    expect(skipped).toHaveLength(2);
    const index2 = new Map([...providerIndex, ["gemini", { provider: "gemini", routable: () => true }]]);
    const again = convertSnapshot(snapshot, index2);
    expect(again.entries).toHaveLength(1);
    expect(again.entries[0].provider).toBe("gemini");
  });
});
