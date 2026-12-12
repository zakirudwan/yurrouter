// YurRouter Fase 9 — Enkripsi kredensial provider di rest (at-rest).
//
// Desain (bukan satu kunci master global yang dipakai mentah untuk semua data):
// - Master secret: 32 byte acak, dibuat saat instalasi pertama dan disimpan
//   di DATA_DIR (`yur-master-secret`, mode 0600, bukan di repo). Env
//   YUR_MASTER_SECRET boleh meng-override (untuk deployment yang mengelola
//   secret-nya sendiri). Pola yang sama dengan `jwt-secret` di
//   src/lib/auth/dashboardSession.js. TANPA berkas ini, dump DB saja TIDAK
//   bisa mendekripsi kredensial apa pun.
// - KEK proses: scrypt N=2^17 (primitif yang sama dengan backup Fase 6)
//   atas master secret, dihitung SEKALI per proses lalu di-cache. scrypt
//   per koneksi per request akan terlalu mahal (koneksi dibaca tiap chat).
// - Kunci per koneksi: HKDF-SHA256(KEK, salt acak 16 byte per koneksi,
//   info "yurrouter-conn-v1:<connectionId>") — tiap koneksi punya kunci
//   enkripsi sendiri; satu koneksi bocor tidak membuka koneksi lain.
// - AEAD: AES-256-GCM, IV acak 12 byte, tag 16 byte (bawaan GCM).
// - Envelope berversi v1: { v: 1, salt, iv, tag, data } (base64), disimpan
//   di kolom `data` koneksi sebagai field `_yurEnc`. Field rahasia
//   (apiKey/accessToken/refreshToken/clientSecret/idToken/token, termasuk
//   yang bersarang di providerSpecificData) DIHAPUS dari plaintext dan hanya
//   hidup di dalam envelope.
// - Migrasi malas (lazy): baris plaintext lama tetap bisa dibaca (fallback
//   transparan, state "plaintext") dan dienkripsi ulang saat pertama
//   ditulis ulang ATAU lewat migrateConnectionSecrets() (dipanggil saat boot
//   + tombol di dashboard). Alasan memilih lazy+boot dibanding migrasi
//   paksa di tempat: jalur baca (chat/proxy) tidak boleh gagal hanya karena
//   satu baris belum termigrasi; boot migration menutup celah tanpa
//   memblokir request.
//
// Modul ini murni soal kripto + bentuk data; repo yang memutuskan kapan
// enkripsi/dekripsi dipanggil.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "@/lib/dataDir.js";

export const CONN_ENVELOPE_VERSION = 1;
export const CONN_MASTER_SECRET_FILE = "yur-master-secret";

const SCRYPT_OPTS = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const KEY_LEN = 32;
const SALT_LEN = 16;
const IV_LEN = 12;

// Nama field yang dianggap rahasia di mana pun ia muncul (top-level maupun
// bersarang di providerSpecificData). Nilai non-string (null/angka) bukan
// rahasia dan dibiarkan apa adanya.
export const SECRET_FIELD_NAMES = new Set([
  "apiKey",
  "accessToken",
  "refreshToken",
  "clientSecret",
  "idToken",
  "token",
  "api_key","client_secret","sessionToken","copilotToken","opendesignControlKey","cloudideToken","cookie","password","authorization","connectionProxyUrl","proxyUrl","outboundProxyUrl","webhookSecret","botToken","oidcClientSecret",
]);
export const isSecretField=(k)=>SECRET_FIELD_NAMES.has(k)||/(token|secret|password|cookie|api[-_]?key|authorization|credential|privatekey|controlkey)/i.test(k);

// Cache KEK per (dataDir + masterSecret) supaya scrypt hanya jalan sekali
// per proses. Master secret TIDAK PERNAH ditulis ke log.
let kekCache = { dir: null, secret: null, kek: null };

function loadMasterSecret() {
  if (process.env.YUR_MASTER_SECRET) { if(Buffer.byteLength(process.env.YUR_MASTER_SECRET)<32) throw new Error("YUR_MASTER_SECRET minimal 32 byte"); return Buffer.from(process.env.YUR_MASTER_SECRET, "utf8"); }
  const dir = getDataDir();
  const file = path.join(dir, CONN_MASTER_SECRET_FILE);
  if (fs.existsSync(file)) {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (!existing) throw new Error("File master secret kosong/rusak — pulihkan dari backup, tidak dibuat ulang diam-diam");
    try{fs.chmodSync(file,0o600);}catch{}
    return Buffer.from(existing, "utf8");
  }
  fs.mkdirSync(dir, { recursive: true });
  const generated = crypto.randomBytes(32).toString("hex");
  const fd=fs.openSync(file,"wx",0o600); try{fs.writeFileSync(fd,generated);}finally{fs.closeSync(fd);}
  return Buffer.from(generated, "utf8");
}

/** Kunci enkripsi kunci (KEK) proses — scrypt sekali, lalu cache. */
export function getConnectionKek() {
  const dir = getDataDir();
  const secret = loadMasterSecret();
  const secretKey = secret.toString("hex");
  if (kekCache.kek && kekCache.dir === dir && kekCache.secret === secretKey) return kekCache.kek;
  const kek = crypto.scryptSync(secret, "yurrouter-conn-kek-v1", KEY_LEN, SCRYPT_OPTS);
  kekCache = { dir, secret: secretKey, kek };
  return kek;
}

/** Kunci per koneksi: HKDF-SHA256(KEK, salt per koneksi, info per koneksi). */
export function deriveConnectionKey(connectionId, salt) {
  const kek = getConnectionKek();
  return crypto.hkdfSync("sha256", kek, salt, `yurrouter-conn-v1:${connectionId}`, KEY_LEN);
}

function encryptSecretsMap(secrets, connectionId) {
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = deriveConnectionKey(connectionId, salt);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(secrets), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    v: CONN_ENVELOPE_VERSION,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: ciphertext.toString("base64"),
  };
}

function decryptSecretsMap(envelope, connectionId) {
  if (!envelope || typeof envelope !== "object" || envelope.v !== CONN_ENVELOPE_VERSION) {
    throw new Error("Envelope enkripsi koneksi tidak dikenal / rusak");
  }
  const salt = Buffer.from(envelope.salt || "", "base64");
  const iv = Buffer.from(envelope.iv || "", "base64");
  const tag = Buffer.from(envelope.tag || "", "base64");
  const data = Buffer.from(envelope.data || "", "base64");
  if (salt.length !== SALT_LEN || iv.length !== IV_LEN || tag.length !== 16) {
    throw new Error("Envelope enkripsi koneksi rusak (panjang salt/iv/tag salah)");
  }
  const key = deriveConnectionKey(connectionId, salt);
  let plaintext;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    throw new Error("Gagal mendekripsi kredensial koneksi (kunci master tidak cocok / data rusak)");
  }
  let secrets;
  try {
    secrets = JSON.parse(plaintext.toString("utf8"));
  } catch {
    throw new Error("Isi envelope enkripsi koneksi bukan JSON valid");
  }
  if (!secrets || typeof secrets !== "object" || Array.isArray(secrets)) {
    throw new Error("Isi envelope enkripsi koneksi bukan objek");
  }
  return secrets;
}

// ─── Ekstraksi / pemulihan rahasia ─────────────────────────────────────────
// Path dicatat sebagai array segmen (string kunci / indeks array) supaya
// pemulihan ke bentuk bersarang semula persis. Hanya string non-kosong yang
// dianggap rahasia; string kosong dihapus saja (bukan rahasia).

function collectSecrets(node, prefix, out) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach((v, i) => collectSecrets(v, [...prefix, String(i)], out));
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    if (isSecretField(k) && typeof v === "string" && v.length > 0) {
      out[JSON.stringify([...prefix, k])] = v;
    } else if (v && typeof v === "object") {
      collectSecrets(v, [...prefix, k], out);
    }
  }
}

function deleteSecrets(node) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach(deleteSecrets);
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    if (isSecretField(k) && typeof v === "string") delete node[k];
    else if (v && typeof v === "object") deleteSecrets(v);
  }
}

function restoreSecrets(node, secrets) {
  for (const [pathJson, value] of Object.entries(secrets)) {
    let path;
    try {
      path = JSON.parse(pathJson);
    } catch {
      continue;
    }
    if (!Array.isArray(path) || path.length === 0) continue;
    let cur = node;
    let ok = true;
    for (let i = 0; i < path.length - 1; i++) {
      const seg = path[i];
      if (cur === null || typeof cur !== "object" || !(seg in cur)) {
        ok = false;
        break;
      }
      cur = cur[seg];
    }
    if (ok && cur !== null && typeof cur === "object") cur[path[path.length - 1]] = value;
  }
}

function countPlaintextSecrets(node) {
  if (!node || typeof node !== "object") return 0;
  let n = 0;
  const walk = (o) => {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) {
      if (isSecretField(k) && typeof v === "string" && v.length > 0) n++;
      else if (v && typeof v === "object") walk(v);
    }
  };
  walk(node);
  return n;
}

/**
 * Enkripsi field rahasia di objek `data` koneksi (kolom `data` providerConnections).
 * Mengembalikan { data: objek bersih, envelope: envelope v1 | null }.
 * - Tanpa rahasia: envelope null; envelope lama (bila ada) dipertahankan
 *   apa adanya supaya restore/import dari instance yang sama tidak rusak.
 * - Dengan rahasia: field rahasia dihapus dari `data`, envelope baru dibuat.
 * Input tidak dimutasi (deep copy lewat JSON).
 */
export function encryptConnectionData(data, connectionId) {
  const copy = JSON.parse(JSON.stringify(data || {}));
  const oldEnvelope = copy._yurEnc && typeof copy._yurEnc === "object" ? copy._yurEnc : null;
  delete copy._yurEnc;
  const secrets = {};
  collectSecrets(copy, [], secrets);
  if (Object.keys(secrets).length === 0) {
    return { data: copy, envelope: oldEnvelope };
  }
  deleteSecrets(copy);
  return { data: copy, envelope: encryptSecretsMap(secrets, connectionId) };
}

/**
 * Dekripsi objek `data` koneksi. Mengembalikan { data, state }:
 * - "encrypted": envelope ada dan berhasil dibuka.
 * - "plaintext": ada rahasia plaintext (baris lama, belum migrasi).
 * - "none": tidak ada rahasia sama sekali.
 * - "error": envelope ada tapi gagal dibuka (master secret hilang/beda atau
 *   data rusak) — rahasia dikembalikan KOSONG (fail-closed per koneksi,
 *   koneksi lain tetap jalan) + `error` berisi pesan.
 */
export function decryptConnectionData(data, connectionId) {
  const copy = JSON.parse(JSON.stringify(data || {}));
  const envelope = copy._yurEnc && typeof copy._yurEnc === "object" ? copy._yurEnc : null;
  delete copy._yurEnc;
  if (!envelope) {
    const n = countPlaintextSecrets(copy);
    return { data: copy, state: n > 0 ? "plaintext" : "none" };
  }
  try {
    const secrets = decryptSecretsMap(envelope, connectionId);
    restoreSecrets(copy, secrets);
    return { data: copy, state: "encrypted" };
  } catch (e) {
    return { data: copy, state: "error", error: e?.message || "Gagal dekripsi" };
  }
}

/** Klasifikasi cepat tanpa dekripsi penuh (untuk status/migrasi). */
export function getConnectionSecretsState(data) {
  if (!data || typeof data !== "object") return "none";
  if (data._yurEnc && typeof data._yurEnc === "object") { const rest={...data}; delete rest._yurEnc; return countPlaintextSecrets(rest)>0?"plaintext":"encrypted"; }
  return countPlaintextSecrets(data) > 0 ? "plaintext" : "none";
}

/** Apakah master secret sudah ada (file/env) — tanpa membaca nilainya. */
export function masterSecretExists() {
  if (process.env.YUR_MASTER_SECRET) return { exists: true, fromEnv: true };
  try {
    return { exists: fs.existsSync(path.join(getDataDir(), CONN_MASTER_SECRET_FILE)), fromEnv: false };
  } catch {
    return { exists: false, fromEnv: false };
  }
}
