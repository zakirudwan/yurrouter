import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const fullHash = (v) => createHash("sha256").update(String(v)).digest("hex");
const hash16 = (v) => fullHash(v).slice(0, 16);

let tempDir;

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yurrouter-usage-key-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  global._dbAdapter = { instance: null, initPromise: null, logged: false };
});

afterEach(() => {
  delete process.env.DATA_DIR;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("usage-by-key dengan database SQLite nyata", () => {
  it("mencocokkan hash key asli, menghitung key disabled, dan menghapus key terhapus", async () => {
    const db = await import("@/lib/db/index.js");
    await db.initDb();
    const { createApiKey, updateApiKey, deleteApiKey } = await import("@/lib/db/repos/apiKeysRepo.js");
    const { getApiKeyUsageTargets } = await import("@/lib/db/repos/apiKeysRepo.js");

    const keyA = await createApiKey("Team A", "machine-1");
    const keyB = await createApiKey("Team B", "machine-1");
    const keyDisabled = await createApiKey("Disabled", "machine-1");
    const keyDeleted = await createApiKey("Deleted", "machine-1");
    await updateApiKey(keyDisabled.id, { isActive: false });
    await deleteApiKey(keyDeleted.id);
    // createdAt dibuat unik agar urutan laporan deterministik
    // walau beberapa key dibuat dalam milidetik yang sama.
    const { getAdapter } = await import("@/lib/db/driver.js");
    const adapter = await getAdapter();
    adapter.run("UPDATE apiKeys SET createdAt = ? WHERE id = ?",
      ["2026-01-01T00:00:00.000Z", keyA.id]);
    adapter.run("UPDATE apiKeys SET createdAt = ? WHERE id = ?",
      ["2026-01-02T00:00:00.000Z", keyB.id]);
    adapter.run("UPDATE apiKeys SET createdAt = ? WHERE id = ?",
      ["2026-01-03T00:00:00.000Z", keyDisabled.id]);

    const save = (apiKey, model) => db.saveRequestUsage({
      provider: "openai",
      model,
      connectionId: "c1",
      apiKey,
      tokens: { prompt_tokens: 10, completion_tokens: 2 },
      endpoint: "/v1/chat",
      status: "ok",
    });
    await save(keyA.key, "m1");
    await save(keyA.key, "m2");
    await save(keyB.key, "m1");
    await save(keyDisabled.key, "m1");
    await save(keyDeleted.key, "m1");
    await save(null, "m1");

    const targets = await getApiKeyUsageTargets();
    expect(targets.find((t) => t.id === keyA.id).keyHashPrefix).toBe(hash16(keyA.key));
    expect(targets.find((t) => t.id === keyB.id).keyHashPrefix).toBe(hash16(keyB.key));

    const report = await db.getKeyUsage("7d");
    expect(report.map((r) => [r.keyId, r.keyName, r.requests])).toEqual([
      [keyA.id, "Team A", 2],
      [keyB.id, "Team B", 1],
      [keyDisabled.id, "Disabled", 1],
    ]);
    expect(report.map((r) => r.keyId)).not.toContain(keyDeleted.id);
    const reportBody = JSON.stringify(report);
    expect(reportBody).not.toContain(keyA.key);
    expect(reportBody).not.toContain(fullHash(keyA.key));
    expect(reportBody).not.toContain(hash16(keyA.key));

    const filtered = await db.getUsageStats("7d", keyA.id);
    expect(filtered.totalRequests).toBe(2);
    expect(filtered.pending).toEqual({ byAccount: {}, byModel: {} });
    expect(filtered.activeRequests).toEqual([]);
    expect(filtered.errorProvider).toBe("");
    const filteredBody = JSON.stringify(filtered);
    expect(filteredBody).not.toContain(keyA.key);
    expect(filteredBody).not.toContain(fullHash(keyA.key));
    expect(filteredBody).not.toContain(hash16(keyA.key));

    expect(await db.getUsageStats("7d", keyDeleted.id)).toBeNull();
    expect(await db.getKeyUsage("7d", keyDeleted.id)).toEqual([]);

    const globalStats = await db.getUsageStats("7d");
    // 2 (A) + 1 (B) + 1 (disabled) + 1 (deleted key history) + 1 (local)
    expect(globalStats.totalRequests).toBe(6);
  });

  it("baris legacy plaintext dan hash:<sha256> tanpa keyHash tetap cocok", async () => {
    const db = await import("@/lib/db/index.js");
    await db.initDb();
    const { getAdapter } = await import("@/lib/db/driver.js");
    const adapter = await getAdapter();

    const legacyRaw = "legacy-plain-key-0001";
    const hashOnlyRaw = "hash-only-key-0001";
    const { apiKeyUsageHash } = await import("@/lib/db/repos/apiKeysRepo.js");
    expect(apiKeyUsageHash({ key: legacyRaw, keyHash: null })).toBe(hash16(legacyRaw));
    expect(apiKeyUsageHash({ key: `hash:${fullHash(hashOnlyRaw)}`, keyHash: null }))
      .toBe(hash16(hashOnlyRaw));
    expect(apiKeyUsageHash({ key: `hash:${fullHash(hashOnlyRaw)}`, keyHash: fullHash(hashOnlyRaw) }))
      .toBe(hash16(hashOnlyRaw));
    adapter.run(
      `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, accessRestricted, accessAllow, keyHash, keyPrefix)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["legacy-1", legacyRaw, "Legacy", "m1", 1, "2026-01-01T00:00:00.000Z", 0, "[]", null, legacyRaw.slice(0, 12)]
    );
    adapter.run(
      `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, accessRestricted, accessAllow, keyHash, keyPrefix)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["hashonly-1", `hash:${fullHash(hashOnlyRaw)}`, "HashOnly", "m1", 1, "2026-01-02T00:00:00.000Z", 0, "[]", null, null]
    );

    await db.saveRequestUsage({
      provider: "openai", model: "m1", connectionId: "c1",
      apiKey: legacyRaw, tokens: { prompt_tokens: 5, completion_tokens: 1 },
      endpoint: "/v1/chat", status: "ok",
    });
    await db.saveRequestUsage({
      provider: "openai", model: "m2", connectionId: "c1",
      apiKey: hashOnlyRaw, tokens: { prompt_tokens: 7, completion_tokens: 2 },
      endpoint: "/v1/chat", status: "ok",
    });

    const report = await db.getKeyUsage("7d");
    expect(report.map((r) => [r.keyId, r.requests, r.promptTokens])).toEqual([
      ["legacy-1", 1, 5],
      ["hashonly-1", 1, 7],
    ]);
    const filtered = await db.getUsageStats("7d", "legacy-1");
    expect(filtered.totalRequests).toBe(1);
    expect(filtered.totalPromptTokens).toBe(5);
  });
});
