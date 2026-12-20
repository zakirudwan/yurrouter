// Batch A allowlist backend (20 Des 2026): enabledModels per koneksi
// (compatible + codex) dan disabledModels ditegakkan di routing
// (getProviderCredentials — titik yang dilewati semua handler:
// chat/completions/responses/messages via chat.js, embeddings, image,
// tts/stt, video, search/fetch, ocr, systemone, v1beta), bukan cuma
// listing /v1/models. Penolakan = permanen terstruktur
// 403 modelNotEnabled (nol lock, combo boleh coba kandidat lain).
// Semantik asal: enabledModels absen/[] = passthrough semua model.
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
  getModelAliases: vi.fn(),
  getComboByName: vi.fn(),
  getProviderNodes: vi.fn(),
}));

vi.mock("@/lib/localDb", () => dbMocks);
vi.mock("@/lib/network/connectionProxy", () => ({
  pickProxyPoolId: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
}));
vi.mock("@/shared/constants/providers.js", () => ({
  FREE_PROVIDERS: {},
  resolveProviderId: (provider) => ({ cx: "codex", oc: "opencode" })[provider] || provider,
  getProviderAlias: (providerId) => ({ codex: "cx", opencode: "oc" })[providerId] || providerId,
}));
vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}));

const { getProviderCredentials } = await import("../../src/sse/services/auth.js");
const { checkFallbackError, classifyPermanentModelError,
  buildModelQuarantineUpdate, connectionConfigFingerprint } =
  await import("../../open-sse/services/accountFallback.js");
const { handleComboChat, resetComboRotation } =
  await import("../../open-sse/services/combo.js");
const { errorResponse } = await import("../../open-sse/utils/error.js");

const log = { info() {}, warn() {}, error() {}, debug() {} };
const conn = (id, provider, psd = {}) => ({
  id, provider, name: id, isActive: true, apiKey: `key-${id}`,
  providerSpecificData: psd,
});

beforeEach(() => {
  vi.clearAllMocks();
  resetComboRotation();
  state.connections = [];
  state.disabled = {};
  dbMocks.getProviderConnections.mockImplementation(async ({ provider } = {}) =>
    state.connections.filter((c) => !provider || c.provider === provider));
  dbMocks.updateProviderConnection.mockImplementation(async (id, data) => {
    const c = state.connections.find((x) => x.id === id);
    if (c) Object.assign(c, data);
    return c;
  });
  dbMocks.getSettings.mockResolvedValue({});
  dbMocks.getProxyPools.mockResolvedValue([]);
  dbMocks.getDisabledModels.mockImplementation(async () => state.disabled);
  dbMocks.getModelAliases.mockResolvedValue({});
  dbMocks.getComboByName.mockResolvedValue(null);
  dbMocks.getProviderNodes.mockResolvedValue([]);
});

describe("enabledModels compatible (tracer)", { timeout: 20000 }, () => {
  it("openai-compatible: model di luar allowlist ditolak permanen terstruktur, bukan dilayani", async () => {
    state.connections = [conn("oc1", "openai-compatible-abc", {
      prefix: "myprefix", enabledModels: ["model-a"],
    })];
    const denied = await getProviderCredentials(
      "openai-compatible-abc", null, "model-b");
    expect(denied?.connectionId).toBeUndefined();
    expect(denied.allRateLimited).toBe(true);
    expect(denied.permanentDenied).toMatchObject({
      status: 403, code: "modelNotEnabled",
    });
    expect(denied.retryAfter ?? null).toBeNull();
    // Model yang diizinkan tetap dilayani koneksi yang sama.
    const ok = await getProviderCredentials(
      "openai-compatible-abc", null, "model-a");
    expect(ok.connectionId).toBe("oc1");
  });

  it("anthropic-compatible + custom-embedding juga ditegakkan", async () => {
    state.connections = [
      conn("ac1", "anthropic-compatible-xyz", { enabledModels: ["claude-a"] }),
      conn("ce1", "custom-embedding-xyz", { enabledModels: ["emb-a"] }),
    ];
    const deniedA = await getProviderCredentials(
      "anthropic-compatible-xyz", null, "claude-b");
    expect(deniedA.permanentDenied).toMatchObject({
      status: 403, code: "modelNotEnabled",
    });
    const deniedE = await getProviderCredentials(
      "custom-embedding-xyz", null, "emb-b");
    expect(deniedE.permanentDenied).toMatchObject({
      status: 403, code: "modelNotEnabled",
    });
    expect((await getProviderCredentials(
      "anthropic-compatible-xyz", null, "claude-a")).connectionId).toBe("ac1");
    expect((await getProviderCredentials(
      "custom-embedding-xyz", null, "emb-a")).connectionId).toBe("ce1");
  });

  it("codex: penolakan kini terstruktur modelNotEnabled (dulu null generik)", async () => {
    state.connections = [conn("cx1", "codex", { enabledModels: ["gpt-a"] })];
    const denied = await getProviderCredentials("cx", null, "gpt-b");
    expect(denied.permanentDenied).toMatchObject({
      status: 403, code: "modelNotEnabled",
    });
    expect((await getProviderCredentials("cx", null, "gpt-a")).connectionId)
      .toBe("cx1");
  });

  it("semantik asal: enabledModels absen atau [] = passthrough semua model", async () => {
    state.connections = [
      conn("oc-absent", "openai-compatible-abc", {}),
    ];
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-apa-pun")).connectionId)
      .toBe("oc-absent");
    state.connections = [
      conn("oc-empty", "openai-compatible-abc", { enabledModels: [] }),
    ];
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-apa-pun")).connectionId)
      .toBe("oc-empty");
    state.connections = [conn("cx-empty", "codex", { enabledModels: [] })];
    expect((await getProviderCredentials("codex", null, "gpt-apa-pun"))
      .connectionId).toBe("cx-empty");
  });

  it("merge dilarang: per koneksi, A tidak melayani model khusus B", async () => {
    state.connections = [
      conn("oc-a", "openai-compatible-abc", { enabledModels: ["model-a"] }),
      conn("oc-b", "openai-compatible-abc", { enabledModels: ["model-b"] }),
    ];
    // Pin ke A untuk model-b: A tidak boleh melayani; B yang melayani.
    const pinned = await getProviderCredentials(
      "openai-compatible-abc", null, "model-b",
      { preferredConnectionId: "oc-a" });
    expect(pinned.connectionId).toBe("oc-b");
    // B sudah dicoba/dikecualikan: tidak jatuh ke A, ditolak permanen.
    const exhausted = await getProviderCredentials(
      "openai-compatible-abc", new Set(["oc-b"]), "model-b");
    expect(exhausted.permanentDenied).toMatchObject({
      status: 403, code: "modelNotEnabled",
    });
    // Model di luar gabungan keduanya tetap ditolak.
    const neither = await getProviderCredentials(
      "openai-compatible-abc", null, "model-c");
    expect(neither.permanentDenied?.code).toBe("modelNotEnabled");
  });

  it("entri bentuk prefix/model + suffix thinking/[1m] tidak mengelabui maupun salah tolak", async () => {
    state.connections = [conn("oc1", "openai-compatible-abc", {
      prefix: "myprefix",
      enabledModels: ["myprefix/model-a", "model-b(high)"],
    })];
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-a")).connectionId).toBe("oc1");
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-a(high)")).connectionId).toBe("oc1");
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-b")).connectionId).toBe("oc1");
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-a[1m]")).connectionId).toBe("oc1");
    const denied = await getProviderCredentials(
      "openai-compatible-abc", null, "model-c(high)");
    expect(denied.permanentDenied?.code).toBe("modelNotEnabled");
  });

  it("suffix gabungan [1m]+(level) dua urutan ternormalisasi (model sah tidak salah tolak)", async () => {
    state.connections = [conn("oc1", "openai-compatible-abc", {
      prefix: "myprefix", enabledModels: ["model-a"],
    })];
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-a[1m](high)")).connectionId)
      .toBe("oc1");
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-a(high)[1m]")).connectionId)
      .toBe("oc1");
    // Entri daftar bentuk gabungan juga cocok request polos.
    state.connections = [conn("oc1", "openai-compatible-abc", {
      prefix: "myprefix", enabledModels: ["model-a[1m](high)"],
    })];
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-a")).connectionId).toBe("oc1");
    const denied = await getProviderCredentials(
      "openai-compatible-abc", null, "model-b[1m](high)");
    expect(denied.permanentDenied?.code).toBe("modelNotEnabled");
  });

  it("provider di luar cakupan spec tidak diubah (enabledModels diabaikan seperti asal)", async () => {
    state.connections = [conn("oa1", "openai", { enabledModels: ["gpt-a"] })];
    expect((await getProviderCredentials("openai", null, "gpt-b"))
      .connectionId).toBe("oa1");
  });

  it("kunci semu search/fetch/ocr bukan model: tidak kena allowlist", async () => {
    state.connections = [conn("oc1", "openai-compatible-abc", {
      enabledModels: ["model-a"],
    })];
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "websearch:openai-compatible-abc"))
      .connectionId).toBe("oc1");
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, null)).connectionId).toBe("oc1");
  });

  it("campuran ditolak + lock sementara koneksi pengizim: retryAfter, bukan permanen", async () => {
    const lockUntil = new Date(Date.now() + 60000).toISOString();
    state.connections = [
      conn("oc-a", "openai-compatible-abc", { enabledModels: ["model-a"] }),
      {
        ...conn("oc-b", "openai-compatible-abc", { enabledModels: ["model-b"] }),
        "modelLock_model-b": lockUntil,
      },
    ];
    const mixed = await getProviderCredentials(
      "openai-compatible-abc", null, "model-b");
    expect(mixed.allRateLimited).toBe(true);
    expect(mixed.permanentDenied).toBeUndefined();
    expect(mixed.retryAfter).toBe(lockUntil);
  });
});

describe("disabledModels ditegakkan di routing", { timeout: 20000 }, () => {
  it("model disabled (kunci alias) ditolak permanen, model saudara jalan", async () => {
    state.connections = [conn("cx1", "codex", {})];
    state.disabled = { cx: ["gpt-b"] };
    const denied = await getProviderCredentials("cx", null, "gpt-b");
    expect(denied?.connectionId).toBeUndefined();
    expect(denied.permanentDenied).toMatchObject({
      status: 403, code: "modelNotEnabled",
    });
    expect(denied.retryAfter ?? null).toBeNull();
    expect((await getProviderCredentials("cx", null, "gpt-a")).connectionId)
      .toBe("cx1");
  });

  it("kunci providerId (compatible) + suffix thinking tetap kena", async () => {
    state.connections = [conn("oc1", "openai-compatible-abc", {
      prefix: "myprefix", enabledModels: ["model-a", "model-b"],
    })];
    state.disabled = { "openai-compatible-abc": ["model-b"] };
    const denied = await getProviderCredentials(
      "openai-compatible-abc", null, "model-b(high)");
    expect(denied.permanentDenied?.code).toBe("modelNotEnabled");
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-a")).connectionId).toBe("oc1");
  });

  it("suffix gabungan [1m]+(level) dua urutan tidak membypass disabled", async () => {
    // Tanpa enabledModels: yang menolak murni disabledModels.
    state.connections = [conn("oc1", "openai-compatible-abc", {
      prefix: "myprefix",
    })];
    state.disabled = { "openai-compatible-abc": ["model-b"] };
    for (const model of ["model-b[1m](high)", "model-b(high)[1m]"]) {
      const denied = await getProviderCredentials(
        "openai-compatible-abc", null, model);
      expect(denied?.connectionId).toBeUndefined();
      expect(denied.permanentDenied?.code).toBe("modelNotEnabled");
    }
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-a[1m](high)")).connectionId)
      .toBe("oc1");
  });

  it("bentuk prefix tertutup: entri prefix/model, kunci prefix node, dan gabungannya", async () => {
    state.connections = [conn("oc1", "openai-compatible-abc", {
      prefix: "myprefix",
    })];
    const forms = [
      { "openai-compatible-abc": ["myprefix/model-b"] },
      { myprefix: ["model-b"] },
      { myprefix: ["myprefix/model-b"] },
      { "openai-compatible-abc": ["myprefix/model-b[1m](high)"] },
    ];
    for (const disabled of forms) {
      state.disabled = disabled;
      const denied = await getProviderCredentials(
        "openai-compatible-abc", null, "model-b");
      expect(denied?.connectionId).toBeUndefined();
      expect(denied.permanentDenied?.code).toBe("modelNotEnabled");
      expect((await getProviderCredentials(
        "openai-compatible-abc", null, "model-a")).connectionId).toBe("oc1");
    }
    // Request yang masih berbentuk prefix/model juga kena entri polos.
    state.disabled = { "openai-compatible-abc": ["model-b"] };
    const deniedPrefixed = await getProviderCredentials(
      "openai-compatible-abc", null, "myprefix/model-b");
    expect(deniedPrefixed.permanentDenied?.code).toBe("modelNotEnabled");
  });

  it("bentuk alias tertutup dua arah (entri alias/model, kunci alias entri provider/model)", async () => {
    state.connections = [conn("cx1", "codex", {})];
    for (const disabled of [
      { codex: ["cx/gpt-b"] },
      { cx: ["codex/gpt-b"] },
    ]) {
      state.disabled = disabled;
      const denied = await getProviderCredentials("cx", null, "gpt-b");
      expect(denied.permanentDenied?.code).toBe("modelNotEnabled");
    }
  });

  it("id sah ber-slash tidak salah tolak: hanya prefix koneksi terpilih yang distrip", async () => {
    state.connections = [conn("oc1", "openai-compatible-abc", {
      prefix: "myprefix",
    })];
    // "vendor/model-b" id sah yang berbeda dari "model-b" polos.
    state.disabled = { "openai-compatible-abc": ["model-b"] };
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "vendor/model-b")).connectionId)
      .toBe("oc1");
    state.disabled = { "openai-compatible-abc": ["vendor/model-b"] };
    const denied = await getProviderCredentials(
      "openai-compatible-abc", null, "vendor/model-b");
    expect(denied.permanentDenied?.code).toBe("modelNotEnabled");
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-b")).connectionId).toBe("oc1");
    // Prefix/kunci milik provider lain tidak ikut menutup model ini.
    state.disabled = { otherprefix: ["model-b"] };
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-b")).connectionId).toBe("oc1");
    state.disabled = { "openai-compatible-abc": ["otherprefix/model-b"] };
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-b")).connectionId).toBe("oc1");
  });

  it("disabled menang atas enabledModels dan berlaku provider biasa", async () => {
    state.connections = [conn("oa1", "openai", {})];
    state.disabled = { openai: ["gpt-b"] };
    const denied = await getProviderCredentials("openai", null, "gpt-b");
    expect(denied.permanentDenied?.code).toBe("modelNotEnabled");
  });

  it("disabled provider lain / kunci semu tidak mengganggu", async () => {
    state.connections = [conn("oc1", "openai-compatible-abc", {})];
    state.disabled = { codex: ["model-a"], "openai-compatible-abc": ["model-x"] };
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "model-a")).connectionId).toBe("oc1");
    state.disabled = { "openai-compatible-abc": ["websearch:openai-compatible-abc"] };
    expect((await getProviderCredentials(
      "openai-compatible-abc", null, "websearch:openai-compatible-abc"))
      .connectionId).toBe("oc1");
  });

  it("baca disabled gagal = fail-open seperti listing (bukan blokir semua)", async () => {
    state.connections = [conn("cx1", "codex", {})];
    dbMocks.getDisabledModels.mockRejectedValue(new Error("db down"));
    expect((await getProviderCredentials("cx", null, "gpt-a")).connectionId)
      .toBe("cx1");
  });
});

describe("klasifikasi permanen + combo", { timeout: 20000 }, () => {
  it("403 modelNotEnabled permanen: cooldown 0, nol lock, bukan 503", () => {
    expect(classifyPermanentModelError(403, "modelNotEnabled"))
      .toBe("modelnotenabled");
    expect(checkFallbackError(403, "not enabled", 0, "codex",
      undefined, "modelNotEnabled")).toMatchObject({
      shouldFallback: true, cooldownMs: 0, permanent: true,
    });
  });

  it("errorResponse meneruskan kode apa adanya tanpa retry-after", async () => {
    const res = errorResponse(403, "Model x is not enabled", {
      "retry-after": "120",
    }, "modelNotEnabled");
    expect(res.status).toBe(403);
    expect(res.headers.get("retry-after")).toBeNull();
    const body = await res.json();
    expect(body.error.code).toBe("modelNotEnabled");
  });

  it("combo: kandidat ditolak allowlist sekali, kandidat sehat melayani", async () => {
    state.connections = [
      conn("oc1", "openai-compatible-abc", { enabledModels: ["model-a"] }),
      conn("cx1", "codex", {}),
    ];
    const calls = [];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "x" }] },
      models: ["myprefix/model-b", "cx/gpt-a"],
      log, comboName: "allowlist-ok", comboStrategy: "fallback",
      handleSingleModel: async (_body, m) => {
        calls.push(m);
        // Meniru handleSingleModelChat: resolusi final lalu
        // getProviderCredentials; permanentDenied diteruskan apa adanya.
        const provider = m.startsWith("myprefix/")
          ? "openai-compatible-abc" : "codex";
        const model = m.slice(m.indexOf("/") + 1);
        const creds = await getProviderCredentials(provider, null, model);
        if (creds?.permanentDenied) {
          return errorResponse(creds.permanentDenied.status,
            creds.permanentDenied.message, null, creds.permanentDenied.code);
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "hi" } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
    expect(res.status).toBe(200);
    expect(calls).toEqual(["myprefix/model-b", "cx/gpt-a"]);
  });

  it("combo semua ditolak: respons permanen apa adanya (403, bukan 503)", async () => {
    state.connections = [
      conn("oc1", "openai-compatible-abc", { enabledModels: ["model-a"] }),
    ];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "x" }] },
      models: ["myprefix/model-b"],
      log, comboName: "allowlist-all-denied", comboStrategy: "fallback",
      handleSingleModel: async (_body, m) => {
        const model = m.slice(m.indexOf("/") + 1);
        const creds = await getProviderCredentials(
          "openai-compatible-abc", null, model);
        return errorResponse(creds.permanentDenied.status,
          creds.permanentDenied.message, null, creds.permanentDenied.code);
      },
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("modelNotEnabled");
  });
});

describe("alias tidak mengelabui cek (resolusi final dulu)", { timeout: 20000 }, () => {
  it("alias model -> provider/model final yang ditolak allowlist", async () => {
    const { getModelInfo } = await import("../../src/sse/services/model.js");
    state.connections = [conn("oc1", "openai-compatible-abc", {
      prefix: "myprefix", enabledModels: ["model-a"],
    })];
    dbMocks.getModelAliases.mockResolvedValue({
      "alias-bebas": "openai-compatible-abc/model-b",
      "alias-aman": "openai-compatible-abc/model-a",
    });
    const infoB = await getModelInfo("alias-bebas");
    expect(infoB).toEqual({
      provider: "openai-compatible-abc", model: "model-b",
    });
    const denied = await getProviderCredentials(infoB.provider, null, infoB.model);
    expect(denied.permanentDenied?.code).toBe("modelNotEnabled");
    const infoA = await getModelInfo("alias-aman");
    expect((await getProviderCredentials(infoA.provider, null, infoA.model))
      .connectionId).toBe("oc1");
    // Prefix node (nama alias provider) juga resolve ke provider final.
    dbMocks.getProviderNodes.mockImplementation(async ({ type } = {}) =>
      type === "openai-compatible"
        ? [{ id: "openai-compatible-abc", prefix: "myprefix" }] : []);
    const infoP = await getModelInfo("myprefix/model-b");
    expect(infoP).toEqual({
      provider: "openai-compatible-abc", model: "model-b",
    });
    const deniedP = await getProviderCredentials(infoP.provider, null, infoP.model);
    expect(deniedP.permanentDenied?.code).toBe("modelNotEnabled");
  });
});

// Batch C1 OCR (20 Des 2026): options.enforcementModel opt-in
// eksplisit — handler OCR meneruskan model asli sebagai
// enforcementModel sementara kunci lock/karantina/rotasi tetap semu
// ocr:<provider> (nol migrasi). Tanpa enforcementModel, kunci semu
// search/fetch/ocr tetap exempt persis Batch A.
describe("C1 OCR enforcementModel", { timeout: 20000 }, () => {
  const ocr = (id, psd = {}, extra = {}) => ({
    ...conn(id, "ocr-space", psd), ...extra,
  });

  it("disabled gate memakai enforcementModel (tanpa enabledModels)", async () => {
    state.connections = [ocr("oc1")];
    state.disabled = { "ocr-space": ["2"] };
    const denied = await getProviderCredentials(
      "ocr-space", null, "ocr:ocr-space", { enforcementModel: "2" });
    expect(denied?.connectionId).toBeUndefined();
    expect(denied.permanentDenied).toMatchObject({
      status: 403, code: "modelNotEnabled",
    });
    expect(denied.retryAfter ?? null).toBeNull();
    expect((await getProviderCredentials(
      "ocr-space", null, "ocr:ocr-space", { enforcementModel: "1" }))
      .connectionId).toBe("oc1");
  });

  it("enabled dipaksa walau provider di luar isAllowlistProvider", async () => {
    state.connections = [ocr("oc1", { enabledModels: ["1"] })];
    const denied = await getProviderCredentials(
      "ocr-space", null, "ocr:ocr-space", { enforcementModel: "2" });
    expect(denied.permanentDenied).toMatchObject({
      status: 403, code: "modelNotEnabled",
    });
    expect((await getProviderCredentials(
      "ocr-space", null, "ocr:ocr-space", { enforcementModel: "1" }))
      .connectionId).toBe("oc1");
  });

  it("anti-merge antar koneksi OCR", async () => {
    state.connections = [
      ocr("oc-a", { enabledModels: ["1"] }),
      ocr("oc-b", { enabledModels: ["2"] }),
    ];
    const pinned = await getProviderCredentials(
      "ocr-space", null, "ocr:ocr-space",
      { enforcementModel: "2", preferredConnectionId: "oc-a" });
    expect(pinned.connectionId).toBe("oc-b");
    const exhausted = await getProviderCredentials(
      "ocr-space", new Set(["oc-b"]), "ocr:ocr-space",
      { enforcementModel: "2" });
    expect(exhausted.permanentDenied?.code).toBe("modelNotEnabled");
  });

  it("passthrough: enabledModels absen/[] tetap melayani model apa pun", async () => {
    state.connections = [ocr("oc1", {})];
    expect((await getProviderCredentials(
      "ocr-space", null, "ocr:ocr-space", { enforcementModel: "2" }))
      .connectionId).toBe("oc1");
    state.connections = [ocr("oc1", { enabledModels: [] })];
    expect((await getProviderCredentials(
      "ocr-space", null, "ocr:ocr-space", { enforcementModel: "2" }))
      .connectionId).toBe("oc1");
  });

  it("lock/karantina tetap kunci semu ocr:provider, bukan model asli", async () => {
    const lockUntil = new Date(Date.now() + 60000).toISOString();
    // Lock model asli saja TIDAK memblokir (nol migrasi kunci).
    state.connections = [ocr("oc1", {}, { "modelLock_2": lockUntil })];
    expect((await getProviderCredentials(
      "ocr-space", null, "ocr:ocr-space", { enforcementModel: "2" }))
      .connectionId).toBe("oc1");
    // Lock semu memblokir walau model diizinkan.
    state.connections = [ocr("oc1", {}, {
      "modelLock_ocr:ocr-space": lockUntil,
    })];
    const locked = await getProviderCredentials(
      "ocr-space", null, "ocr:ocr-space", { enforcementModel: "2" });
    expect(locked.allRateLimited).toBe(true);
    expect(locked.permanentDenied).toBeUndefined();
    expect(locked.retryAfter).toBe(lockUntil);
    // Karantina kunci semu juga tetap berlaku.
    const base = ocr("oc1");
    state.connections = [{
      ...base,
      ...buildModelQuarantineUpdate("ocr:ocr-space", {
        status: 403, code: "model_not_allowed", message: "no",
        fingerprint: connectionConfigFingerprint(base),
      }),
    }];
    const quarantined = await getProviderCredentials(
      "ocr-space", null, "ocr:ocr-space", { enforcementModel: "2" });
    expect(quarantined.permanentDenied?.code).toBe("model_not_allowed");
  });

  it("campuran denied + lock semu koneksi pengizim = retryAfter, bukan permanen", async () => {
    const lockUntil = new Date(Date.now() + 60000).toISOString();
    state.connections = [
      ocr("oc-a", { enabledModels: ["1"] }),
      ocr("oc-b", { enabledModels: ["2"] }, {
        "modelLock_ocr:ocr-space": lockUntil,
      }),
    ];
    const mixed = await getProviderCredentials(
      "ocr-space", null, "ocr:ocr-space", { enforcementModel: "2" });
    expect(mixed.allRateLimited).toBe(true);
    expect(mixed.permanentDenied).toBeUndefined();
    expect(mixed.retryAfter).toBe(lockUntil);
  });

  it("baca disabled gagal = fail-open dengan enforcementModel", async () => {
    state.connections = [ocr("oc1")];
    dbMocks.getDisabledModels.mockRejectedValue(new Error("db down"));
    expect((await getProviderCredentials(
      "ocr-space", null, "ocr:ocr-space", { enforcementModel: "2" }))
      .connectionId).toBe("oc1");
  });

  it("search/fetch tanpa enforcementModel tetap exempt", async () => {
    state.connections = [ocr("oc1", { enabledModels: ["1"] })];
    state.disabled = { "ocr-space": ["2"] };
    for (const lockKey of [
      "websearch:ocr-space", "webfetch:ocr-space", "ocr:ocr-space",
    ]) {
      expect((await getProviderCredentials("ocr-space", null, lockKey))
        .connectionId).toBe("oc1");
    }
  });
});
