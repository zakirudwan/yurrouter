// Helper murni kotak masuk notifikasi v2 — cerminan
// src/store/notificationStore.js + NotificationPanel.js legacy.
// Dua sumber digabung: server (GET /api/yur/notifications, status
// "active" = belum dibaca) dan lokal (push UI legacy di localStorage
// kunci yang sama, supaya notifikasi lokal dari dashboard lama ikut
// tampil di v2 dan sebaliknya). Bentuk item seragam:
// { id, serverId?, kind, title, message, href, createdAt, read, source }.

export const INBOX_KEY = "yur-notifications-inbox";
export const INBOX_CLEARED_AT_KEY = "yur-notifications-cleared-at";
export const INBOX_MAX_LOCAL = 50;

const CLIENT_KINDS = new Set(["success", "error", "warning", "info"]);

/**
 * Baris server -> item seragam. Notifikasi buatan klien membawa id
 * provider -> tautan ke detail provider v2; notifikasi internal
 * server (kesehatan model) -> Scan v2. Sama aturan legacy.
 */
export function normalizeServerItem(row) {
  return {
    id: `srv-${row.id}`,
    serverId: row.id,
    kind: row.kind || "info",
    title: row.title || "Notifikasi",
    message: row.message || "",
    href:
      row.provider && CLIENT_KINDS.has(row.kind)
        ? `/v2/providers/detail/?id=${encodeURIComponent(row.provider)}`
        : "/v2/scan/",
    createdAt: row.createdAt || null,
    read: row.status !== "active",
    source: "server",
  };
}

export function sortInbox(items) {
  return [...(items || [])].sort((a, b) =>
    String(b.createdAt || "").localeCompare(String(a.createdAt || ""))
  );
}

export function unreadCount(items) {
  return (items || []).filter((n) => !n.read).length;
}

/**
 * Gabung notifikasi server + lokal. Server yang dibuat sebelum
 * penanda "bersihkan semua" (clearedAt) tidak dimunculkan lagi —
 * API mengembalikan riwayat dismissed juga.
 */
export function mergeInbox(serverRows, localItems, clearedAt) {
  const serverItems = (Array.isArray(serverRows) ? serverRows.map(normalizeServerItem) : []).filter(
    (n) => !clearedAt || String(n.createdAt || "") > clearedAt
  );
  const local = (localItems || []).filter((n) => n && n.source === "local");
  return sortInbox([...serverItems, ...local]);
}

/** Baca kotak masuk lokal dari localStorage (bentuk sama legacy). */
export function readLocalInbox(storage) {
  try {
    const raw = storage?.getItem(INBOX_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((n) => n && typeof n.id === "string") : [];
  } catch {
    return [];
  }
}

export function readClearedAt(storage) {
  try {
    return storage?.getItem(INBOX_CLEARED_AT_KEY) || null;
  } catch {
    return null;
  }
}

/** Simpan hanya item lokal (maks 50) — sama seperti writeLocalInbox legacy. */
export function writeLocalInbox(storage, items) {
  try {
    storage?.setItem(
      INBOX_KEY,
      JSON.stringify((items || []).filter((n) => n.source === "local").slice(0, INBOX_MAX_LOCAL))
    );
  } catch {
    /* penyimpanan gagal = non-fatal */
  }
}

const KIND_STYLE = {
  recovered: { icon: "check_circle", tone: "ok" },
  masking: { icon: "visibility_off", tone: "warn" },
  combo_troubled: { icon: "warning", tone: "bad" },
  success: { icon: "check_circle", tone: "ok" },
  error: { icon: "error", tone: "bad" },
  warning: { icon: "warning", tone: "warn" },
};

export function kindStyle(kind) {
  return KIND_STYLE[kind] || { icon: "notifications", tone: "info" };
}

/** Waktu relatif Indonesia — sama seperti NotificationPanel legacy. */
export function relativeTime(iso, now = Date.now()) {
  if (!iso) return "";
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "";
  const diffSec = Math.max(0, Math.floor((now - then) / 1000));
  if (diffSec < 60) return "baru saja";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} mnt lalu`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} jam lalu`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} hari lalu`;
  return new Date(iso).toLocaleDateString("id-ID", { day: "numeric", month: "short" });
}
