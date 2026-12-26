// YurShield Batch 3 — guard jalur non-chat: masking teks, blok kredensial/
// media, validasi URL fetch setelah masking, dan audit.
import { beforeEach, describe, expect, it } from "vitest";
import {
  guardYurShieldNonChat,
  guardYurShieldNonChatMedia,
  containsYurShieldMedia,
} from "../../src/lib/yur/yurshield/integration.js";
import {
  clearYurShieldAuditForTest,
  getYurShieldAuditRing,
  YURSHIELD_AUDIT_FIELDS,
  hashConnectionId,
} from "../../src/lib/yur/yurshield/audit.js";
import {
  REASON_CODES,
  DECISIONS,
} from "../../src/lib/yur/yurshield/constants.js";
import {
  unmaskTextForCtx,
  unmaskJsonTextForCtx,
} from "../../src/lib/yur/yurshield/unmask.js";

const NOW = 1_700_000_000_000;
const PLACEHOLDER_RE = /\[YS:[0-9a-f]{32}:EMAIL:\d+\]/;

const settingsOn = (over = {}) => ({ yurshieldEnabled: true, ...over });

async function readBlockedJson(res) {
  expect(res.status).toBe(403);
  const json = await res.json();
  expect(json.error.code).toBe("yurshield_blocked");
  return json;
}

beforeEach(() => {
  clearYurShieldAuditForTest();
});

describe("guardYurShieldNonChat: aktivasi", () => {
  it("tidak aktif bila yurshieldEnabled false → body apa adanya, tanpa audit", () => {
    const body = { query: "budi@mail.com" };
    const r = guardYurShieldNonChat({
      body,
      providerId: "openai",
      settings: { yurshieldEnabled: false },
      persistAudit: false,
    });
    expect(r.active).toBe(false);
    expect(r.allowed).toBe(true);
    expect(r.blocked).toBe(false);
    expect(r.body).toBe(body);
    expect(r.audit).toBeNull();
    expect(getYurShieldAuditRing()).toHaveLength(0);
  });

  it("trusted eksplisit → body mentah diteruskan tanpa placeholder", () => {
    const body = { query: "budi@mail.com" };
    const r = guardYurShieldNonChat({
      body,
      providerId: "openai",
      settings: settingsOn({ yurshieldProviderTrust: { openai: "trusted" } }),
      persistAudit: false,
    });
    expect(r.active).toBe(true);
    expect(r.allowed).toBe(true);
    expect(r.blocked).toBe(false);
    expect(r.body).toBe(body);
    expect(r.body.query).toBe("budi@mail.com");
    expect(r.audit).toMatchObject({
      decision: DECISIONS.ALLOW,
      reasonCode: REASON_CODES.ALLOWED_TRUSTED_EXPLICIT,
      trust: "trusted",
    });
    expect(JSON.stringify(r.audit)).not.toContain("budi@mail.com");
  });
});

describe("guardYurShieldNonChat: masking field teks", () => {
  it("mask query/text/url top-level tanpa memutasi body asli, bisa di-unmask", () => {
    const body = {
      query: "cek budi@mail.com",
      text: "hubungi citra@mail.com",
      url: "dewi@mail.com",
      mode: "json",
    };
    const snapshot = JSON.stringify(body);
    const r = guardYurShieldNonChat({
      body,
      providerId: "openai",
      model: "openai/gpt-4o",
      connectionId: "conn-1",
      settings: settingsOn(),
      source: "search",
      now: NOW,
      persistAudit: false,
    });
    expect(r.active).toBe(true);
    expect(r.allowed).toBe(true);
    expect(r.blocked).toBe(false);
    expect(JSON.stringify(body)).toBe(snapshot);
    expect(r.body).not.toBe(body);
    expect(r.body.query).toMatch(/^cek \[YS:[0-9a-f]{32}:EMAIL:1\]$/);
    expect(r.body.text).toMatch(/^hubungi \[YS:[0-9a-f]{32}:EMAIL:2\]$/);
    expect(r.body.url).toMatch(PLACEHOLDER_RE);
    expect(r.body.url).not.toContain("dewi@mail.com");
    expect(unmaskTextForCtx(r.body.url, r.ctx)).toBe("dewi@mail.com");
    expect(r.body.mode).toBe("json");
    expect(r.ctx.__yurshield).toBe(true);
    expect(unmaskTextForCtx(r.body.query, r.ctx)).toBe("cek budi@mail.com");
    expect(unmaskTextForCtx(r.body.text, r.ctx)).toBe("hubungi citra@mail.com");
    expect(r.audit).toMatchObject({
      decision: DECISIONS.MASKED,
      reasonCode: REASON_CODES.MASKED,
      trust: "unknown",
      trustSource: "default",
      detectedTypes: ["EMAIL"],
      maskedCount: 3,
      overrideUsed: false,
      canaryEcho: null,
      minimization: "off",
    });
    expect(JSON.stringify(r.audit)).not.toContain("budi@mail.com");
  });

  it("mask questions/fields/state (nilai bersarang) dan bisa di-unmask", () => {
    const body = {
      questions: ["budi@mail.com", { q: "citra@mail.com" }],
      fields: { email: "dewi@mail.com" },
      state: { nested: { contact: "eka@mail.com" } },
    };
    const r = guardYurShieldNonChat({
      body,
      providerId: "openai",
      model: "openai/gpt-4o",
      settings: settingsOn(),
      now: NOW,
      persistAudit: false,
    });
    expect(r.allowed).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain("@mail.com");
    expect(r.body.questions[0]).toMatch(/^\[YS:/);
    expect(r.body.questions[1].q).toMatch(/^\[YS:/);
    expect(r.body.fields.email).toMatch(/^\[YS:/);
    expect(r.body.state.nested.contact).toMatch(/^\[YS:/);
    const restored = JSON.parse(unmaskJsonTextForCtx(JSON.stringify(r.body), r.ctx));
    expect(restored).toEqual(body);
  });

  it("body bersih → decision allow/allowed_clean, audit tercatat", () => {
    const body = { query: "Jelaskan algoritma Dijkstra." };
    const r = guardYurShieldNonChat({
      body,
      providerId: "openai",
      model: "openai/gpt-4o",
      settings: settingsOn(),
      persistAudit: false,
      now: NOW,
    });
    expect(r.allowed).toBe(true);
    expect(r.blocked).toBe(false);
    expect(r.body).toEqual(body);
    expect(r.body).not.toBe(body);
    expect(r.audit).toMatchObject({
      decision: DECISIONS.ALLOW,
      reasonCode: REASON_CODES.ALLOWED_CLEAN,
      detectedTypes: [],
      maskedCount: 0,
    });
  });
});

describe("guardYurShieldNonChat: blokir", () => {
  it("kredensial → 403 yurshield_blocked blocked_credential, body tidak dikirim", async () => {
    const secret = "sk-ant-abcdefghijklmnop";
    const body = { query: `pakai key ${secret}` };
    const r = guardYurShieldNonChat({
      body,
      providerId: "openai",
      model: "openai/gpt-4o",
      connectionId: "conn-1",
      settings: settingsOn(),
      source: "embeddings",
      now: NOW,
      persistAudit: false,
    });
    expect(r.active).toBe(true);
    expect(r.allowed).toBe(false);
    expect(r.blocked).toBe(true);
    expect(r.body).toBeNull();
    expect(r.reasonCode).toBe(REASON_CODES.BLOCKED_CREDENTIAL);
    expect(r.audit).toMatchObject({
      decision: DECISIONS.BLOCKED,
      reasonCode: REASON_CODES.BLOCKED_CREDENTIAL,
      providerId: "openai",
      model: "openai/gpt-4o",
      connectionIdHash: hashConnectionId("conn-1"),
    });
    const json = await readBlockedJson(r.response);
    expect(JSON.stringify(json)).not.toContain(secret);
    expect(JSON.stringify(r.audit)).not.toContain(secret);
  });

  it("media di body chat non-chat → 403 blocked_media", async () => {
    const body = {
      messages: [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }],
        },
      ],
    };
    const r = guardYurShieldNonChat({
      body,
      providerId: "openai",
      model: "openai/gpt-4o",
      settings: settingsOn(),
      now: NOW,
      persistAudit: false,
    });
    expect(r.blocked).toBe(true);
    expect(r.reasonCode).toBe(REASON_CODES.BLOCKED_MEDIA);
    expect(r.audit).toMatchObject({
      decision: DECISIONS.BLOCKED,
      reasonCode: REASON_CODES.BLOCKED_MEDIA,
    });
    await readBlockedJson(r.response);
  });

  it("fetchUrl: URL valid dibiarkan utuh (span URL diabaikan detektor)", () => {
    const body = { url: "https://example.com/x?q=halo" };
    const r = guardYurShieldNonChat({
      body,
      providerId: "openai",
      model: "openai/gpt-4o",
      settings: settingsOn(),
      source: "fetch",
      fetchUrl: true,
      now: NOW,
      persistAudit: false,
    });
    expect(r.blocked).toBe(false);
    expect(r.allowed).toBe(true);
    expect(r.body.url).toBe("https://example.com/x?q=halo");
    expect(r.reasonCode).toBe(REASON_CODES.ALLOWED_CLEAN);
  });

  it("fetchUrl: URL jadi tidak valid sesudah masking → 403 blocked_fetch_url_invalid", async () => {
    const body = { url: "budi@mail.com" };
    const r = guardYurShieldNonChat({
      body,
      providerId: "openai",
      model: "openai/gpt-4o",
      settings: settingsOn(),
      source: "fetch",
      fetchUrl: true,
      now: NOW,
      persistAudit: false,
    });
    expect(r.blocked).toBe(true);
    expect(r.allowed).toBe(false);
    expect(r.body).toBeNull();
    expect(r.reasonCode).toBe(REASON_CODES.BLOCKED_FETCH_URL_INVALID);
    expect(r.audit).toMatchObject({
      decision: DECISIONS.BLOCKED,
      reasonCode: REASON_CODES.BLOCKED_FETCH_URL_INVALID,
      trust: "unknown",
    });
    const json = await readBlockedJson(r.response);
    expect(json.error.message).toMatch(/URL/i);
  });

  it("fetchUrl: URL kosong → blocked_fetch_url_invalid", () => {
    const r = guardYurShieldNonChat({
      body: { url: "   " },
      providerId: "openai",
      settings: settingsOn(),
      source: "fetch",
      fetchUrl: true,
      persistAudit: false,
    });
    expect(r.blocked).toBe(true);
    expect(r.reasonCode).toBe(REASON_CODES.BLOCKED_FETCH_URL_INVALID);
  });

  it("audit disimpan sekali dengan keputusan final", () => {
    const body = { url: "budi@mail.com" };
    guardYurShieldNonChat({
      body,
      providerId: "openai",
      model: "openai/gpt-4o",
      settings: settingsOn(),
      source: "fetch",
      fetchUrl: true,
      now: NOW,
    });
    const ring = getYurShieldAuditRing();
    expect(ring).toHaveLength(1);
    expect(ring[0]).toMatchObject({
      decision: DECISIONS.BLOCKED,
      reasonCode: REASON_CODES.BLOCKED_FETCH_URL_INVALID,
    });
    expect(Object.keys(ring[0]).sort()).toEqual([...YURSHIELD_AUDIT_FIELDS].sort());
  });
});

describe("guardYurShieldNonChatMedia", () => {
  it("tidak aktif bila YurShield off", () => {
    const r = guardYurShieldNonChatMedia({
      providerId: "openai",
      settings: { yurshieldEnabled: false },
      source: "ocr",
      persistAudit: false,
    });
    expect(r.active).toBe(false);
    expect(r.allowed).toBe(true);
    expect(r.blocked).toBe(false);
  });

  it("provider untrusted → 403 blocked_media + audit", async () => {
    const r = guardYurShieldNonChatMedia({
      providerId: "openai",
      model: "openai/ocr",
      connectionId: "conn-2",
      settings: settingsOn(),
      source: "ocr",
      now: NOW,
      persistAudit: false,
    });
    expect(r.active).toBe(true);
    expect(r.allowed).toBe(false);
    expect(r.blocked).toBe(true);
    expect(r.reasonCode).toBe(REASON_CODES.BLOCKED_MEDIA);
    expect(r.trust.level).toBe("unknown");
    expect(r.audit).toMatchObject({
      decision: DECISIONS.BLOCKED,
      reasonCode: REASON_CODES.BLOCKED_MEDIA,
      connectionIdHash: hashConnectionId("conn-2"),
    });
    await readBlockedJson(r.response);
  });

  it("provider lokal trusted (ollama-local) → diizinkan tanpa audit blokir", () => {
    const r = guardYurShieldNonChatMedia({
      providerId: "ollama-local",
      model: "ollama-local/llava",
      settings: settingsOn(),
      source: "video",
      now: NOW,
      persistAudit: false,
    });
    expect(r.active).toBe(true);
    expect(r.allowed).toBe(true);
    expect(r.blocked).toBe(false);
    expect(r.trust.level).toBe("trusted");
    expect(r.audit).toBeNull();
  });

  it("trust eksplisit dari settings mengizinkan media", () => {
    const r = guardYurShieldNonChatMedia({
      providerId: "openai",
      settings: settingsOn({ yurshieldProviderTrust: { openai: "trusted" } }),
      source: "stt",
      persistAudit: false,
    });
    expect(r.allowed).toBe(true);
    expect(r.trust.source).toBe("explicit");
  });
});

describe("containsYurShieldMedia", () => {
  it("mendeteksi kunci media/binary bersarang, mengabaikan nilai null/kosong/teks biasa", () => {
    expect(containsYurShieldMedia({ text: "halo" })).toBe(false);
    expect(containsYurShieldMedia({ image_url: null })).toBe(false);
    expect(containsYurShieldMedia({ image_url: "" })).toBe(false);
    expect(containsYurShieldMedia({ image_url: "https://example.com/a.png" })).toBe(true);
    expect(
      containsYurShieldMedia({
        messages: [{ content: [{ inline_data: { data: "abc" } }] }],
      })
    ).toBe(true);
    expect(containsYurShieldMedia({ document: { data: "x" } })).toBe(true);
    expect(containsYurShieldMedia([{ audio: "base64" }])).toBe(true);
    expect(containsYurShieldMedia(null)).toBe(false);
  });
});
