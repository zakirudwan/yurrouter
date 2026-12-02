// Lapisan data v2: API YurRouter yang sama dengan halaman Next,
// satu origin sehingga cookie sesi auth_token ikut otomatis.
// S1 hanya membaca — tidak ada POST/PATCH/DELETE di file ini.

async function getJson(path) {
  const res = await fetch(path, { cache: "no-store" });
  if (res.status === 401) {
    const err = new Error("Sesi berakhir. Masuk lagi untuk melanjutkan.");
    err.status = 401;
    throw err;
  }
  if (!res.ok) throw new Error(`Permintaan gagal (${res.status})`);
  return res.json();
}

/** Daftar API key — sama seperti fetchData di EndpointPageClient.js. */
export async function fetchKeys() {
  const data = await getJson("/api/keys");
  return Array.isArray(data.keys) ? data.keys : [];
}

/** Pengaturan dashboard (requireApiKey, requireLogin, hasPassword, ...). */
export function fetchSettings() {
  return getJson("/api/settings");
}

/** Versi berjalan untuk badge di sidebar. */
export function fetchVersion() {
  return getJson("/api/version");
}

/** Status server untuk titik status di sidebar. */
export async function fetchHealth() {
  const data = await getJson("/api/health");
  return data?.ok === true;
}
