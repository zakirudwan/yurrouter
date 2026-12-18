/**
 * Fase 4 worker A — wiring pipeline chat (chatPipeline.js) dengan
 * upstream PALSU: dispatch stub menghitung panggilan dan mengembalikan
 * respons ala handleChatCore { success, status, error, response }.
 * Membuktikan perilaku gabungan breaker/cache/guardrails/fairshare/
 * RTK/Persona, bukan cuma unit modul Fase 3.
 */
import { describe, it, expect } from "vitest";
import { createChatPipeline, resolvePipelineConfig } from "../../src/lib/yur/chatPipeline.js";
import { createCircuitBreaker } from "../../src/lib/yur/circuitBreaker.js";
import { createResponseCache } from "../../src/lib/yur/responseCache.js";
import { createFairShare } from "../../src/lib/yur/fairshare.js";

const ALL_ON = {
  circuitBreaker: true, guardrails: true, responseCache: true,
  fairshare: true, rtk: true, persona: true,
};

function makePipeline({ flags = ALL_ON, breakerOpts, now } = {}) {
  const breakers = new Map();
  const pipeline = createChatPipeline({
    flags,
    cache: createResponseCache({ enabled: true }),
    fairshare: createFairShare({ enabled: true }),
    breakerForFn: (key) => {
      if (!breakers.has(key)) {
        breakers.set(key, createCircuitBreaker({ enabled: true, name: key, now, ...breakerOpts }));
      }
      return breakers.get(key);
    },
  });
  return { pipeline, breakers };
}

/** Upstream palsu: status dari antrean (terakhir diulang), catat body. */
function fakeUpstream(statuses, content = "halo") {
  const calls = [];
  const injections = [];
  const dispatch = async (body, promptInjection) => {
    calls.push(body);
    injections.push(promptInjection);
    const status = statuses[Math.min(calls.length - 1, statuses.length - 1)];
    const ok = status >= 200 && status < 300;
    return {
      success: ok,
      status,
      error: ok ? null : `upstream ${status}`,
      response: new Response(
        JSON.stringify(ok
          ? { choices: [{ message: { role: "assistant", content } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
          : { error: { message: `upstream ${status}` } }),
        { status, headers: { "Content-Type": "application/json" } },
      ),
    };
  };
  return { dispatch, calls, injections };
}

const bodyOf = (extra = {}) => ({
  model: "combo-a",
  temperature: 0,
  messages: [{ role: "user", content: "hai" }],
  ...extra,
});

const comboCfg = (pipeline) => ({ "combo-a": { pipeline } });

async function runOnce(pipeline, { body = bodyOf(), comboStrategies, settings, apiKey = "sk-key-1", targetKey = "prov/model-a", dispatch }) {
  const ctx = pipeline.begin({
    body, comboName: "combo-a", comboStrategies, settings, apiKey,
    stream: body.stream === true,
  });
  if (!ctx) return { ctx, result: await dispatch(body) };
  if (ctx.blocked) return { ctx, result: null };
  if (ctx.cacheHit) return { ctx, result: { success: true, status: 200, response: ctx.cachedResponse(), fromCache: true } };
  const result = await ctx.tryTarget({ targetKey, modelIds: ["combo-a"], body }, dispatch);
  const final = result.response ? await ctx.finish(result.response) : null;
  return { ctx, result, final };
}

describe("fase4 pipeline — flag OFF = perilaku lama", () => {
  it("semua flag mati: begin null walau combo config lengkap", async () => {
    const { pipeline } = makePipeline({ flags: {} });
    const up = fakeUpstream([200]);
    const body = bodyOf();
    const { ctx, result } = await runOnce(pipeline, {
      body,
      comboStrategies: comboCfg({ cache: true, rtk: true }),
      dispatch: up.dispatch,
    });
    expect(ctx).toBeNull();
    expect(result.success).toBe(true);
    expect(up.calls).toHaveLength(1);
    expect(up.calls[0]).toBe(body); // body tidak di-clone/diubah
  });

  it("config resolve: flag on tanpa opt-in combo = cache/rtk/persona/guardrails mati", () => {
    const cfg = resolvePipelineConfig({ comboName: "combo-a", comboStrategies: {}, flags: ALL_ON });
    expect(cfg.cache.active).toBe(false);
    expect(cfg.rtk.active).toBe(false);
    expect(cfg.persona.active).toBe(false);
    expect(cfg.guardrails.active).toBe(false);
    expect(cfg.circuitBreaker.active).toBe(true);
    expect(cfg.fairshare.active).toBe(true);
    expect(cfg.fairshare.mode).toBe("shadow");
  });
});

describe("fase4 pipeline — circuit breaker di tryTarget (single + combo)", () => {
  it("membuka setelah 5x 5xx beruntun; dispatch ke-6 tidak dipanggil", async () => {
    const { pipeline, breakers } = makePipeline();
    const up = fakeUpstream([500]);
    for (let i = 0; i < 5; i++) {
      const { result } = await runOnce(pipeline, { dispatch: up.dispatch });
      expect(result.status).toBe(500);
      expect(result.breakerBlocked).toBeUndefined();
    }
    expect(breakers.get("prov/model-a").state).toBe("OPEN");
    const { result } = await runOnce(pipeline, { dispatch: up.dispatch });
    expect(result.breakerBlocked).toBe(true);
    expect(result.status).toBe(503);
    expect(up.calls).toHaveLength(5); // upstream tidak dipanggil lagi
  });

  it("4xx klien (400/401/404/429) tidak pernah membuka breaker", async () => {
    const { pipeline, breakers } = makePipeline();
    const up = fakeUpstream([400, 401, 404, 429, 400, 401, 404, 429, 400, 429]);
    for (let i = 0; i < 10; i++) {
      const { result } = await runOnce(pipeline, { dispatch: up.dispatch });
      expect(result.breakerBlocked).toBeUndefined();
    }
    expect(up.calls).toHaveLength(10);
    expect(breakers.get("prov/model-a").state).toBe("CLOSED");
    expect(breakers.get("prov/model-a").status().failureCount).toBe(0);
  });

  it("timeout/network (dispatch throw) dihitung; abort client tidak", async () => {
    const { pipeline, breakers } = makePipeline({ breakerOpts: { failureThreshold: 2 } });
    const netFail = async () => { throw new Error("ECONNRESET"); };
    await expect(runOnce(pipeline, { dispatch: netFail })).rejects.toThrow("ECONNRESET");
    const abort = async () => { const e = new Error("aborted"); e.name = "AbortError"; throw e; };
    await expect(runOnce(pipeline, { dispatch: abort })).rejects.toThrow("aborted");
    expect(breakers.get("prov/model-a").status().failureCount).toBe(1);
    await expect(runOnce(pipeline, { dispatch: netFail })).rejects.toThrow("ECONNRESET");
    expect(breakers.get("prov/model-a").state).toBe("OPEN");
  });

  it("half-open: tepat satu probe; probe sukses menutup breaker", async () => {
    let t = 1_000_000;
    const { pipeline, breakers } = makePipeline({
      breakerOpts: { failureThreshold: 1, resetTimeoutMs: 30_000 },
      now: () => t,
    });
    const up = fakeUpstream([503, 200, 200]);
    await runOnce(pipeline, { dispatch: up.dispatch });
    expect(breakers.get("prov/model-a").state).toBe("OPEN");

    // Belum waktunya probe.
    const early = await runOnce(pipeline, { dispatch: up.dispatch });
    expect(early.result.breakerBlocked).toBe(true);
    expect(up.calls).toHaveLength(1);

    // Lewat resetTimeout: satu probe jalan, probe bersamaan kedua ditolak.
    t += 30_001;
    let release;
    const slowDispatch = (body) => new Promise((resolve) => {
      release = () => resolve({
        success: true, status: 200, error: null,
        response: new Response(JSON.stringify({ choices: [{ message: { content: "pulih" } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }),
      });
      up.calls.push(body);
    });
    const ctx1 = pipeline.begin({ body: bodyOf(), comboName: "combo-a", apiKey: "sk-1" });
    const probePromise = ctx1.tryTarget({ targetKey: "prov/model-a", body: bodyOf() }, slowDispatch);
    const ctx2 = pipeline.begin({ body: bodyOf(), comboName: "combo-a", apiKey: "sk-1" });
    const second = await ctx2.tryTarget({ targetKey: "prov/model-a", body: bodyOf() }, up.dispatch);
    expect(second.breakerBlocked).toBe(true);
    release();
    const probe = await probePromise;
    expect(probe.success).toBe(true);
    expect(breakers.get("prov/model-a").state).toBe("CLOSED");
  });

  it("combo: target pertama breaker-open, target kedua tetap dicoba (fungsi yang sama)", async () => {
    const { pipeline } = makePipeline({ breakerOpts: { failureThreshold: 1 } });
    const bad = fakeUpstream([500]);
    await runOnce(pipeline, { dispatch: bad.dispatch, targetKey: "prov/model-a" });
    // Simulasi loop combo: coba anggota 1 (blocked), lanjut anggota 2.
    const good = fakeUpstream([200]);
    const ctx = pipeline.begin({ body: bodyOf(), comboName: "combo-a", apiKey: "sk-1" });
    const first = await ctx.tryTarget({ targetKey: "prov/model-a", body: bodyOf() }, bad.dispatch);
    expect(first.breakerBlocked).toBe(true);
    const second = await ctx.tryTarget({ targetKey: "prov/model-b", body: bodyOf() }, good.dispatch);
    expect(second.success).toBe(true);
    expect(bad.calls).toHaveLength(1);
    expect(good.calls).toHaveLength(1);
  });
});

describe("fase4 pipeline — response cache per combo + per API key", () => {
  it("hit kedua kali tanpa dispatch; API key beda tidak hit", async () => {
    const { pipeline } = makePipeline();
    const up = fakeUpstream([200]);
    const strategies = comboCfg({ cache: true });

    const first = await runOnce(pipeline, { comboStrategies: strategies, dispatch: up.dispatch });
    expect(first.result.fromCache).toBeUndefined();
    expect(up.calls).toHaveLength(1);

    const second = await runOnce(pipeline, { comboStrategies: strategies, dispatch: up.dispatch });
    expect(second.result.fromCache).toBe(true);
    expect(second.result.response.headers.get("x-yur-cache")).toBe("hit");
    expect(await second.result.response.text()).toContain("halo");
    expect(up.calls).toHaveLength(1); // tanpa dispatch kedua

    const otherKey = await runOnce(pipeline, {
      comboStrategies: strategies, apiKey: "sk-key-2", dispatch: up.dispatch,
    });
    expect(otherKey.result.fromCache).toBeUndefined();
    expect(up.calls).toHaveLength(2); // key beda = miss, dispatch lagi
  });

  it("streaming dan respons non-2xx tidak disimpan", async () => {
    const { pipeline } = makePipeline();
    const strategies = comboCfg({ cache: true });

    const upStream = fakeUpstream([200]);
    const streamBody = bodyOf({ stream: true });
    await runOnce(pipeline, { body: streamBody, comboStrategies: strategies, dispatch: upStream.dispatch });
    const again = await runOnce(pipeline, { body: streamBody, comboStrategies: strategies, dispatch: upStream.dispatch });
    expect(again.result.fromCache).toBeUndefined();
    expect(upStream.calls).toHaveLength(2);

    const upErr = fakeUpstream([500, 200]);
    await runOnce(pipeline, { comboStrategies: strategies, dispatch: upErr.dispatch });
    const retry = await runOnce(pipeline, { comboStrategies: strategies, dispatch: upErr.dispatch });
    expect(retry.result.fromCache).toBeUndefined(); // 500 tidak ke-cache
    expect(upErr.calls).toHaveLength(2);
  });

  it("temperature non-deterministik tidak di-cache", async () => {
    const { pipeline } = makePipeline();
    const up = fakeUpstream([200]);
    const strategies = comboCfg({ cache: true });
    const body = bodyOf({ temperature: 0.7 });
    await runOnce(pipeline, { body, comboStrategies: strategies, dispatch: up.dispatch });
    const second = await runOnce(pipeline, { body, comboStrategies: strategies, dispatch: up.dispatch });
    expect(second.result.fromCache).toBeUndefined();
    expect(up.calls).toHaveLength(2);
  });
});

describe("fase4 pipeline — guardrails shadow vs enforce", () => {
  const inboundSchema = {
    type: "object",
    properties: { messages: { type: "array", minItems: 2 } },
    required: ["messages"],
  };
  const outboundSchema = {
    type: "object",
    properties: { choices: { type: "array", minItems: 2 } },
    required: ["choices"],
  };

  it("inbound shadow: pelanggaran dicatat, request tetap dispatch", async () => {
    const { pipeline } = makePipeline();
    const up = fakeUpstream([200]);
    const { ctx, result } = await runOnce(pipeline, {
      comboStrategies: comboCfg({ guardrails: { mode: "shadow", inboundSchema } }),
      dispatch: up.dispatch,
    });
    expect(ctx.blocked).toBeNull();
    expect(result.success).toBe(true);
    expect(up.calls).toHaveLength(1);
    expect(ctx.events.some((e) => e.type === "guardrails.inbound" && e.mode === "shadow")).toBe(true);
  });

  it("inbound enforce: diblokir 400 sebelum dispatch", async () => {
    const { pipeline } = makePipeline();
    const up = fakeUpstream([200]);
    const { ctx, result } = await runOnce(pipeline, {
      comboStrategies: comboCfg({ guardrails: { mode: "enforce", inboundSchema } }),
      dispatch: up.dispatch,
    });
    expect(ctx.blocked.status).toBe(400);
    expect(result).toBeNull();
    expect(up.calls).toHaveLength(0);
  });

  it("outbound shadow lolos; enforce mengganti respons jadi 502 dan tidak masuk cache", async () => {
    const shadowPipe = makePipeline().pipeline;
    const up1 = fakeUpstream([200]);
    const shadow = await runOnce(shadowPipe, {
      comboStrategies: comboCfg({ guardrails: { mode: "shadow", outboundSchema } }),
      dispatch: up1.dispatch,
    });
    expect(shadow.final.status).toBe(200);

    const { pipeline } = makePipeline();
    const up2 = fakeUpstream([200]);
    const strategies = comboCfg({
      guardrails: { mode: "enforce", outboundSchema },
      cache: true,
    });
    const enforced = await runOnce(pipeline, { comboStrategies: strategies, dispatch: up2.dispatch });
    expect(enforced.final.status).toBe(502);
    // Respons yang melanggar tidak disimpan: request sama dispatch lagi.
    const again = await runOnce(pipeline, { comboStrategies: strategies, dispatch: up2.dispatch });
    expect(again.result.fromCache).toBeUndefined();
    expect(up2.calls).toHaveLength(2);
  });
});

describe("fase4 pipeline — fairshare per API key", () => {
  it("shadow: share melewati limit tetap dispatch (tidak menolak)", async () => {
    const { pipeline } = makePipeline();
    const up = fakeUpstream([200]);
    const settings = { fairshare: { mode: "shadow", limitTokensPerWindow: 1 } };
    // Request pertama mengkredit usage 15 token > limit 1.
    const first = await runOnce(pipeline, { settings, dispatch: up.dispatch });
    expect(first.result.success).toBe(true);
    const second = await runOnce(pipeline, { settings, dispatch: up.dispatch });
    expect(second.ctx.blocked).toBeNull();
    expect(second.result.success).toBe(true);
    expect(up.calls).toHaveLength(2);
    const check = second.ctx.events.find((e) => e.type === "fairshare.check");
    expect(check.allowed).toBe(false); // terdeteksi, tapi shadow
    expect(check.mode).toBe("shadow");
  });

  it("enforce: share melewati limit ditolak 429 sebelum dispatch; key lain lolos", async () => {
    const { pipeline } = makePipeline();
    const up = fakeUpstream([200]);
    // Limit 20: request pertama lolos (estimasi ~10), usage 15 dikredit,
    // request kedua 15+estimasi > 20 → ditolak.
    const settings = { fairshare: { mode: "enforce", limitTokensPerWindow: 20 } };
    await runOnce(pipeline, { settings, dispatch: up.dispatch });
    const blocked = await runOnce(pipeline, { settings, dispatch: up.dispatch });
    expect(blocked.ctx.blocked.status).toBe(429);
    expect(blocked.ctx.blocked.source).toBe("fairshare");
    expect(up.calls).toHaveLength(1);
    const otherKey = await runOnce(pipeline, { settings, apiKey: "sk-lain", dispatch: up.dispatch });
    expect(otherKey.ctx.blocked).toBeNull();
    expect(up.calls).toHaveLength(2);
  });
});

describe("fase4 pipeline — RTK lalu Persona hanya saat flag + combo on", () => {
  const longToolLog = Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n");
  const toolBody = () => ({
    model: "combo-a",
    temperature: 0,
    messages: [
      { role: "user", content: "cek log" },
      { role: "assistant", content: null, tool_calls: [{ id: "1", function: { name: "bash", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "1", content: longToolLog },
    ],
  });
  const personaCfg = {
    presets: [{ id: "p1", prompt: "PERSONA-PROMPT", keywords: ["model-a"] }],
  };

  it("flag on, combo off: body utuh tanpa kompresi/persona", async () => {
    const { pipeline } = makePipeline();
    const up = fakeUpstream([200]);
    const body = toolBody();
    await runOnce(pipeline, { body, comboStrategies: comboCfg({}), dispatch: up.dispatch });
    expect(up.calls[0]).toBe(body);
    expect(up.calls[0].messages[2].content).toBe(longToolLog);
  });

  it("combo on, flag off: body utuh", async () => {
    const { pipeline } = makePipeline({ flags: { circuitBreaker: true } });
    const up = fakeUpstream([200]);
    const body = toolBody();
    await runOnce(pipeline, {
      body,
      comboStrategies: comboCfg({ rtk: { maxLines: 10 }, persona: personaCfg }),
      dispatch: up.dispatch,
    });
    expect(up.calls[0].messages).toHaveLength(3);
    expect(up.calls[0].messages[2].content).toBe(longToolLog);
  });

  it("flag + combo on: tool output terkompres DAN persona tersisip di depan; body asli tidak dimutasi", async () => {
    const { pipeline } = makePipeline();
    const up = fakeUpstream([200]);
    const body = toolBody();
    const { ctx } = await runOnce(pipeline, {
      body,
      comboStrategies: comboCfg({ rtk: { maxLines: 10 }, persona: personaCfg }),
      dispatch: up.dispatch,
    });
    const sent = up.calls[0];
    // Kontrak promptInjection: persona TIDAK disisipkan ke body di
    // pipeline; ia diteruskan ke dispatch (chatCore yang menyisipkan
    // wire-aware). Body tetap 3 pesan tanpa system persona.
    expect(sent.messages).toHaveLength(3);
    expect(sent.messages.some((m) => m.content === "PERSONA-PROMPT")).toBe(false);
    expect(up.injections[0].prepend.map((x) => x.text)).toEqual(["PERSONA-PROMPT"]);
    expect(up.injections[0].scopes).toEqual(["combo"]);
    const toolMsg = sent.messages.find((m) => m.role === "tool");
    expect(toolMsg.content).toContain("truncated by");
    expect(toolMsg.content.length).toBeLessThan(longToolLog.length);
    // Body request asli tidak berubah (transform dari clone per target).
    expect(body.messages).toHaveLength(3);
    expect(body.messages[2].content).toBe(longToolLog);
    expect(ctx.events.map((e) => e.type)).toContain("rtk.applied");
    expect(ctx.events.map((e) => e.type)).toContain("persona.applied");
  });

  it("percobaan target kedua tidak mengompres/menyisipkan dua kali", async () => {
    const { pipeline } = makePipeline();
    const up = fakeUpstream([500, 200]);
    const body = toolBody();
    const ctx = pipeline.begin({
      body, comboName: "combo-a", apiKey: "sk-1",
      comboStrategies: comboCfg({ rtk: { maxLines: 10 }, persona: personaCfg }),
    });
    await ctx.tryTarget({ targetKey: "prov/model-a", body }, up.dispatch);
    await ctx.tryTarget({ targetKey: "prov/model-a", body }, up.dispatch);
    for (const [i, sent] of up.calls.entries()) {
      // promptInjection tepat satu per percobaan (tidak dobel), body
      // tidak pernah memuat persona, RTK tidak kompresi dua kali.
      expect(up.injections[i].prepend.map((x) => x.text)).toEqual(["PERSONA-PROMPT"]);
      expect(sent.messages.filter((m) => m.content === "PERSONA-PROMPT")).toHaveLength(0);
      expect(sent.messages.find((m) => m.role === "tool").content).toContain("truncated by");
    }
    expect(up.calls[0].messages.find((m) => m.role === "tool").content)
      .toBe(up.calls[1].messages.find((m) => m.role === "tool").content);
  });
});
