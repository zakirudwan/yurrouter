/**
 * YurRouter Fase 9 — Hardening.
 * - Enkripsi per koneksi (scrypt KEK + HKDF per koneksi + AES-256-GCM),
 *   migrasi malas, round-trip export/import.
 * - Rate limit /v1 per API key (rpm + tpm estimasi, 429 + Retry-After).
 * - Tailscale Linux: auto-download install.sh dihapus (instruksi manual).
 * - API status keamanan.
 *
 * JALANKAN DENGAN DATA_DIR EKSPLISIT (pelajaran Fase 7): vitest mengimpor
 * modul yur yang memicu migrasi DB ke DATA_DIR default bila tidak disetel.
 *   DATA_DIR=/tmp/yurrouter-test-fase9 npx vitest run tests/unit/yur-fase9.test.js --config tests/vitest.config.js
 */

import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yurrouter-test-fase9-"));
process.env.DATA_DIR = TMP;

let connCrypto;
let connectionsRepo;
let dbIndex;
let apiKeysRepo;
let rateLimit;
let tailscaleMod;
let securityRoute;
let rateLimitRoute;
let dbAdapter;

const FAKE_API_KEY = "sk-test-fase9-AAAAAAAAAAAAAAAA";
const FAKE_TOKEN = "tok-test-fase9-BBBBBBBBBBBBBBBB";

beforeAll(async () => {
  connCrypto = await import("../../src/lib/yur/connCrypto.js");
  connectionsRepo = await import("../../src/lib/db/repos/connectionsRepo.js");
  dbIndex = await import("../../src/lib/db/index.js");
  apiKeysRepo = await import("../../src/lib/db/repos/apiKeysRepo.js");
  rateLimit = await import("../../src/lib/yur/rateLimit.js");
  tailscaleMod = await import("../../src/lib/tunnel/tailscale/tailscale.js");
  securityRoute = await import("../../src/app/api/yur/security/route.js");
  rateLimitRoute = await import("../../src/app/api/yur/security/rate-limit/route.js");
  const driver = await import("../../src/lib/db/driver.js");
  dbAdapter = await driver.getAdapter();
});

// ─── Enkripsi per koneksi (murni) ───────────────────────────────────────────

describe("connCrypto: enkripsi per koneksi", () => {
  it("round-trip: rahasia top-level + bersarang kembali utuh", () => {
    const data = {
      apiKey: FAKE_API_KEY,
      accessToken: FAKE_TOKEN,
      providerSpecificData: { nested: { token: "nested-secret-123" }, keep: "biasa" },
      displayName: "Koneksi Tes",
    };
    const { data: cleaned, envelope } = connCrypto.encryptConnectionData(data, "conn-1");
    expect(envelope).not.toBeNull();
    expect(envelope.v).toBe(1);
    expect(JSON.stringify(cleaned)).not.toContain(FAKE_API_KEY);
    expect(JSON.stringify(cleaned)).not.toContain(FAKE_TOKEN);
    expect(JSON.stringify(cleaned)).not.toContain("nested-secret-123");
    expect(cleaned.displayName).toBe("Koneksi Tes");
    expect(cleaned.providerSpecificData.keep).toBe("biasa");
    const { data: back, state } = connCrypto.decryptConnectionData({ ...cleaned, _yurEnc: envelope }, "conn-1");
    expect(state).toBe("encrypted");
    expect(back.apiKey).toBe(FAKE_API_KEY);
    expect(back.accessToken).toBe(FAKE_TOKEN);
    expect(back.providerSpecificData.nested.token).toBe("nested-secret-123");
  });

  it("tanpa rahasia: tidak ada envelope", () => {
    const { data, envelope } = connCrypto.encryptConnectionData({ displayName: "x" }, "conn-2");
    expect(envelope).toBeNull();
    expect(connCrypto.getConnectionSecretsState(data)).toBe("none");
  });

  it("plaintext lama terdeteksi (state plaintext)", () => {
    expect(connCrypto.getConnectionSecretsState({ apiKey: "sk-lama" })).toBe("plaintext");
    const { state } = connCrypto.decryptConnectionData({ apiKey: "sk-lama" }, "conn-3");
    expect(state).toBe("plaintext");
  });

  it("ciphertext sama, koneksi beda -> envelope beda (salt per koneksi)", () => {
    const a = connCrypto.encryptConnectionData({ apiKey: FAKE_API_KEY }, "conn-a");
    const b = connCrypto.encryptConnectionData({ apiKey: FAKE_API_KEY }, "conn-b");
    expect(a.envelope.data).not.toBe(b.envelope.data);
    expect(a.envelope.salt).not.toBe(b.envelope.salt);
  });

  it("envelope dibuka dengan connectionId lain -> error (kunci terikat koneksi)", () => {
    const { envelope } = connCrypto.encryptConnectionData({ apiKey: FAKE_API_KEY }, "conn-a");
    const { state } = connCrypto.decryptConnectionData({ _yurEnc: envelope }, "conn-b");
    expect(state).toBe("error");
  });

  it("ciphertext diutak-atik -> error (GCM menolak)", () => {
    const { data: cleaned, envelope } = connCrypto.encryptConnectionData({ apiKey: FAKE_API_KEY }, "conn-a");
    const tampered = { ...envelope, data: `A${envelope.data.slice(1)}` };
    const { state } = connCrypto.decryptConnectionData({ ...cleaned, _yurEnc: tampered }, "conn-a");
    expect(state).toBe("error");
  });
});

// ─── Repo: tulis terenkripsi, baca transparan, migrasi malas ───────────────

describe("connectionsRepo: enkripsi at-rest + migrasi", () => {
  it("create -> baris mentah tidak mengandung rahasia; baca mengembalikan rahasia", async () => {
    const conn = await connectionsRepo.createProviderConnection({
      provider: "testprov",
      authType: "apikey",
      name: "Kunci Tes Fase9",
      apiKey: FAKE_API_KEY,
      providerSpecificData: { nested: { token: FAKE_TOKEN } },
    });
    const raw = dbAdapter.get(`SELECT data FROM providerConnections WHERE id = ?`, [conn.id]);
    expect(raw.data).not.toContain(FAKE_API_KEY);
    expect(raw.data).not.toContain(FAKE_TOKEN);
    expect(raw.data).toContain("_yurEnc");
    const back = await connectionsRepo.getProviderConnectionById(conn.id);
    expect(back.apiKey).toBe(FAKE_API_KEY);
    expect(back.providerSpecificData.nested.token).toBe(FAKE_TOKEN);
    expect(back.encryptionState).toBe("encrypted");
  });

  it("baris plaintext lama: terbaca + migrasi mengenkripsinya", async () => {
    const legacyId = "legacy-plain-1";
    const { stringifyJson } = await import("../../src/lib/db/helpers/jsonCol.js");
    dbAdapter.run(
      `INSERT INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt)
       VALUES(?, 'testprov', 'apikey', 'Legacy', NULL, 1, 1, ?, ?, ?)`,
      [legacyId, stringifyJson({ apiKey: "sk-legacy-plaintext" }), new Date().toISOString(), new Date().toISOString()]
    );
    const before = await connectionsRepo.getConnectionEncryptionStatus();
    expect(before.plaintext).toBeGreaterThanOrEqual(1);
    const readBack = await connectionsRepo.getProviderConnectionById(legacyId);
    expect(readBack.apiKey).toBe("sk-legacy-plaintext");
    expect(readBack.encryptionState).toBe("plaintext");
    const result = await connectionsRepo.migrateConnectionSecrets();
    expect(result.migrated).toBeGreaterThanOrEqual(1);
    const raw = dbAdapter.get(`SELECT data FROM providerConnections WHERE id = ?`, [legacyId]);
    expect(raw.data).not.toContain("sk-legacy-plaintext");
    expect(raw.data).toContain("_yurEnc");
    const after = await connectionsRepo.getConnectionEncryptionStatus();
    expect(after.plaintext).toBe(0);
    expect((await connectionsRepo.getProviderConnectionById(legacyId)).apiKey).toBe("sk-legacy-plaintext");
  });

  it("update token -> tetap terenkripsi, nilai baru terbaca", async () => {
    const list = await connectionsRepo.getProviderConnections({ provider: "testprov" });
    const target = list.find((c) => c.name === "Kunci Tes Fase9");
    const updated = await connectionsRepo.updateProviderConnection(target.id, { apiKey: "sk-rotated-999" });
    expect(updated.apiKey).toBe("sk-rotated-999");
    const raw = dbAdapter.get(`SELECT data FROM providerConnections WHERE id = ?`, [target.id]);
    expect(raw.data).not.toContain("sk-rotated-999");
  });

  it("export/import: rahasia selamat, baris hasil import terenkripsi", async () => {
    const exported = await dbIndex.exportDb();
    const conn = exported.providerConnections.find((c) => c.name === "Kunci Tes Fase9");
    expect(conn.apiKey).toBe("sk-rotated-999"); // ekspor = bentuk terdekripsi (untuk backup terenkripsi)
    await dbIndex.importDb(exported);
    const list = await connectionsRepo.getProviderConnections({ provider: "testprov" });
    const back = list.find((c) => c.name === "Kunci Tes Fase9");
    expect(back.apiKey).toBe("sk-rotated-999");
    const raw = dbAdapter.get(`SELECT data FROM providerConnections WHERE id = ?`, [back.id]);
    expect(raw.data).not.toContain("sk-rotated-999");
    expect(raw.data).toContain("_yurEnc");
  });
});

// ─── Rate limit ─────────────────────────────────────────────────────────────

describe("rateLimit: rpm + tpm", () => {
  it("rpm: lolos sampai batas, lalu 429 + retryAfter; lolos lagi setelah jendela", () => {
    rateLimit.resetRateLimitState();
    const keyHash = "k-rpm";
    const limits = { rpm: 3, tpm: 100000 };
    expect(rateLimit.checkRateLimit({ keyHash, limits, now: 1000 }).allowed).toBe(true);
    expect(rateLimit.checkRateLimit({ keyHash, limits, now: 2000 }).allowed).toBe(true);
    expect(rateLimit.checkRateLimit({ keyHash, limits, now: 3000 }).allowed).toBe(true);
    const denied = rateLimit.checkRateLimit({ keyHash, limits, now: 4000 });
    expect(denied.allowed).toBe(false);
    expect(denied.kind).toBe("rpm");
    expect(denied.retryAfterSec).toBeGreaterThan(0);
    expect(rateLimit.checkRateLimit({ keyHash, limits, now: 61000 + 1000 }).allowed).toBe(true);
  });

  it("tpm: estimasi token melebihi batas -> 429 kind tpm", () => {
    rateLimit.resetRateLimitState();
    const keyHash = "k-tpm";
    const limits = { rpm: 100, tpm: 100 };
    expect(rateLimit.checkRateLimit({ keyHash, estimatedTokens: 60, limits, now: 1000 }).allowed).toBe(true);
    const denied = rateLimit.checkRateLimit({ keyHash, estimatedTokens: 60, limits, now: 2000 });
    expect(denied.allowed).toBe(false);
    expect(denied.kind).toBe("tpm");
  });

  it("resolveKeyLimits: override per key menang; null -> default", () => {
    expect(rateLimit.resolveKeyLimits({ rpmLimit: 5, tpmLimit: null }, { rpm: 120, tpm: 200000 })).toEqual({ rpm: 5, tpm: 200000 });
    expect(rateLimit.resolveKeyLimits({}, { rpm: 120, tpm: 200000 })).toEqual({ rpm: 120, tpm: 200000 });
  });

  it("estimateChatTokens: prompt chars/4 + max_tokens", () => {
    const body = { messages: [{ role: "user", content: "x".repeat(400) }], max_tokens: 50 };
    expect(rateLimit.estimateChatTokens(body)).toBeGreaterThanOrEqual(150);
  });

  it("enforceV1RateLimit: key valid kena 429 + Retry-After + tercatat; tanpa key lolos", async () => {
    rateLimit.resetRateLimitState();
    const created = await apiKeysRepo.createApiKey("Key RateLimit Tes", "machine-fase9");
    await apiKeysRepo.updateApiKey(created.id, { rpmLimit: 2, tpmLimit: 1000000 });
    const req = () =>
      new Request("http://localhost/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${created.key}` },
      });
    expect(await rateLimit.enforceV1RateLimit(req())).toBeNull();
    expect(await rateLimit.enforceV1RateLimit(req())).toBeNull();
    const blocked = await rateLimit.enforceV1RateLimit(req(), { endpoint: "chat" });
    expect(blocked).not.toBeNull();
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBeTruthy();
    const hits = await dbIndex.listRateLimitHits(5);
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0].kind).toBe("rpm");
    expect(hits[0].endpoint).toBe("chat");
    // Tanpa key -> lolos (mode lokal); key tak dikenal -> lolos (urusan auth/401).
    expect(await rateLimit.enforceV1RateLimit(new Request("http://localhost/v1/chat/completions", { method: "POST" }))).toBeNull();
    expect(
      await rateLimit.enforceV1RateLimit(
        new Request("http://localhost/v1/chat/completions", { method: "POST", headers: { Authorization: "Bearer tidak-ada" } })
      )
    ).toBeNull();
    await apiKeysRepo.deleteApiKey(created.id);
  });
});

// ─── Tailscale Linux ────────────────────────────────────────────────────────

describe("tailscale Linux: tanpa auto-download install.sh", () => {
  it("installTailscaleLinux menolak dengan instruksi manual", async () => {
    await expect(tailscaleMod.installTailscaleLinux("x", () => {})).rejects.toMatchObject({
      code: "TAILSCALE_MANUAL_INSTALL_REQUIRED",
      manualInstall: true,
    });
    try {
      await tailscaleMod.installTailscaleLinux("x", () => {});
      throw new Error("seharusnya menolak");
    } catch (e) {
      expect(e.code).toBe("TAILSCALE_MANUAL_INSTALL_REQUIRED");
      expect(Array.isArray(e.manualSteps)).toBe(true);
      expect(e.manualSteps.join(" ")).toContain("tailscale.com/install.sh");
    }
  });

  it("langkah manual resmi tersedia + sumber tidak lagi mengeksekusi install.sh", () => {
    expect(tailscaleMod.TAILSCALE_LINUX_MANUAL_STEPS.join("\n")).toContain("curl -fsSL https://tailscale.com/install.sh | sh");
    const src = fs.readFileSync(new URL("../../src/lib/tunnel/tailscale/tailscale.js", import.meta.url), "utf8");
    // Satu-satunya kemunculan URL install.sh yang tersisa adalah di dalam
    // TEKS instruksi manual (bukan di jalur curl/spawn/sh).
    const occurrences = src.split("https://tailscale.com/install.sh").length - 1;
    expect(occurrences).toBeGreaterThanOrEqual(1);
    expect(src).not.toContain('spawn("curl", ["-fsSL", "https://tailscale.com/install.sh"]');
    expect(src).not.toContain('sudo", ["-S", "sh", tmpScript');
  });
});

// ─── API keamanan ───────────────────────────────────────────────────────────

describe("GET /api/yur/security + rate-limit", () => {
  it("GET security: status enkripsi + password default + tailscale", async () => {
    const res = await securityRoute.GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.encryption.total).toBeGreaterThanOrEqual(2);
    expect(json.encryption.plaintext).toBe(0);
    expect(json.defaultPasswordInUse).toBe(true); // DATA_DIR fresh: belum ada hash password
    expect(json.masterSecret.exists).toBe(true);
    expect(json.tailscale.linuxAutoInstall).toBe("disabled-manual-only");
    expect(JSON.stringify(json)).not.toContain(FAKE_API_KEY);
  });

  it("GET rate-limit: daftar key tanpa nilai key", async () => {
    const created = await apiKeysRepo.createApiKey("Key Tampil Tes", "machine-fase9");
    const res = await rateLimitRoute.GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.defaults.rpm).toBeGreaterThan(0);
    expect(JSON.stringify(json)).not.toContain(created.key);
    expect(json.keys.some((k) => k.id === created.id)).toBe(true);
    await apiKeysRepo.deleteApiKey(created.id);
  });

  it("PUT rate-limit: set + kembalikan limit per key", async () => {
    const created = await apiKeysRepo.createApiKey("Key Ubah Tes", "machine-fase9");
    const res = await rateLimitRoute.PUT(
      new Request("http://localhost/api/yur/security/rate-limit", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyId: created.id, rpmLimit: 7, tpmLimit: 12345 }),
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.key.rpmLimit).toBe(7);
    expect(json.key.tpmLimit).toBe(12345);
    const bad = await rateLimitRoute.PUT(
      new Request("http://localhost/api/yur/security/rate-limit", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyId: created.id, rpmLimit: -1 }),
      })
    );
    expect(bad.status).toBe(400);
    await apiKeysRepo.deleteApiKey(created.id);
  });
});
