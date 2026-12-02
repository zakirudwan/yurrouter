/**
 * Notification Store — Zustand-based global toast notification system.
 * Centralized feedback for dashboard actions.
 */

import { create } from "zustand";

let idCounter = 0;

export const useNotificationStore = create((set, get) => ({
  notifications: [],

  addNotification: (notification) => {
    const id = ++idCounter;
    const entry = {
      id,
      type: notification.type || "info",
      message: notification.message,
      title: notification.title || null,
      duration: notification.duration ?? 5000,
      dismissible: notification.dismissible ?? true,
      createdAt: Date.now(),
    };

    set((s) => ({ notifications: [...s.notifications, entry] }));

    // Auto-dismiss
    if (entry.duration > 0) {
      setTimeout(() => get().removeNotification(id), entry.duration);
    }

    return id;
  },

  removeNotification: (id) => {
    set((s) => ({ notifications: s.notifications.filter((n) => n.id !== id) }));
  },

  clearAll: () => set({ notifications: [] }),

  success: (message, title) => get().addNotification({ type: "success", message, title }),
  error: (message, title) => get().addNotification({ type: "error", message, title, duration: 8000 }),
  warning: (message, title) => get().addNotification({ type: "warning", message, title }),
  info: (message, title) => get().addNotification({ type: "info", message, title }),
}));

// ─── Kotak masuk notifikasi (item 10) ─────────────────────────────────────
// Store bersama untuk lonceng header + panel notifikasi. Nanti dipakai
// juga item 16 (ringkasan "Uji semua model") dan alert Telegram: siapa pun
// cukup memanggil push({ title, message, kind, href }) dan notifikasi itu
// muncul di panel + ikut badge belum-dibaca.
//
// Dua sumber digabung jadi satu daftar `items`:
//  1. Server — GET /api/yur/notifications (notifikasi kesehatan model dari
//     Scan; status 'active' = belum dibaca, dismiss lewat POST yang sama).
//  2. Lokal — push() dari UI; disimpan di localStorage supaya tidak hilang
//     saat halaman dimuat ulang.
// Bentuk item seragam: { id, kind, title, message, href, createdAt, read,
// source: "server" | "local" }.

const INBOX_KEY = "yur-notifications-inbox";
const INBOX_CLEARED_AT_KEY = "yur-notifications-cleared-at";
const INBOX_MAX_LOCAL = 50;

let inboxIdCounter = 0;

function readLocalInbox() {
  try {
    const raw = globalThis.localStorage.getItem(INBOX_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((n) => n && typeof n.id === "string") : [];
  } catch {
    return [];
  }
}

function readClearedAt() {
  try {
    return globalThis.localStorage.getItem(INBOX_CLEARED_AT_KEY) || null;
  } catch {
    return null;
  }
}

function writeLocalInbox(items) {
  try {
    globalThis.localStorage.setItem(
      INBOX_KEY,
      JSON.stringify(items.filter((n) => n.source === "local").slice(0, INBOX_MAX_LOCAL))
    );
  } catch { /* penyimpanan gagal = non-fatal */ }
}

function normalizeServerItem(row) {
  return {
    id: `srv-${row.id}`,
    serverId: row.id,
    kind: row.kind || "info",
    title: row.title || "Notifikasi",
    message: row.message || "",
    href: "/dashboard/scan",
    createdAt: row.createdAt || null,
    read: row.status !== "active",
    source: "server",
  };
}

function sortInbox(items) {
  return [...items].sort(
    (a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""))
  );
}

function withUnread(items) {
  return { items, unreadCount: items.filter((n) => !n.read).length };
}

export const useInboxNotificationStore = create((set, get) => ({
  items: typeof window === "undefined" ? [] : sortInbox(readLocalInbox()),
  clearedAt: typeof window === "undefined" ? null : readClearedAt(),
  unreadCount: 0,
  loading: false,
  loaded: false,

  /** Daftar notifikasi (terbaru dulu). */
  list: () => get().items,

  /** Tambah notifikasi lokal (item 16 / alert). Mengembalikan id-nya. */
  push: ({ title, message, kind = "info", href = null, dedupKey = null } = {}) => {
    if (!title && !message) return null;
    const current = get().items;
    if (dedupKey && current.some((n) => n.dedupKey === dedupKey && !n.read)) {
      return current.find((n) => n.dedupKey === dedupKey).id;
    }
    const entry = {
      id: `local-${Date.now()}-${++inboxIdCounter}`,
      kind,
      title: title || "Notifikasi",
      message: message || "",
      href,
      dedupKey,
      createdAt: new Date().toISOString(),
      read: false,
      source: "local",
    };
    const items = sortInbox([entry, ...current]);
    writeLocalInbox(items);
    set(withUnread(items));
    return entry.id;
  },

  /** Tandai satu notifikasi dibaca (server: dismiss via API yang ada). */
  markRead: (id) => {
    const target = get().items.find((n) => n.id === id);
    if (!target || target.read) return;
    const items = get().items.map((n) => (n.id === id ? { ...n, read: true } : n));
    writeLocalInbox(items);
    set(withUnread(items));
    if (target.source === "server" && target.serverId != null) {
      fetch("/api/yur/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismiss", id: target.serverId }),
      }).catch(() => { /* gagal dismiss = muncul lagi saat fetch berikut */ });
    }
  },

  markAllRead: () => {
    const items = get().items.map((n) => ({ ...n, read: true }));
    writeLocalInbox(items);
    set(withUnread(items));
    fetch("/api/yur/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "dismiss-all" }),
    }).catch(() => {});
  },

  /**
   * Kosongkan panel (lokal dihapus, server di-dismiss semua). Penanda
   * clearedAt persisten mencegah poll berikutnya memunculkan lagi
   * notifikasi server lama (API mengembalikan riwayat dismissed juga);
   * notifikasi yang dibuat setelah clear tetap tampil.
   */
  clear: () => {
    const clearedAt = new Date().toISOString();
    writeLocalInbox([]);
    try {
      globalThis.localStorage.setItem(INBOX_CLEARED_AT_KEY, clearedAt);
    } catch { /* penyimpanan gagal = non-fatal */ }
    set({ items: [], unreadCount: 0, clearedAt });
    fetch("/api/yur/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "dismiss-all" }),
    }).catch(() => {});
  },

  /** Ambil notifikasi server lalu gabung dengan yang lokal. */
  fetchFromServer: async () => {
    if (get().loading) return;
    set({ loading: true });
    try {
      const res = await fetch("/api/yur/notifications", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      const clearedAt = get().clearedAt;
      const serverItems = (Array.isArray(data.notifications)
        ? data.notifications.map(normalizeServerItem)
        : []
      ).filter((n) => !clearedAt || String(n.createdAt || "") > clearedAt);
      const localItems = get().items.filter((n) => n.source === "local");
      set({ ...withUnread(sortInbox([...serverItems, ...localItems])), loaded: true });
    } catch { /* panel gagal muat = non-fatal, daftar lokal tetap tampil */ }
    finally {
      set({ loading: false });
    }
  },
}));

// Badge awal dari notifikasi lokal yang tersimpan (sebelum fetch server).
if (typeof window !== "undefined") {
  const initial = useInboxNotificationStore.getState().items;
  useInboxNotificationStore.setState(withUnread(initial));
}
