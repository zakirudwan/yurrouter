/**
 * U1 kompresi shadow (21 Des 2026): pengukuran bayangan 4 stage saver
 * (rtk/headroom/injections/pxpipe) + gate join ke usage. Flag default
 * OFF; OFF = nol snapshot/event, tapi mint/threading requestId+
 * attemptSeq ke usage SELALU aktif. Nol klaim hemat:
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
      "model", "netSavedPct", "netSavedTokensEst", "notes",
      "overheadTokensEst", "provider", "requestId", "scope", "stages",
      "ts", "v",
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

  it("applied=false: delta 0 walau snapshot berubah (tidak diklaim)", () => {
    const ev = buildCompressionShadowEvent(exampleInput({
      applied: { rtk: false, headroom: false, injections: false, pxpipe: false },
      pxpipeSummary: { applied: false, reason: "disabled" },
    }));
    for (const stage of Object.values(ev.stages)) {
      expect(stage.applied).toBe(false);
      expect(stage.deltaChars).toBe(0);
      expect(stage.deltaTokensEst).toBe(0);
      expect(stage.grossSavedTokensEst).toBe(0);
      expect(stage.overheadTokensEst).toBe(0);
      expect(stage.netSavedTokensEst).toBe(0);
      expect(stage.tokensAfterEst).toBe(stage.tokensBeforeEst);
      expect(stage.charsAfter).toBe(stage.charsBefore);
    }
    expect(ev.netSavedTokensEst).toBe(0);
    // final = token di batas pxpipe (3400ch=850): perubahan snapshot
    // antar-stage yang tidak teratribusi tidak diklaim, jadi
    // baseline-final != net pada kasus ini (disengaja).
    expect(ev.finalTokensEst).toBe(850);
  });

  it("cap provider/model/format/requestId: panjang+charset, rusak -> null", () => {
    const ev = buildCompressionShadowEvent(exampleInput({
      provider: "openai" + "x".repeat(200),
      model: "model dengan spasi & <script>",
      format: "claude\nINJECT",
      requestId: "req id with spaces " + "y".repeat(100),
    }));
    expect(ev.provider).toBeNull();
    expect(ev.model).toBeNull();
    expect(ev.format).toBeNull();
    expect(ev.requestId).toBeNull();
    const ok = buildCompressionShadowEvent(exampleInput({
      provider: "openai-codex", model: "anthropic/claude-sonnet-4.5:beta",
      format: "claude", requestId: "550e8400-e29b-41d4-a716-446655440000",
    }));
    expect(ok.provider).toBe("openai-codex");
    expect(ok.model).toBe("anthropic/claude-sonnet-4.5:beta");
    expect(ok.requestId).toBe("550e8400-e29b-41d4-a716-446655440000");
  });

  it("pxpipe summary rusak: delta 0, bukan hemat 100%", () => {
    const rusak = [
      { applied: true, reason: "applied" },
      { applied: true, reason: "applied", tokensAfterEst: -50 },
      { applied: true, reason: "applied", tokensAfterEst: NaN },
      { applied: true, reason: "applied", tokensAfterEst: Infinity },
      { applied: true, reason: "applied", originalChars: 100, imagedChars: 99999, imageCount: 1 },
      { applied: true, reason: "applied", originalChars: 3400, imagedChars: 2400, imageTokensEst: -10 },
    ];
    for (const pxpipeSummary of rusak) {
      const ev = buildCompressionShadowEvent(exampleInput({ pxpipeSummary }));
      expect(ev.stages.pxpipe.deltaTokensEst).toBe(0);
      expect(ev.stages.pxpipe.netSavedTokensEst).toBe(0);
      expect(ev.stages.pxpipe.tokensAfterEst).toBe(ev.stages.pxpipe.tokensBeforeEst);
      expect(ev.stages.pxpipe.reason).toBe("summary_invalid");
    }
    // Fallback sah tanpa tokensAfterEst tetap dihitung dari chars.
    const ok = buildCompressionShadowEvent(exampleInput({
      pxpipeSummary: {
        applied: true, reason: "applied", originalChars: 3400,
        imagedChars: 2400, imageCount: 2, imageTokensEst: 476,
      },
    }));
    // sisa 1000ch=250tok + 476 = 726, sama contoh utama.
    expect(ok.stages.pxpipe.tokensAfterEst).toBe(726);
  });

  it("pxpipe chars dari summary bila ada (snapshot 0 = tidak di-stringify)", () => {
    const ev = buildCompressionShadowEvent(exampleInput({
      snapshots: {
        baselineChars: 4000, afterRtkChars: 3200, afterHeadroomChars: 3000,
        afterInjectionsChars: 3400, afterPxpipeChars: 0,
      },
    }));
    expect(ev.stages.pxpipe.charsBefore).toBe(3400);
    expect(ev.stages.pxpipe.charsAfter).toBe(9000);
    expect(ev.finalChars).toBe(9000);
  });

  it("scope+notes enum: blind spot pipeline RTK/GCF tercatat, teks bebas dibuang", () => {
    const ev = buildCompressionShadowEvent(exampleInput({
      notes: ["rtk_pipeline_pre_dispatch_not_measured", "gcf_pre_dispatch_not_measured", "bebas <script>"],
    }));
    expect(ev.scope).toBe("post_translate_chatcore");
    expect(ev.notes).toEqual([
      "rtk_pipeline_pre_dispatch_not_measured",
      "gcf_pre_dispatch_not_measured",
    ]);
    const kosong = buildCompressionShadowEvent(exampleInput());
    expect(kosong.notes).toEqual([]);
    expect(kosong.scope).toBe("post_translate_chatcore");
  });

  it("charset model izinkan []: penanda konteks [1m] tidak jadi null", () => {
    const ev = buildCompressionShadowEvent(exampleInput({
      model: "gpt-6-sol[1m]",
    }));
    expect(ev.model).toBe("gpt-6-sol[1m]");
    const ev2 = buildCompressionShadowEvent(exampleInput({
      model: "anthropic/claude-sonnet-4.5[1m]",
    }));
    expect(ev2.model).toBe("anthropic/claude-sonnet-4.5[1m]");
    // [] bukan celah charset bebas: spasi/HTML tetap ditolak.
    const rusak = buildCompressionShadowEvent(exampleInput({
      model: "model[1m] <script>",
    }));
    expect(rusak.model).toBeNull();
  });

  it("pxpipe imaged==original tapi imageTokens hilang: summary_invalid delta 0", () => {
    // Semua char di-image + token gambar tidak diketahui: sisa teks 0
    // BUKAN berarti tokensAfter 0 (klaim hemat 100% palsu).
    for (const pxpipeSummary of [
      { applied: true, reason: "applied", originalChars: 3400, imagedChars: 3400, imageCount: 2 },
      { applied: true, reason: "applied", originalChars: 3400, imagedChars: 3400, imageCount: 2, imageTokensEst: null },
    ]) {
      const ev = buildCompressionShadowEvent(exampleInput({ pxpipeSummary }));
      expect(ev.stages.pxpipe.deltaTokensEst).toBe(0);
      expect(ev.stages.pxpipe.netSavedTokensEst).toBe(0);
      expect(ev.stages.pxpipe.tokensAfterEst).toBe(ev.stages.pxpipe.tokensBeforeEst);
      expect(ev.stages.pxpipe.reason).toBe("summary_invalid");
    }
    // Dengan imageTokensEst ada, imaged==original sah: after = token gambar.
    const ok = buildCompressionShadowEvent(exampleInput({
      pxpipeSummary: {
        applied: true, reason: "applied", originalChars: 3400,
        imagedChars: 3400, imageCount: 2, imageTokensEst: 476,
      },
    }));
    expect(ok.stages.pxpipe.tokensAfterEst).toBe(476);
    expect(ok.stages.pxpipe.reason).toBe("applied");
  });

  it("notes persona pre-dispatch: enum dikenal, bukan teks bebas", () => {
    const ev = buildCompressionShadowEvent(exampleInput({
      notes: ["persona_pre_dispatch_not_measured"],
    }));
    expect(ev.notes).toEqual(["persona_pre_dispatch_not_measured"]);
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
      { minEligible: 1, allowTestThresholds: true, legacyWindowExplicit: true },
    );
    expect(gate.joined).toBe(1);
    expect(gate.accounting.legacyUsageRows).toBe(1);
    expect(gate.accounting.duplicateEvents).toBe(1);
    expect(gate.accounting.duplicateUsageRows).toBe(1);
    // Duplikat 50% jauh di atas ambang anti-gaming 1%: invalid.
    expect(gate.valid).toBe(false);
    expect(gate.invalidReasons).toContain("duplicate_events_above_1pct");
    expect(gate.invalidReasons).toContain("duplicate_usage_above_1pct");
  });

  it("anti-gaming: keyless/duplikat/legacy >1% invalid walau join bersih", () => {
    const events = [];
    const usage = [];
    for (let i = 0; i < 200; i++) { events.push(gateEvent(i)); usage.push(gateUsage(i)); }
    // 3 keyless dari 203 event = 1.48% > 1%.
    events.push({ attemptSeq: 1 }, { requestId: null, attemptSeq: 1 }, null);
    let gate = computeCompressionShadowGate({ events, usageRows: usage });
    expect(gate.joinRate).toBe(1);
    expect(gate.valid).toBe(false);
    expect(gate.invalidReasons).toContain("keyless_events_above_1pct");
    expect(gate.accounting.keylessEvents).toBe(3);

    // 3 legacy dari 203 usage tanpa jendela eksplisit = invalid;
    // dengan legacyWindowExplicit (caller menyatakan jendela ts) lolos.
    const usageLegacy = [...usage,
      { requestId: null, attemptSeq: null },
      { requestId: null, attemptSeq: null },
      { requestId: null, attemptSeq: null }];
    const cleanEvents = events.slice(0, 200);
    gate = computeCompressionShadowGate({ events: cleanEvents, usageRows: usageLegacy });
    expect(gate.valid).toBe(false);
    expect(gate.invalidReasons).toContain("legacy_usage_above_1pct");
    gate = computeCompressionShadowGate(
      { events: cleanEvents, usageRows: usageLegacy },
      { legacyWindowExplicit: true },
    );
    expect(gate.valid).toBe(true);
    // Legacy kecil <=1% tanpa flag tetap lolos (2/202=0.99%).
    gate = computeCompressionShadowGate({
      events: cleanEvents,
      usageRows: [...usage, { requestId: null, attemptSeq: null }, { requestId: null, attemptSeq: null }],
    });
    expect(gate.valid).toBe(true);
  });

  it("opts produksi guard: minEligible <200 tanpa flag test eksplisit ditolak", () => {
    const events = [gateEvent(1), gateEvent(2)];
    const usage = [gateUsage(1), gateUsage(2)];
    // Tanpa allowTestThresholds, minEligible 1 di-clamp ke 200.
    let gate = computeCompressionShadowGate({ events, usageRows: usage }, { minEligible: 1 });
    expect(gate.valid).toBe(false);
    expect(gate.invalidReasons).toContain("eligible_below_min");
    expect(gate.thresholds.minEligible).toBe(200);
    // Longgarkan joinRate/noUsage juga tidak bisa tanpa flag test.
    gate = computeCompressionShadowGate(
      { events, usageRows: usage },
      { minEligible: 1, minJoinRate: 0, maxNoUsageRatio: 1 },
    );
    expect(gate.thresholds.minJoinRate).toBe(0.95);
    expect(gate.thresholds.maxNoUsageRatio).toBe(0.40);
    // Dengan flag test eksplisit ambang kecil berlaku.
    gate = computeCompressionShadowGate(
      { events, usageRows: usage },
      { minEligible: 1, allowTestThresholds: true },
    );
    expect(gate.valid).toBe(true);
    expect(gate.thresholds.minEligible).toBe(1);
  });

  it("net/baseline Infinity/NaN ditolak, tidak meracuni total", () => {
    const events = [];
    const usage = [];
    for (let i = 0; i < 200; i++) { events.push(gateEvent(i)); usage.push(gateUsage(i)); }
    events[0] = gateEvent(0, { netSavedTokensEst: Infinity });
    events[1] = gateEvent(1, { netSavedTokensEst: NaN });
    events[2] = gateEvent(2, { baselineTokensEst: -5 });
    const gate = computeCompressionShadowGate({ events, usageRows: usage });
    expect(gate.valid).toBe(false);
    expect(gate.invalidReasons).toContain("non_finite_net");
    expect(gate.accounting.nonFiniteNetEvents).toBe(3);
    expect(Number.isFinite(gate.netSavedTokensEstJoined)).toBe(true);
    expect(gate.netSavedTokensEstJoined).toBe(197 * 100);
  });

  it("net > baseline ditolak invalid, tidak masuk total (hemat >100% mustahil)", () => {
    const events = [];
    const usage = [];
    for (let i = 0; i < 200; i++) { events.push(gateEvent(i)); usage.push(gateUsage(i)); }
    events[0] = gateEvent(0, { netSavedTokensEst: 1001 }); // baseline 1000
    events[1] = gateEvent(1, { baselineTokensEst: 0, netSavedTokensEst: 5 });
    const gate = computeCompressionShadowGate({ events, usageRows: usage });
    expect(gate.valid).toBe(false);
    expect(gate.invalidReasons).toContain("net_exceeds_baseline");
    expect(gate.accounting.netExceedsBaselineEvents).toBe(2);
    expect(gate.netSavedTokensEstJoined).toBe(198 * 100);
    expect(gate.baselineTokensEstJoined).toBe(198 * 1000);
    // net == baseline (hemat 100%) dan net negatif (overhead) sah.
    const okEvents = [];
    const okUsage = [];
    for (let i = 0; i < 200; i++) { okEvents.push(gateEvent(i)); okUsage.push(gateUsage(i)); }
    okEvents[0] = gateEvent(0, { netSavedTokensEst: 1000 });
    okEvents[1] = gateEvent(1, { netSavedTokensEst: -50 });
    const ok = computeCompressionShadowGate({ events: okEvents, usageRows: okUsage });
    expect(ok.valid).toBe(true);
    expect(ok.invalidReasons).toEqual([]);
  });

  it("gate null/rusak aman: tidak melempar, verdict invalid", () => {
    for (const input of [null, undefined, 42, "teks", [],
      { events: null, usageRows: null },
      { events: "bukan-array", usageRows: { a: 1 } }]) {
      const gate = computeCompressionShadowGate(input, null);
      expect(gate.valid).toBe(false);
      expect(gate.eligible).toBe(0);
      expect(gate.invalidReasons).toContain("eligible_below_min");
    }
  });

  it("strata memasukkan orphan dari baris usage", () => {
    const events = [];
    const usage = [];
    for (let i = 0; i < 190; i++) { events.push(gateEvent(i)); usage.push(gateUsage(i)); }
    for (let i = 190; i < 200; i++) {
      usage.push(gateUsage(i, { provider: "anthropic", model: "claude", format: "claude" }));
    }
    const gate = computeCompressionShadowGate({ events, usageRows: usage });
    expect(gate.orphan).toBe(10);
    expect(gate.strata["anthropic|claude|claude"]).toMatchObject({
      eligible: 10, joined: 0, orphan: 10, joinRate: 0,
    });
    expect(gate.strata["openai|gpt-4o|openai"]).toMatchObject({
      eligible: 190, joined: 190, orphan: 0,
    });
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
      const opts = { dir, maxBytes: 10 };
      // U2: key asing (dulu "pad") dibuang allowlist sink; REVISE
      // provider >64 cap builder juga dibuang, jadi rotasi diuji
      // lewat maxBytes kecil, bukan baris raksasa.
      appendCompressionShadowEvent({ requestId: "a", attemptSeq: 1, provider: "x".repeat(150) }, opts);
      appendCompressionShadowEvent({ requestId: "b", attemptSeq: 1, provider: "y".repeat(150) }, opts);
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

  it("sink ts tidak ditimpa event; reader aman dari baris null/rusak", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yur-shadow-"));
    try {
      const before = Date.now();
      appendCompressionShadowEvent({ requestId: "ts-test", attemptSeq: 1, ts: 1 }, { dir });
      await vi.waitFor(() => {
        expect(readCompressionShadowEvents({ dir })).toHaveLength(1);
      });
      const [ev] = readCompressionShadowEvents({ dir });
      expect(ev.ts).toBeGreaterThanOrEqual(before);
      // Baris rusak/null/primitif/array dilewati, tidak melempar.
      fs.appendFileSync(path.join(dir, "events.jsonl"),
        "null\n123\n\"teks\"\n[1,2]\n{bukan json\n{\"requestId\":\"ok2\",\"ts\":\"bukan-angka\"}\n");
      const events = readCompressionShadowEvents({ dir, sinceMs: 0 });
      expect(events.map((e) => e.requestId).sort()).toEqual(["ok2", "ts-test"]);
      expect(readCompressionShadowEvents(null)).toBeInstanceOf(Array);
      expect(() => appendCompressionShadowEvent(null, { dir })).not.toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sink tolak array/non-objek; reader limit negatif/rusak aman", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yur-shadow-"));
    try {
      appendCompressionShadowEvent({ requestId: "satu", attemptSeq: 1 }, { dir });
      appendCompressionShadowEvent({ requestId: "dua", attemptSeq: 1 }, { dir });
      await vi.waitFor(() => {
        expect(readCompressionShadowEvents({ dir })).toHaveLength(2);
      });
      // Array/primitif/null bukan event: tidak ditulis sama sekali.
      appendCompressionShadowEvent([{ requestId: "array" }], { dir });
      appendCompressionShadowEvent("teks", { dir });
      appendCompressionShadowEvent(42, { dir });
      appendCompressionShadowEvent(null, { dir });
      await new Promise((r) => setTimeout(r, 50));
      expect(readCompressionShadowEvents({ dir }).map((e) => e.requestId).sort())
        .toEqual(["dua", "satu"]);
      // Limit negatif/NaN/non-angka diabaikan (semua event), bukan
      // slice(-limit) yang membuang dari depan; limit positif jalan.
      expect(readCompressionShadowEvents({ dir, limit: -1 })).toHaveLength(2);
      expect(readCompressionShadowEvents({ dir, limit: NaN })).toHaveLength(2);
      expect(readCompressionShadowEvents({ dir, limit: "1" })).toHaveLength(2);
      expect(readCompressionShadowEvents({ dir, limit: 1 })).toHaveLength(1);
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

  it("OFF: nol snapshot/event, TAPI threading requestId ke usage tetap aktif", async () => {
    const onCompressionShadowEvent = vi.fn();
    const result = await handleChatCore(coreOpts({
      compressionShadowEnabled: false, onCompressionShadowEvent,
      requestId: "req-off", attemptSeq: 1,
    }));
    expect(result.success).toBe(true);
    expect(onCompressionShadowEvent).not.toHaveBeenCalled();
    // Klaim jujur: OFF bukan "perilaku identik asal" — mint/threading
    // requestId+attemptSeq ke usage selalu aktif (disengaja, supaya
    // gate bisa join begitu flag dinyalakan); saver/request sama.
    await result.response.text();
    await vi.waitFor(() => {
      expect(saveRequestUsageMock).toHaveBeenCalledWith(expect.objectContaining({
        requestId: "req-off", attemptSeq: 1,
      }));
    });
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
    expect(ev.scope).toBe("post_translate_chatcore");
    expect(ev.notes).toEqual([
      "rtk_pipeline_pre_dispatch_not_measured",
      "gcf_pre_dispatch_not_measured",
      "persona_pre_dispatch_not_measured",
    ]);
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

import { TABLES, SCHEMA_VERSION } from "../../src/lib/db/schema.js";

describe("migrasi aditif usageHistory + dedup requestId", () => {
  it("schema: kolom requestId+attemptSeq nullable + index", () => {
    expect(TABLES.usageHistory.columns.requestId).toBe("TEXT");
    expect(TABLES.usageHistory.columns.attemptSeq).toBe("INTEGER");
    expect(TABLES.usageHistory.indexes.join(" ")).toContain("idx_uh_request");
    // Pola repo (schema.js): tiap ubah TABLES wajib bump +1.
    // U1 menambah kolom+index tanpa bump; REVISE menaikkan 9 -> 10.
    expect(SCHEMA_VERSION).toBe(10);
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
