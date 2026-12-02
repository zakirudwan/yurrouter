/**
 * Wiring 2 Des 2026 — TLS stealth wreq-js (transport upstream),
 * GCF + Web Executors (chatPipeline). Persona sudah ter-wire sejak
 * Fase 4 (tests/unit/fase4-pipeline-wiring.test.js).
 * Semua flag default OFF: OFF = perilaku lama persis.
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  stealthFetch,
  wreqProfileFor,
  resetStealthSessionsForTests,
} from "../../src/lib/yur/tlsStealth.js";
import { isTlsStealthEnvEnabled } from "../../open-sse/utils/proxyFetch.js";
import { createChatPipeline, resolvePipelineConfig } from "../../src/lib/yur/chatPipeline.js";
import { WebExecutorPool } from "../../src/lib/yur/webExecutors.js";
import { GCF_PROFILE_LINE } from "../../src/lib/yur/gcf.js";

const okResponse = (text = "fallback") => new Response(text, { status: 200 });

function fakeWreq({ failFetch = false } = {}) {
  const calls = { createSession: [], fetch: [] };
  const loadWreq = async () => ({
    createSession: async (opts) => {
      calls.createSession.push(opts);
      return {
        fetch: async (url, options) => {
          calls.fetch.push({ url, options });
          if (failFetch) throw new Error("wreq boom");
          return {
            status: 201,
            statusText: "Created",
            headers: new Headers({ "content-type": "application/json" }),
            body: new Response(JSON.stringify({ via: "wreq" })).body,
          };
        },
        close: () => {},
      };
    },
  });
  return { calls, loadWreq };
}

describe("tls stealth wreq-js wiring", () => {
  beforeEach(() => resetStealthSessionsForTests());

  it("profil katalog -> profil wreq", () => {
    expect(wreqProfileFor("chrome_146/linux")).toEqual({ browser: "chrome_146", os: "linux" });
    expect(wreqProfileFor("firefox_151/macos")).toEqual({ browser: "firefox_151", os: "macos" });
    expect(wreqProfileFor("tidak-ada")).toBeNull();
  });

  it("env flag default OFF, nilai dikenal saja yang menyalakan", () => {
    expect(isTlsStealthEnvEnabled({})).toBe(false);
    expect(isTlsStealthEnvEnabled({ YUR_FEATURE_TLS_STEALTH: "1" })).toBe(true);
    expect(isTlsStealthEnvEnabled({ NEXT_PUBLIC_YUR_FEATURE_TLS_STEALTH: "off" })).toBe(false);
    expect(isTlsStealthEnvEnabled({ YUR_FEATURE_TLS_STEALTH: "mungkin" })).toBe(false);
  });

  it("flag OFF: fallback apa adanya, wreq tidak dimuat", async () => {
    let loaded = false;
    const seen = [];
    const res = await stealthFetch("https://api.example.com/v1", { method: "POST", body: "{}" }, {
      env: {},
      storage: null,
      loadWreq: async () => { loaded = true; throw new Error("x"); },
      fallbackFetch: async (u, i) => { seen.push([u, i]); return okResponse(); },
    });
    expect(await res.text()).toBe("fallback");
    expect(loaded).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it("flag ON + wreq ada: sesi profil+proxy, UA ditambah tanpa menimpa pemanggil", async () => {
    const { calls, loadWreq } = fakeWreq();
    const transports = [];
    const res = await stealthFetch("https://api.example.com/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "pemanggil/1.0" },
      body: "{}",
    }, {
      enabled: true,
      proxyUrl: "http://proxy.example:8080",
      loadWreq,
      fallbackFetch: async () => { throw new Error("fallback tidak boleh dipanggil"); },
      onTransport: (t, r) => transports.push([t, r]),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ via: "wreq" });
    expect(calls.createSession).toEqual([
      { browser: "chrome_146", os: "linux", proxy: "http://proxy.example:8080" },
    ]);
    const sent = calls.fetch[0].options;
    expect(sent.headers["User-Agent"]).toBe("pemanggil/1.0");
    expect(sent.headers["sec-ch-ua"]).toContain("146");
    expect(sent.body).toBe("{}");
    expect(transports).toEqual([["wreq-js", "chrome_146/linux"]]);
  });

  it("flag ON + modul absen: fallback sekali", async () => {
    let fallbackCalls = 0;
    const res = await stealthFetch("https://api.example.com/", {}, {
      enabled: true,
      loadWreq: async () => { throw new Error("Cannot find package 'wreq-js'"); },
      fallbackFetch: async () => { fallbackCalls += 1; return okResponse(); },
    });
    expect(res.status).toBe(200);
    expect(fallbackCalls).toBe(1);
  });

  it("flag ON + request wreq gagal: fallback sekali (body replay-safe)", async () => {
    const { loadWreq } = fakeWreq({ failFetch: true });
    let fallbackCalls = 0;
    const res = await stealthFetch("https://api.example.com/", { method: "POST", body: "{}" }, {
      enabled: true,
      loadWreq,
      fallbackFetch: async () => { fallbackCalls += 1; return okResponse(); },
    });
    expect(res.status).toBe(200);
    expect(fallbackCalls).toBe(1);
  });

  it("body stream / non-https: langsung fallback, wreq tidak disentuh", async () => {
    let loaded = false;
    const loadWreq = async () => { loaded = true; throw new Error("x"); };
    const stream = new ReadableStream({ start(c) { c.close(); } });
    await stealthFetch("https://api.example.com/", { method: "POST", body: stream }, {
      enabled: true, loadWreq, fallbackFetch: async () => okResponse(),
    });
    await stealthFetch("http://127.0.0.1:20129/", {}, {
      enabled: true, loadWreq, fallbackFetch: async () => okResponse(),
    });
    expect(loaded).toBe(false);
  });

  it("abort client: throw, tidak fallback", async () => {
    const { loadWreq } = fakeWreq({ failFetch: true });
    const controller = new AbortController();
    let fallbackCalls = 0;
    const promise = stealthFetch("https://api.example.com/", {
      method: "POST", body: "{}", signal: controller.signal,
    }, {
      enabled: true,
      loadWreq,
      fallbackFetch: async () => { fallbackCalls += 1; return okResponse(); },
    });
    controller.abort();
    await expect(promise).rejects.toThrow();
    expect(fallbackCalls).toBe(0);
  });
});

// ── Pipeline: GCF + Web Executors ─────────────────────────────────────

const tabular = JSON.stringify([
  { id: 1, nama: "alpha", skor: 10 },
  { id: 2, nama: "beta", skor: 20 },
  { id: 3, nama: "gamma", skor: 30 },
  { id: 4, nama: "delta", skor: 40 },
]);

const bodyWithTool = () => ({
  model: "combo-a",
  messages: [
    { role: "user", content: "ringkas" },
    { role: "tool", tool_call_id: "t1", content: tabular },
  ],
});

const okDispatch = (calls) => async (body) => {
  calls.push(body);
  return {
    success: true,
    status: 200,
    response: new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
      status: 200, headers: { "Content-Type": "application/json" },
    }),
  };
};

describe("pipeline GCF wiring", () => {
  it("config: butuh flag DAN opt-in combo", () => {
    const combo = { "combo-a": { pipeline: { gcf: true, webExecutors: true } } };
    const off = resolvePipelineConfig({ comboName: "combo-a", comboStrategies: combo, flags: {} });
    expect(off.gcf.active).toBe(false);
    expect(off.webExecutors.active).toBe(false);
    expect(off.anyActive).toBe(false);
    const on = resolvePipelineConfig({
      comboName: "combo-a", comboStrategies: combo, flags: { gcf: true, webExecutors: true },
    });
    expect(on.gcf.active).toBe(true);
    expect(on.webExecutors.active).toBe(true);
    const noOptIn = resolvePipelineConfig({
      comboName: "combo-a", comboStrategies: {}, flags: { gcf: true, webExecutors: true },
    });
    expect(noOptIn.gcf.active).toBe(false);
    expect(noOptIn.webExecutors.active).toBe(false);
  });

  it("flag+combo ON: tool-output tabular jadi GCF, body asli utuh", async () => {
    const pipeline = createChatPipeline({ flags: { gcf: true } });
    const body = bodyWithTool();
    const ctx = pipeline.begin({
      body,
      comboName: "combo-a",
      comboStrategies: { "combo-a": { pipeline: { gcf: true } } },
      apiKey: "sk-1",
    });
    expect(ctx).not.toBeNull();
    const calls = [];
    const result = await ctx.tryTarget({ targetKey: "prov/model-a", body }, okDispatch(calls));
    expect(result.success).toBe(true);
    const sentTool = calls[0].messages.find((m) => m.role === "tool");
    expect(sentTool.content.startsWith(GCF_PROFILE_LINE)).toBe(true);
    expect(sentTool.content.length).toBeLessThan(tabular.length);
    expect(body.messages[1].content).toBe(tabular);
    expect(ctx.events.map((e) => e.type)).toContain("gcf.applied");
  });

  it("flag OFF: begin null (perilaku lama)", () => {
    const pipeline = createChatPipeline({ flags: {} });
    const ctx = pipeline.begin({
      body: bodyWithTool(),
      comboName: "combo-a",
      comboStrategies: { "combo-a": { pipeline: { gcf: true, webExecutors: true } } },
      apiKey: "sk-1",
    });
    expect(ctx).toBeNull();
  });
});

describe("pipeline Web Executors wiring", () => {
  it("slot diambil sebelum dispatch dan dilepas sesudahnya", async () => {
    const pool = new WebExecutorPool({ enabled: true, maxSessions: 2 });
    const pipeline = createChatPipeline({
      flags: { webExecutors: true },
      webExecutorPool: pool,
    });
    const body = bodyWithTool();
    const ctx = pipeline.begin({
      body,
      comboName: "combo-a",
      comboStrategies: { "combo-a": { pipeline: { webExecutors: { accountId: "akun-1" } } } },
      apiKey: "sk-1",
    });
    let inUseDuring = null;
    const result = await ctx.tryTarget({ targetKey: "grok-web/model-a", body }, async () => {
      inUseDuring = pool.snapshot("grok-web").sessions[0]?.inUse;
      return { success: true, status: 200, response: okResponse("{}") };
    });
    expect(result.success).toBe(true);
    expect(inUseDuring).toBe(1);
    expect(pool.snapshot("grok-web").sessions[0]?.inUse).toBe(0);
    expect(ctx.events.map((e) => e.type)).toContain("webexec.acquired");
    expect(ctx.events.map((e) => e.type)).toContain("webexec.released");
  });

  it("pool penuh: 503 webExecutorBlocked, dispatch tidak dipanggil", async () => {
    const pool = new WebExecutorPool({ enabled: true, maxSessions: 1 });
    const held = pool.acquire("grok-web", "akun-lain");
    expect(held.ok).toBe(true);
    const pipeline = createChatPipeline({
      flags: { webExecutors: true },
      webExecutorPool: pool,
    });
    const body = bodyWithTool();
    const ctx = pipeline.begin({
      body,
      comboName: "combo-a",
      comboStrategies: { "combo-a": { pipeline: { webExecutors: true } } },
      apiKey: "sk-1",
    });
    let dispatched = false;
    const result = await ctx.tryTarget({ targetKey: "grok-web/model-a", body }, async () => {
      dispatched = true;
      return { success: true, status: 200, response: okResponse("{}") };
    });
    expect(dispatched).toBe(false);
    expect(result.status).toBe(503);
    expect(result.webExecutorBlocked).toBe(true);
    pool.release(held.slot);
  });

  it("dispatch throw: slot tetap dilepas", async () => {
    const pool = new WebExecutorPool({ enabled: true });
    const pipeline = createChatPipeline({
      flags: { webExecutors: true },
      webExecutorPool: pool,
    });
    const body = bodyWithTool();
    const ctx = pipeline.begin({
      body,
      comboName: "combo-a",
      comboStrategies: { "combo-a": { pipeline: { webExecutors: true } } },
      apiKey: "sk-1",
    });
    await expect(ctx.tryTarget({ targetKey: "grok-web/model-a", body }, async () => {
      throw new Error("upstream mati");
    })).rejects.toThrow("upstream mati");
    expect(pool.snapshot("grok-web").sessions[0]?.inUse).toBe(0);
  });
});
