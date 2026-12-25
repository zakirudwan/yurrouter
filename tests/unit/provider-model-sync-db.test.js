// YurRouter — provider model sync pool against a real SQLite DB.
// Run: cd tests && npx vitest run unit/provider-model-sync-db.test.js

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

let tempDir;
let sync;
let localDb;
let createProviderConnection;
let adapter;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yurrouter-model-sync-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  localDb = await import("@/lib/localDb");
  const db = await import("@/lib/db/index.js");
  await db.initDb();
  const { getAdapter } = await import("@/lib/db/driver.js");
  adapter = await getAdapter();
  ({ createProviderConnection } = await import("@/models/index.js"));
  sync = await import("@/lib/yur/providerModelSync.js");
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

beforeEach(async () => {
  adapter.run("DELETE FROM providerConnections");
  adapter.run("DELETE FROM kv WHERE scope = 'customModels'");
  await localDb.updateSettings({ providerModelSync: {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete globalThis.__yurProviderModelSyncPool;
});

async function seedConnection(extra = {}) {
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  return createProviderConnection({
    provider: "openai",
    authType: "apikey",
    name: `sync-${stamp}`,
    apiKey: `sk-sync-secret-${stamp}`,
    testStatus: "active",
    ...extra,
  });
}

describe("provider model sync pool dengan database SQLite nyata", () => {
  it("menyimpan hasil sync ke custom model dan settings", async () => {
    const connection = await seedConnection();
    await localDb.updateSettings({
      providerModelSync: {
        openai: { autoSync: true, lastSyncedAt: "2000-01-01T00:00:00.000Z" },
      },
    });

    const fetchMock = vi.fn(async (url, init) => {
      expect(String(url)).toBe(`http://127.0.0.1:${process.env.PORT || "20129"}/api/providers/${connection.id}/models`);
      expect(init.headers["x-9r-cli-token"]).toBeTruthy();
      return Response.json({ models: [{ id: "gpt-4o", name: "GPT-4o" }] });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await sync.runDueProviderModelSyncs();
    expect(result).toEqual({ ran: 1, queued: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const models = await localDb.getCustomModels();
    expect(models.map((m) => [m.providerAlias, m.id, m.name, m.source]))
      .toEqual([["openai", "gpt-4o", "GPT-4o", "upstream"]]);

    const settings = await localDb.getSettings();
    expect(settings.providerModelSync.openai.lastSyncError).toBeNull();
    expect(settings.providerModelSync.openai.lastSyncCount).toBe(1);
    expect(settings.providerModelSync.openai.lastSyncedAt).not.toBe("2000-01-01T00:00:00.000Z");

    // Credentials and CLI token must never be persisted in settings.
    const serialized = JSON.stringify(settings);
    expect(serialized).not.toContain(connection.apiKey);
    expect(serialized).not.toContain(fetchMock.mock.calls[0][1].headers["x-9r-cli-token"]);
  });

  it("mempertahankan katalog tersimpan saat refresh gagal", async () => {
    await seedConnection();
    const oldSeen = "2026-01-01T00:00:00.000Z";
    const lastGoodSync = "2026-12-01T00:00:00.000Z";
    await localDb.addCustomModel({
      providerAlias: "openai",
      id: "old-model",
      type: "llm",
      name: "Custom Old Name",
      source: "upstream",
      lastSeenAt: oldSeen,
    });
    await localDb.updateSettings({
      providerModelSync: {
        openai: { autoSync: true, lastSyncedAt: lastGoodSync },
      },
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ error: "upstream down" }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    )));

    const result = await sync.runDueProviderModelSyncs();
    expect(result).toEqual({ ran: 0, queued: 1 });

    const models = await localDb.getCustomModels();
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      providerAlias: "openai",
      id: "old-model",
      name: "Custom Old Name",
      source: "upstream",
      lastSeenAt: oldSeen,
    });

    const settings = await localDb.getSettings();
    expect(settings.providerModelSync.openai.lastSyncedAt).toBe(lastGoodSync);
    expect(settings.providerModelSync.openai.lastSyncError).toBe("upstream down");

    // Retry window prevents a second fetch immediately.
    expect(await sync.runDueProviderModelSyncs()).toEqual({ ran: 0, queued: 0 });
  });
});
