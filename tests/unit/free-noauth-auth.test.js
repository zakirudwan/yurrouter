/**
 * Koneksi virtual noauth vs provider dideaktifkan.
 *
 * Bug: getProviderCredentials mengembalikan koneksi virtual untuk
 * provider free no-auth (opencode dll) tanpa melihat baris koneksi
 * tersimpan, jadi menonaktifkan semua koneksi provider itu di
 * dashboard tidak menghentikan routing ke sana — padahal pemilih
 * model sudah menyembunyikannya (pola deactivated).
 *
 * Aturan: semua baris tersimpan isActive:false -> tidak ada virtual
 * (null). Tanpa baris koneksi -> tetap virtual. Ada baris aktif
 * (atau isActive tak eksplisit) -> tetap virtual seperti sebelumnya.
 *
 * Run: cd tests && npx vitest run unit/free-noauth-auth.test.js
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  updateProviderConnection: vi.fn(),
  getSettings: vi.fn(),
  getProxyPools: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: mocks.getProviderConnections,
  updateProviderConnection: mocks.updateProviderConnection,
  getSettings: mocks.getSettings,
  getProxyPools: mocks.getProxyPools,
  validateApiKey: vi.fn(),
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
  pickProxyPoolId: vi.fn(),
}));

vi.mock("@/shared/constants/providers.js", () => ({
  resolveProviderId: (id) => (id === "oc" ? "opencode" : id),
  FREE_PROVIDERS: {
    opencode: { id: "opencode", noAuth: true },
    pollinations: { id: "pollinations", noAuth: true },
  },
}));

vi.mock("@/sse/services/antigravityQuota.js", () => ({
  getAntigravityQuotaCache: vi.fn(() => new Map()),
  getAntigravityModelQuota: vi.fn(() => null),
}));

vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  maskKey: vi.fn(() => "masked"),
}));

import { getProviderCredentials } from "@/sse/services/auth.js";

describe("getProviderCredentials — virtual noauth vs deactivated", () => {
  let store;

  beforeEach(() => {
    vi.clearAllMocks();
    store = [];
    // Meniru filter repo asli: provider + isActive bila diminta.
    mocks.getProviderConnections.mockImplementation(async (filter = {}) =>
      store.filter(
        (c) =>
          (!filter.provider || c.provider === filter.provider) &&
          (filter.isActive === undefined || (c.isActive !== false) === filter.isActive)
      )
    );
    mocks.getSettings.mockResolvedValue({});
    mocks.getProxyPools.mockResolvedValue([]);
    mocks.resolveConnectionProxyConfig.mockResolvedValue({
      connectionProxyEnabled: false,
      connectionProxyUrl: "",
      connectionNoProxy: "",
      proxyPoolId: null,
      vercelRelayUrl: "",
      strictProxy: false,
    });
  });

  it("tanpa baris koneksi: tetap virtual noauth", async () => {
    const creds = await getProviderCredentials("opencode", null, "muse-spark-1.3-contributor-free");
    expect(creds).toMatchObject({ id: "noauth", connectionName: "Public", isActive: true });
    // Cek baris tersimpan khusus kasus no-auth: tanpa filter isActive.
    expect(mocks.getProviderConnections).toHaveBeenCalledWith({ provider: "opencode" });
  });

  it("alias oc ter-resolve dulu, tetap virtual tanpa baris koneksi", async () => {
    const creds = await getProviderCredentials("oc", null, "m1");
    expect(creds.id).toBe("noauth");
    expect(mocks.getProviderConnections).toHaveBeenCalledWith({ provider: "opencode" });
  });

  it("semua baris tersimpan nonaktif: virtual tidak dikembalikan (null)", async () => {
    store = [
      { id: "a", provider: "opencode", isActive: false },
      { id: "b", provider: "opencode", isActive: false },
    ];
    const creds = await getProviderCredentials("opencode", null, "m1");
    expect(creds).toBeNull();
  });

  it("satu baris nonaktif saja sudah deactivated", async () => {
    store = [{ id: "a", provider: "pollinations", isActive: false }];
    expect(await getProviderCredentials("pollinations", null, "openai")).toBeNull();
  });

  it("aktif sebagian: tetap virtual", async () => {
    store = [
      { id: "a", provider: "opencode", isActive: false },
      { id: "b", provider: "opencode", isActive: true },
    ];
    const creds = await getProviderCredentials("opencode", null, "m1");
    expect(creds.id).toBe("noauth");
  });

  it("isActive tak eksplisit bukan deactivated: tetap virtual", async () => {
    store = [{ id: "a", provider: "opencode" }];
    const creds = await getProviderCredentials("opencode", null, "m1");
    expect(creds.id).toBe("noauth");
  });

  it("baris provider lain tidak memengaruhi", async () => {
    store = [{ id: "a", provider: "antigravity", isActive: false }];
    const creds = await getProviderCredentials("opencode", null, "m1");
    expect(creds.id).toBe("noauth");
  });

  it("provider non-noauth tidak dicek baris tersimpannya di jalur virtual", async () => {
    store = [{ id: "a", provider: "openai", isActive: false }];
    const creds = await getProviderCredentials("openai", null, "gpt-x");
    expect(creds).toBeNull();
    // Hanya query jalur normal (isActive:true), tanpa cek khusus no-auth.
    expect(mocks.getProviderConnections).toHaveBeenCalledTimes(1);
    expect(mocks.getProviderConnections).toHaveBeenCalledWith({
      provider: "openai",
      isActive: true,
    });
  });
});
