// YurRouter Fase S (item 12) — impor/ekspor OAuth dari file (scope backup).
// Jalur yang sama dengan backup terenkripsi Fase 6; scope "oauth" hanya
// membawa koneksi OAuth dan impornya MERGE (tanpa wipe).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  encryptPayload, decryptBackup, BACKUP_MAGIC,
} from "../../src/lib/yur/backup.js";

const PASSPHRASE = "rahasia-kuat-123";

function oauthConn(id = "c-oauth-1") {
  return {
    id, provider: "antigravity", authType: "oauth", name: "Antigravity",
    email: "test@example.com", refreshToken: "RT-SECRET-1", accessToken: "AT-SECRET-1",
  };
}

function apikeyConn(id = "c-api-1") {
  return {
    id, provider: "openai", authType: "apikey", name: "OA Test", apiKey: "sk-test-SECRET",
  };
}

describe("envelope scope (murni, tanpa DB)", () => {
  it("scope oauth tersimpan di envelope + terbaca kembali", () => {
    const env = encryptPayload({ providerConnections: [oauthConn()] }, { passphrase: PASSPHRASE, scope: "oauth" });
    expect(env.magic).toBe(BACKUP_MAGIC);
    expect(env.scope).toBe("oauth");
    const { payload, scope } = decryptBackup(env, PASSPHRASE);
    expect(scope).toBe("oauth");
    expect(payload.providerConnections).toHaveLength(1);
    expect(payload.providerConnections[0].refreshToken).toBe("RT-SECRET-1");
    expect(JSON.stringify(env)).not.toContain("RT-SECRET-1");
  });

  it("berkas lama tanpa scope = full", () => {
    const env = encryptPayload({ providerConnections: [oauthConn()] }, { passphrase: PASSPHRASE });
    expect(env.scope).toBe("full");
    delete env.scope;
    const { scope } = decryptBackup(env, PASSPHRASE);
    expect(scope).toBe("full");
  });

  it("apiKeys hashed key:null+keyHash lolos; legacy string + stripped tetap", { timeout: 30000 }, () => {
    for (const apiKeys of [
      [{ id: "k1", key: null, keyHash: "hash-abc" }],
      [{ id: "k1", key: "sk-legacy" }],
      // Bentuk ekspor persis exportDb untuk key legacy belum ter-hash.
      [{ id: "k1", key: "sk-legacy", keyHash: null, keyPrefix: null }],
      [{ id: "k1" }], // stripped: key undefined hilang di JSON
    ]) {
      const env = encryptPayload({ apiKeys }, { passphrase: PASSPHRASE });
      expect(decryptBackup(env, PASSPHRASE).payload.apiKeys).toEqual(apiKeys);
    }
  });

  it("apiKeys key null tanpa keyHash / non-string ditolak", { timeout: 30000 }, () => {
    for (const apiKeys of [
      [{ id: "k1", key: null }],
      [{ id: "k1", key: null, keyHash: "" }],
      [{ id: "k1", key: 123 }],
      [{ id: "k1", key: null, keyHash: 123 }],
      [{ id: "k1", key: "sk-x", keyHash: 123 }],
      [{ id: "k1", key: "sk-x", keyHash: "" }],
    ]) {
      const env = encryptPayload({ apiKeys }, { passphrase: PASSPHRASE });
      expect(() => decryptBackup(env, PASSPHRASE)).toThrow(/apiKeys/);
    }
  });

  it("scope tidak dikenal ditolak", async () => {
    const { createBackup } = await import("../../src/lib/yur/backup.js");
    await expect(createBackup({ passphrase: PASSPHRASE, scope: "bogus" })).rejects.toThrow("Scope backup");
  });
});

describe("createBackup + restoreBackup scope oauth (DB sementara)", () => {
  let tempDir;
  const originalDataDir = process.env.DATA_DIR;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yurrouter-oauth-"));
    process.env.DATA_DIR = tempDir;
    delete global._dbAdapter;
    vi.resetModules();
  });

  afterEach(() => {
    try { global._dbAdapter?.instance?.close?.(); } catch {}
    delete global._dbAdapter;
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
  });

  async function seed() {
    const { createProviderConnection, getProviderConnections } = await import("@/lib/db/repos/connectionsRepo.js");
    const { createApiKey, getApiKeys } = await import("@/lib/db/repos/apiKeysRepo.js");
    const oauth = await createProviderConnection(oauthConn());
    const apikey = await createProviderConnection(apikeyConn());
    const key = await createApiKey("Router Key", "machine-test-1");
    return { oauth, apikey, key, getProviderConnections, getApiKeys };
  }

  it("ekspor oauth hanya membawa koneksi OAuth (token ikut, terenkripsi)", { timeout: 30000 }, async () => {
    const { oauth, apikey } = await seed();
    const { createBackup, decryptBackup: dec } = await import("../../src/lib/yur/backup.js");
    const env = await createBackup({ passphrase: PASSPHRASE, scope: "oauth" });
    expect(env.scope).toBe("oauth");
    expect(JSON.stringify(env)).not.toContain("RT-SECRET-1");
    expect(JSON.stringify(env)).not.toContain("sk-test-SECRET");
    const { payload, scope } = dec(env, PASSPHRASE);
    expect(scope).toBe("oauth");
    expect(payload.providerConnections.map((c) => c.id)).toEqual([oauth.id]);
    expect(payload.providerConnections[0].refreshToken).toBe("RT-SECRET-1");
    expect(payload.apiKeys).toBeUndefined();
    expect(payload.settings).toBeUndefined();
    expect(payload.combos).toBeUndefined();

    const full = await createBackup({ passphrase: PASSPHRASE, scope: "full" });
    const fullPayload = dec(full, PASSPHRASE).payload;
    expect(fullPayload.providerConnections.map((c) => c.id).sort()).toEqual([oauth.id, apikey.id].sort());
    expect(fullPayload.apiKeys).toHaveLength(1);
  });

  it("restore oauth = merge: koneksi kembali, API key + koneksi apikey utuh", async () => {
    const { oauth, getProviderConnections, getApiKeys } = await seed();
    const { createBackup, restoreBackup } = await import("../../src/lib/yur/backup.js");
    const { deleteProviderConnection, getProviderConnectionById } = await import("@/lib/db/repos/connectionsRepo.js");
    const env = await createBackup({ passphrase: PASSPHRASE, scope: "oauth" });

    // Simulasi perangkat baru yang kehilangan akun OAuth-nya.
    await deleteProviderConnection(oauth.id);
    expect((await getProviderConnections()).map((c) => c.authType)).toEqual(["apikey"]);

    const summary = await restoreBackup(env, PASSPHRASE);
    expect(summary.scope).toBe("oauth");
    expect(summary.merged).toBe(true);
    expect(summary.providerConnections).toBe(1);
    const restored = await getProviderConnectionById(oauth.id);
    expect(restored?.email).toBe("test@example.com");
    expect(restored?.refreshToken).toBe("RT-SECRET-1");
    // Tidak ada yang ter-wipe: koneksi apikey + API key masih ada.
    expect((await getProviderConnections()).map((c) => c.authType).sort()).toEqual(["apikey", "oauth"]);
    expect(await getApiKeys()).toHaveLength(1);
  });

  it("restore oauth menolak berkas berisi koneksi non-OAuth, DB tidak berubah", async () => {
    const { getProviderConnections } = await seed();
    const { restoreBackup, encryptPayload: enc } = await import("../../src/lib/yur/backup.js");
    const bad = enc(
      { providerConnections: [oauthConn(), apikeyConn()] },
      { passphrase: PASSPHRASE, scope: "oauth" },
    );
    await expect(restoreBackup(bad, PASSPHRASE)).rejects.toThrow("non-OAuth");
    expect((await getProviderConnections())).toHaveLength(2);
  });

  it("roundtrip full hashed: createBackup full -> decrypt + restoreBackup", { timeout: 30000 }, async () => {
    const { getApiKeys } = await seed();
    const { createBackup, restoreBackup, decryptBackup: dec } = await import("../../src/lib/yur/backup.js");
    const env = await createBackup({ passphrase: PASSPHRASE, scope: "full" });
    const { payload } = dec(env, PASSPHRASE);
    expect(payload.apiKeys).toHaveLength(1);
    expect(payload.apiKeys[0].key).toBeNull();
    expect(typeof payload.apiKeys[0].keyHash).toBe("string");
    expect(payload.apiKeys[0].keyHash.length).toBeGreaterThan(0);
    const summary = await restoreBackup(env, PASSPHRASE);
    expect(summary.scope).toBe("full");
    expect(summary.apiKeys).toBe(1);
    expect(await getApiKeys()).toHaveLength(1);
  });

  it("roundtrip full legacy: key plaintext + keyHash null lolos restore", { timeout: 30000 }, async () => {
    const { key } = await seed();
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    db.run(`UPDATE apiKeys SET key = ?, keyHash = NULL, keyPrefix = NULL, mustRotate = 0 WHERE id = ?`, ["sk-legacy", key.id]);
    const { createBackup, restoreBackup, decryptBackup: dec } = await import("../../src/lib/yur/backup.js");
    const env = await createBackup({ passphrase: PASSPHRASE, scope: "full" });
    const { payload } = dec(env, PASSPHRASE);
    expect(payload.apiKeys).toHaveLength(1);
    expect(payload.apiKeys[0]).toMatchObject({ key: "sk-legacy", keyHash: null, keyPrefix: null });
    const summary = await restoreBackup(env, PASSPHRASE);
    expect(summary.scope).toBe("full");
    expect(summary.apiKeys).toBe(1);
    const again = dec(await createBackup({ passphrase: PASSPHRASE, scope: "full" }), PASSPHRASE).payload;
    expect(again.apiKeys[0]).toMatchObject({ key: "sk-legacy", keyHash: null, keyPrefix: null });
  });
});
