// YurShield Batch 3 — logging & audit: skema tertutup, redaksi header
// override, tidak ada prompt/secret di audit, hash koneksi.
import crypto from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  maskSensitiveHeaders,
  maskSensitiveUrl,
} from "../../open-sse/utils/requestLogger.js";
import {
  YURSHIELD_AUDIT_FIELDS,
  YURSHIELD_CONNECTION_HASH_PREFIX,
  hashConnectionId,
  sanitizeYurShieldAuditEntry,
  getYurShieldAuditRing,
  clearYurShieldAuditForTest,
} from "../../src/lib/yur/yurshield/audit.js";
import {
  createYurShieldChatSession,
  evaluateYurShieldAttempt,
  guardYurShieldNonChat,
} from "../../src/lib/yur/yurshield/integration.js";
import {
  createYurShieldOverride,
  clearYurShieldOverridesForTest,
} from "../../src/lib/yur/yurshield/overrides.js";
import {
  DECISIONS,
  REASON_CODES,
} from "../../src/lib/yur/yurshield/constants.js";

const NONCE = "ffeeddccbbaa99887766554433221100";
const NOW = 1_700_000_000_000;

beforeEach(() => {
  clearYurShieldAuditForTest();
  clearYurShieldOverridesForTest();
});

describe("skema audit tertutup", () => {
  it("YURSHIELD_AUDIT_FIELDS memuat canaryEcho dan minimization", () => {
    expect(YURSHIELD_AUDIT_FIELDS).toEqual([
      "id",
      "at",
      "mode",
      "providerId",
      "model",
      "connectionIdHash",
      "trust",
      "trustSource",
      "decision",
      "reasonCode",
      "detectedTypes",
      "maskedCount",
      "overrideUsed",
      "canaryEcho",
      "minimization",
    ]);
    expect(YURSHIELD_AUDIT_FIELDS).toContain("canaryEcho");
    expect(YURSHIELD_AUDIT_FIELDS).toContain("minimization");
  });

  it("sanitizeYurShieldAuditEntry membuang field asing dan memvalidasi canaryEcho/minimization", () => {
    const entry = sanitizeYurShieldAuditEntry(
      {
        providerId: "openai",
        model: "gpt-4o",
        decision: DECISIONS.MASKED,
        reasonCode: REASON_CODES.MASKED,
        detectedTypes: ["EMAIL"],
        maskedCount: 2,
        overrideUsed: false,
        canaryEcho: true,
        minimization: "trim-tools",
        prompt: "RAHASIA PROMPT",
        apiKey: "sk-rahasia",
        rawBody: { messages: [] },
      },
      { now: NOW, id: 9 }
    );
    expect(Object.keys(entry).sort()).toEqual([...YURSHIELD_AUDIT_FIELDS].sort());
    expect(entry.canaryEcho).toBe(true);
    expect(entry.minimization).toBe("trim-tools");
    expect(entry.prompt).toBeUndefined();
    expect(entry.apiKey).toBeUndefined();
    expect(entry.rawBody).toBeUndefined();
    expect(JSON.stringify(entry)).not.toContain("RAHASIA PROMPT");

    const invalid = sanitizeYurShieldAuditEntry(
      {
        decision: DECISIONS.ALLOW,
        reasonCode: REASON_CODES.ALLOWED_CLEAN,
        canaryEcho: "ya",
        minimization: "hapus-semua",
      },
      { now: NOW, id: 10 }
    );
    expect(invalid.canaryEcho).toBeNull();
    expect(invalid.minimization).toBe("off");
  });

  it("hashConnectionId = sha256('yurshield-connection:' + id) hex 16 char", () => {
    const expected = crypto
      .createHash("sha256")
      .update("yurshield-connection:conn-xyz")
      .digest("hex")
      .slice(0, 16);
    expect(YURSHIELD_CONNECTION_HASH_PREFIX).toBe("yurshield-connection:");
    expect(hashConnectionId("conn-xyz")).toBe(expected);
    expect(hashConnectionId("conn-xyz")).toMatch(/^[0-9a-f]{16}$/);
    expect(hashConnectionId(null)).toBeNull();
    expect(hashConnectionId("")).toBeNull();
  });
});

describe("redaksi header override di request logger", () => {
  it("maskSensitiveHeaders meredaksi x-yurrouter-yurshield-override dan header sensitif lain", () => {
    const token = "a".repeat(32);
    const masked = maskSensitiveHeaders({
      "x-yurrouter-yurshield-override": token,
      "X-YurRouter-YurShield-Override": token,
      authorization: "Bearer sk-rahasia",
      "content-type": "application/json",
      "user-agent": "test-agent",
    });
    expect(masked["x-yurrouter-yurshield-override"]).toBe("[REDACTED]");
    expect(masked["X-YurRouter-YurShield-Override"]).toBe("[REDACTED]");
    expect(masked.authorization).toBe("[REDACTED]");
    expect(masked["content-type"]).toBe("application/json");
    expect(masked["user-agent"]).toBe("test-agent");
    expect(JSON.stringify(masked)).not.toContain(token);
  });

  it("maskSensitiveUrl meredaksi parameter token/secret tanpa menyentuh parameter biasa", () => {
    const masked = maskSensitiveUrl(
      "https://example.com/path?q=halo&api_key=rahasia&token=abc#access_token=zzz"
    );
    expect(masked).toBe(
      "https://example.com/path?q=halo&api_key=[REDACTED]&token=[REDACTED]#access_token=[REDACTED]"
    );
  });
});

describe("clientRawRequest tidak membawa header override setelah sesi dibuat", () => {
  it("header override dihapus dari objek header mutable dan body log memakai body bermask", () => {
    const override = createYurShieldOverride({ now: Date.now(), reason: "uji" });
    const clientRawRequest = {
      endpoint: "/v1/chat/completions",
      headers: {
        "X-YurRouter-YurShield-Override": override.token,
        authorization: "Bearer sk-x",
      },
      body: { model: "gpt-4o", messages: [{ role: "user", content: "budi@mail.com" }] },
    };
    const body = {
      model: "gpt-4o",
      messages: [{ role: "user", content: "budi@mail.com" }],
    };
    const session = createYurShieldChatSession({
      body,
      clientRawRequest,
      settings: { yurshieldEnabled: true },
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    expect(session.overrideToken).toBe(override.token);
    expect(
      Object.keys(clientRawRequest.headers).some(
        (k) => k.toLowerCase() === "x-yurrouter-yurshield-override"
      )
    ).toBe(false);
    expect(clientRawRequest.headers.authorization).toBe("Bearer sk-x");

    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-upstream-123", id: "conn-1" },
    });
    expect(attempt.clientRawRequest).not.toBe(clientRawRequest);
    expect(JSON.stringify(attempt.clientRawRequest.body)).not.toContain("budi@mail.com");
    expect(JSON.stringify(attempt.clientRawRequest.body)).toContain(`[YS:${NONCE}:EMAIL:1]`);
    expect(
      Object.keys(attempt.clientRawRequest.headers).some(
        (k) => k.toLowerCase() === "x-yurrouter-yurshield-override"
      )
    ).toBe(false);
    expect(attempt.clientRawRequest.headers.authorization).toBe("Bearer sk-x");
  });
});

describe("audit tidak membocorkan prompt/secret", () => {
  it("audit sesi chat hanya metadata dan field skema tertutup", () => {
    const secret = "sk-ant-abcdefghijklmnop";
    const prompt = "RAHASIA: hubungi budi@mail.com dengan key " + secret;
    const body = { model: "gpt-4o", messages: [{ role: "user", content: prompt }] };
    const session = createYurShieldChatSession({
      body,
      settings: { yurshieldEnabled: true },
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-upstream-123", id: "conn-1" },
    });
    const audit = attempt.attempt.audit;
    expect(Object.keys(audit).sort()).toEqual([...YURSHIELD_AUDIT_FIELDS].sort());
    expect(audit).toMatchObject({
      decision: DECISIONS.BLOCKED,
      reasonCode: REASON_CODES.BLOCKED_CREDENTIAL,
      canaryEcho: null,
      minimization: "off",
      connectionIdHash: hashConnectionId("conn-1"),
    });
    const serialized = JSON.stringify(audit);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain("budi@mail.com");
    expect(serialized).not.toContain("RAHASIA");
    expect(serialized).not.toContain("conn-1");
  });

  it("audit non-chat tercatat di ring dengan field yang sama", () => {
    guardYurShieldNonChat({
      body: { query: "budi@mail.com" },
      providerId: "openai",
      model: "openai/embeddings",
      connectionId: "conn-9",
      settings: { yurshieldEnabled: true },
      source: "embeddings",
      now: NOW,
    });
    const ring = getYurShieldAuditRing();
    expect(ring).toHaveLength(1);
    expect(Object.keys(ring[0]).sort()).toEqual([...YURSHIELD_AUDIT_FIELDS].sort());
    expect(ring[0]).toMatchObject({
      providerId: "openai",
      model: "openai/embeddings",
      connectionIdHash: hashConnectionId("conn-9"),
      decision: DECISIONS.MASKED,
      reasonCode: REASON_CODES.MASKED,
      canaryEcho: null,
      minimization: "off",
    });
    expect(JSON.stringify(ring[0])).not.toContain("budi@mail.com");
    expect(JSON.stringify(ring[0])).not.toContain("conn-9");
  });
});
