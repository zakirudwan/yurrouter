// Helper murni halaman Providers v2.
// Data dari API yang sama dengan legacy: GET /api/providers?catalog=1
// (katalog ramping + koneksi) dan GET /api/provider-nodes (node
// OpenAI/Anthropic-compatible). Pengelompokan meniru halaman legacy:
// kategori katalog + node compatible sebagai entri sendiri.

export const CATEGORY_ORDER = ["oauth", "free", "freeTier", "apikey", "webCookie"];

export const CATEGORY_LABELS = {
  oauth: "OAuth",
  free: "Gratis",
  freeTier: "Tingkat gratis",
  apikey: "API key",
  webCookie: "Cookie web",
  compatible: "Compatible (node sendiri)",
  media: "Media",
  other: "Lainnya",
};

/** Status efektif koneksi — sama seperti getEffectiveStatus legacy. */
export function effectiveStatus(conn) {
  const isCooldown = Object.entries(conn || {}).some(
    ([k, v]) => k.startsWith("modelLock_") && v && new Date(v).getTime() > Date.now()
  );
  return conn?.testStatus === "unavailable" && !isCooldown ? "active" : conn?.testStatus;
}

/** Statistik koneksi satu provider (semua authType). */
export function providerStats(connections, providerId) {
  const own = (connections || []).filter((c) => c.provider === providerId);
  let connected = 0;
  let error = 0;
  for (const conn of own) {
    const status = effectiveStatus(conn);
    if (status === "active" || status === "success") connected += 1;
    else if (status === "error" || status === "expired" || status === "unavailable") error += 1;
  }
  return {
    connected,
    error,
    total: own.length,
    allDisabled: own.length > 0 && own.every((c) => c.isActive === false),
  };
}

/**
 * Apakah provider menerima tambah koneksi kunci API lewat
 * POST /api/providers (aturan validasi server): kategori apikey /
 * freeTier / webCookie, dual-auth (authModes memuat "apikey"),
 * atau node compatible. OAuth murni dan free noAuth tidak bisa —
 * alurnya tetap di dashboard lama.
 */
export function canAddApiKey(entry) {
  if (!entry) return false;
  if (entry.kind === "compatible") return true;
  if (["apikey", "freeTier", "webCookie"].includes(entry.category)) return true;
  return Array.isArray(entry.authModes) && entry.authModes.includes("apikey");
}

/** Label kredensial untuk form tambah (cookie vs kunci API). */
export function credentialLabel(entry) {
  return entry?.category === "webCookie" ? "Cookie" : "Kunci API";
}

/**
 * Entri siap render: katalog terlihat (tanpa hidden) + node compatible.
 * Node embedding kustom tidak ditampilkan di daftar LLM legacy,
 * jadi hanya openai/anthropic-compatible yang masuk.
 */
export function providerEntries(catalog, nodes) {
  const entries = [];
  for (const p of catalog || []) {
    if (!p?.id || p.hidden) continue;
    entries.push({ ...p, kind: "registry" });
  }
  for (const node of nodes || []) {
    if (!node?.id) continue;
    if (node.type !== "openai-compatible" && node.type !== "anthropic-compatible") continue;
    entries.push({
      id: node.id,
      name: node.name || (node.type === "openai-compatible" ? "OpenAI Compatible" : "Anthropic Compatible"),
      category: "compatible",
      categoryLabel: CATEGORY_LABELS.compatible,
      kind: "compatible",
      nodeType: node.type,
      apiType: node.apiType || null,
      baseUrl: node.baseUrl || null,
      prefix: node.prefix || null,
      priority: 999,
      serviceKinds: ["llm"],
    });
  }
  return entries;
}

function entryGroup(entry) {
  if (entry.kind === "compatible") return "compatible";
  const kinds = entry.serviceKinds || ["llm"];
  if (!kinds.includes("llm")) return "media";
  return CATEGORY_ORDER.includes(entry.category) ? entry.category : "other";
}

/**
 * Kelompokkan entri per kategori (urutan legacy), terhubung dulu
 * lalu prioritas katalog lalu nama. Filter: teks pencarian +
 * hanya-terhubung. Grup kosong dibuang.
 */
export function groupProviders(entries, connections, { query = "", configuredOnly = false } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const withStats = (entries || []).map((entry) => ({
    entry,
    stats: providerStats(connections, entry.id),
  }));
  const visible = withStats.filter(({ entry, stats }) => {
    if (configuredOnly && stats.total === 0 && !entry.noAuth) return false;
    if (!q) return true;
    return [entry.name, entry.id, entry.alias]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(q));
  });
  const order = [...CATEGORY_ORDER, "compatible", "media", "other"];
  const groups = [];
  for (const id of order) {
    const items = visible
      .filter(({ entry }) => entryGroup(entry) === id)
      .sort((a, b) => {
        const ca = a.stats.connected > 0 || a.stats.total > 0 ? 0 : 1;
        const cb = b.stats.connected > 0 || b.stats.total > 0 ? 0 : 1;
        if (ca !== cb) return ca - cb;
        const pa = a.entry.priority ?? 999;
        const pb = b.entry.priority ?? 999;
        if (pa !== pb) return pa - pb;
        return String(a.entry.name || "").localeCompare(String(b.entry.name || ""));
      });
    if (items.length) groups.push({ id, label: CATEGORY_LABELS[id] || id, items });
  }
  return groups;
}

/** Ringkasan atas daftar: provider terhubung + total koneksi + error. */
export function providersSummary(entries, connections) {
  const configured = new Set();
  let error = 0;
  for (const conn of connections || []) {
    if (conn.provider) configured.add(conn.provider);
    const status = effectiveStatus(conn);
    if (status === "error" || status === "expired" || status === "unavailable") error += 1;
  }
  return {
    catalogTotal: (entries || []).length,
    configured: configured.size,
    connections: (connections || []).length,
    error,
  };
}

/** Label status koneksi untuk badge detail. */
export function connectionBadge(conn) {
  if (conn?.isActive === false) return { tone: "warn", label: "Nonaktif" };
  const status = effectiveStatus(conn);
  if (status === "active" || status === "success") return { tone: "ok", label: "Terhubung" };
  if (status === "error") return { tone: "bad", label: "Error" };
  if (status === "expired") return { tone: "bad", label: "Kedaluwarsa" };
  if (status === "unavailable") return { tone: "bad", label: "Tidak tersedia" };
  return { tone: "", label: "Belum diuji" };
}
