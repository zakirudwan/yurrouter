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

/** Simpan patch konfigurasi routing (PUT merge per kunci, sama legacy). */
export async function updateRoutingConfig(patch) {
  const data = await requestJson("/api/yur/routing/config", jsonOptions("PUT", patch));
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

// ─── Providers ────────────────────────────────────────────────────────
// API yang sama dengan halaman Providers legacy: katalog ramping +
// koneksi dari GET /api/providers?catalog=1, node compatible dari
// GET /api/provider-nodes, tambah kunci POST /api/providers (validasi
// dulu POST /api/providers/validate seperti AddApiKeyModal), ubah/
// hapus/uji per koneksi PUT/DELETE/POST /api/providers/:id[/test].

export async function fetchProvidersCatalog() {
  const data = await requestJson("/api/providers?catalog=1");
  return {
    connections: Array.isArray(data?.connections) ? data.connections : [],
    catalog: Array.isArray(data?.catalog) ? data.catalog : [],
  };
}

export async function fetchProviderNodes() {
  const data = await requestJson("/api/provider-nodes");
  return Array.isArray(data?.nodes) ? data.nodes : [];
}

/** Validasi kunci tanpa menyimpan. Balikan: { valid, error? }. */
export function validateProviderKey(payload) {
  return requestJson("/api/providers/validate", jsonOptions("POST", payload));
}

/** Tambah koneksi kunci API/cookie. Balikan: { connection } (201). */
export function createProviderConnection(payload) {
  return requestJson("/api/providers", jsonOptions("POST", payload));
}

/** Ubah koneksi: { isActive } / { name } / { priority } / { apiKey }. */
export function updateProviderConnection(id, patch) {
  return requestJson(`/api/providers/${encodeURIComponent(id)}`, jsonOptions("PUT", patch));
}

export async function fetchProxyPools() {
  const { proxyPools } = await requestJson("/api/proxy-pools");
  return proxyPools.filter((pool) => pool.isActive === true).map(({ id, name }) => ({ id, name }));
}

// GET katalog koneksi menyertakan providerSpecificData.proxyPoolId.
// Route proxy-assignments hanya menyediakan POST, termasuk untuk satu akun.
export async function assignProxyPool(providerId, connectionId, proxyPoolId) {
  const data = await requestJson("/api/providers/proxy-assignments", jsonOptions("POST", {
    providerId, connectionIds: [connectionId], mode: proxyPoolId ? "single" : "remove", proxyPoolId: proxyPoolId || null,
  }));
  if (data.failed || data.success !== 1) throw new Error("Gagal memperbarui proxy koneksi.");
}

export function addCustomModel(providerAlias, id, type) {
  return requestJson("/api/models/custom", jsonOptions("POST", { providerAlias, id, type }));
}

export function fetchModelSyncSettings(providerId) {
  return requestJson(`/api/providers/model-sync?providerId=${encodeURIComponent(providerId)}`);
}

export function syncProviderModels(providerId, action, settings = {}) {
  return requestJson("/api/providers/model-sync", jsonOptions("POST", { providerId, action, ...settings }));
}

export function deleteProviderConnection(id) {
  return requestJson(`/api/providers/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Uji koneksi tersimpan. Balikan: { valid, error? }. */
export function testProviderConnection(id) {
  return requestJson(`/api/providers/${encodeURIComponent(id)}/test`, { method: "POST" });
}

/** Daftar model live satu koneksi (menembak upstream — on-demand saja). */
export async function fetchConnectionModels(id) {
  const data = await requestJson(`/api/providers/${encodeURIComponent(id)}/models`);
  return Array.isArray(data?.models) ? data.models : [];
}

/**
 * Impor massal akun OAuth — endpoint yang sama dengan
 * BulkImportCodexModal / BulkImportGrokCliModal legacy.
 * Balikan: { success, failed, results: [{ index, ok, error? }] }.
 */
export function bulkImportAccounts(providerId, accounts) {
  const path =
    providerId === "codex"
      ? "/api/oauth/codex/bulk-import"
      : providerId === "grok-cli"
        ? "/api/oauth/grok-cli/bulk-import"
        : null;
  if (!path) return Promise.reject(new Error("Provider ini tidak mendukung impor massal."));
  return requestJson(path, jsonOptions("POST", { accounts }));
}

/** Impor otomatis kunci Command Code CLI (~/.commandcode/auth.json). */
export function fetchCommandCodeAutoImport() {
  return requestJson("/api/oauth/commandcode/auto-import");
}

// ─── Endpoint (tunnel / Tailscale) ────────────────────────────────────
// Sama dengan EndpointPageClient legacy. Instalasi Tailscale dan
// polling reachable klien tetap di dashboard lama.

export function fetchTunnelStatus() {
  return requestJson("/api/tunnel/status");
}

export function enableTunnel() {
  return requestJson("/api/tunnel/enable", { method: "POST" });
}

export function disableTunnel() {
  return requestJson("/api/tunnel/disable", { method: "POST" });
}

export function checkTailscale() {
  return requestJson("/api/tunnel/tailscale-check");
}

export function enableTailscale() {
  return requestJson("/api/tunnel/tailscale-enable", { method: "POST" });
}

export function disableTailscale() {
  return requestJson("/api/tunnel/tailscale-disable", { method: "POST" });
}

// ─── Settings ─────────────────────────────────────────────────────────
// PATCH /api/settings yang sama dengan profile/page.js legacy.
// SSO/OIDC/SAML, TOTP, backup, dan database tetap di dashboard lama.

export function patchSettings(patch) {
  return requestJson("/api/settings", jsonOptions("PATCH", patch));
}

export function testOutboundProxy(proxyUrl) {
  return requestJson("/api/settings/proxy-test", jsonOptions("POST", { proxyUrl }));
}

export function logout() {
  return requestJson("/api/auth/logout", { method: "POST" });
}

// ─── Scan / Radar / Peringkat / Log Keamanan ──────────────────────────

export function fetchScan() {
  return requestJson("/api/yur/scan");
}

export function postScanAction(payload) {
  return requestJson("/api/yur/scan", jsonOptions("POST", payload));
}

export function fetchNotifications() {
  return requestJson("/api/yur/notifications");
}

export function dismissNotification(id) {
  return requestJson("/api/yur/notifications", jsonOptions("POST", { action: "dismiss", id }));
}

export function dismissAllNotifications() {
  return requestJson("/api/yur/notifications", jsonOptions("POST", { action: "dismiss-all" }));
}

export function fetchRadar() {
  return requestJson("/api/yur/radar");
}

export function fetchSecurityLog(kind, limit = 100) {
  return requestJson(`/api/yur/security-log?kind=${encodeURIComponent(kind)}&limit=${limit}`);
}

export function clearSecurityLog() {
  return requestJson("/api/yur/security-log", { method: "DELETE" });
}

// ─── Allowlist / disabled models (Batch D) ───────────────────────────
// Endpoint sama legacy: GET peta utuh /api/models/disabled (tanpa
// alias, pencocokan ternormalisasi semua kunci dikenal di klien),
// POST {providerAlias, ids<=500}, DELETE per entri kunci+id (tanpa clear-all kunci).

export async function fetchDisabledModels() {
  const data = await requestJson("/api/models/disabled");
  return data?.disabled || {};
}

export function disableModels(providerAlias, ids) {
  return requestJson("/api/models/disabled", jsonOptions("POST", { providerAlias, ids }));
}

export function enableDisabledEntry(providerAlias, id) {
  return requestJson(
    `/api/models/disabled?providerAlias=${encodeURIComponent(providerAlias)}&id=${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

/** Katalog statis /api/models untuk panel disabled (id per provider). */
export async function fetchStaticModels() {
  const data = await requestJson("/api/models");
  return Array.isArray(data?.models) ? data.models : [];
}
