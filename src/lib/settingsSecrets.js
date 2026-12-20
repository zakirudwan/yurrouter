// Satu daftar secret settings eksplisit (9RouterX #389 selektif):
// GET/PATCH /api/settings omit total kedelapan dari respons;
// PATCH write-protect enam di antaranya (oidcClientSecret +
// webhookSecret tetap boleh ditulis admin lewat form profil).
// Empat kunci "asing" (bukan fitur YurRouter — warisan import
// 9RouterX) juga dicopot dari export/import database supaya
// secret instance lain tidak ikut berpindah/restore menimpa.
export const SETTINGS_SECRET_KEYS = [
  "password", "oidcClientSecret", "webhookSecret", "mitmSudoEncrypted",
  "jwtSecret", "apiKeySecret", "initialPassword", "masterKey",
];
export const SETTINGS_PROTECTED_KEYS = [
  "password", "mitmSudoEncrypted", "jwtSecret", "apiKeySecret",
  "initialPassword", "masterKey",
];
export const SETTINGS_FOREIGN_SECRET_KEYS = [
  "jwtSecret", "apiKeySecret", "initialPassword", "masterKey",
];

// Bentuk aman settings untuk respons API: 8 secret omit total
// (nilai apa pun, termasuk non-string), alertTargets diredaksi
// seperti semula, flag configured/hasPassword dihitung dari
// nilai tersimpan. Kunci asing non-secret tetap keluar.
export function redactSettingsForResponse(settings) {
  const safe = { ...(settings || {}) };
  const { password, oidcClientSecret, webhookSecret, alertTargets } = safe;
  for (const key of SETTINGS_SECRET_KEYS) delete safe[key];
  delete safe.alertTargets;
  safe.alertTargets = Array.isArray(alertTargets)
    ? alertTargets.map((t) => {
        const { botToken, secret, ...rest } = t || {};
        return { ...rest, botTokenConfigured: !!botToken, secretConfigured: !!secret };
      })
    : [];
  safe.oidcConfigured = !!(safe.oidcIssuerUrl && safe.oidcClientId && oidcClientSecret);
  safe.webhookSecretConfigured = !!webhookSecret;
  return { safe, hasPassword: !!password };
}

export function stripForeignSettingsSecrets(settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return settings;
  const out = { ...settings };
  for (const key of SETTINGS_FOREIGN_SECRET_KEYS) delete out[key];
  return out;
}
