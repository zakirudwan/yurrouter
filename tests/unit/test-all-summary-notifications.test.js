// Fase A — notifikasi uji semua model: ringkasan tally eksplisit
// berhasil/gagal (ala OmniRoute testAllSummaryMessages), endpoint create
// notifikasi server, dan pushServer (persisten + badge, tanpa dobel).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createNotification: vi.fn(),
  listNotifications: vi.fn(async () => []),
  countActiveNotifications: vi.fn(async () => 0),
  dismissNotification: vi.fn(async () => true),
  dismissAllNotifications: vi.fn(async () => true),
}));

class FakeResponse {
  constructor(body, init = {}) {
    this.body = body;
    this.status = init?.status || 200;
  }
  static json(body, init = {}) {
    return new FakeResponse(JSON.stringify(body), { status: init?.status || 200 });
  }
}

vi.mock("next/server", () => ({ NextResponse: FakeResponse }));
vi.mock("@/lib/db/index.js", () => ({
  listNotifications: mocks.listNotifications,
  countActiveNotifications: mocks.countActiveNotifications,
  dismissNotification: mocks.dismissNotification,
  dismissAllNotifications: mocks.dismissAllNotifications,
  createNotification: mocks.createNotification,
}));

// localStorage tiruan (lingkungan node), sama seperti notification-inbox-store.test.js.
const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
};
globalThis.window = globalThis;

const { testAllSummary } = await import("@/shared/utils/testAllSummary");
const { useInboxNotificationStore } = await import("@/store/notificationStore");
const { POST } = await import("../../src/app/api/yur/notifications/route.js");

function fakeRequest(body) {
  return { json: async () => body };
}

beforeEach(() => {
  vi.clearAllMocks();
  storage.clear();
  useInboxNotificationStore.setState({ items: [], unreadCount: 0, loaded: false, clearedAt: null });
  mocks.createNotification.mockImplementation(async (row) => ({
    id: 42, status: "active", createdAt: "2026-12-02T11:30:00.000Z", ...row,
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("testAllSummary (tally ala OmniRoute)", () => {
  it("semua berhasil: success + hitungan eksplisit", () => {
    const s = testAllSummary({ succeeded: 7, failed: 0, total: 7 });
    expect(s.kind).toBe("success");
    expect(s.partial).toBe(false);
    expect(s.message).toBe("7 dari 7 model berfungsi — 7 berhasil, 0 gagal");
  });

  it("campuran: warning, gagal disebut eksplisit", () => {
    const s = testAllSummary({ succeeded: 7, failed: 3, total: 10 });
    expect(s.kind).toBe("warning");
    expect(s.message).toBe("7 dari 10 model berfungsi — 7 berhasil, 3 gagal");
  });

  it("semua gagal: error", () => {
    const s = testAllSummary({ succeeded: 0, failed: 4, total: 4 });
    expect(s.kind).toBe("error");
    expect(s.message).toBe("0 dari 4 model berfungsi — 0 berhasil, 4 gagal");
  });

  it("parsial terdeteksi dari hitungan walau flag tidak diset", () => {
    const s = testAllSummary({ succeeded: 3, failed: 1, total: 10 });
    expect(s.partial).toBe(true);
    expect(s.kind).toBe("warning");
    expect(s.tested).toBe(4);
    expect(s.untested).toBe(6);
    expect(s.message).toBe(
      "Uji berhenti sebelum selesai: 4 dari 10 model teruji — 3 berhasil, 1 gagal, 6 belum teruji"
    );
  });

  it("parsial tanpa satu pun teruji: warning, bukan success/error", () => {
    const s = testAllSummary({ succeeded: 0, failed: 0, total: 5, partial: true });
    expect(s.kind).toBe("warning");
    expect(s.message).toContain("0 dari 5 model teruji");
    expect(s.message).toContain("5 belum teruji");
  });

  it("parsial dan semua yang teruji gagal: error", () => {
    const s = testAllSummary({ succeeded: 0, failed: 2, total: 5, partial: true });
    expect(s.kind).toBe("error");
  });

  it("input rusak di-clamp, total tidak lebih kecil dari yang teruji", () => {
    const s = testAllSummary({ succeeded: -1, failed: Number.NaN, total: 0 });
    expect(s.tested).toBe(0);
    expect(s.message).toContain("0 dari 0");
    const over = testAllSummary({ succeeded: 5, failed: 5, total: 3 });
    expect(over.partial).toBe(false);
    expect(over.message).toBe("5 dari 10 model berfungsi — 5 berhasil, 5 gagal");
  });
});

describe("POST /api/yur/notifications action=create", () => {
  it("membuat notifikasi server 201 + mengembalikan barisnya", async () => {
    const res = await POST(fakeRequest({
      action: "create", kind: "warning",
      title: "Uji semua model OpenAI",
      message: "7 dari 10 model berfungsi — 7 berhasil, 3 gagal",
      provider: "openai",
    }));
    expect(res.status).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.notification.id).toBe(42);
    expect(mocks.createNotification).toHaveBeenCalledWith({
      kind: "warning", provider: "openai", model: null,
      title: "Uji semua model OpenAI",
      message: "7 dari 10 model berfungsi — 7 berhasil, 3 gagal",
      dedupKey: null,
    });
  });

  it("menolak kind internal server (anti-palsu notifikasi kesehatan)", async () => {
    const res = await POST(fakeRequest({
      action: "create", kind: "masking", title: "Palsu", message: "x",
    }));
    expect(res.status).toBe(400);
    expect(mocks.createNotification).not.toHaveBeenCalled();
  });

  it("menolak title/message kosong", async () => {
    for (const body of [
      { action: "create", kind: "success", title: "  ", message: "x" },
      { action: "create", kind: "success", title: "x" },
      { action: "create", kind: "success", message: "x" },
    ]) {
      const res = await POST(fakeRequest(body));
      expect(res.status).toBe(400);
    }
    expect(mocks.createNotification).not.toHaveBeenCalled();
  });

  it("memotong title/message/provider yang kepanjangan, dedupKey klien diabaikan", async () => {
    const res = await POST(fakeRequest({
      action: "create", kind: "success",
      title: "t".repeat(500), message: "m".repeat(5000),
      provider: "p".repeat(500), dedupKey: "kunci-scan",
    }));
    expect(res.status).toBe(201);
    const arg = mocks.createNotification.mock.calls[0][0];
    expect(arg.title).toHaveLength(200);
    expect(arg.message).toHaveLength(1000);
    expect(arg.provider).toHaveLength(128);
    expect(arg.dedupKey).toBeNull();
  });

  it("action dismiss lama tetap jalan", async () => {
    const res = await POST(fakeRequest({ action: "dismiss", id: 9 }));
    expect(res.status).toBe(200);
    expect(mocks.dismissNotification).toHaveBeenCalledWith(9);
  });
});

describe("useInboxNotificationStore.pushServer", () => {
  const serverRow = {
    id: 42, kind: "warning", provider: "openai", model: null,
    title: "Uji semua model OpenAI",
    message: "7 dari 10 model berfungsi — 7 berhasil, 3 gagal",
    status: "active", dedupKey: null,
    createdAt: "2026-12-02T11:30:00.000Z", resolvedAt: null,
  };

  it("tersimpan di server: entri lokal diganti entri server, badge 1, localStorage bersih", async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true, json: async () => ({ success: true, notification: serverRow }),
    }));
    const result = await useInboxNotificationStore.getState().pushServer({
      title: serverRow.title, message: serverRow.message, kind: "warning",
      href: "/dashboard/providers/openai", provider: "openai",
    });
    expect(result).toEqual({ id: "srv-42", persisted: true });
    const items = useInboxNotificationStore.getState().list();
    expect(items).toHaveLength(1);
    expect(items[0].source).toBe("server");
    expect(items[0].href).toBe("/dashboard/providers/openai");
    expect(useInboxNotificationStore.getState().unreadCount).toBe(1);
    expect(JSON.parse(storage.get("yur-notifications-inbox"))).toHaveLength(0);
    const [, opts] = globalThis.fetch.mock.calls[0];
    expect(JSON.parse(opts.body)).toEqual({
      action: "create", kind: "warning",
      title: serverRow.title, message: serverRow.message, provider: "openai",
    });
  });

  it("poll berikutnya tidak menggandakan notifikasi yang sama", async () => {
    globalThis.fetch = vi.fn(async (url, opts) => {
      if (opts?.method === "POST") {
        return { ok: true, json: async () => ({ success: true, notification: serverRow }) };
      }
      return { ok: true, json: async () => ({ notifications: [serverRow], unreadCount: 1 }) };
    });
    await useInboxNotificationStore.getState().pushServer({
      title: serverRow.title, message: serverRow.message, kind: "warning",
      href: "/dashboard/providers/openai", provider: "openai",
    });
    await useInboxNotificationStore.getState().fetchFromServer();
    const items = useInboxNotificationStore.getState().list();
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("srv-42");
    // href hasil normalisasi server (perangkat/origin lain) ke provider.
    expect(items[0].href).toBe("/dashboard/providers/openai");
    expect(useInboxNotificationStore.getState().unreadCount).toBe(1);
  });

  it("POST gagal: entri lokal dipertahankan sebagai cadangan", async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error("offline"); });
    const result = await useInboxNotificationStore.getState().pushServer({
      title: "Uji semua model OpenAI", message: "7 dari 10", kind: "warning",
      href: "/dashboard/providers/openai", provider: "openai",
    });
    expect(result.persisted).toBe(false);
    const items = useInboxNotificationStore.getState().list();
    expect(items).toHaveLength(1);
    expect(items[0].source).toBe("local");
    expect(useInboxNotificationStore.getState().unreadCount).toBe(1);
    expect(JSON.parse(storage.get("yur-notifications-inbox"))).toHaveLength(1);
  });

  it("POST non-ok juga mempertahankan entri lokal", async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, json: async () => ({ error: "x" }) }));
    const result = await useInboxNotificationStore.getState().pushServer({
      title: "T", message: "M", kind: "error", provider: "openai",
    });
    expect(result.persisted).toBe(false);
    expect(useInboxNotificationStore.getState().list()[0].source).toBe("local");
  });
});
