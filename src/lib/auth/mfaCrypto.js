// YurRouter Fase S (item 27a) — enkripsi secret TOTP saat disimpan.
//
// Memakai KEK yang sama dengan kredensial koneksi (scrypt dari master
// secret di DATA_DIR — `getConnectionKek()`), tapi kunci turunannya
// berbeda: HKDF info `yurrouter-mfa-v1:dashboard`, BUKAN info per koneksi.
// Jadi secret TOTP tidak bisa didekripsi sebagai kredensial koneksi dan
// sebaliknya. Envelope `{v:1, salt, iv, tag, data}` (base64) — bentuk yang
// sama dengan connCrypto, fail-closed: dekripsi gagal → null.

import crypto from "node:crypto";
import { getConnectionKek } from "@/lib/yur/connCrypto";

const MFA_KEY_INFO = "yurrouter-mfa-v1:dashboard";
const KEY_LEN = 32;
const SALT_LEN = 16;
const IV_LEN = 12;

function deriveMfaKey(salt) {
  return crypto.hkdfSync("sha256", getConnectionKek(), salt, MFA_KEY_INFO, KEY_LEN);
}

export function encryptMfaSecret(plaintext) {
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = deriveMfaKey(salt);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    data: data.toString("base64"),
  };
}

export function decryptMfaSecret(envelope) {
  try {
    if (!envelope || envelope.v !== 1) return null;
    const salt = Buffer.from(envelope.salt, "base64");
    const iv = Buffer.from(envelope.iv, "base64");
    const tag = Buffer.from(envelope.tag, "base64");
    const data = Buffer.from(envelope.data, "base64");
    if (salt.length !== SALT_LEN || iv.length !== IV_LEN || tag.length !== 16) return null;
    const key = deriveMfaKey(salt);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
