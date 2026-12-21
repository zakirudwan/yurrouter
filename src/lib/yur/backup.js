// YurRouter Fase 6 — backup/ekspor konfigurasi terenkripsi (Fitur 7.4).
//
// Primitif standar saja (tanpa skema buatan sendiri):
// - KDF: scrypt (Node stdlib; plan membolehkan "Argon2id atau scrypt") —
//   N=2^17, r=8, p=1, kunci 32 byte, salt acak 16 byte.
// - AEAD: AES-256-GCM, IV acak 12 byte, tag 16 byte (bawaan GCM).
// - Header berversi: { magic: "YURBACKUP", version: 1, kdf, cipher,
//   salt, iv, createdAt, includeSecrets } + ciphertext base64.
// - Payload = exportDb() + ekstra YurRouter (katalog free-pool, kuota,
//   kv scope "yur"). Isi: provider, API key, combo, label power/capability,
//   aturan routing (di settings), katalog self-host.
// - Import: validasi ketat SEBELUM satu baris pun ditulis (header, dekripsi
//   + auth tag, bentuk payload per seksi); restore inti atomik lewat
//   importDb() (satu transaksi) lalu ekstra dalam satu transaksi.
// - Opsi "konfigurasi saja": rahasia dicopot (apiKey/accessToken/
//   refreshToken di koneksi + daftar apiKeys) sebelum enkripsi.
// - Scope "oauth" (item 12): hanya akun OAuth — ekspor berisi koneksi
//   OAuth saja, impornya MERGE (upsert, tanpa wipe); pindah perangkat
//   tanpa login ulang satu-satu. Envelope membawa `scope` ("full" default;
//   berkas lama tanpa scope = full).
// - UI WAJIB menandai: refresh token OAuth di backup bisa sudah tidak valid
//   saat dipulihkan (pesan itu dikembalikan di hasil import + di UI).

import crypto from "node:crypto";
import { exportDb, importDb, upsertProviderConnections } from "@/lib/db/index.js";
import { getAdapter } from "@/lib/db/driver.js";
import { parseJson, stringifyJson } from "@/lib/db/helpers/jsonCol.js";
import { stripSecretsDeep } from "@/lib/providerConnectionResponse.js";

export const BACKUP_MAGIC = "YURBACKUP";
export const BACKUP_VERSION = 1;

const SCRYPT_OPTS = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const KEY_LEN = 32;
const SALT_LEN = 16;
const IV_LEN = 12;

// Field di data koneksi yang dianggap rahasia (dicopot saat includeSecrets=false).
const SECRET_CONNECTION_FIELDS = ["apiKey", "accessToken", "refreshToken", "clientSecret", "api_key", "token"];

function deriveKey(passphrase, salt) {
  if (typeof passphrase !== "string" || passphrase.length < 8) {
    throw new Error("Passphrase minimal 8 karakter");
  }
  return crypto.scryptSync(passphrase, salt, KEY_LEN, SCRYPT_OPTS);
}

export function stripSecrets(payload) {
  const out = stripSecretsDeep(JSON.parse(JSON.stringify(payload)));
  // keyHash/hash kredensial + envelope tidak boleh ikut konfigurasi-saja.
  const scrub=(n)=>{if(Array.isArray(n))return n.forEach(scrub);if(n&&typeof n==="object")for(const k of Object.keys(n)){if(/^(keyHash|passwordHash|mitmSudoEncrypted|storageState|masterKey|jwtSecret|apiKeySecret|initialPassword)$/i.test(k))delete n[k];else scrub(n[k]);}};
  scrub(out);
  // apiKeys tanpa nilai key: metadata saja (id/nama) supaya import tidak
  // menimpa key yang masih hidup dengan string kosong.
  out.apiKeys = (out.apiKeys || []).map((k) => ({ ...k, key: undefined }));
  return out;
}

async function buildPayload(includeSecrets, scope = "full") {
  const core = await exportDb();
  if (scope === "oauth") {
    // Item 12: hanya akun OAuth — tanpa settings/apiKeys/combo/katalog,
    // supaya impornya bisa merge (tidak menghapus data lain).
    const payload = {
      providerConnections: (core.providerConnections || []).filter((c) => c.authType === "oauth"),
    };
    return includeSecrets ? payload : stripSecrets(payload);
  }
  const db = await getAdapter();
  const yur = {
    freeCatalog: db.all(`SELECT * FROM freeCatalog`),
    freeQuota: db.all(`SELECT * FROM freeQuota`),
    yurKv: {},
  };
  for (const r of db.all(`SELECT key, value FROM kv WHERE scope = 'yur'`)) {
    yur.yurKv[r.key] = parseJson(r.value);
  }
  // Label power/capability model juga hidup di freeCatalog (kolom power +
  // capabilities + overrideJson) — sudah termasuk di atas.
  const payload = { ...core, yur };
  return includeSecrets ? payload : stripSecrets(payload);
}

export async function createBackup({ passphrase, includeSecrets = true, scope = "full" } = {}) {
  if (scope !== "full" && scope !== "oauth") throw new Error("Scope backup tidak dikenal (full/oauth)");
  const payload = await buildPayload(includeSecrets, scope);
  return encryptPayload(payload, { passphrase, includeSecrets, scope });
}

/** Enkripsi satu payload (murni — tanpa DB; dipakai createBackup + tes). */
export function encryptPayload(payload, { passphrase, includeSecrets = true, scope = "full" } = {}) {
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = deriveKey(passphrase, salt);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const envelope = {
    magic: BACKUP_MAGIC,
    version: BACKUP_VERSION,
    kdf: { name: "scrypt", N: SCRYPT_OPTS.N, r: SCRYPT_OPTS.r, p: SCRYPT_OPTS.p, keyLen: KEY_LEN },
    cipher: "aes-256-gcm",
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    includeSecrets: includeSecrets === true,
    scope: scope === "oauth" ? "oauth" : "full",
    createdAt: new Date().toISOString(),
    data: Buffer.concat([ciphertext]).toString("base64"),
  };
  return envelope;
}

function validateEnvelope(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Berkas backup bukan objek JSON");
  if (input.magic !== BACKUP_MAGIC) throw new Error("Bukan berkas backup YurRouter (magic tidak cocok)");
  if (input.version !== BACKUP_VERSION) throw new Error(`Versi backup ${input.version} tidak didukung (didukung: ${BACKUP_VERSION})`);
  if (input.cipher !== "aes-256-gcm") throw new Error(`Cipher ${input.cipher} tidak didukung`);
  if (input.kdf?.name !== "scrypt") throw new Error(`KDF ${input.kdf?.name} tidak didukung`);
  for (const f of ["salt", "iv", "tag", "data"]) {
    if (typeof input[f] !== "string" || !input[f]) throw new Error(`Header backup rusak: ${f} hilang`);
  }
  return input;
}

function validatePayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Isi backup bukan objek");
  const allowed = new Set([
    "settings", "providerConnections", "providerNodes", "proxyPools", "apiKeys",
    "combos", "modelAliases", "customModels", "mitmAlias", "pricing", "yur",
  ]);
  for (const k of Object.keys(payload)) {
    if (!allowed.has(k)) throw new Error(`Isi backup berisi seksi tak dikenal: ${k}`);
  }
  for (const [section, mustBe] of [
    ["providerConnections", "array"], ["providerNodes", "array"], ["proxyPools", "array"],
    ["apiKeys", "array"], ["combos", "array"], ["customModels", "array"],
  ]) {
    if (payload[section] !== undefined && !Array.isArray(payload[section])) {
      throw new Error(`Seksi ${section} harus berupa array`);
    }
  }
  for (const [section, mustBe] of [["settings", "object"], ["modelAliases", "object"], ["mitmAlias", "object"], ["pricing", "object"], ["yur", "object"]]) {
    if (payload[section] !== undefined && (typeof payload[section] !== "object" || Array.isArray(payload[section]))) {
      throw new Error(`Seksi ${section} harus berupa objek`);
    }
  }
  for (const c of payload.providerConnections || []) {
    if (typeof c.id !== "string" || !c.id || typeof c.provider !== "string" || !c.provider) {
      throw new Error("providerConnections berisi entri tanpa id/provider");
    }
  }
  for (const k of payload.apiKeys || []) {
    if (typeof k.id !== "string" || !k.id) throw new Error("apiKeys berisi entri tanpa id");
    // includeSecrets=false menandai key yang dicopot dengan key: undefined —
    // JSON tidak membawa undefined, jadi key yang hilang = dicopot, bukan rusak.
    // exportDb hashed: key:null + keyHash string (key plaintext tidak disimpan).
    // exportDb legacy: key plaintext + keyHash:null (+ keyPrefix:null).
    if (k.keyHash !== undefined && k.keyHash !== null && (typeof k.keyHash !== "string" || !k.keyHash)) {
      throw new Error("apiKeys berisi keyHash bukan string");
    }
    if (k.key === null) {
      if (typeof k.keyHash !== "string" || !k.keyHash) throw new Error("apiKeys berisi key null tanpa keyHash");
    } else if (k.key !== undefined && typeof k.key !== "string") {
      throw new Error("apiKeys berisi key bukan string");
    }
  }
  if (payload.yur) {
    if (payload.yur.freeCatalog !== undefined && !Array.isArray(payload.yur.freeCatalog)) throw new Error("yur.freeCatalog harus array");
    if (payload.yur.freeQuota !== undefined && !Array.isArray(payload.yur.freeQuota)) throw new Error("yur.freeQuota harus array");
  }
  return payload;
}

export function decryptBackup(input, passphrase) {
  const env = validateEnvelope(input);
  const salt = Buffer.from(env.salt, "base64");
  const iv = Buffer.from(env.iv, "base64");
  const tag = Buffer.from(env.tag, "base64");
  const data = Buffer.from(env.data, "base64");
  if (salt.length !== SALT_LEN || iv.length !== IV_LEN || tag.length !== 16) {
    throw new Error("Header backup rusak (panjang salt/iv/tag salah)");
  }
  const key = deriveKey(passphrase, salt);
  let plaintext;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    throw new Error("Passphrase salah atau berkas rusak (gagal dekripsi/autentikasi)");
  }
  let payload;
  try {
    payload = JSON.parse(plaintext.toString("utf8"));
  } catch {
    throw new Error("Isi backup bukan JSON valid");
  }
  return { payload: validatePayload(payload), includeSecrets: env.includeSecrets === true, createdAt: env.createdAt, scope: env.scope === "oauth" ? "oauth" : "full" };
}

/**
 * Restore penuh. Validasi total dulu, lalu importDb (atomik) + ekstra Yur
 * (satu transaksi). Mengembalikan ringkasan + peringatan OAuth.
 * Scope "oauth" (item 12): MERGE — hanya upsert koneksi OAuth dari berkas,
 * data lain (API key, combo, pengaturan, koneksi non-OAuth) tidak disentuh.
 */
export async function restoreBackup(input, passphrase) {
  const { payload, includeSecrets, createdAt, scope } = decryptBackup(input, passphrase);
  if (scope === "oauth") return restoreOAuthBackup(payload, includeSecrets, createdAt);
  const summary = {
    scope: "full",
    merged: false,
    includeSecrets,
    createdAt,
    providerConnections: (payload.providerConnections || []).length,
    apiKeys: (payload.apiKeys || []).length,
    combos: (payload.combos || []).length,
    freeCatalog: (payload.yur?.freeCatalog || []).length,
    oauthNote: "Refresh token OAuth di backup ini bisa sudah tidak valid saat dipulihkan — bila login OAuth gagal, sambungkan ulang akunnya dari menu Providers.",
    secretsWarning: includeSecrets
      ? null
      : "Backup ini KONFIGURASI SAJA (tanpa rahasia): API key / token yang tersimpan di instance ini akan terhapus dan wajib diisi ulang setelah restore.",
  };

  // Inti (atomik di dalam importDb) — tanpa 'yur' (bukan seksi importDb).
  const { yur, ...core } = payload;
  // Backup konfigurasi-saja tidak membawa nilai key: jangan timpa key yang
  // masih hidup — importDb akan INSERT key kosong bila dibiarkan, jadi
  // buang entri apiKeys yang key-nya hilang.
  if (!includeSecrets) {
    core.apiKeys = (core.apiKeys || []).filter((k) => typeof k.key === "string" && k.key.length > 0);
    // Koneksi tanpa rahasia tetap diimport (endpoint/nama/prioritas), tapi
    // data rahasianya kosong — pemilik wajib isi ulang key-nya.
  }
  // 9RouterX #258: floor revocation naik TANPA SYARAT sebelum importDb —
  // backup tanpa seksi yur/yurKv pun tidak boleh menghidupkan sesi tercabut.
  {
    const db0 = await getAdapter();
    const localKv = {};
    for (const r of db0.all(`SELECT key, value FROM kv WHERE scope = 'yur' AND key IN ('sessionVersion','revokedSessions')`)) localKv[r.key] = parseJson(r.value);
    const backupKv = (yur?.yurKv && typeof yur.yurKv === "object") ? yur.yurKv : {};
    const floor = Math.max(Number(localKv.sessionVersion) || 1, Number(backupKv.sessionVersion) || 1) + 1;
    const revoked = { ...(backupKv.revokedSessions || {}), ...(localKv.revokedSessions || {}) };
    db0.transaction(() => {
      for (const [k, v] of [["sessionVersion", floor], ["revokedSessions", revoked]]) {
        db0.run(`INSERT INTO kv(scope, key, value) VALUES('yur', ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`, [k, stringifyJson(v)]);
      }
    });
    if (yur?.yurKv && typeof yur.yurKv === "object") {
      yur.yurKv = { ...yur.yurKv, sessionVersion: floor, revokedSessions: revoked };
    }
  }
  await importDb(core);

  // Ekstra YurRouter (katalog + kuota + kv 'yur') dalam satu transaksi.
  if (yur) {
    const db = await getAdapter();
    db.transaction(() => {
      if (Array.isArray(yur.freeCatalog)) {
        db.run(`DELETE FROM freeCatalog`);
        for (const e of yur.freeCatalog) {
          const cols = Object.keys(e);
          if (!cols.includes("provider") || !cols.includes("modelId")) continue;
          const placeholders = cols.map(() => "?").join(", ");
          db.run(`INSERT OR REPLACE INTO freeCatalog(${cols.join(", ")}) VALUES(${placeholders})`, cols.map((c) => e[c] ?? null));
        }
      }
      if (Array.isArray(yur.freeQuota)) {
        db.run(`DELETE FROM freeQuota`);
        for (const q of yur.freeQuota) {
          const cols = Object.keys(q);
          if (!cols.includes("connectionId") || !cols.includes("provider") || !cols.includes("modelId")) continue;
          const placeholders = cols.map(() => "?").join(", ");
          db.run(`INSERT OR REPLACE INTO freeQuota(${cols.join(", ")}) VALUES(${placeholders})`, cols.map((c) => q[c] ?? null));
        }
      }
      if (yur.yurKv && typeof yur.yurKv === "object") {
        // 9RouterX #258: restore tidak boleh menghidupkan sesi tercabut —
        // sessionVersion = max(lokal, backup)+1, revokedSessions digabung.
        const localKv = {};
        for (const r of db.all(`SELECT key, value FROM kv WHERE scope = 'yur' AND key IN ('sessionVersion','revokedSessions')`)) localKv[r.key] = parseJson(r.value);
        const merged = { ...yur.yurKv };
        merged.sessionVersion = Math.max(Number(localKv.sessionVersion) || 1, Number(merged.sessionVersion) || 1) + 1;
        merged.revokedSessions = { ...(merged.revokedSessions || {}), ...(localKv.revokedSessions || {}) };
        for (const [k, v] of Object.entries(merged)) {
          db.run(
            `INSERT INTO kv(scope, key, value) VALUES('yur', ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
            [k, stringifyJson(v)]
          );
        }
      }
    });
  }
  return summary;
}

/**
 * Item 12 — restore OAuth-only: gabungkan (upsert) koneksi OAuth dari
 * berkas ke DB yang ada. Validasi dulu: berkas OAuth tidak boleh berisi
 * koneksi non-OAuth; bila ada, batal SEBELUM satu baris pun ditulis.
 */
async function restoreOAuthBackup(payload, includeSecrets, createdAt) {
  const connections = payload.providerConnections || [];
  for (const c of connections) {
    if (c.authType !== undefined && c.authType !== "oauth") {
      throw new Error("Berkas OAuth berisi koneksi non-OAuth — batal, tidak ada yang diubah");
    }
    if (typeof c.id !== "string" || !c.id || typeof c.provider !== "string" || !c.provider) {
      throw new Error("Berkas OAuth berisi koneksi tanpa id/provider");
    }
  }
  const db = await getAdapter();
  db.transaction(() => upsertProviderConnections(db, connections));
  return {
    scope: "oauth",
    merged: true,
    includeSecrets,
    createdAt,
    providerConnections: connections.length,
    apiKeys: 0,
    combos: 0,
    freeCatalog: 0,
    oauthNote: "Refresh token OAuth di backup ini bisa sudah tidak valid saat dipulihkan — bila login OAuth gagal, sambungkan ulang akunnya dari menu Providers.",
    secretsWarning: includeSecrets
      ? null
      : "Backup OAuth ini TANPA rahasia: akun dipulihkan tanpa token — sambungkan ulang tiap akun dari menu Providers.",
  };
}
