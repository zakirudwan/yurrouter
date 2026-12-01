// YurRouter Fase S (item 27a) — TOTP + kode pemulihan + enkripsi secret.
import { describe, expect, it, beforeAll } from "vitest";
import * as OTPAuth from "otpauth";
import {
  generateTotpSecret,
  buildOtpAuthUri,
  verifyTotpCode,
  isCounterReplay,
  TOTP_PERIOD_SECONDS,
} from "@/lib/auth/totp";
import {
  generateBackupCode,
  generateBackupCodes,
  normalizeBackupCode,
  findMatchingBackupCodeHash,
} from "@/lib/auth/backupCodes";

// Isolasi enkripsi: master secret dibuat di DATA_DIR sementara.
beforeAll(() => {
  process.env.DATA_DIR = "/tmp/yur-mfa-test-datadir";
});

function tokenAt(secretBase32, unixMs) {
  const totp = new OTPAuth.TOTP({
    issuer: "YurRouter",
    label: "admin",
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
  return totp.generate({ timestamp: unixMs });
}

describe("totp", () => {
  it("secret 20 byte → base32 32 karakter", () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  });

  it("URI enrollment format otpauth://totp", () => {
    const uri = buildOtpAuthUri(generateTotpSecret());
    expect(uri.startsWith("otpauth://totp/YurRouter:admin?")).toBe(true);
    expect(uri).toContain("algorithm=SHA1");
    expect(uri).toContain("digits=6");
    expect(uri).toContain("period=30");
  });

  it("kode saat ini lolos, kode salah ditolak", () => {
    const secret = generateTotpSecret();
    const token = tokenAt(secret, Date.now());
    expect(typeof verifyTotpCode(secret, token)).toBe("number");
    expect(verifyTotpCode(secret, "000000")).toBeNull();
    expect(verifyTotpCode(secret, "12345")).toBeNull();
    expect(verifyTotpCode(secret, "abcdef")).toBeNull();
  });

  it("toleransi ±1 langkah: kode 30 detik lalu lolos, 90 detik lalu ditolak", () => {
    const secret = generateTotpSecret();
    const now = Date.now();
    expect(typeof verifyTotpCode(secret, tokenAt(secret, now - 30_000))).toBe("number");
    expect(verifyTotpCode(secret, tokenAt(secret, now - 90_000))).toBeNull();
  });

  it("counter = floor(unix/30) langkah saat ini", () => {
    const secret = generateTotpSecret();
    const counter = verifyTotpCode(secret, tokenAt(secret, Date.now()));
    expect(counter).toBe(Math.floor(Date.now() / 1000 / TOTP_PERIOD_SECONDS));
  });
});

describe("isCounterReplay", () => {
  it("counter pertama tidak replay; yang sama/lebih lama replay", () => {
    expect(isCounterReplay(null, 100)).toBe(false);
    expect(isCounterReplay(100, 101)).toBe(false);
    expect(isCounterReplay(100, 100)).toBe(true);
    expect(isCounterReplay(100, 99)).toBe(true);
  });
});

describe("backupCodes", () => {
  it("format XXXXX-XXXXX, alfabet 30 karakter, 10 kode unik", async () => {
    const { codes, hashes } = await generateBackupCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(hashes).toHaveLength(10);
    for (const c of codes) {
      expect(c).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{5}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{5}$/);
    }
    expect(generateBackupCode()).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  });

  it("normalize: huruf kecil + tanda hubung ikut cocok", async () => {
    const { codes, hashes } = await generateBackupCodes(1);
    const [code] = codes;
    expect(normalizeBackupCode(code.toLowerCase())).toBe(normalizeBackupCode(code));
    expect(await findMatchingBackupCodeHash(code.toLowerCase(), hashes)).toBe(0);
    expect(await findMatchingBackupCodeHash(code.replace("-", " "), hashes)).toBe(0);
    expect(await findMatchingBackupCodeHash("AAAAA-BBBBB", hashes)).toBe(-1);
  });
});

describe("mfaCrypto", () => {
  it("enkripsi → dekripsi round-trip; envelope rusak → null", async () => {
    const { encryptMfaSecret, decryptMfaSecret } = await import("@/lib/auth/mfaCrypto");
    const secret = generateTotpSecret();
    const enc = encryptMfaSecret(secret);
    expect(enc.v).toBe(1);
    expect(decryptMfaSecret(enc)).toBe(secret);
    expect(decryptMfaSecret({ ...enc, data: Buffer.from("rusak").toString("base64") })).toBeNull();
    expect(decryptMfaSecret(null)).toBeNull();
    expect(decryptMfaSecret({ v: 99 })).toBeNull();
  });
});
