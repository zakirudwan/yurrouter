// Fix B+C (19 Des 2026): health basi provider yang sudah tidak ada
// tidak boleh tampil merah aktif selamanya, dan probe/scan tanpa API
// key statusnya netral no_credentials (tidak dites), bukan auth_failed.
//
// Bukti lapangan: 30 auth_failed pollinations sisa scan 18 Des 22:12 WIB
// dites tanpa API key, koneksinya sudah tidak ada, tetap merah aktif.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getModelHealth: vi.fn(),
  upsertModelHealth: vi.fn(),
  getModelHealthMapSync: vi.fn(() => new Map()),
  findActiveNotification: vi.fn(async () => null),
  createNotification: vi.fn(async (n) => n),
  resolveNotifications: vi.fn(async () => 0),
  listModelHealth: vi.fn(async () => []),
  deleteModelHealth: vi.fn(async () => true),
  getProviderConnections: vi.fn(async () => []),
  getProviderNodes: vi.fn(async () => []),
  saveScanResult: vi.fn(async (r) => ({ id: 1, ...r })),
  probeChat: vi.fn(),
  markLiveness: vi.fn(),
}));

vi.mock("@/lib/db/index.js", () => ({
  getModelHealth: mocks.getModelHealth,
  upsertModelHealth: mocks.upsertModelHealth,
  getModelHealthMapSync: mocks.getModelHealthMapSync,
  findActiveNotification: mocks.findActiveNotification,
  createNotification: mocks.createNotification,
  resolveNotifications: mocks.resolveNotifications,
  listModelHealth: mocks.listModelHealth,
  deleteModelHealth: mocks.deleteModelHealth,
  getProviderConnections: mocks.getProviderConnections,
  getProviderNodes: mocks.getProviderNodes,
  saveScanResult: mocks.saveScanResult,
  freePoolStoreSync: () => ({}),
  getFreeCatalogEntry: async () => null,
  upsertMaskingStatus: vi.fn(async () => null),
}));
vi.mock("@/sse/services/model.js", () => ({
  getModelInfo: async (full) => {
    const i = String(full).indexOf("/");
    return { provider: String(full).slice(0, i), model: String(full).slice(i + 1) };
  },
}));
vi.mock("../../src/lib/yur/webhookBus.js", () => ({ emitYurEvent: vi.fn(async () => {}) }));
vi.mock("../../src/lib/yur/probe.js", () => ({
  probeChat: mocks.probeChat,
  withPreferredConnection: (_id, fn) => fn(),
}));
// Fake DB untuk repos koneksi/node: hanya SQL yang disentuh jalur hapus.
const fakeDb = vi.hoisted(() => {
  const state = { connections: [], nodes: [], health: [], notifications: [] };
  const db = {
    transaction: (fn) => fn(),
    get: (sql, params = []) => {
      if (sql.includes("FROM providerConnections WHERE id")) return state.connections.find((c) => c.id === params[0]) || null;
      if (sql.includes("COUNT(*)") && sql.includes("providerConnections")) return { n: state.connections.filter((c) => c.provider === params[0]).length };
      if (sql.includes("FROM providerNodes WHERE id")) return state.nodes.find((n) => n.id === params[0]) || null;
      return null;
    },
    all: (sql, params = []) => {
      if (sql.includes("FROM providerConnections WHERE provider")) return state.connections.filter((c) => c.provider === params[0]);
      return [];
    },
    run: (sql, params = []) => {
      if (sql.startsWith("DELETE FROM providerConnections WHERE id")) state.connections = state.connections.filter((c) => c.id !== params[0]);
      else if (sql.startsWith("DELETE FROM providerConnections WHERE provider")) state.connections = state.connections.filter((c) => c.provider !== params[0]);
      else if (sql.startsWith("DELETE FROM providerNodes")) state.nodes = state.nodes.filter((n) => n.id !== params[0]);
      else if (sql.startsWith("DELETE FROM yurModelHealth")) state.health = state.health.filter((h) => h.provider !== params[0]);
      else if (sql.startsWith("UPDATE yurNotifications")) {
        for (const n of state.notifications) if (n.provider === params[1] && n.status === "active") n.status = "recovered";
      }
      return { changes: 1 };
    },
  };
  return { state, db };
});
vi.mock("../../src/lib/db/driver.js", () => ({
  getAdapter: async () => fakeDb.db,
  getAdapterSync: () => fakeDb.db,
}));
vi.mock("@/lib/yur/connCrypto.js", () => ({
  encryptConnectionData: (data) => ({ data, envelope: null }),
  decryptConnectionData: (data) => ({ data, state: "none", error: null }),
  getConnectionSecretsState: () => "none",
}));
vi.mock("@/lib/yur/securityLog.js", () => ({ recordAuditEvent: vi.fn() }));
vi.mock("open-sse/services/freePool/catalog.js", () => ({
  markLiveness: mocks.markLiveness,
  verifyQuarantineEntry: vi.fn(() => null),
}));

const {
  classifyUpstreamError, isRoutable, recordModelFailure, hasUsableCredential,
  annotateHealthRow, shouldPruneHealthRow, listAnnotatedModelHealth,
  HEALTH_STALE_MS, DEAD_HEALTH_EXPIRY_MS,
} = await import("../../src/lib/yur/modelHealth.js");
const { runLiveness } = await import("../../src/lib/yur/scan.js");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getModelHealth.mockResolvedValue(null);
  mocks.upsertModelHealth.mockImplementation(async (row) => ({ ...row, lastCheckedAt: new Date().toISOString() }));
  mocks.getProviderConnections.mockResolvedValue([]);
  mocks.getProviderNodes.mockResolvedValue([]);
  mocks.listModelHealth.mockResolvedValue([]);
});

describe("C: klasifikasi tanpa kredensial", () => {
  it("404 No active credentials -> no_credentials, bukan dead", () => {
    expect(classifyUpstreamError({ status: 404, message: "No active credentials for provider: opencode" }))
      .toBe("no_credentials");
    expect(classifyUpstreamError({ status: 400, message: "No credentials for provider: x" }))
      .toBe("no_credentials");
    expect(classifyUpstreamError({ status: 401, message: "Missing API key" }))
      .toBe("no_credentials");
  });
  it("404 model not found tetap dead; 401 upstream tetap auth_failed", () => {
    expect(classifyUpstreamError({ status: 404, message: "model not found" })).toBe("dead");
    expect(classifyUpstreamError({ status: 401, message: "invalid api key" })).toBe("auth_failed");
    // Kalimat upstream yang menyebut missing api key (key terkirim tapi
    // format header salah) bukan pesan router — tetap auth_failed.
    expect(classifyUpstreamError({ status: 401, message: "Missing API key in Authorization header" })).toBe("auth_failed");
  });
  it("no_credentials netral: routable, tidak memblokir", () => {
    const row = { provider: "pollinations", model: "openai", status: "no_credentials", lastCheckedAt: iso(0) };
    expect(isRoutable("pollinations", "openai", new Map([["pollinations/openai", row]]))).toBe(true);
  });
});

describe("C: recordModelFailure probe tanpa API key", () => {
  it("probe 403 tanpa koneksi berkredensial -> no_credentials, bukan auth_failed, tanpa notifikasi", async () => {
    mocks.getProviderConnections.mockResolvedValue([]);
    const row = await recordModelFailure({
      provider: "pollinations", model: "openai", kind: "auth_failed",
      error: { status: 403, message: "forbidden" }, source: "probe",
    });
    expect(row.status).toBe("no_credentials");
    expect(mocks.upsertModelHealth).toHaveBeenCalledWith(expect.objectContaining({
      provider: "pollinations", model: "openai", status: "no_credentials", consecutiveFailures: 0,
    }));
    expect(mocks.createNotification).not.toHaveBeenCalled();
  });

  it("probe 403 dengan API key tersimpan aktif -> auth_failed tetap (key beneran ditolak)", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      { id: "c1", provider: "pollinations", isActive: true, apiKey: "sk-contoh" },
    ]);
    const row = await recordModelFailure({
      provider: "pollinations", model: "openai", kind: "auth_failed",
      error: { status: 403, message: "forbidden" }, source: "probe",
    });
    expect(row.status).toBe("auth_failed");
  });

  it("koneksi ada tapi nonaktif / tanpa key -> tetap no_credentials", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      { id: "c1", provider: "pollinations", isActive: false, apiKey: "sk-contoh" },
      { id: "c2", provider: "pollinations", isActive: true },
    ]);
    const row = await recordModelFailure({
      provider: "pollinations", model: "openai", kind: "auth_failed",
      error: { status: 401, message: "unauthorized" }, source: "probe",
    });
    expect(row.status).toBe("no_credentials");
  });

  it("traffic auth_failed tidak diubah (scope probe/scan saja)", async () => {
    mocks.getProviderConnections.mockResolvedValue([]);
    const row = await recordModelFailure({
      provider: "x", model: "y", kind: "auth_failed",
      error: { status: 401, message: "unauthorized" }, source: "traffic",
    });
    expect(row.status).toBe("auth_failed");
  });

  // P2-1 (reviewer): bentuk kredensial tersimpan sah selain apiKey/
  // accessToken/refreshToken — mimoPassToken + copilotToken +
  // storageState di providerSpecificData, idToken top-level (juga psd).
  it("P2-1 hasUsableCredential: mimoPassToken/copilotToken/idToken/storageState aktif = kredensial sah", () => {
    expect(hasUsableCredential([{ isActive: true, providerSpecificData: { mimoPassToken: "pt-contoh" } }])).toBe(true);
    expect(hasUsableCredential([{ isActive: true, providerSpecificData: { copilotToken: "ct-contoh" } }])).toBe(true);
    expect(hasUsableCredential([{ isActive: true, idToken: "id-contoh" }])).toBe(true);
    expect(hasUsableCredential([{ isActive: true, providerSpecificData: { idToken: "id-contoh" } }])).toBe(true);
    expect(hasUsableCredential([{ isActive: true, providerSpecificData: { storageState: { cookies: [{ name: "s", value: "v" }] } } }])).toBe(true);
    expect(hasUsableCredential([{ isActive: true, providerSpecificData: { storageState: "{\"cookies\":[]}" } }])).toBe(true);
    // Nonaktif / kosong tetap bukan kredensial usable.
    expect(hasUsableCredential([{ isActive: false, providerSpecificData: { mimoPassToken: "pt-contoh" } }])).toBe(false);
    expect(hasUsableCredential([{ isActive: true, providerSpecificData: { copilotToken: "", storageState: {} } }])).toBe(false);
    expect(hasUsableCredential([{ isActive: true, idToken: "  " }])).toBe(false);
  });

  it("P2-1 probe 403 hanya mimoPassToken tersimpan aktif -> auth_failed, bukan no_credentials", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      { id: "c1", provider: "xiaomi-mimo", isActive: true, providerSpecificData: { mimoPassToken: "pt-contoh" } },
    ]);
    const row = await recordModelFailure({
      provider: "xiaomi-mimo", model: "mimo-v2", kind: "auth_failed",
      error: { status: 403, message: "forbidden" }, source: "probe",
    });
    expect(row.status).toBe("auth_failed");
  });

  // P2-2 (reviewer): frasa persis "Missing API key" bukan bukti tanpa
  // kredensial bila key tersimpan aktif ada — key itu yang ditolak /
  // tidak terkirim, tetap auth_failed. Frasa router "No active
  // credentials" tetap no_credentials (pernyataan router sendiri).
  it("P2-2 probe 'Missing API key' persis + key tersimpan aktif -> auth_failed tetap", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      { id: "c1", provider: "pollinations", isActive: true, apiKey: "sk-contoh" },
    ]);
    // Jalur scan nyata: kind hasil classifyUpstreamError diteruskan.
    const kind = classifyUpstreamError({ status: 401, message: "Missing API key" });
    const row = await recordModelFailure({
      provider: "pollinations", model: "openai", kind,
      error: { status: 401, message: "Missing API key" }, source: "probe",
    });
    expect(row.status).toBe("auth_failed");
    expect(mocks.upsertModelHealth).toHaveBeenCalledWith(expect.objectContaining({
      provider: "pollinations", model: "openai", status: "auth_failed",
    }));
  });

  it("P2-2 probe 'Missing API key' tanpa key tersimpan -> no_credentials; 'No active credentials' + key aktif -> tetap no_credentials", async () => {
    mocks.getProviderConnections.mockResolvedValue([]);
    const tanpaKey = await recordModelFailure({
      provider: "pollinations", model: "openai",
      error: { status: 401, message: "Missing API key" }, source: "probe",
    });
    expect(tanpaKey.status).toBe("no_credentials");

    mocks.getProviderConnections.mockResolvedValue([
      { id: "c1", provider: "opencode", isActive: true, apiKey: "sk-contoh" },
    ]);
    const frasaRouter = await recordModelFailure({
      provider: "opencode", model: "gpt-5",
      error: { status: 404, message: "No active credentials for provider: opencode" }, source: "probe",
    });
    expect(frasaRouter.status).toBe("no_credentials");
  });

  it("runLiveness tanpa kredensial: status+verdict no_credentials, katalog free-pool tidak ditandai auth", async () => {
    mocks.probeChat.mockResolvedValue({
      ok: false, status: 404, error: "No active credentials for provider: opencode", errorStatus: 404,
    });
    const out = await runLiveness({ provider: "opencode", model: "gpt-5" });
    expect(out.status).toBe("no_credentials");
    expect(mocks.saveScanResult).toHaveBeenCalledWith(expect.objectContaining({ verdict: "no_credentials" }));
    expect(mocks.markLiveness).not.toHaveBeenCalled();
    expect(mocks.upsertModelHealth).toHaveBeenCalledWith(expect.objectContaining({ status: "no_credentials" }));
  });
});

describe("B: anotasi stale + prune yatim konservatif", () => {
  const ctx = (active, known) => ({
    now: Date.now(),
    activeProviders: new Set(active),
    knownProviders: new Set(known),
  });

  it("merah segar provider terhubung = aktif, bukan stale", () => {
    const row = { provider: "inferway", model: "qwen4", status: "rate_limited", lastCheckedAt: iso(HOUR) };
    const a = annotateHealthRow(row, ctx(["inferway"], ["inferway"]));
    expect(a.stale).toBe(false);
    expect(a.orphan).toBe(false);
    expect(a.displayStatus).toBe("rate_limited");
  });

  it("merah lama >24 jam = stale dengan timestamp scan tetap terbawa", () => {
    const row = { provider: "pollinations", model: "openai", status: "auth_failed", lastCheckedAt: iso(25 * HOUR) };
    const a = annotateHealthRow(row, ctx(["pollinations"], ["pollinations"]));
    expect(a.stale).toBe(true);
    expect(a.displayStatus).toBe("stale");
    expect(a.status).toBe("auth_failed");
    expect(a.lastCheckedAt).toBe(row.lastCheckedAt);
  });

  it("provider sudah tidak ada = orphan + stale walau baru dicek", () => {
    const row = { provider: "opencode", model: "gpt-5", status: "auth_failed", lastCheckedAt: iso(HOUR) };
    const a = annotateHealthRow(row, ctx([], []));
    expect(a.orphan).toBe(true);
    expect(a.stale).toBe(true);
    expect(a.displayStatus).toBe("stale");
  });

  it("koneksi nonaktif saja (dikenal, tidak aktif) = stale tapi bukan orphan", () => {
    const row = { provider: "x", model: "y", status: "error", lastCheckedAt: iso(HOUR) };
    const a = annotateHealthRow(row, ctx([], ["x"]));
    expect(a.orphan).toBe(false);
    expect(a.stale).toBe(true);
  });

  it("no_credentials segar tampil netral, bukan stale/merah", () => {
    const row = { provider: "pollinations", model: "openai", status: "no_credentials", lastCheckedAt: iso(HOUR) };
    const a = annotateHealthRow(row, ctx([], []));
    expect(a.displayStatus).toBe("no_credentials");
  });

  it("prune: yatim >24 jam dihapus; yatim segar & terhubung lama dipertahankan (konservatif)", () => {
    const orphanOld = { provider: "pollinations", model: "a", status: "auth_failed", lastCheckedAt: iso(25 * HOUR) };
    const orphanFresh = { provider: "pollinations", model: "b", status: "auth_failed", lastCheckedAt: iso(HOUR) };
    const connectedOld = { provider: "inferway", model: "qwen4", status: "auth_failed", lastCheckedAt: iso(3 * DAY) };
    expect(shouldPruneHealthRow(orphanOld, ctx([], []))).toBe(true);
    expect(shouldPruneHealthRow(orphanFresh, ctx([], []))).toBe(false);
    expect(shouldPruneHealthRow(connectedOld, ctx(["inferway"], ["inferway"]))).toBe(false);
    // Merah transien >7 hari tanpa cek ulang: info basi, dibersihkan
    // walau provider masih terhubung (routing sudah mengabaikannya
    // sejak 30 menit). Sehat lama TIDAK diprune, hanya ditandai stale.
    const redAncient = { provider: "inferway", model: "qwen4", status: "auth_failed", lastCheckedAt: iso(8 * DAY) };
    const healthyAncient = { provider: "inferway", model: "qwen4", status: "healthy", lastCheckedAt: iso(30 * DAY) };
    expect(shouldPruneHealthRow(redAncient, ctx(["inferway"], ["inferway"]))).toBe(true);
    expect(shouldPruneHealthRow(healthyAncient, ctx(["inferway"], ["inferway"]))).toBe(false);
  });

  it("expiry dead: blokir routing kedaluwarsa setelah DEAD_HEALTH_EXPIRY_MS; prune dead >30 hari", () => {
    const deadFresh = { provider: "x", model: "y", status: "dead", lastCheckedAt: iso(DAY) };
    const deadExpired = { provider: "x", model: "y", status: "dead", lastCheckedAt: iso(DEAD_HEALTH_EXPIRY_MS + HOUR) };
    expect(isRoutable("x", "y", new Map([["x/y", deadFresh]]))).toBe(false);
    expect(isRoutable("x", "y", new Map([["x/y", deadExpired]]))).toBe(true);
    const deadAncient = { provider: "x", model: "y", status: "dead", lastCheckedAt: iso(31 * DAY) };
    expect(shouldPruneHealthRow(deadAncient, ctx(["x"], ["x"]))).toBe(true);
    expect(HEALTH_STALE_MS).toBe(24 * HOUR);
  });

  it("listAnnotatedModelHealth: prune yatim basi + notifikasi ditutup, sisanya teranotasi", async () => {
    mocks.listModelHealth.mockResolvedValue([
      { provider: "provider-sudah-dihapus", model: "openai", status: "auth_failed", lastCheckedAt: iso(25 * HOUR) },
      { provider: "inferway", model: "qwen4", status: "healthy", lastCheckedAt: iso(HOUR) },
    ]);
    mocks.getProviderConnections.mockResolvedValue([
      { id: "c1", provider: "inferway", isActive: true, apiKey: "sk-contoh" },
    ]);
    const { rows, pruned } = await listAnnotatedModelHealth();
    expect(pruned).toBe(1);
    expect(mocks.deleteModelHealth).toHaveBeenCalledWith("provider-sudah-dihapus", "openai");
    expect(mocks.resolveNotifications).toHaveBeenCalledWith({ provider: "provider-sudah-dihapus", model: "openai" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ provider: "inferway", stale: false, displayStatus: "healthy" });
  });
});

describe("B: cleanup saat koneksi/provider dihapus", () => {
  const connRow = (id, provider) => ({
    id, provider, authType: "apikey", name: id, email: null, priority: 1,
    isActive: 1, data: "{}", createdAt: iso(DAY), updatedAt: iso(DAY),
  });
  beforeEach(() => {
    fakeDb.state.connections = [];
    fakeDb.state.nodes = [];
    fakeDb.state.health = [{ provider: "x", model: "y", status: "auth_failed" }];
    fakeDb.state.notifications = [{ provider: "x", model: "y", status: "active" }];
  });

  it("hapus koneksi terakhir provider -> health + notifikasi aktif dibersihkan", async () => {
    const { deleteProviderConnection } = await import("../../src/lib/db/repos/connectionsRepo.js");
    fakeDb.state.connections = [connRow("c1", "x")];
    expect(await deleteProviderConnection("c1")).toBe(true);
    expect(fakeDb.state.health).toEqual([]);
    expect(fakeDb.state.notifications[0].status).toBe("recovered");
  });

  it("hapus satu dari dua koneksi -> health provider dipertahankan", async () => {
    const { deleteProviderConnection } = await import("../../src/lib/db/repos/connectionsRepo.js");
    fakeDb.state.connections = [connRow("c1", "x"), connRow("c2", "x")];
    expect(await deleteProviderConnection("c1")).toBe(true);
    expect(fakeDb.state.health).toHaveLength(1);
    expect(fakeDb.state.notifications[0].status).toBe("active");
  });

  it("hapus semua koneksi provider (jalur provider-node) -> health dibersihkan", async () => {
    const { deleteProviderConnectionsByProvider } = await import("../../src/lib/db/repos/connectionsRepo.js");
    fakeDb.state.connections = [connRow("c1", "x"), connRow("c2", "x")];
    expect(await deleteProviderConnectionsByProvider("x")).toBe(2);
    expect(fakeDb.state.health).toEqual([]);
    expect(fakeDb.state.notifications[0].status).toBe("recovered");
  });

  it("hapus provider-node -> health node dibersihkan", async () => {
    const { deleteProviderNode } = await import("../../src/lib/db/repos/nodesRepo.js");
    fakeDb.state.nodes = [{ id: "x", type: "openai", name: "Node X", data: "{}", createdAt: iso(DAY), updatedAt: iso(DAY) }];
    await deleteProviderNode("x");
    expect(fakeDb.state.health).toEqual([]);
    expect(fakeDb.state.notifications[0].status).toBe("recovered");
  });
});
