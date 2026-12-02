// Item 10/14/15 — kotak masuk notifikasi bersama + grup sidebar persisten.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// localStorage + fetch tiruan (lingkungan node).
const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
};
globalThis.window = globalThis;

const { useInboxNotificationStore, useNotificationStore } = await import(
  "@/store/notificationStore"
);
const { useSidebarStore } = await import("@/store/sidebarStore");

beforeEach(() => {
  storage.clear();
  useInboxNotificationStore.setState({ items: [], unreadCount: 0, loaded: false, clearedAt: null });
  globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useInboxNotificationStore (item 10)", () => {
  it("push menambah item belum dibaca + badge naik, dedupKey tidak menggandakan", () => {
    const store = useInboxNotificationStore.getState();
    const id = store.push({ title: "2 dari 7 model berfungsi", message: "5 gagal", kind: "success", dedupKey: "uji-1" });
    expect(id).toBeTruthy();
    expect(store.list()).toHaveLength(1);
    expect(useInboxNotificationStore.getState().unreadCount).toBe(1);

    const again = useInboxNotificationStore.getState().push({ title: "duplikat", dedupKey: "uji-1" });
    expect(again).toBe(id);
    expect(useInboxNotificationStore.getState().list()).toHaveLength(1);
    // Tersimpan lokal supaya selamat dari reload.
    expect(JSON.parse(storage.get("yur-notifications-inbox"))).toHaveLength(1);
  });

  it("markRead + clear mengosongkan badge dan daftar", () => {
    const store = useInboxNotificationStore.getState();
    const id = store.push({ title: "Halo" });
    store.markRead(id);
    expect(useInboxNotificationStore.getState().unreadCount).toBe(0);
    expect(useInboxNotificationStore.getState().list()[0].read).toBe(true);

    useInboxNotificationStore.getState().push({ title: "Lagi" });
    useInboxNotificationStore.getState().clear();
    expect(useInboxNotificationStore.getState().list()).toHaveLength(0);
    expect(useInboxNotificationStore.getState().unreadCount).toBe(0);
  });

  it("fetchFromServer menggabung notifikasi Scan (active = belum dibaca)", async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        notifications: [
          { id: 3, kind: "masking", title: "Masking terdeteksi", message: "m", status: "active", createdAt: "2026-12-02T07:00:00.000Z" },
          { id: 2, kind: "recovered", title: "Pulih", message: "", status: "recovered", createdAt: "2026-12-02T06:00:00.000Z" },
        ],
        unreadCount: 1,
      }),
    }));
    useInboxNotificationStore.getState().push({ title: "Lokal" });
    await useInboxNotificationStore.getState().fetchFromServer();
    const items = useInboxNotificationStore.getState().list();
    expect(items).toHaveLength(3);
    expect(items.find((n) => n.id === "srv-3").read).toBe(false);
    expect(items.find((n) => n.id === "srv-3").href).toBe("/dashboard/scan");
    expect(items.find((n) => n.id === "srv-2").read).toBe(true);
    expect(useInboxNotificationStore.getState().unreadCount).toBe(2);
  });

  it("markRead item server memanggil dismiss API yang sudah ada", async () => {
    globalThis.fetch = vi.fn(async (url, opts) => {
      if (opts?.method === "POST") return { ok: true, json: async () => ({ success: true }) };
      return {
        ok: true,
        json: async () => ({
          notifications: [{ id: 9, kind: "masking", title: "T", message: "", status: "active", createdAt: "2026-12-02T07:00:00.000Z" }],
          unreadCount: 1,
        }),
      };
    });
    await useInboxNotificationStore.getState().fetchFromServer();
    useInboxNotificationStore.getState().markRead("srv-9");
    expect(useInboxNotificationStore.getState().unreadCount).toBe(0);
    const post = globalThis.fetch.mock.calls.find(([, opts]) => opts?.method === "POST");
    expect(JSON.parse(post[1].body)).toEqual({ action: "dismiss", id: 9 });
  });

  it("clear tidak dimunculkan lagi oleh poll server berikutnya", async () => {
    const oldRow = { id: 4, kind: "masking", title: "Lama", message: "", status: "active", createdAt: "2026-12-02T07:00:00.000Z" };
    globalThis.fetch = vi.fn(async (url, opts) => {
      if (opts?.method === "POST") return { ok: true, json: async () => ({ success: true }) };
      return { ok: true, json: async () => ({ notifications: [oldRow], unreadCount: 1 }) };
    });
    await useInboxNotificationStore.getState().fetchFromServer();
    expect(useInboxNotificationStore.getState().list()).toHaveLength(1);
    useInboxNotificationStore.getState().clear();
    await useInboxNotificationStore.getState().fetchFromServer();
    expect(useInboxNotificationStore.getState().list()).toHaveLength(0);
    expect(storage.get("yur-notifications-cleared-at")).toBeTruthy();
  });

  it("store toast lama tetap utuh", () => {
    expect(typeof useNotificationStore.getState().success).toBe("function");
    expect(typeof useNotificationStore.getState().addNotification).toBe("function");
  });
});

describe("useSidebarStore grup collapsible (item 14)", () => {
  it("Utilitas + System default terbuka dan pilihan tersimpan", () => {
    const store = useSidebarStore.getState();
    expect(store.utilitasOpen).toBe(true);
    expect(store.systemOpen).toBe(true);
    store.toggleUtilitas();
    expect(useSidebarStore.getState().utilitasOpen).toBe(false);
    expect(storage.get("yur-sidebar-utilitas-open")).toBe("0");
    useSidebarStore.getState().toggleSystem();
    expect(storage.get("yur-sidebar-system-open")).toBe("0");
    // Kembalikan supaya tidak bocor ke test lain.
    useSidebarStore.getState().setUtilitasOpen(true);
    useSidebarStore.getState().setSystemOpen(true);
  });
});
