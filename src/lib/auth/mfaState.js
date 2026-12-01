// YurRouter Fase S (item 27a) — penyimpanan state TOTP.
//
// State disimpan di tabel `kv`, scope TERPISAH `dashboardMfa` (bukan
// `settings` dan bukan scope `yur`):
// - `settings` dibaca puluhan konsumen + diserialisasi GET /api/settings,
//   dan PATCH /api/settings bisa menonaktifkan faktor — alasan yang sama
//   seperti OmniRoute (dashboardMfa namespace).
// - Scope baru TIDAK ikut backup terenkripsi (buildPayload hanya mengenal
//   scope yang disebut di backup.js) — sengaja: file backup yang berpindah
//   tangan tidak boleh membawa secret faktor kedua. Bila server dipulihkan
//   dari backup tanpa state ini, TOTP hilang dan pemulihan lewat
//   `YUR_DISABLE_MFA=true` (loopback-only) di route disable.
// - `yurKv`/`settings` juga TIDAK disentuh, jadi stripSecrets backup tidak
//   perlu diubah.
//
// Bentuk state: { enabled, secretEnc (envelope AES-GCM), backupCodeHashes,
//   lastTotpCounter, enabledAt }. Fail-closed: secret tak terdekripsi →
//   state tetap enabled tapi tidak ada kode yang lolos.

import { getAdapter } from "@/lib/db/driver";
import { makeKv } from "@/lib/db/helpers/kvStore";
import { parseJson, stringifyJson } from "@/lib/db/helpers/jsonCol";

export const MFA_SCOPE = "dashboardMfa";
export const MFA_STATE_KEY = "state";

export function getMfaKv() {
  return makeKv(MFA_SCOPE);
}

export async function getMfaState() {
  return getMfaKv().get(MFA_STATE_KEY, null);
}

export async function isMfaEnabled() {
  const state = await getMfaState();
  return !!state?.enabled;
}

export async function saveMfaState(state) {
  await getMfaKv().set(MFA_STATE_KEY, state);
}

export async function clearMfaState() {
  await getMfaKv().remove(MFA_STATE_KEY);
}

/**
 * Klaim counter langkah waktu secara atomik (anti-replay): counter yang
 * sama atau lebih lama dari yang terakhir dipakai ditolak. Baca + tulis
 * dalam satu transaksi supaya dua request bersamaan tidak lolos dengan
 * kode yang sama.
 */
export async function claimTotpCounter(counter) {
  const db = await getAdapter();
  return db.transaction(() => {
    const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [MFA_SCOPE, MFA_STATE_KEY]);
    if (!row) return false;
    const state = parseJson(row.value, null);
    if (!state || !state.enabled) return false;
    if (state.lastTotpCounter !== null && state.lastTotpCounter !== undefined && counter <= state.lastTotpCounter) {
      return false;
    }
    const next = { ...state, lastTotpCounter: counter };
    db.run(
      `INSERT INTO kv(scope, key, value) VALUES(?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
      [MFA_SCOPE, MFA_STATE_KEY, stringifyJson(next)]
    );
    return true;
  });
}

/**
 * Bakar satu kode pemulihan: cari hash yang cocok (bcrypt, di luar
 * transaksi), lalu hapus di DALAM transaksi dengan cek ulang — bila dua
 * request memakai kode yang sama bersamaan, hanya satu yang berhasil.
 * Mengembalikan sisa kode, atau -1 bila tidak cocok / sudah terpakai.
 */
export async function consumeBackupCode(code, findMatching) {
  const state = await getMfaState();
  if (!state || !state.enabled || !Array.isArray(state.backupCodeHashes)) return -1;
  const idx = await findMatching(code, state.backupCodeHashes);
  if (idx < 0) return -1;
  const matchedHash = state.backupCodeHashes[idx];
  const db = await getAdapter();
  return db.transaction(() => {
    const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [MFA_SCOPE, MFA_STATE_KEY]);
    const current = row ? parseJson(row.value, null) : null;
    if (!current || !current.enabled || !Array.isArray(current.backupCodeHashes)) return -1;
    const currentIdx = current.backupCodeHashes.indexOf(matchedHash);
    if (currentIdx < 0) return -1; // sudah dibakar request lain
    const nextHashes = current.backupCodeHashes.filter((_, i) => i !== currentIdx);
    db.run(
      `INSERT INTO kv(scope, key, value) VALUES(?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
      [MFA_SCOPE, MFA_STATE_KEY, stringifyJson({ ...current, backupCodeHashes: nextHashes })]
    );
    return nextHashes.length;
  });
}
