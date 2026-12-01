/**
 * YurRouter Fase 6 — backup terenkripsi (7.4) + ledger + penghematan.
 * Bagian murni (tanpa DB): envelope scrypt + AES-256-GCM, validasi,
 * strip rahasia, pemetaan source ledger, harga micro-USD, format rupiah.
 */
import { describe, it, expect } from "vitest";
import {
  encryptPayload, decryptBackup, BACKUP_MAGIC, BACKUP_VERSION,
} from "../../src/lib/yur/backup.js";
import { sourceFromEndpoint } from "../../src/lib/yur/ledger.js";
import { priceTokensMicroUsd } from "../../src/lib/yur/savings.js";
import { formatIdr, formatUsd, rateToMicro } from "../../src/lib/yur/fxRate.js";

const PASSPHRASE = "rahasia-kuat-123";

function fakePayload() {
  return {
    settings: { theme: "dark" },
    providerConnections: [
      { id: "c1", provider: "ag", authType: "oauth", apiKey: "SECRET-KEY-1", accessToken: "SECRET-AT", refreshToken: "SECRET-RT", name: "Antigravity" },
    ],
    apiKeys: [{ id: "k1", key: "router-key-abc", name: "Default" }],
    combos: [{ id: "cb1", name: "auto", models: ["ag/gemini-2.5-flash"] }],
    modelAliases: {},
    customModels: [],
    mitmAlias: {},
    pricing: {},
    yur: { freeCatalog: [], freeQuota: [], yurKv: {} },
  };
}

describe("encryptPayload / decryptBackup", () => {
  it("round-trip: dekripsi dengan passphrase benar mengembalikan payload", () => {
    const env = encryptPayload(fakePayload(), { passphrase: PASSPHRASE, includeSecrets: true });
    expect(env.magic).toBe(BACKUP_MAGIC);
    expect(env.version).toBe(BACKUP_VERSION);
    expect(env.cipher).toBe("aes-256-gcm");
    expect(env.kdf.name).toBe("scrypt");
    expect(JSON.stringify(env)).not.toContain("SECRET-KEY-1");
    expect(JSON.stringify(env)).not.toContain("router-key-abc");
    const { payload, includeSecrets } = decryptBackup(env, PASSPHRASE);
    expect(includeSecrets).toBe(true);
    expect(payload.providerConnections[0].apiKey).toBe("SECRET-KEY-1");
    expect(payload.apiKeys[0].key).toBe("router-key-abc");
  });
  it("passphrase salah -> gagal dekripsi", () => {
    const env = encryptPayload(fakePayload(), { passphrase: PASSPHRASE, includeSecrets: true });
    expect(() => decryptBackup(env, "passphrase-salah")).toThrow(/Passphrase salah/);
  });
  it("ciphertext diutak-atik -> gagal autentikasi (AEAD tag)", () => {
    const env = encryptPayload(fakePayload(), { passphrase: PASSPHRASE, includeSecrets: true });
    const data = Buffer.from(env.data, "base64");
    data[0] ^= 0xff;
    env.data = data.toString("base64");
    expect(() => decryptBackup(env, PASSPHRASE)).toThrow(/Passphrase salah atau berkas rusak/);
  });
  it("magic salah / versi tak didukung -> ditolak sebelum dekripsi", () => {
    const env = encryptPayload(fakePayload(), { passphrase: PASSPHRASE, includeSecrets: true });
    expect(() => decryptBackup({ ...env, magic: "BUKAN" }, PASSPHRASE)).toThrow(/magic tidak cocok/);
    expect(() => decryptBackup({ ...env, version: 99 }, PASSPHRASE)).toThrow(/tidak didukung/);
  });
  it("seksi tak dikenal di payload -> ditolak (validasi ketat)", () => {
    // Bangun envelope dari payload yang berisi seksi asing.
    const bad = fakePayload();
    bad.baseUrl = "https://evil.example";
    const env = encryptPayload(bad, { passphrase: PASSPHRASE, includeSecrets: true });
    expect(() => decryptBackup(env, PASSPHRASE)).toThrow(/tak dikenal/);
  });
  it("passphrase pendek ditolak saat enkripsi", () => {
    expect(() => encryptPayload(fakePayload(), { passphrase: "pendek", includeSecrets: true })).toThrow(/minimal 8 karakter/);
  });
});

describe("sourceFromEndpoint (ledger)", () => {
  it("compare dikecualikan dari penghematan; scan/chat/api ikut", () => {
    expect(sourceFromEndpoint("yur-compare")).toBe("compare");
    expect(sourceFromEndpoint("yur-scan")).toBe("scan");
    expect(sourceFromEndpoint("yur-chat")).toBe("chat");
    expect(sourceFromEndpoint("/v1/chat/completions")).toBe("api");
    expect(sourceFromEndpoint(null)).toBe("api");
  });
});

describe("priceTokensMicroUsd (penghematan)", () => {
  it("integer micro-USD, tanpa pembulatan ke nol", () => {
    // 1000 in @ $0.50/1jt + 500 out @ $1.50/1jt = $0.00125 = 1250 micro-USD
    expect(priceTokensMicroUsd({ input: 0.5, output: 1.5 }, 1000, 500)).toBe(1250);
    expect(priceTokensMicroUsd({ input: 0.14, output: 0.28 }, 1, 1)).toBe(0); // <1 micro-USD -> 0, tapi tetap tercatat (bukan "harga tak diketahui")
    expect(priceTokensMicroUsd(null, 100, 100)).toBeNull();
  });
});

describe("format rupiah / USD", () => {
  it("harga tak diketahui -> '—', bukan Rp 0", () => {
    expect(formatIdr(null)).toBe("—");
    expect(formatIdr(undefined)).toBe("—");
    expect(formatUsd(null)).toBe("—");
  });
  it("rupiah locale id-ID", () => {
    const norm = (s) => s.replace(/ /g, " ");
    expect(norm(formatIdr(1234567))).toBe("Rp 1.234.567");
    expect(norm(formatIdr(0))).toBe("Rp 0");
  });
  it("rateToMicro", () => {
    expect(rateToMicro(18370)).toBe(18370000000);
    expect(rateToMicro(null)).toBeNull();
    expect(rateToMicro(-5)).toBeNull();
  });
});
