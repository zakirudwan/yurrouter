// YurRouter Fase S (item 27a) — kode pemulihan (recovery codes).
//
// 10 kode sekali pakai, format XXXXX-XXXXX, alfabet 30 karakter (tanpa
// 0/O/1/I/L/U supaya tidak tertukar saat dibaca). Hanya HASH bcrypt yang
// disimpan — plaintext hanya ditampilkan sekali saat enrollment.
// Pola yang sama dengan OmniRoute (backupCodes.ts).

import bcrypt from "bcryptjs";
import crypto from "node:crypto";

export const BACKUP_CODE_COUNT = 10;
export const BCRYPT_ROUNDS = 10;

// 30 karakter: A-Z tanpa I/L/O/U + 2-9 tanpa 0/1.
export const BACKUP_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomCodeChar() {
  // Sampling tanpa bias: buang byte >= 240 (240 = kelipatan 30 terbesar ≤ 256).
  let b;
  do {
    b = crypto.randomBytes(1)[0];
  } while (b >= 240);
  return BACKUP_CODE_ALPHABET[b % BACKUP_CODE_ALPHABET.length];
}

export function generateBackupCode() {
  const group = () => Array.from({ length: 5 }, randomCodeChar).join("");
  return `${group()}-${group()}`;
}

export function normalizeBackupCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export async function generateBackupCodes(count = BACKUP_CODE_COUNT) {
  const codes = [];
  const hashes = [];
  for (let i = 0; i < count; i += 1) {
    const code = generateBackupCode();
    codes.push(code);
    hashes.push(await bcrypt.hash(normalizeBackupCode(code), BCRYPT_ROUNDS));
  }
  return { codes, hashes };
}

/** Cari hash yang cocok (bcrypt.compare per hash). -1 bila tidak ada. */
export async function findMatchingBackupCodeHash(code, hashes) {
  const normalized = normalizeBackupCode(code);
  if (!normalized || !Array.isArray(hashes)) return -1;
  for (let i = 0; i < hashes.length; i += 1) {
    if (await bcrypt.compare(normalized, hashes[i])) return i;
  }
  return -1;
}
