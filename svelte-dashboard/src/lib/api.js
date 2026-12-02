// Lapisan data v2: API YurRouter yang sama dengan halaman Next,
// satu origin sehingga cookie sesi auth_token ikut otomatis.
// Mutasi API Keys memakai endpoint yang sama persis dengan
// EndpointPageClient.js: POST /api/keys, PUT/DELETE /api/keys/:id,
// PATCH /api/settings (requireApiKey).

async function requestJson(path, options = {}) {
  let res;
  try {
    res = await fetch(path, { cache: "no-store", ...options });
  } catch {
    const err = new Error("Tidak bisa menjangkau server. Periksa koneksi lalu coba lagi.");
    err.status = 0;
    throw err;
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401) {
    const err = new Error("Sesi berakhir. Masuk lagi untuk melanjutkan.");
    err.status = 401;
    throw err;
  }
  if (!res.ok) {
    // Server mengembalikan { error: "..." } — tampilkan apa adanya
    // supaya pengguna tahu persis kenapa ditolak.
    const err = new Error(data?.error || `Permintaan gagal (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function jsonOptions(method, body) {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

/** Daftar API key — sama seperti fetchData di EndpointPageClient.js. */
export async function fetchKeys() {
  const data = await requestJson("/api/keys");
  return Array.isArray(data.keys) ? data.keys : [];
}

/** Buat key baru. Balikan server: { key, name, id, machineId } (201). */
export function createKey(name) {
  return requestJson("/api/keys", jsonOptions("POST", { name }));
}

/**
 * Ubah key: PUT /api/keys/:id menerima { isActive } dan/atau
 * { access: { restricted, allow } } (juga keyGroup/keyTemplate/
 * routingRules — belum dipakai UI v2). Nama key tidak bisa diubah
 * server, sama seperti dashboard lama. Balikan: { key: <key utuh> }.
 */
export async function updateKey(id, patch) {
  const data = await requestJson(`/api/keys/${encodeURIComponent(id)}`, jsonOptions("PUT", patch));
  return data?.key || null;
}

/** Hapus key permanen. Balikan server: { message }. */
export function deleteKey(id) {
  return requestJson(`/api/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Nama combo untuk saran daftar izin (sumber sama dengan perbaikan legacy). */
export async function fetchComboNames() {
  const data = await requestJson("/api/combos");
  const names = [];
  for (const combo of data?.combos || []) {
    const name = String(combo?.name || "").trim();
    if (name && !names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name);
  }
  return names;
}

/** Pengaturan dashboard (requireApiKey, requireLogin, hasPassword, ...). */
export function fetchSettings() {
  return requestJson("/api/settings");
}

/** Nyalakan/matikan kewajiban API key — PATCH yang sama dengan settingsStore. */
export function setRequireApiKey(value) {
  return requestJson("/api/settings", jsonOptions("PATCH", { requireApiKey: value }));
}

/** Versi berjalan untuk badge di sidebar. */
export function fetchVersion() {
  return requestJson("/api/version");
}

/** Status server untuk titik status di sidebar. */
export async function fetchHealth() {
  const data = await requestJson("/api/health");
  return data?.ok === true;
}

/** Statistik usage per periode — sama seperti UsageStats.js. */
export function fetchUsageStats(period) {
  return requestJson(`/api/usage/stats?period=${encodeURIComponent(period)}`);
}

/** Bucket grafik usage per periode — sama seperti UsageChart.js. */
export async function fetchUsageChart(period) {
  const data = await requestJson(`/api/usage/chart?period=${encodeURIComponent(period)}`);
  return Array.isArray(data) ? data : [];
}

/** Konfigurasi routing — sama seperti halaman Routing legacy. */
export async function fetchRoutingConfig() {
  const data = await requestJson("/api/yur/routing/config");
  return data?.config || null;
}

/** Tangga model routing. */
export async function fetchRoutingLadder() {
  const data = await requestJson("/api/yur/routing/ladder");
  return Array.isArray(data?.ladder) ? data.ladder : [];
}

/** Log keputusan routing terbaru (mode live/shadow/combo). */
export async function fetchRoutingDecisions(mode = "live", limit = 20) {
  const data = await requestJson(
    `/api/yur/routing/decisions?mode=${encodeURIComponent(mode)}&limit=${limit}`
  );
  return {
    decisions: Array.isArray(data?.decisions) ? data.decisions : [],
    total: data?.total ?? null,
    liveCount: data?.liveCount ?? null,
    shadowCount: data?.shadowCount ?? null,
  };
}
