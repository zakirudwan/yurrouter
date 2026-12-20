// Scan2/4 A+B+C: pin keras strict, lock kanonik, semaphore global,
// mapLimit drain. Break yang ditangkap: pin tidak eligible diam-diam
// rotasi ke akun lain; alias/padding/case provider lolos lock ganda;
// scan masking >2 bersamaan; probe yatim sesudah mapLimit throw.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ connections: [], disabled: {} }));
const dbMocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
  validateApiKey: vi.fn(),
  getSettings: vi.fn(),
  getProxyPools: vi.fn(),
  getDisabledModels: vi.fn(),
}));
vi.mock("@/lib/localDb", () => dbMocks);
vi.mock("@/lib/network/connectionProxy", () => ({
  pickProxyPoolId: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
}));
vi.mock("@/shared/constants/providers.js", () => ({
  FREE_PROVIDERS: { opencode: { noAuth: true } },
  resolveProviderId: (p) => ({ cx: "codex", oc: "opencode", ag: "antigravity" })[p] || p,
  getProviderAlias: (id) => ({ codex: "cx", opencode: "oc", antigravity: "ag" })[id] || id,
}));
vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}));

const guard = await import("../../src/lib/yur/scanGuard.js");
const { getProviderCredentials } = await import("../../src/sse/services/auth.js");

const conn = (id, provider, psd = {}, extra = {}) => ({
  id, provider, name: id, isActive: true, apiKey: `key-${id}`,
  providerSpecificData: psd, ...extra,
});

// Resolver kanonik meniru getModelInfo: alias ag->antigravity,
// prefix node stub->node-1, selain itu provider apa adanya.
const fakeGetModelInfo = async (full) => {
  const i = String(full).indexOf("/");
  const p = String(full).slice(0, i);
  const m = String(full).slice(i + 1);
  const canon = { ag: "antigravity", stub: "node-1", oc: "opencode" }[p] || p;
  return { provider: canon, model: m };
};

beforeEach(() => {
  vi.clearAllMocks();
  state.connections = [];
  state.disabled = {};
  dbMocks.getProviderConnections.mockImplementation(async ({ provider, isActive } = {}) =>
    state.connections.filter((c) =>
      (!provider || c.provider === provider) &&
      (isActive === undefined || (c.isActive !== false) === isActive)));
  dbMocks.updateProviderConnection.mockResolvedValue(null);
  dbMocks.getSettings.mockResolvedValue({});
  dbMocks.getProxyPools.mockResolvedValue([]);
  dbMocks.getDisabledModels.mockImplementation(async () => state.disabled);
});

describe("validateConnectionPin", () => {
  it("absen = rotasi (null); hadir invalid = 400", () => {
    expect(guard.validateConnectionPin(undefined)).toBeNull();
    expect(guard.validateConnectionPin(null)).toBeNull();
    expect(guard.validateConnectionPin(" conn-1 ")).toBe("conn-1");
    for (const bad of ["", "   ", 42, {}, [], "a b", "x".repeat(300)]) {
      expect(() => guard.validateConnectionPin(bad), JSON.stringify(bad))
        .toThrow(expect.objectContaining({ status: 400 }));
    }
  });
});

describe("lock kanonik + semaphore", () => {
  it("alias/prefix/padding/case provider/slash menyatu, model case dipertahankan", async () => {
    const a = await guard.acquireScanSlot({
      provider: " ag ", model: " /Gemini-X ", kind: "masking-full",
      getModelInfo: fakeGetModelInfo,
    });
    expect(a.provider).toBe("antigravity");
    expect(a.model).toBe("Gemini-X");
    await expect(guard.acquireScanSlot({
      provider: "ANTIGRAVITY", model: "Gemini-X", kind: "masking-light",
      getModelInfo: fakeGetModelInfo,
    })).rejects.toMatchObject({ status: 409 });
    await expect(guard.acquireScanSlot({
      provider: "antigravity/", model: "/Gemini-X", kind: "liveness",
      getModelInfo: fakeGetModelInfo,
    })).rejects.toMatchObject({ status: 409 });
    // Model case beda = target beda (case dipertahankan).
    const b = await guard.acquireScanSlot({
      provider: "ag", model: "gemini-x", kind: "masking-light",
      getModelInfo: fakeGetModelInfo,
    });
    b.release();
    a.release();
    // Prefix node menyatu dengan id node.
    const c = await guard.acquireScanSlot({
      provider: "stub", model: "vendor/Model-A", kind: "onboarding",
      getModelInfo: fakeGetModelInfo,
    });
    await expect(guard.acquireScanSlot({
      provider: "node-1", model: "vendor/Model-A", kind: "masking-light",
      getModelInfo: fakeGetModelInfo,
    })).rejects.toMatchObject({ status: 409 });
    c.release();
  });

  it("provider/model wajib; resolve gagal = 503 fail-closed, slot tidak bocor", async () => {
    await expect(guard.acquireScanSlot({ provider: " ", model: "m", getModelInfo: fakeGetModelInfo }))
      .rejects.toMatchObject({ status: 400 });
    await expect(guard.acquireScanSlot({ provider: "p", model: "", getModelInfo: fakeGetModelInfo }))
      .rejects.toMatchObject({ status: 400 });
    await expect(guard.acquireScanSlot({
      provider: "p", model: "m",
      getModelInfo: async () => { throw new Error("db mati"); },
    })).rejects.toMatchObject({ status: 503 });
    await expect(guard.acquireScanSlot({
      provider: "p", model: "m", getModelInfo: async () => ({ provider: null, model: null }),
    })).rejects.toMatchObject({ status: 503 });
    const ok = await guard.acquireScanSlot({ provider: "p", model: "m", getModelInfo: fakeGetModelInfo });
    ok.release();
  });

  it("maks 2 masking bersamaan: 5 target -> tepat 2 terima, 3x429; liveness ikut slot global", async () => {
    const held = [];
    let accepted = 0;
    let rejected429 = 0;
    let maxInFlight = 0;
    const attempts = [0, 1, 2, 3, 4].map(async (i) => {
      try {
        const slot = await guard.acquireScanSlot({
          provider: "prov", model: `m${i}`, kind: "masking-full",
          getModelInfo: fakeGetModelInfo,
        });
        accepted += 1;
        held.push(slot);
        maxInFlight = Math.max(maxInFlight, held.length);
      } catch (e) {
        expect(e.status).toBe(429);
        expect(e.retryAfterSec).toBeGreaterThan(0);
        rejected429 += 1;
      }
    });
    await Promise.all(attempts);
    expect(accepted).toBe(2);
    expect(rejected429).toBe(3);
    expect(maxInFlight).toBeLessThanOrEqual(2);
    // Liveness target lain pun kena cap global (bukan jalur bebas).
    await expect(guard.acquireScanSlot({
      provider: "prov", model: "lain", kind: "liveness", getModelInfo: fakeGetModelInfo,
    })).rejects.toMatchObject({ status: 429 });
    for (const s of held) s.release();
    const after = await guard.acquireScanSlot({
      provider: "prov", model: "m0", kind: "liveness", getModelInfo: fakeGetModelInfo,
    });
    after.release();
    after.release(); // idempotent
  });
});

describe("mapLimitDrain", () => {
  it("throw: tunggu semua in-flight selesai sebelum rethrow (nol probe yatim)", async () => {
    const events = [];
    const tasks = [
      async () => { events.push("a-start"); throw new Error("boom"); },
      async () => {
        events.push("b-start");
        await new Promise((r) => setTimeout(r, 30));
        events.push("b-done");
        return "b";
      },
      async () => { events.push("c-start"); return "c"; },
    ];
    await expect(guard.mapLimitDrain(tasks, 2)).rejects.toThrow("boom");
    expect(events).toContain("b-done");
    expect(events).not.toContain("c-start"); // tidak mulai probe baru sesudah gagal
  });

  it("throw null/0 tetap rethrow nilai persis (hasError, bukan truthiness)", async () => {
    for (const thrown of [null, 0]) {
      let caught = "tidak-throw";
      try {
        await guard.mapLimitDrain([async () => { throw thrown; }], 2);
      } catch (e) { caught = e; }
      expect(caught).toBe(thrown);
    }
  });

  it("limit NaN tidak membuat nol worker: semua tugas jalan, hasil utuh", async () => {
    let inFlight = 0;
    let max = 0;
    const tasks = [0, 1, 2].map((i) => async () => {
      inFlight += 1; max = Math.max(max, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return i * 10;
    });
    await expect(guard.mapLimitDrain(tasks, NaN)).resolves.toEqual([0, 10, 20]);
    expect(max).toBeLessThanOrEqual(2);
  });

  it("sukses: urutan hasil dipertahankan, konkurensi <= limit", async () => {
    let inFlight = 0;
    let max = 0;
    const tasks = [0, 1, 2, 3, 4].map((i) => async () => {
      inFlight += 1; max = Math.max(max, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return i * 10;
    });
    await expect(guard.mapLimitDrain(tasks, 2)).resolves.toEqual([0, 10, 20, 30, 40]);
    expect(max).toBeLessThanOrEqual(2);
  });
});

describe("getProviderCredentials strict pin", () => {
  it("pin eligible dipilih persis; non-strict lama tetap rotasi/fallback", async () => {
    state.connections = [conn("a1", "codex"), conn("a2", "codex")];
    const strict = await getProviderCredentials("cx", null, "gpt-x", {
      strictPreferredConnectionId: "a2",
    });
    expect(strict.connectionId).toBe("a2");
    const soft = await getProviderCredentials("cx", null, "gpt-x", {
      preferredConnectionId: "tidak-ada",
    });
    expect(["a1", "a2"]).toContain(soft.connectionId);
  });

  it("pin tidak ada/inactive/provider lain/excluded/lock -> 409 pinnedConnectionUnavailable, nol rotasi", async () => {
    state.connections = [
      conn("a1", "codex"),
      conn("off", "codex", {}, { isActive: false }),
      conn("locked", "codex", {}, { "modelLock_gpt-x": new Date(Date.now() + 60000).toISOString() }),
    ];
    for (const [pin, exclude] of [
      ["tidak-ada", null], ["off", null], ["locked", null], ["a1", new Set(["a1"])],
    ]) {
      const r = await getProviderCredentials("cx", exclude, "gpt-x", {
        strictPreferredConnectionId: pin,
      });
      expect(r?.connectionId, pin).toBeUndefined();
      expect(r.pinnedUnavailable, pin).toMatchObject({
        status: 409, code: "pinnedConnectionUnavailable",
      });
    }
  });

  it("pin kena allowlist koneksi -> 409 walau akun lain mengizinkan", async () => {
    state.connections = [
      conn("a1", "openai-compatible-x", { prefix: "px", enabledModels: ["model-a"] }),
      conn("a2", "openai-compatible-x", { prefix: "px", enabledModels: ["model-b"] }),
    ];
    const r = await getProviderCredentials("openai-compatible-x", null, "model-b", {
      strictPreferredConnectionId: "a1",
    });
    expect(r?.connectionId).toBeUndefined();
    expect(r.pinnedUnavailable).toMatchObject({ status: 409, code: "pinnedConnectionUnavailable" });
  });

  it("pin ke provider noAuth -> 409 (tidak ada akun nyata yang dipin)", async () => {
    const r = await getProviderCredentials("oc", null, "big-pickle", {
      strictPreferredConnectionId: "a1",
    });
    expect(r?.connectionId).toBeUndefined();
    expect(r.pinnedUnavailable).toMatchObject({ status: 409, code: "pinnedConnectionUnavailable" });
    const soft = await getProviderCredentials("oc", null, "big-pickle", {});
    expect(soft.id).toBe("noauth");
  });
});

describe("filter masking bersama", () => {
  it("palsu/quarantined legacy dibuang, curiga ditandai, alias provider menyatu", () => {
    const map = new Map([
      ["antigravity/gemini-x", { verdict: "palsu", quarantined: 1 }],
      ["opencode/big-pickle", { verdict: "asli", quarantined: "1" }],
      ["codex/gpt-x", { verdict: "curiga", quarantined: 0 }],
      ["codex/gpt-y", { verdict: "asli", quarantined: true }],
      ["codex/gpt-fake", { verdict: "palsu", quarantined: 0 }],
    ]);
    const { kept, dropped, suspect } = guard.filterMaskedModelStrings(
      ["ag/gemini-x", "oc/big-pickle", "cx/gpt-x", "cx/gpt-y", "cx/gpt-fake", "cx/gpt-z"], map);
    expect(dropped).toEqual(["ag/gemini-x", "oc/big-pickle", "cx/gpt-y", "cx/gpt-fake"]);
    expect(kept).toEqual(["cx/gpt-x", "cx/gpt-z"]);
    expect(suspect).toEqual(["cx/gpt-x"]);
    expect(guard.isMaskingBlockedRow({ verdict: "asli", quarantined: "1" })).toBe(true);
    expect(guard.isMaskingBlockedRow({ verdict: "asli", quarantined: 0 })).toBe(false);
  });
});
