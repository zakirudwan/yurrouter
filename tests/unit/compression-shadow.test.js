/**
 * U1 kompresi shadow (21 Des 2026): pengukuran bayangan 4 stage saver
 * (rtk/headroom/injections/pxpipe) + gate join ke usage. Flag default
 * OFF; OFF = perilaku identik, nol snapshot/event. Nol klaim hemat:
 * event hanya estimasi chars/4, ground truth tetap usage provider.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import "../translator/registerAll.js";

const { executeMock, saveRequestUsageMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
  saveRequestUsageMock: vi.fn(async () => {}),
}));

vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: () => ({ noAuth: true, execute: executeMock }),
}));

vi.mock("../../open-sse/utils/requestLogger.js", () => ({
  createRequestLogger: async () => ({
    logClientRawRequest: vi.fn(), logRawRequest: vi.fn(),
    logTargetRequest: vi.fn(), logProviderResponse: vi.fn(),
    logConvertedResponse: vi.fn(), logError: vi.fn(),
  }),
}));

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: saveRequestUsageMock,
}));
import {
  estTokensChars4V1,
  buildCompressionShadowEvent,
  COMPRESSION_SHADOW_ESTIMATOR,
} from "../../open-sse/rtk/compressionShadow.js";

describe("estTokensChars4V1", () => {
  it("ceil(chars/4), 0 -> 0, input rusak -> 0", () => {
    expect(estTokensChars4V1(0)).toBe(0);
    expect(estTokensChars4V1(1)).toBe(1);
    expect(estTokensChars4V1(4)).toBe(1);
    expect(estTokensChars4V1(5)).toBe(2);
    expect(estTokensChars4V1(4000)).toBe(1000);
    expect(estTokensChars4V1(-8)).toBe(0);
    expect(estTokensChars4V1(null)).toBe(0);
    expect(estTokensChars4V1(undefined)).toBe(0);
    expect(estTokensChars4V1(NaN)).toBe(0);
  });
});

// Contoh hand-derived:
// baseline 4000ch=1000tok -> rtk 3200=800 (gross 200)
// -> headroom 3000=750 (gross 50) -> injections 3400=850 (overhead 100)
// -> pxpipe applied, body 9000ch base64 tapi tokensAfterEst summary 726
//    (gross 124). Total gross 374, overhead 100, net 274, pct 27.4.
function exampleInput(extra = {}) {
  return {
    requestId: "req-1",
    attemptSeq: 1,
    provider: "openai",
    model: "gpt-4o",
    format: "openai",
    ts: 1766275200000,
    snapshots: {
      baselineChars: 4000,
      afterRtkChars: 3200,
      afterHeadroomChars: 3000,
      afterInjectionsChars: 3400,
      afterPxpipeChars: 9000,
    },
    applied: { rtk: true, headroom: true, injections: true, pxpipe: true },
    pxpipeSummary: {
      applied: true, reason: "applied", originalChars: 3400,
      compressedBodyChars: 9000, imagedChars: 2400, imageCount: 2,
      tokensBeforeEst: 850, tokensAfterEst: 726,
    },
    ...extra,
  };
}

describe("buildCompressionShadowEvent", () => {
  it("contoh hand-derived: gross/overhead/net signed + rekonsiliasi", () => {
    const ev = buildCompressionShadowEvent(exampleInput());
    expect(ev.estimator).toBe(COMPRESSION_SHADOW_ESTIMATOR);
    expect(ev.requestId).toBe("req-1");
    expect(ev.attemptSeq).toBe(1);
    expect(ev.baselineChars).toBe(4000);
    expect(ev.baselineTokensEst).toBe(1000);
    expect(ev.stages.rtk).toMatchObject({
      applied: true, charsBefore: 4000, charsAfter: 3200,
      tokensBeforeEst: 1000, tokensAfterEst: 800,
      grossSavedTokensEst: 200, overheadTokensEst: 0, netSavedTokensEst: 200,
      charAggregate: true,
    });
    expect(ev.stages.headroom.netSavedTokensEst).toBe(50);
    // Injeksi = overhead, bukan hemat: net negatif per stage, tanpa clamp.
    expect(ev.stages.injections).toMatchObject({
      grossSavedTokensEst: 0, overheadTokensEst: 100, netSavedTokensEst: -100,
    });
    // Pxpipe: char membengkak (base64) tapi token dari summary.
    expect(ev.stages.pxpipe).toMatchObject({
      applied: true, charsBefore: 3400, charsAfter: 9000,
      tokensBeforeEst: 850, tokensAfterEst: 726,
      grossSavedTokensEst: 124, overheadTokensEst: 0, netSavedTokensEst: 124,
      charAggregate: false, imageCount: 2,
    });
    expect(ev.grossSavedTokensEst).toBe(374);
    expect(ev.overheadTokensEst).toBe(100);
    expect(ev.netSavedTokensEst).toBe(274);
    expect(ev.finalTokensEst).toBe(726);
    expect(ev.netSavedPct).toBe(27.4);
    // Rekonsiliasi: baseline - final = net = gross - overhead = sum stage net.
    expect(ev.baselineTokensEst - ev.finalTokensEst).toBe(ev.netSavedTokensEst);
    expect(ev.grossSavedTokensEst - ev.overheadTokensEst).toBe(ev.netSavedTokensEst);
    const stageNetSum = Object.values(ev.stages)
      .reduce((a, s) => a + s.netSavedTokensEst, 0);
    expect(stageNetSum).toBe(ev.netSavedTokensEst);
  });

  it("pxpipe rugi: net negatif, tidak di-clamp ke 0", () => {
    const ev = buildCompressionShadowEvent({
      requestId: "req-2", attemptSeq: 1, provider: "anthropic",
      model: "claude", format: "claude", ts: 1,
      snapshots: {
        baselineChars: 400, afterRtkChars: 400, afterHeadroomChars: 400,
        afterInjectionsChars: 400, afterPxpipeChars: 5000,
      },
      applied: { rtk: false, headroom: false, injections: false, pxpipe: true },
      pxpipeSummary: {
        applied: true, reason: "applied", originalChars: 400,
        compressedBodyChars: 5000, imagedChars: 400, imageCount: 1,
        tokensBeforeEst: 100, tokensAfterEst: 160,
      },
    });
    expect(ev.stages.pxpipe.netSavedTokensEst).toBe(-60);
    expect(ev.stages.pxpipe.overheadTokensEst).toBe(60);
    expect(ev.netSavedTokensEst).toBe(-60);
    expect(ev.netSavedPct).toBe(-60);
    expect(ev.finalTokensEst).toBe(160);
  });

  it("baseline 0: netSavedPct null, semua nol", () => {
    const ev = buildCompressionShadowEvent({
      requestId: "req-3", attemptSeq: 2, provider: "openai",
      model: "gpt-4o", format: "openai", ts: 1,
      snapshots: {
        baselineChars: 0, afterRtkChars: 0, afterHeadroomChars: 0,
        afterInjectionsChars: 0, afterPxpipeChars: 0,
      },
      applied: { rtk: false, headroom: false, injections: false, pxpipe: false },
      pxpipeSummary: null,
    });
    expect(ev.baselineTokensEst).toBe(0);
    expect(ev.netSavedTokensEst).toBe(0);
    expect(ev.netSavedPct).toBeNull();
  });

  it("pxpipe tidak applied: delta nol walau char berubah", () => {
    const ev = buildCompressionShadowEvent(exampleInput({
      snapshots: {
        baselineChars: 4000, afterRtkChars: 4000, afterHeadroomChars: 4000,
        afterInjectionsChars: 4000, afterPxpipeChars: 4000,
      },
      applied: { rtk: false, headroom: false, injections: false, pxpipe: false },
      pxpipeSummary: { applied: false, reason: "below_threshold", originalChars: 4000 },
    }));
    expect(ev.stages.pxpipe).toMatchObject({
      applied: false, tokensBeforeEst: 1000, tokensAfterEst: 1000,
      netSavedTokensEst: 0, charAggregate: false, reason: "below_threshold",
    });
    expect(ev.netSavedTokensEst).toBe(0);
  });

  it("skema tertutup: canary prompt/secret tidak bocor, key-set persis", () => {
    const canary = "CANARY-PROMPT-SECRET-12345";
    const ev = buildCompressionShadowEvent(exampleInput({
      prompt: canary, apiKey: canary, body: { messages: [{ content: canary }] },
      pxpipeSummary: {
        applied: true, reason: canary, originalChars: 3400,
        compressedBodyChars: 9000, imagedChars: 2400, imageCount: 2,
        tokensBeforeEst: 850, tokensAfterEst: 726, detail: canary,
      },
    }));
    expect(JSON.stringify(ev)).not.toContain(canary);
    expect(Object.keys(ev).sort()).toEqual([
      "attemptSeq", "baselineChars", "baselineTokensEst", "estimator",
      "finalChars", "finalTokensEst", "format", "grossSavedTokensEst",
      "model", "netSavedPct", "netSavedTokensEst", "overheadTokensEst",
      "provider", "requestId", "stages", "ts", "v",
    ]);
    expect(Object.keys(ev.stages).sort()).toEqual([
      "headroom", "injections", "pxpipe", "rtk",
    ]);
    for (const stage of ["rtk", "headroom", "injections"]) {
      expect(Object.keys(ev.stages[stage]).sort()).toEqual([
        "applied", "charAggregate", "charsAfter", "charsBefore",
        "deltaChars", "deltaTokensEst", "grossSavedTokensEst",
        "netSavedTokensEst", "overheadTokensEst",
        "tokensAfterEst", "tokensBeforeEst",
      ]);
    }
    expect(Object.keys(ev.stages.pxpipe).sort()).toEqual([
      "applied", "charAggregate", "charsAfter", "charsBefore",
      "deltaChars", "deltaTokensEst", "grossSavedTokensEst", "imageCount",
      "netSavedTokensEst", "overheadTokensEst", "reason",
      "tokensAfterEst", "tokensBeforeEst",
    ]);
    // reason bukan kode aman -> null, bukan teks bebas.
    expect(ev.stages.pxpipe.reason).toBeNull();
  });
});

import { computeCompressionShadowGate } from "../../src/lib/yur/compressionShadowGate.js";

function gateEvent(i, extra = {}) {
  return {
    requestId: `req-${i}`, attemptSeq: 1, provider: "openai",
    model: "gpt-4o", format: "openai",
    baselineTokensEst: 1000, netSavedTokensEst: 100, ...extra,
  };
}
function gateUsage(i, extra = {}) {
  return { requestId: `req-${i}`, attemptSeq: 1, promptTokens: 900, ...extra };
}

describe("computeCompressionShadowGate", () => {
  it("attempt mismatch: missing+orphan dua-duanya masuk eligible", () => {
    const events = [];
    const usage = [];
    for (let i = 0; i < 200; i++) events.push(gateEvent(i));
    for (let i = 0; i < 190; i++) usage.push(gateUsage(i));
    // 10 missing: usage ada untuk request yang sama tapi attempt lain
    // (join key attempt tidak ketemu) — bukan no_usage.
    for (let i = 190; i < 200; i++) usage.push(gateUsage(i, { attemptSeq: 2 }));
    const gate = computeCompressionShadowGate({ events, usageRows: usage });
    expect(gate.joined).toBe(190);
    expect(gate.missing).toBe(10);
    expect(gate.orphan).toBe(10);
    expect(gate.noUsage).toBe(0);
    expect(gate.eligible).toBe(210);
    expect(gate.joinRate).toBeCloseTo(190 / 210, 10);
    // 190/210 = 90.5% < 95% karena orphan ikut denominator.
    expect(gate.valid).toBe(false);
    expect(gate.invalidReasons).toContain("join_rate_below_95");
  });

  it("join bersih >=95% valid + strata + accounting", () => {
    const events = [];
    const usage = [];
    for (let i = 0; i < 200; i++) {
      events.push(gateEvent(i, i < 100 ? {} : { provider: "anthropic", model: "claude", format: "claude" }));
      usage.push(gateUsage(i));
    }
    const gate = computeCompressionShadowGate({ events, usageRows: usage });
    expect(gate.eligible).toBe(200);
    expect(gate.joinRate).toBe(1);
    expect(gate.valid).toBe(true);
    expect(gate.invalidReasons).toEqual([]);
    expect(gate.accounting).toMatchObject({
      totalEvents: 200, totalUsageRows: 200, legacyUsageRows: 0,
      duplicateEvents: 0, duplicateUsageRows: 0,
    });
    expect(gate.strata["openai|gpt-4o|openai"]).toMatchObject({
      eligible: 100, joined: 100, joinRate: 1, netSavedTokensEst: 10000,
    });
    expect(gate.strata["anthropic|claude|claude"].joined).toBe(100);
    expect(gate.netSavedTokensEstJoined).toBe(20000);
    expect(gate.baselineTokensEstJoined).toBe(200000);
  });

  it("tepat 95% lolos: 190 joined + 10 orphan dari eligible 200", () => {
    const events = [];
    const usage = [];
    for (let i = 0; i < 190; i++) { events.push(gateEvent(i)); usage.push(gateUsage(i)); }
    for (let i = 190; i < 200; i++) usage.push(gateUsage(i));
    const gate = computeCompressionShadowGate({ events, usageRows: usage });
    expect(gate.eligible).toBe(200);
    expect(gate.joinRate).toBeCloseTo(0.95, 10);
    expect(gate.valid).toBe(true);
  });

  it("orphan masuk denominator: usage tanpa event menurunkan joinRate", () => {
    const events = [];
    const usage = [];
    for (let i = 0; i < 200; i++) { events.push(gateEvent(i)); usage.push(gateUsage(i)); }
    for (let i = 200; i < 220; i++) usage.push(gateUsage(i));
    const gate = computeCompressionShadowGate({ events, usageRows: usage });
    expect(gate.orphan).toBe(20);
    expect(gate.eligible).toBe(220);
    expect(gate.joinRate).toBeCloseTo(200 / 220, 10);
    expect(gate.valid).toBe(false);
  });

  it("no_usage >40% invalid walau joinRate eligible sempurna", () => {
    const events = [];
    const usage = [];
    for (let i = 0; i < 200; i++) { events.push(gateEvent(i)); usage.push(gateUsage(i)); }
    for (let i = 200; i < 340; i++) events.push(gateEvent(i));
    const gate = computeCompressionShadowGate({ events, usageRows: usage });
    expect(gate.noUsage).toBe(140);
    expect(gate.noUsageRatio).toBeCloseTo(140 / 340, 10);
    expect(gate.joinRate).toBe(1);
    expect(gate.valid).toBe(false);
    expect(gate.invalidReasons).toContain("no_usage_above_40pct");
  });

  it("eligible <200 invalid produksi", () => {
    const events = [gateEvent(1), gateEvent(2)];
    const usage = [gateUsage(1), gateUsage(2)];
    const gate = computeCompressionShadowGate({ events, usageRows: usage });
    expect(gate.eligible).toBe(2);
    expect(gate.joinRate).toBe(1);
    expect(gate.valid).toBe(false);
    expect(gate.invalidReasons).toContain("eligible_below_min");
  });

  it("baris usage lama tanpa requestId diabaikan (legacy), duplikat dihitung", () => {
    const events = [gateEvent(1), gateEvent(1)];
    const usage = [
      gateUsage(1), gateUsage(1),
      { requestId: null, attemptSeq: null, promptTokens: 5 },
    ];
    const gate = computeCompressionShadowGate(
      { events, usageRows: usage },
      { minEligible: 1 },
    );
    expect(gate.joined).toBe(1);
    expect(gate.accounting.legacyUsageRows).toBe(1);
    expect(gate.accounting.duplicateEvents).toBe(1);
    expect(gate.accounting.duplicateUsageRows).toBe(1);
    expect(gate.valid).toBe(true);
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  FEATURE_FLAGS, FEATURE_FLAG_META, isEnabled, flagEnvSuffix,
} from "../../src/lib/yur/featureFlags.js";
import {
  appendCompressionShadowEvent,
  readCompressionShadowEvents,
} from "../../src/lib/yur/compressionShadowEvents.js";

describe("flag compressionShadow", () => {
  it("terdaftar, default OFF, env literal menyalakan", () => {
    expect(FEATURE_FLAGS).toContain("compressionShadow");
    expect(FEATURE_FLAG_META.compressionShadow?.label).toBeTruthy();
    expect(flagEnvSuffix("compressionShadow")).toBe("COMPRESSION_SHADOW");
    expect(isEnabled("compressionShadow", { env: {}, storage: null })).toBe(false);
    expect(isEnabled("compressionShadow", {
      env: { YUR_FEATURE_COMPRESSION_SHADOW: "1" }, storage: null,
    })).toBe(true);
    expect(isEnabled("compressionShadow", {
      env: { NEXT_PUBLIC_YUR_FEATURE_COMPRESSION_SHADOW: "on" }, storage: null,
    })).toBe(true);
    expect(isEnabled("compressionShadow", {
      env: {}, storage: null, settingsFlags: { compressionShadow: true },
    })).toBe(true);
    // Cermin Rust sidecar (golden differential settings) wajib sinkron:
    // flag baru tanpa entri Rust = CI rust merah.
    const rustApi = fs.readFileSync(
      new URL("../../rust/yur-sidecar/src/api.rs", import.meta.url), "utf8");
    const rustFlags = [...rustApi.matchAll(/^\s+"([a-zA-Z0-9]+)",$/gm)]
      .map((m) => m[1])
      .filter((name) => FEATURE_FLAGS.includes(name));
    expect(rustFlags).toEqual([...FEATURE_FLAGS]);
  });
});

describe("sink compressionShadowEvents", () => {
  it("append JSONL + rotasi 5MB (tmp, maxBytes kecil) + baca balik", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yur-shadow-"));
    try {
      const opts = { dir, maxBytes: 200 };
      appendCompressionShadowEvent({ requestId: "a", attemptSeq: 1, pad: "x".repeat(150) }, opts);
      appendCompressionShadowEvent({ requestId: "b", attemptSeq: 1, pad: "y".repeat(150) }, opts);
      // Tunggu appendFile fire-and-forget selesai.
      await vi.waitFor(() => {
        expect(readCompressionShadowEvents(opts).length).toBeGreaterThanOrEqual(1);
      });
      appendCompressionShadowEvent({ requestId: "c", attemptSeq: 1 }, opts);
      await vi.waitFor(() => {
        const ids = readCompressionShadowEvents(opts).map((e) => e.requestId);
        expect(ids).toContain("c");
      });
      const events = readCompressionShadowEvents(opts);
      // Rotasi: file .1 ada setelah melewati maxBytes.
      expect(fs.existsSync(path.join(dir, "events.jsonl.1"))).toBe(true);
      expect(events.every((e) => typeof e.ts === "number")).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sink tidak pernah melempar (dir mustahil)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yur-shadow-"));
    try {
      const file = path.join(dir, "bukan-dir");
      fs.writeFileSync(file, "x");
      expect(() => appendCompressionShadowEvent(
        { requestId: "x" },
        { dir: path.join(file, "sub") },
      )).not.toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("chatCore integrasi shadow", () => {
  let handleChatCore;
  beforeEach(async () => {
    vi.clearAllMocks();
    ({ handleChatCore } = await import("../../open-sse/handlers/chatCore.js"));
    executeMock.mockResolvedValue({
      response: new Response(JSON.stringify({
        id: "chatcmpl-test", object: "chat.completion",
        choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop", index: 0 }],
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      }), { status: 200, headers: { "content-type": "application/json" } }),
      url: "https://api.openai.com/v1/chat/completions",
      headers: {}, transformedBody: null,
    });
  });

  function coreOpts(extra = {}) {
    return {
      body: {
        model: "gpt-4o", stream: false,
        messages: [{ role: "user", content: "hello shadow" }],
      },
      modelInfo: { provider: "deepseek", model: "deepseek-chat" },
      credentials: { apiKey: "test-key", providerSpecificData: {} },
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), line: vi.fn(), tagForSession: () => "t" },
      connectionId: "test-conn",
      rtkEnabled: false, headroomEnabled: false,
      cavemanEnabled: false, ponytailEnabled: false,
      clientRawRequest: {
        endpoint: "/v1/chat/completions", body: {},
        headers: { accept: "application/json" },
      },
      ...extra,
    };
  }

  it("OFF: nol event, request sukses seperti asal", async () => {
    const onCompressionShadowEvent = vi.fn();
    const result = await handleChatCore(coreOpts({
      compressionShadowEnabled: false, onCompressionShadowEvent,
      requestId: "req-off", attemptSeq: 1,
    }));
    expect(result.success).toBe(true);
    expect(onCompressionShadowEvent).not.toHaveBeenCalled();
  });

  it("ON: emit 1x/attempt, injeksi overhead, requestId threading ke usage", async () => {
    const events = [];
    const result = await handleChatCore(coreOpts({
      compressionShadowEnabled: true,
      onCompressionShadowEvent: (ev) => events.push(ev),
      requestId: "req-on", attemptSeq: 3,
      cavemanEnabled: true, cavemanLevel: "full",
    }));
    expect(result.success).toBe(true);
    expect(events).toHaveLength(1);
    const ev = events[0];
    expect(ev.requestId).toBe("req-on");
    expect(ev.attemptSeq).toBe(3);
    expect(ev.provider).toBe("deepseek");
    expect(ev.baselineTokensEst).toBeGreaterThan(0);
    expect(ev.stages.injections.applied).toBe(true);
    expect(ev.stages.injections.overheadTokensEst).toBeGreaterThan(0);
    expect(ev.stages.pxpipe.charAggregate).toBe(false);
    expect(JSON.stringify(ev)).not.toContain("hello shadow");
    await result.response.text();
    await vi.waitFor(() => {
      expect(saveRequestUsageMock).toHaveBeenCalledWith(expect.objectContaining({
        requestId: "req-on", attemptSeq: 3,
      }));
    });
  });

  it("callback throw ditelan, request lanjut sukses", async () => {
    const result = await handleChatCore(coreOpts({
      compressionShadowEnabled: true,
      onCompressionShadowEvent: () => { throw new Error("sink meledak"); },
      requestId: "req-throw", attemptSeq: 1,
    }));
    expect(result.success).toBe(true);
  });

  it("stringify snapshot gagal: event batal, request lanjut", async () => {
    const circular = { type: "object", properties: {} };
    circular.properties.self = circular;
    const onCompressionShadowEvent = vi.fn();
    const result = await handleChatCore(coreOpts({
      compressionShadowEnabled: true, onCompressionShadowEvent,
      requestId: "req-circular", attemptSeq: 1,
      body: {
        model: "gpt-4o", stream: false,
        messages: [{ role: "user", content: "hello" }],
        tools: [{
          type: "function",
          function: { name: "f", description: "d", parameters: circular },
        }],
      },
    }));
    expect(result.success).toBe(true);
    expect(onCompressionShadowEvent).not.toHaveBeenCalled();
  });
});

import { TABLES } from "../../src/lib/db/schema.js";

describe("migrasi aditif usageHistory + dedup requestId", () => {
  it("schema: kolom requestId+attemptSeq nullable + index", () => {
    expect(TABLES.usageHistory.columns.requestId).toBe("TEXT");
    expect(TABLES.usageHistory.columns.attemptSeq).toBe("INTEGER");
    expect(TABLES.usageHistory.indexes.join(" ")).toContain("idx_uh_request");
  });

  it("dedup: attempt sama digabung, attempt beda tidak, legacy persis asal", async () => {
    const originalDataDir = process.env.DATA_DIR;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yur-shadow-db-"));
    process.env.DATA_DIR = tempDir;
    vi.resetModules();
    try {
      const db = await import("@/lib/db/index.js");
      await db.initDb();
      const base = {
        provider: "openai", model: "gpt-4o", connectionId: "c1",
        tokens: { prompt_tokens: 100, completion_tokens: 10 },
        timestamp: "2026-12-21T00:00:00.000Z", endpoint: "/v1/chat/completions",
      };
      await db.saveRequestUsage({ ...base, requestId: "req-dedup", attemptSeq: 1 });
      await db.saveRequestUsage({ ...base, requestId: "req-dedup", attemptSeq: 1 });
      await db.saveRequestUsage({ ...base, requestId: "req-dedup", attemptSeq: 2 });
      await db.saveRequestUsage({ ...base, model: "gpt-4o-mini" });
      await db.saveRequestUsage({ ...base, model: "gpt-4o-mini" });
      const hist = await db.getUsageHistory({ provider: "openai" });
      const withId = hist.filter((h) => h.requestId === "req-dedup");
      expect(withId.map((h) => h.attemptSeq).sort()).toEqual([1, 2]);
      const legacy = hist.filter((h) => h.model === "gpt-4o-mini");
      expect(legacy).toHaveLength(1);
      expect(legacy[0].requestId).toBeNull();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
      if (originalDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = originalDataDir;
      vi.resetModules();
    }
  });
});
