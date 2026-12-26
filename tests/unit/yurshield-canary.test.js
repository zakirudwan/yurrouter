// YurShield Batch 3 — prompt canary: derivasi, rotasi, injeksi, deteksi echo.
import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  YURSHIELD_CANARY_PREFIX,
  YURSHIELD_CANARY_ID_HEX_LENGTH,
  YURSHIELD_CANARY_SECRET_ENV_ORDER,
  resolveCanarySecret,
  hashCanaryKeyMaterial,
  canaryRotationBucket,
  deriveYurShieldCanaryId,
  canaryMarker,
  injectCanaryIntoBody,
  detectCanaryEcho,
  resetCanaryProcessSecretForTest,
} from "../../src/lib/yur/yurshield/canary.js";
import {
  YURSHIELD_CANARY_ROTATION_DAYS,
} from "../../src/lib/yur/yurshield/settings.js";
import {
  createYurShieldChatSession,
  evaluateYurShieldAttempt,
  finalizeYurShieldAttemptAudit,
} from "../../src/lib/yur/yurshield/integration.js";
import {
  clearYurShieldAuditForTest,
} from "../../src/lib/yur/yurshield/audit.js";

const NONCE = "aabbccddeeff00112233445566778899";
const NOW = 1_700_000_000_000;

const cleanBody = () => ({
  model: "gpt-4o",
  messages: [{ role: "user", content: "Halo, tolong jelaskan Dijkstra." }],
});

beforeEach(() => {
  clearYurShieldAuditForTest();
  resetCanaryProcessSecretForTest();
  vi.unstubAllEnvs();
});

describe("precedence secret canary", () => {
  it("urutan env tetap: YURSHIELD_CANARY_SECRET → API_KEY_SECRET → JWT_SECRET", () => {
    expect(YURSHIELD_CANARY_SECRET_ENV_ORDER).toEqual([
      "YURSHIELD_CANARY_SECRET",
      "API_KEY_SECRET",
      "JWT_SECRET",
    ]);
    const env = {
      YURSHIELD_CANARY_SECRET: "  canary-secret  ",
      API_KEY_SECRET: "api-secret",
      JWT_SECRET: "jwt-secret",
    };
    expect(resolveCanarySecret(env)).toBe("canary-secret");
    expect(resolveCanarySecret({ API_KEY_SECRET: "api-secret", JWT_SECRET: "jwt-secret" }))
      .toBe("api-secret");
    expect(resolveCanarySecret({ JWT_SECRET: "jwt-secret" })).toBe("jwt-secret");
  });

  it("nilai kosong/spasi dilewati ke kandidat berikutnya", () => {
    const env = {
      YURSHIELD_CANARY_SECRET: "   ",
      API_KEY_SECRET: "",
      JWT_SECRET: "jwt-secret",
    };
    expect(resolveCanarySecret(env)).toBe("jwt-secret");
  });

  it("tanpa env → secret acak per-proses, tidak pernah kosong, stabil sampai reset", () => {
    const first = resolveCanarySecret({});
    expect(typeof first).toBe("string");
    expect(first.length).toBeGreaterThanOrEqual(32);
    expect(resolveCanarySecret({})).toBe(first);
    resetCanaryProcessSecretForTest();
    const second = resolveCanarySecret({});
    expect(second.length).toBeGreaterThanOrEqual(32);
    expect(second).not.toBe(first);
  });

  it("hashCanaryKeyMaterial satu arah: deterministik, 64 hex, tidak memuat key mentah", () => {
    const apiKey = "sk-ant-super-secret-raw-key-1234567890";
    const h1 = hashCanaryKeyMaterial(apiKey);
    const h2 = hashCanaryKeyMaterial(apiKey);
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).not.toContain(apiKey);
    expect(hashCanaryKeyMaterial("")).toMatch(/^[0-9a-f]{64}$/);
    expect(hashCanaryKeyMaterial("")) .not.toBe(h1);
  });
});

describe("rotasi canary 30 hari", () => {
  it("default rotasi 30 hari", () => {
    expect(YURSHIELD_CANARY_ROTATION_DAYS).toBe(30);
    const dayMs = 24 * 60 * 60 * 1000;
    const base = canaryRotationBucket(NOW);
    expect(canaryRotationBucket(NOW + dayMs)).toBe(base);
    expect(canaryRotationBucket(NOW + 30 * dayMs)).toBe(base + 1);
    expect(canaryRotationBucket(NOW, 7)).toBe(Math.floor(NOW / (7 * dayMs)));
  });

  it("ID berubah saat periode rotasi berganti, sama dalam periode yang sama", () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const opts = {
      secret: "s3cret",
      providerId: "openai",
      connectionId: "conn-1",
      apiKey: "sk-test-123",
    };
    const a = deriveYurShieldCanaryId({ ...opts, now: NOW });
    const b = deriveYurShieldCanaryId({ ...opts, now: NOW + dayMs });
    const c = deriveYurShieldCanaryId({ ...opts, now: NOW + 30 * dayMs });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("menerima rotationDays kustom dan menolak nilai tidak valid (fallback 30)", () => {
    const dayMs = 24 * 60 * 60 * 1000;
    expect(canaryRotationBucket(NOW, 1)).toBe(Math.floor(NOW / dayMs));
    expect(canaryRotationBucket(NOW, 0)).toBe(Math.floor(NOW / (30 * dayMs)));
    expect(canaryRotationBucket(NOW, -5)).toBe(Math.floor(NOW / (30 * dayMs)));
    expect(canaryRotationBucket(NOW, "x")).toBe(Math.floor(NOW / (30 * dayMs)));
  });
});

describe("derivasi ID canary", () => {
  it("format YRSC-<24 hex>, deterministik, sensitif provider/connection/apiKey", () => {
    const base = {
      secret: "rahasia",
      providerId: "openai",
      connectionId: "conn-1",
      apiKey: "sk-test-abcdefghijklmnop",
      now: NOW,
    };
    const id = deriveYurShieldCanaryId(base);
    expect(id).toMatch(new RegExp(`^${YURSHIELD_CANARY_PREFIX}[0-9a-f]{${YURSHIELD_CANARY_ID_HEX_LENGTH}}$`));
    expect(deriveYurShieldCanaryId(base)).toBe(id);
    expect(deriveYurShieldCanaryId({ ...base, providerId: "anthropic" })).not.toBe(id);
    expect(deriveYurShieldCanaryId({ ...base, connectionId: "conn-2" })).not.toBe(id);
    expect(deriveYurShieldCanaryId({ ...base, apiKey: "sk-test-other" })).not.toBe(id);
    expect(deriveYurShieldCanaryId({ ...base, secret: "lain" })).not.toBe(id);
  });

  it("API key mentah tidak pernah muncul di ID atau marker", () => {
    const apiKey = "sk-ant-rawkey-0987654321";
    const id = deriveYurShieldCanaryId({
      secret: "rahasia",
      providerId: "openai",
      connectionId: "conn-1",
      apiKey,
      now: NOW,
    });
    expect(id).not.toContain(apiKey);
    expect(id).not.toContain("rawkey");
    expect(canaryMarker(id)).not.toContain(apiKey);
  });

  it("memakai env saat secret tidak diberikan", () => {
    const id1 = deriveYurShieldCanaryId({
      env: { YURSHIELD_CANARY_SECRET: "env-a" },
      providerId: "openai",
      now: NOW,
    });
    const id2 = deriveYurShieldCanaryId({
      env: { YURSHIELD_CANARY_SECRET: "env-a" },
      providerId: "openai",
      now: NOW,
    });
    const id3 = deriveYurShieldCanaryId({
      env: { YURSHIELD_CANARY_SECRET: "env-b" },
      providerId: "openai",
      now: NOW,
    });
    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);
  });
});

describe("injectCanaryIntoBody", () => {
  it("menyisipkan marker ke system message yang ada tanpa memutasi body", () => {
    const body = {
      messages: [
        { role: "system", content: "Kamu asisten." },
        { role: "user", content: "Halo" },
      ],
    };
    const snapshot = JSON.stringify(body);
    const out = injectCanaryIntoBody(body, "YRSC-abcdef0123456789abcdef01");
    expect(JSON.stringify(body)).toBe(snapshot);
    expect(out).not.toBe(body);
    expect(out.messages[0].content).toContain("[yurshield-canary:YRSC-abcdef0123456789abcdef01]");
    expect(out.messages[0].content.startsWith("Kamu asisten.")).toBe(true);
    expect(out.messages[1]).toEqual(body.messages[1]);
  });

  it("membuat system message baru di depan bila tidak ada", () => {
    const body = { messages: [{ role: "user", content: "Halo" }] };
    const out = injectCanaryIntoBody(body, "YRSC-abcdef0123456789abcdef01");
    expect(out.messages[0]).toEqual({
      role: "system",
      content: "[yurshield-canary:YRSC-abcdef0123456789abcdef01]",
    });
    expect(body.messages).toHaveLength(1);
  });

  it("system message berupa array content ditambah part text", () => {
    const body = {
      messages: [
        { role: "developer", content: [{ type: "text", text: "Aturan" }] },
        { role: "user", content: "Halo" },
      ],
    };
    const out = injectCanaryIntoBody(body, "YRSC-abcdef0123456789abcdef01");
    expect(out.messages[0].content).toHaveLength(2);
    expect(out.messages[0].content[1]).toEqual({
      type: "text",
      text: "[yurshield-canary:YRSC-abcdef0123456789abcdef01]",
    });
  });

  it("mendukung Claude system string/array/object, Responses instructions, Gemini systemInstruction", () => {
    const id = "YRSC-abcdef0123456789abcdef01";
    const marker = `[yurshield-canary:${id}]`;

    const claudeString = injectCanaryIntoBody({ system: "Sys", messages: [] }, id);
    expect(claudeString.system).toBe(`Sys\n${marker}`);

    const claudeArray = injectCanaryIntoBody(
      { system: [{ type: "text", text: "Sys" }], messages: [] },
      id
    );
    expect(claudeArray.system).toEqual([
      { type: "text", text: "Sys" },
      { type: "text", text: marker },
    ]);

    const claudeObj = injectCanaryIntoBody({ system: { content: "Sys" } }, id);
    expect(claudeObj.system.content).toBe(`Sys\n${marker}`);

    const responses = injectCanaryIntoBody({ instructions: "Inst", input: "Hi" }, id);
    expect(responses.instructions).toBe(`Inst\n${marker}`);
    expect(responses.input).toBe("Hi");

    const gemini = injectCanaryIntoBody(
      { systemInstruction: { parts: [{ text: "Sys" }] }, contents: [] },
      id
    );
    expect(gemini.systemInstruction.parts).toHaveLength(2);
    expect(gemini.systemInstruction.parts[1]).toEqual({ text: marker });
  });

  it("body tanpa bentuk dikenal atau canary kosong dikembalikan apa adanya", () => {
    const body = { foo: "bar" };
    expect(injectCanaryIntoBody(body, "YRSC-abcdef0123456789abcdef01")).toBe(body);
    const chat = { messages: [{ role: "user", content: "Halo" }] };
    expect(injectCanaryIntoBody(chat, "")).toBe(chat);
    expect(injectCanaryIntoBody(null, "YRSC-abcdef0123456789abcdef01")).toBeNull();
    expect(injectCanaryIntoBody([{ role: "user" }], "YRSC-abcdef0123456789abcdef01"))
      .toEqual([{ role: "user" }]);
  });
});

describe("detectCanaryEcho", () => {
  it("mendeteksi ID yang muncul utuh di teks, termasuk lewat marker", () => {
    const id = "YRSC-abcdef0123456789abcdef01";
    expect(detectCanaryEcho("halo dunia", id)).toBe(false);
    expect(detectCanaryEcho(`jawaban [yurshield-canary:${id}] bocor`, id)).toBe(true);
    expect(detectCanaryEcho(id, id)).toBe(true);
    expect(detectCanaryEcho("", id)).toBe(false);
    expect(detectCanaryEcho("YRSC-abcdef0123456789abcdef01", "")).toBe(false);
    expect(detectCanaryEcho(null, id)).toBe(false);
  });
});

describe("integrasi canary di sesi chat", () => {
  it("OFF secara default: tidak ada marker di body dan canaryId null", () => {
    const body = cleanBody();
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
      credentials: { apiKey: "sk-test-123", id: "conn-1" },
    });
    expect(attempt.canaryId).toBeNull();
    expect(JSON.stringify(attempt.body)).not.toContain("YRSC-");
    expect(JSON.stringify(attempt.body)).not.toContain("yurshield-canary");
  });

  it("ON: marker disisipkan ke body terkirim dan canaryId dikembalikan (HMAC, bukan raw key)", () => {
    const body = cleanBody();
    const apiKey = "sk-ant-rawkey-1234567890";
    const session = createYurShieldChatSession({
      body,
      settings: { yurshieldEnabled: true, yurshieldCanaryInject: true },
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey, id: "conn-1" },
    });
    expect(attempt.canaryId).toMatch(/^YRSC-[0-9a-f]{24}$/);
    expect(attempt.body.messages[0].content).toContain(
      `[yurshield-canary:${attempt.canaryId}]`
    );
    expect(attempt.body.messages[0].content).not.toContain(apiKey);
    // Body sesi asli tidak dimutasi.
    expect(JSON.stringify(body)).not.toContain("YRSC-");
  });

  it("finalize non-stream: echo → canaryEcho true; tanpa echo → false; audit tidak memuat ID", async () => {
    const settings = { yurshieldEnabled: true, yurshieldCanaryInject: true };
    const body = cleanBody();
    const session = createYurShieldChatSession({
      body,
      settings,
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-test-123", id: "conn-1" },
    });
    const echoed = new Response(
      JSON.stringify({ choices: [{ message: { content: `bocor ${attempt.canaryId}` } }] }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
    await finalizeYurShieldAttemptAudit({ session, attempt, response: echoed });
    expect(attempt.audit).toMatchObject({ canaryEcho: true });
    expect(JSON.stringify(attempt.audit)).not.toContain(attempt.canaryId);
    expect(session.canaryEcho).toBe(true);

    // Percobaan kedua tanpa echo.
    const body2 = cleanBody();
    const session2 = createYurShieldChatSession({
      body: body2,
      settings,
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const attempt2 = evaluateYurShieldAttempt(session2, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-test-123", id: "conn-1" },
    });
    const clean = new Response(
      JSON.stringify({ choices: [{ message: { content: "jawaban bersih" } }] }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
    await finalizeYurShieldAttemptAudit({ session: session2, attempt: attempt2, response: clean });
    expect(attempt2.audit).toMatchObject({ canaryEcho: false });
    expect(session2.canaryEcho).toBe(false);
  });

  it("finalize stream SSE: memindai chunk terbelah, meneruskan isi apa adanya, echo tercatat", async () => {
    const settings = { yurshieldEnabled: true, yurshieldCanaryInject: true };
    const body = cleanBody();
    const session = createYurShieldChatSession({
      body,
      settings,
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-test-123", id: "conn-1" },
    });
    const id = attempt.canaryId;
    const split = Math.floor(id.length / 2);
    const encoder = new TextEncoder();
    const chunks = [
      `data: {"choices":[{"delta":{"content":"awal ${id.slice(0, split)}`,
      `${id.slice(split)} akhir"}}]}\n\n`,
      "data: [DONE]\n\n",
    ];
    const upstream = new Response(
      new ReadableStream({
        start(controller) {
          for (const c of chunks) controller.enqueue(encoder.encode(c));
          controller.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } }
    );
    const wrapped = await finalizeYurShieldAttemptAudit({
      session,
      attempt,
      response: upstream,
    });
    expect(wrapped).not.toBe(upstream);
    expect(wrapped.headers.get("content-type")).toBe("text/event-stream");
    const text = await wrapped.text();
    expect(text).toBe(chunks.join(""));
    expect(attempt.finalized).toBe(true);
    expect(attempt.audit).toMatchObject({ canaryEcho: true });
    expect(session.canaryEcho).toBe(true);
  });

  it("finalize stream SSE tanpa echo → canaryEcho false setelah stream habis", async () => {
    const settings = { yurshieldEnabled: true, yurshieldCanaryInject: true };
    const body = cleanBody();
    const session = createYurShieldChatSession({
      body,
      settings,
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-test-123", id: "conn-1" },
    });
    const upstream = new Response("data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
    const wrapped = await finalizeYurShieldAttemptAudit({
      session,
      attempt,
      response: upstream,
    });
    expect(await wrapped.text()).toContain("ok");
    expect(attempt.audit).toMatchObject({ canaryEcho: false });
    expect(session.canaryEcho).toBe(false);
  });

  it("finalize idempoten: percobaan yang sudah finalized tidak mencatat audit dua kali", async () => {
    const body = cleanBody();
    const session = createYurShieldChatSession({
      body,
      settings: { yurshieldEnabled: true, yurshieldCanaryInject: true },
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-test-123", id: "conn-1" },
    });
    const res = new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    await finalizeYurShieldAttemptAudit({ session, attempt, response: res });
    const firstAudit = attempt.audit;
    await finalizeYurShieldAttemptAudit({ session, attempt, response: res });
    expect(attempt.audit).toBe(firstAudit);
  });
});
