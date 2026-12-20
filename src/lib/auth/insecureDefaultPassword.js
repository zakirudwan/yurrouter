// Placeholder INITIAL_PASSWORD yang diketahui publik (kelas OmniRoute
// first-run wizard): nilai ini bukan password asli operator, jadi tidak
// boleh membuka akses remote. Trim + case-insensitive; kosong/whitespace
// BUKAN placeholder di helper ini (pemanggil memperlakukannya terpisah
// sebagai "tidak diset"). Default credential backend tidak diubah di sini.
const INSECURE_DEFAULT_PASSWORDS = new Set(["123456", "changeme", "change-me"]);

export function isInsecureDefaultPassword(value) {
  if (typeof value !== "string") return false;
  return INSECURE_DEFAULT_PASSWORDS.has(value.trim().toLowerCase());
}

/** INITIAL_PASSWORD absen/kosong/placeholder = password awal belum diganti operator. */
export function isDefaultInitialPassword(value) {
  return typeof value !== "string" || value.trim() === "" || isInsecureDefaultPassword(value);
}
