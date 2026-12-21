/**
 * U2 evaluator gate kompresi (21 Des 2026): L0 kecukupan, L1 gate U1,
 * L2 kalibrasi estimator, L3 distribusi per-request, L4 replay korpus
 * dedup. Korpus sintetis saja maksimum CONDITIONAL_GO berlabel
 * synthetic — GO penuh butuh data live + korpus lolos semua lapis.
 * finalTokensEst diambil dari event U1 apa adanya; sessionHash TIDAK
 * ditambah batch ini.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import {
  COMPRESSION_GATE_U2_DEFAULTS,
  evaluateCompressionGateU2,
  simulateSessionDedup,
  bootstrapCi,
} from "../../src/lib/yur/compressionShadowGateU2.js";
import { appendCompressionShadowEvent, readCompressionShadowEvents,
  sanitizeCompressionShadowEvent }
  from "../../src/lib/yur/compressionShadowEvents.js";
import { buildCompressionShadowEvent } from "../../open-sse/rtk/compressionShadow.js";
import {
  generateCompressionCorpus, buildCorpusSessions, deriveGateScenario, CORPUS_BASE_TS,
} from "../helpers/compressionCorpus.js";

const HOUR = 3600_000;

// Event live-like sintetis untuk tes gate: baseline 1000 tok,
// net bervariasi, final = baseline-net, promptTokens = final
// (kalibrasi sempurna) kecuali dimutasi pemanggil.
function makeLive({ n = 240, netPct = 0.12, spanHours = 47, mutate = null } = {}) {
  const events = [];
  const usageRows = [];
  for (let i = 0; i < n; i++) {
    const baseline = 1000;
    const net = Math.round(baseline * netPct * (0.7 + (i % 7) * 0.1));
    const ts = CORPUS_BASE_TS + Math.floor((i / Math.max(1, n - 1)) * spanHours * HOUR);
    const ev = {
      v: 1, ts, requestId: `req-live-${i}`, attemptSeq: 1,
      provider: `prov-${i % 4}`, model: `model-${i % 4}`, // 4 strata x60 eligible
      format: ["openai", "claude", "kiro", "cursor"][i % 4],
      scope: "post_translate_chatcore",
      notes: ["rtk_pipeline_pre_dispatch_not_measured"],
      estimator: "chars4-v1",
      baselineChars: baseline * 4, baselineTokensEst: baseline,
      finalChars: (baseline - net) * 4, finalTokensEst: baseline - net,
      grossSavedTokensEst: net, overheadTokensEst: 0,
      netSavedTokensEst: net, netSavedPct: net / 10,
      stages: { pxpipe: { applied: false, reason: null } },
    };
    const usage = {
      requestId: ev.requestId, attemptSeq: 1, provider: ev.provider,
      model: ev.model, format: ev.format,
      promptTokens: baseline - net, ts,
    };
    if (mutate) mutate(ev, usage, i);
    events.push(ev);
    if (usage) usageRows.push(usage);
  }
  return { events, usageRows };
}

const corpusSessions = () => buildCorpusSessions(generateCompressionCorpus());

describe("bootstrapCi deterministik", () => {
  it("seed sama identik, shuffle input identik, seed beda boleh beda", () => {
    const values = Array.from({ length: 100 }, (_, i) => (i % 13) / 100);
    const a = bootstrapCi(values, { seed: 42, resamples: 500 });
    const b = bootstrapCi([...values].reverse(), { seed: 42, resamples: 500 });
    expect(a).toEqual(b);
    expect(a.lower).toBeLessThanOrEqual(a.mean);
    expect(a.upper).toBeGreaterThanOrEqual(a.mean);
    expect(bootstrapCi([], { seed: 1 })).toEqual(
      expect.objectContaining({ lower: null, upper: null }));
    expect(bootstrapCi(null)).toEqual(expect.objectContaining({ lower: null }));
  });
});

describe("L0 kecukupan", () => {
  it("eligible<200 / span<24jam / hari<2 = INSUFFICIENT_DATA", () => {
    const few = evaluateCompressionGateU2({ ...makeLive({ n: 100 }), corpusSessions: corpusSessions() });
    expect(few.verdict).toBe("INSUFFICIENT_DATA");
    expect(few.reasons).toContain("eligible_below_min");

    const short = evaluateCompressionGateU2({ ...makeLive({ spanHours: 5 }), corpusSessions: corpusSessions() });
    expect(short.verdict).toBe("INSUFFICIENT_DATA");
    expect(short.reasons).toContain("span_below_24h");

    const oneDay = makeLive({ spanHours: 23 });
    // Geser semua ke satu hari kalender UTC yang sama.
    oneDay.events.forEach((ev, i) => { ev.ts = CORPUS_BASE_TS + i * 60_000; });
    const r = evaluateCompressionGateU2({ ...oneDay, corpusSessions: corpusSessions() });
    expect(r.verdict).toBe("INSUFFICIENT_DATA");
    expect(r.reasons).toContain("distinct_days_below_2");
  });

  it("outOfWindow>5% = INSUFFICIENT window_mismatch", () => {
    const live = makeLive();
    const r = evaluateCompressionGateU2(
      { ...live, corpusSessions: corpusSessions() },
      { sinceMs: CORPUS_BASE_TS + 40 * HOUR, untilMs: CORPUS_BASE_TS + 48 * HOUR });
    expect(r.verdict).toBe("INSUFFICIENT_DATA");
    expect(r.reasons).toContain("window_mismatch");
    expect(r.layers.l0.outOfWindowRatio).toBeGreaterThan(0.05);
  });

  it("input rusak/null aman: verdict terstruktur, bukan throw", () => {
    for (const input of [null, undefined, 42, "x", [], { events: "x" },
      { events: [null, 1, []], usageRows: [null], corpusSessions: "x" }]) {
      const r = evaluateCompressionGateU2(input, null);
      expect(r.verdict).toBe("INSUFFICIENT_DATA");
      expect(Array.isArray(r.reasons)).toBe(true);
    }
  });
});

describe("L1 gate U1 + retry", () => {
  it("alasan U1 diteruskan sebagai NO_GO (orphan burst)", () => {
    const live = makeLive();
    for (let i = 0; i < 40; i++) {
      live.usageRows.push({ requestId: `req-yatim-${i}`, attemptSeq: 1,
        provider: "prov-0", model: "model-0", promptTokens: 10, ts: CORPUS_BASE_TS });
    }
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.verdict).toBe("NO_GO");
    expect(r.reasons).toContain("join_rate_below_95");
    expect(r.layers.l1.orphan).toBe(40);
  });

  it("retry attemptSeq>1 >30% maksimum CONDITIONAL", () => {
    const live = makeLive();
    // 40% request: attempt 1 gagal (tanpa usage, jadi missing? tidak —
    // buat attempt1 joined juga) — skenario: request punya attempt 2
    // joined sebagai attempt pertama yang joined? Per-request ambil
    // attempt joined terkecil; retry share dihitung dari joined.
    live.events.forEach((ev, i) => { if (i < 96) ev.attemptSeq = 2; });
    live.usageRows.forEach((u, i) => { if (i < 96) u.attemptSeq = 2; });
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.layers.l1.retryShare).toBeGreaterThan(0.3);
    expect(r.verdict).toBe("CONDITIONAL_GO");
    expect(r.conditionalReasons).toContain("retry_share_above_30pct");
  });
});

describe("L2 kalibrasi estimator", () => {
  it("bias estimator (r=2) = NO_GO, net konservatif dipakai", () => {
    const live = makeLive({ mutate: (ev, usage) => { usage.promptTokens = ev.finalTokensEst / 2; } });
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.verdict).toBe("NO_GO");
    expect(r.reasons).toContain("calibration_median_out_of_range");
    expect(r.layers.l2.medianRatio).toBeCloseTo(2, 5);
  });

  it("r=1.3 dalam rentang: k koreksi <1, net konservatif < net mentah", () => {
    const live = makeLive({ mutate: (ev, usage) => { usage.promptTokens = ev.finalTokensEst / 1.3; } });
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.layers.l2.correctionK).toBeCloseTo(1 / 1.3, 3);
    expect(r.layers.l3.netConservativeTokens).toBeLessThan(r.layers.l3.netRawTokens);
    expect(r.layers.l3.netConservativeTokens)
      .toBeCloseTo(r.layers.l3.netRawTokens / 1.3, 0);
  });

  it("bias format spesifik >30% dari median keseluruhan = NO_GO", () => {
    const live = makeLive({ mutate: (ev, usage, i) => {
      if (ev.format === "kiro") usage.promptTokens = ev.finalTokensEst / 1.8;
    } });
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.verdict).toBe("NO_GO");
    expect(r.reasons).toContain("format_bias_above_30pct");
  });

  it("cacheHeavy dipisah dari kalibrasi utama", () => {
    const live = makeLive({ mutate: (ev, usage, i) => {
      if (i < 60) { usage.cachedTokens = usage.promptTokens * 0.9; usage.promptTokens /= 3; }
    } });
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.layers.l2.cacheHeavyCount).toBe(60);
    expect(r.layers.l2.n).toBe(180);
    expect(r.reasons).not.toContain("calibration_median_out_of_range");
  });

  it("n kalibrasi <150 = INSUFFICIENT", () => {
    const live = makeLive({ mutate: (ev, usage, i) => { if (i >= 100) usage.promptTokens = 0; } });
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.verdict).toBe("INSUFFICIENT_DATA");
    expect(r.reasons).toContain("calibration_n_below_min");
  });
});

describe("L3 distribusi per-request", () => {
  it("skew: top1% mendominasi hemat = NO_GO", () => {
    const live = makeLive({ mutate: (ev, usage, i) => {
      if (i < 3) { ev.netSavedTokensEst = 900; ev.finalTokensEst = 100; usage.promptTokens = 100; }
      else { ev.netSavedTokensEst = 1; ev.finalTokensEst = 999; usage.promptTokens = 999; }
    } });
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.verdict).toBe("NO_GO");
    expect(r.reasons).toContain("top1pct_concentration_above_50pct");
  });

  it("overhead dominan: share negatif >40% = NO_GO, net negatif tidak di-clamp", () => {
    const live = makeLive({ mutate: (ev, usage, i) => {
      if (i % 2 === 0) {
        ev.netSavedTokensEst = -200; ev.finalTokensEst = 1200; usage.promptTokens = 1200;
      }
    } });
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.verdict).toBe("NO_GO");
    expect(r.reasons).toContain("negative_share_above_40pct");
    expect(r.layers.l3.shareNegative).toBeCloseTo(0.5, 5);
  });

  it("per-request attempt joined pertama, bukan per-attempt (retry tidak dobel)", () => {
    const live = makeLive();
    // Tambah attempt 2 joined untuk 120 request dengan net raksasa;
    // per-request harus tetap memakai attempt 1.
    for (let i = 0; i < 120; i++) {
      live.events.push({ ...live.events[i], attemptSeq: 2, netSavedTokensEst: 999,
        finalTokensEst: 1, ts: live.events[i].ts + 1000 });
      live.usageRows.push({ ...live.usageRows[i], attemptSeq: 2, promptTokens: 1 });
    }
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.layers.l3.requests).toBe(240);
    expect(r.layers.l3.netRawTokens).toBeLessThan(240 * 200);
  });

  it("pxpipe summary_invalid >1% applied = NO_GO", () => {
    const live = makeLive({ mutate: (ev, usage, i) => {
      ev.stages = { pxpipe: { applied: true, reason: i < 10 ? "summary_invalid" : null } };
    } });
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.verdict).toBe("NO_GO");
    expect(r.reasons).toContain("pxpipe_summary_invalid_above_1pct");
  });

  it("strata dominan >70% = CONDITIONAL; <3 strata eligible>=30 = CONDITIONAL", () => {
    const live = makeLive({ mutate: (ev, usage, i) => {
      if (i < 200) { ev.provider = "prov-utama"; ev.model = "model-utama"; ev.format = "openai";
        usage.provider = ev.provider; usage.model = ev.model; usage.format = ev.format; }
    } });
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.verdict).toBe("CONDITIONAL_GO");
    expect(r.conditionalReasons).toContain("dominant_stratum_above_70pct");
  });
});

describe("L4 replay korpus dedup", () => {
  it("korpus sesi lolos: agregat>=5%, median>=2%, kontrol negatif<=0.5%", () => {
    const sim = simulateSessionDedup(corpusSessions());
    expect(sim.sessions).toBeGreaterThanOrEqual(50);
    expect(sim.cappedAggregateSavedPct).toBeGreaterThanOrEqual(5);
    expect(sim.medianSavedPct).toBeGreaterThanOrEqual(2);
    expect(sim.negativeControlSavedPct).toBeLessThanOrEqual(0.5);
    expect(sim.checks.firstOccurrencePreserved).toBe(true);
    expect(sim.checks.orderPreserved).toBe(true);
    expect(sim.checks.toolPairsPreserved).toBe(true);
    expect(sim.checks.isErrorPreserved).toBe(true);
    expect(sim.checks.maxExpansionPct).toBeLessThanOrEqual(0.5);
  });

  it("gaming: satu sesi raksasa tidak bisa mengangkat agregat (cap kontribusi)", async () => {
    const big = "x".repeat(200_000);
    // Sesi raksasa harus masuk holdout supaya cap benar-benar diuji.
    const { createHash } = await import("crypto");
    let bigId = "gaming-big-0";
    for (let k = 0; createHash("sha256").update(bigId).digest()[0] % 100 < 70; k++) {
      bigId = `gaming-big-${k + 1}`;
    }
    const sessions = [];
    for (let s = 0; s < 60; s++) {
      sessions.push({ id: s === 0 ? bigId : `gaming-${s}`, negativeControl: s >= 54, turns: [
        { kind: "user", text: `sesi ${s}` },
        { kind: "tool_use", id: `tu-${s}`, text: "alat" },
        { kind: "tool_result", id: `tu-${s}`, text: s === 0 ? big : `unik ${s} ${"y".repeat(2000)}` },
        { kind: "tool_use", id: `tu2-${s}`, text: "alat" },
        { kind: "tool_result", id: `tu2-${s}`, text: s === 0 ? big : `beda ${s} ${"z".repeat(2000)}` },
      ] });
    }
    const sim = simulateSessionDedup(sessions);
    // Tanpa cap agregat terlihat besar; dengan cap kontribusi 5%
    // agregat jujur kecil -> gate L4 gagal.
    expect(sim.aggregateSavedPct).toBeGreaterThan(sim.cappedAggregateSavedPct);
    const r = evaluateCompressionGateU2({ ...makeLive(), corpusSessions: sessions });
    expect(r.verdict).toBe("NO_GO");
    expect(r.reasons).toContain("corpus_aggregate_saved_below_5pct");
  });

  it("duplikat hash dihitung sekali; is_error berulang tidak di-dedup", () => {
    const text = "hasil alat sintetis ".repeat(100);
    const err = "trace error sintetis ".repeat(100);
    const sim = simulateSessionDedup([{ id: "s1", turns: [
      { kind: "tool_use", id: "a", text: "alat" },
      { kind: "tool_result", id: "a", text },
      { kind: "tool_use", id: "b", text: "alat" },
      { kind: "tool_result", id: "b", text },
      { kind: "tool_use", id: "c", text: "alat" },
      { kind: "tool_result", id: "c", text },
      { kind: "tool_use", id: "d", text: "alat" },
      { kind: "tool_result", id: "d", text: err, isError: true },
      { kind: "tool_use", id: "e", text: "alat" },
      { kind: "tool_result", id: "e", text: err, isError: true },
    ] }]);
    // 2 duplikat non-error diganti stub; error utuh dua-duanya.
    expect(sim.duplicateReplacements).toBe(2);
    expect(sim.checks.isErrorPreserved).toBe(true);
  });
});

describe("verdict keseluruhan + opts clamp + skema tertutup", () => {
  it("live + korpus lolos semua = GO", () => {
    const r = evaluateCompressionGateU2({ ...makeLive(), corpusSessions: corpusSessions() });
    expect(r.verdict).toBe("GO");
    expect(r.synthetic).toBe(false);
    expect(r.scope).toBe("post_translate_chatcore");
    expect(r.notes).toContain("rtk_pipeline_pre_dispatch_not_measured");
  });

  it("sintetis saja maksimum CONDITIONAL_GO berlabel synthetic", () => {
    const scenario = deriveGateScenario(generateCompressionCorpus(), "clean");
    const r = evaluateCompressionGateU2(
      { ...scenario, corpusSessions: corpusSessions() }, { synthetic: true });
    expect(r.verdict).toBe("CONDITIONAL_GO");
    expect(r.synthetic).toBe(true);
    expect(r.conditionalReasons).toContain("synthetic_corpus_only");
  });

  it("tanpa korpus maksimum CONDITIONAL (replay belum ada)", () => {
    const r = evaluateCompressionGateU2({ ...makeLive() });
    expect(r.verdict).toBe("CONDITIONAL_GO");
    expect(r.conditionalReasons).toContain("corpus_replay_missing");
  });

  it("opts pelonggar di-clamp semua ambang; allowTestThresholds TIDAK membuka", () => {
    const r = evaluateCompressionGateU2(
      { ...makeLive({ n: 50 }), corpusSessions: corpusSessions() },
      { minEligible: 1, minSpanHours: 0, minCalibrationN: 1,
        maxNegativeShare: 1, allowTestThresholds: true });
    expect(r.thresholds.minEligible).toBe(COMPRESSION_GATE_U2_DEFAULTS.minEligible);
    expect(r.thresholds.minSpanHours).toBe(COMPRESSION_GATE_U2_DEFAULTS.minSpanHours);
    expect(r.thresholds.minCalibrationN).toBe(COMPRESSION_GATE_U2_DEFAULTS.minCalibrationN);
    expect(r.thresholds.maxNegativeShare).toBe(COMPRESSION_GATE_U2_DEFAULTS.maxNegativeShare);
    expect(r.verdict).toBe("INSUFFICIENT_DATA");
    expect(Object.isFrozen(COMPRESSION_GATE_U2_DEFAULTS)).toBe(true);
  });

  it("shuffle events/usage/sesi = laporan identik", () => {
    const live = makeLive();
    const sessions = corpusSessions();
    const a = evaluateCompressionGateU2({ ...live, corpusSessions: sessions });
    const b = evaluateCompressionGateU2({
      events: [...live.events].reverse(),
      usageRows: [...live.usageRows].reverse(),
      corpusSessions: [...sessions].reverse(),
    });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it("canary prompt/secret di event tidak bocor ke laporan", () => {
    const live = makeLive({ mutate: (ev) => {
      ev.prompt = "CANARY-PROMPT-U2"; ev.apiKey = "CANARY-KEY-U2";
      ev.provider = "CANARY-PROVIDER-U2"; // strata key harus disanitasi? provider sah charset
    } });
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    const blob = JSON.stringify(r);
    expect(blob).not.toContain("CANARY-PROMPT-U2");
    expect(blob).not.toContain("CANARY-KEY-U2");
  });
});

describe("sink hardening: allowlist + cap baris", () => {
  it("canary langsung ke sink {prompt,apiKey} tidak tertulis; event sah tetap tertulis", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shadow-u2-"));
    const ev = buildCompressionShadowEvent({
      requestId: "req-sink-1", attemptSeq: 1, provider: "prov", model: "m", format: "openai",
      snapshots: { baselineChars: 4000, afterRtkChars: 3000, afterHeadroomChars: 3000,
        afterInjectionsChars: 3000, afterPxpipeChars: 3000 },
      applied: { rtk: true, headroom: false, injections: false, pxpipe: false },
    });
    appendCompressionShadowEvent({ ...ev, prompt: "CANARY-PROMPT-SINK", apiKey: "CANARY-KEY-SINK" }, { dir });
    appendCompressionShadowEvent({ prompt: "CANARY-ONLY", apiKey: "CANARY-ONLY-KEY" }, { dir });
    appendCompressionShadowEvent({ ...ev, requestId: "req-sink-besar", provider: "x".repeat(70_000) }, { dir });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const raw = fs.readFileSync(path.join(dir, "events.jsonl"), "utf8");
    expect(raw).not.toContain("CANARY");
    const rows = readCompressionShadowEvents({ dir });
    // Event canary-only ditolak; event sah + event provider raksasa
    // (string >256 dibuang, baris cap 64KB tidak pernah tercapai
    // sesudah sanitasi) tertulis tersanitasi.
    expect(rows.map((r) => r.requestId).sort()).toEqual(["req-sink-1", "req-sink-besar"]);
    expect(rows.find((r) => r.requestId === "req-sink-1").netSavedTokensEst).toBe(250);
    expect(rows.find((r) => r.requestId === "req-sink-besar").provider).toBeUndefined();
    for (const line of raw.trim().split("\n")) expect(line.length).toBeLessThan(65_536);
    // dir 0700 / file 0600 untuk yang baru dibuat
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(dir, "events.jsonl")).mode & 0o777).toBe(0o600);
  });
});

describe("CLI offline read-only", () => {
  function runCli(args) {
    try {
      const stdout = execFileSync("node",
        [path.join(process.cwd(), "..", "scripts/compression-gate-u2.mjs"), ...args],
        { encoding: "utf8" });
      return { code: 0, stdout };
    } catch (e) {
      return { code: e.status, stdout: e.stdout || "", stderr: e.stderr || "" };
    }
  }

  it("exit code per verdict + legacy-window tanpa since exit 1 + traversal ditolak", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-u2-cli-"));
    const eventsDir = path.join(dir, "events");
    const corpusDir = path.join(dir, "corpus");
    fs.mkdirSync(eventsDir); fs.mkdirSync(corpusDir);
    const live = makeLive();
    fs.writeFileSync(path.join(eventsDir, "events.jsonl"),
      live.events.map((e) => JSON.stringify(e)).join("\n") + "\n{baris rusak\n");
    fs.writeFileSync(path.join(dir, "usage.json"), JSON.stringify(live.usageRows));
    fs.writeFileSync(path.join(corpusDir, "sessions.json"), JSON.stringify(corpusSessions()));
    fs.writeFileSync(path.join(corpusDir, "manifest.json"), JSON.stringify({ v: 1 }));

    const out = path.join(dir, "report.json");
    const ok = runCli(["--live", "--events-dir", eventsDir, "--usage", path.join(dir, "usage.json"),
      "--corpus", corpusDir, "--out", out]);
    expect(ok.code).toBe(0);
    const report = JSON.parse(fs.readFileSync(out, "utf8"));
    expect(report.verdict).toBe("GO");
    expect(report.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(report.accounting.malformedLines).toBe(1);

    // NO_GO -> exit 2
    const badUsage = path.join(dir, "usage-bad.json");
    fs.writeFileSync(badUsage, JSON.stringify(
      live.usageRows.map((u) => ({ ...u, promptTokens: u.promptTokens / 3 }))));
    const noGo = runCli(["--live", "--events-dir", eventsDir, "--usage", badUsage,
      "--corpus", corpusDir, "--out", path.join(dir, "r2.json")]);
    expect(noGo.code).toBe(2);

    // INSUFFICIENT -> exit 3 (events kosong)
    const emptyDir = path.join(dir, "empty"); fs.mkdirSync(emptyDir);
    const insuff = runCli(["--live", "--events-dir", emptyDir, "--usage", path.join(dir, "usage.json"),
      "--out", path.join(dir, "r3.json")]);
    expect(insuff.code).toBe(3);

    // legacy-window-explicit tanpa since = error exit 1
    const legacy = runCli(["--live", "--events-dir", eventsDir, "--usage", path.join(dir, "usage.json"),
      "--legacy-window-explicit", "--out", path.join(dir, "r4.json")]);
    expect(legacy.code).toBe(1);

    // since tanpa until = error exit 1 (wajib berpasangan)
    const unpaired = runCli(["--live", "--events-dir", eventsDir, "--usage", path.join(dir, "usage.json"),
      "--since", "2025-12-18T00:00:00Z", "--out", path.join(dir, "r5.json")]);
    expect(unpaired.code).toBe(1);

    // corpus traversal: symlink keluar corpus dir ditolak
    fs.symlinkSync(path.join(dir, "usage.json"), path.join(corpusDir, "sessions-link.json"));
    fs.writeFileSync(path.join(corpusDir, "sessions.json"),
      JSON.stringify({ file: "../usage.json" }));
    const trav = runCli(["--live", "--events-dir", eventsDir, "--usage", path.join(dir, "usage.json"),
      "--corpus", corpusDir, "--out", path.join(dir, "r6.json")]);
    expect(trav.code).toBe(1);
  });
});

describe("REVISE U2 reviewer P2/P3", () => {
  it("P2-1 penanda sintetis korpus memaksa synthetic walau caller lupa flag", () => {
    const scenario = deriveGateScenario(generateCompressionCorpus(), "clean");
    const r = evaluateCompressionGateU2({ ...scenario, corpusSessions: corpusSessions() });
    expect(r.synthetic).toBe(true);
    expect(r.verdict).not.toBe("GO");
    expect(r.conditionalReasons).toContain("synthetic_corpus_only");

    const live = makeLive({ mutate: (ev, usage, i) => {
      ev.provider = `prov-sintetis-${i % 3}`; usage.provider = ev.provider;
    } });
    const r2 = evaluateCompressionGateU2(
      { ...live, corpusSessions: corpusSessions() }, { synthetic: false });
    expect(r2.synthetic).toBe(true);
    expect(r2.verdict).not.toBe("GO");
  });

  it("P2-2 L0 span/hari hanya dari eligible (joined/missing/orphan), noUsage nyasar tidak mengangkat", () => {
    const live = makeLive({ spanHours: 1 });
    for (let i = 0; i < 10; i++) {
      live.events.push({ ...live.events[0], requestId: `req-nyasar-${i}`,
        ts: CORPUS_BASE_TS + 47 * HOUR + i * 1000 });
    }
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.verdict).toBe("INSUFFICIENT_DATA");
    expect(r.reasons).toContain("span_below_24h");
    expect(r.layers.l0.spanHours).toBeLessThan(24);

    // Orphan usage = eligible: ts-nya ikut span.
    const live2 = makeLive({ spanHours: 1 });
    live2.usageRows.push({ requestId: "req-orphan-jauh", attemptSeq: 1,
      provider: "prov-0", model: "model-0", format: "openai",
      promptTokens: 10, ts: CORPUS_BASE_TS + 47 * HOUR });
    const r2 = evaluateCompressionGateU2({ ...live2, corpusSessions: corpusSessions() });
    expect(r2.layers.l0.spanHours).toBeGreaterThanOrEqual(24);
    expect(r2.reasons).not.toContain("span_below_24h");
  });

  it("P2-3 L4 dedup sesi id+konten, holdout minimum, kontrol negatif minimum, holdout kosong INSUFFICIENT", async () => {
    const sessions = corpusSessions();
    const dup = simulateSessionDedup([...sessions, ...sessions.map((s) => ({ ...s }))]);
    expect(dup.sessions).toBe(sessions.length);
    expect(dup.duplicateSessionsDropped).toBe(sessions.length);
    const renamed = simulateSessionDedup([...sessions,
      ...sessions.map((s, i) => ({ ...s, id: `salinan-${i}` }))]);
    expect(renamed.sessions).toBe(sessions.length);

    const { createHash } = await import("crypto");
    const bucket = (id) => createHash("sha256").update(id).digest()[0] % 100;
    const mkSession = (id, s, negativeControl) => {
      const text = `hasil alat unik ${s} ` + "y".repeat(2000);
      return { id, negativeControl, turns: [
        { kind: "user", text: `sesi ${s}` },
        { kind: "tool_use", id: `tu-${s}`, text: "alat" },
        { kind: "tool_result", id: `tu-${s}`, text },
        { kind: "tool_use", id: `tu2-${s}`, text: "alat" },
        { kind: "tool_result", id: `tu2-${s}`,
          text: negativeControl ? `beda ${s} ` + "z".repeat(2000) : text },
      ] };
    };
    // Semua train (holdout kosong): dulu fallback train, sekarang INSUFFICIENT.
    const trainOnly = [];
    for (let s = 0; trainOnly.length < 60; s++) {
      const id = `train-saja-${s}`;
      if (bucket(id) < 70) trainOnly.push(mkSession(id, s, trainOnly.length >= 54));
    }
    const rTrain = evaluateCompressionGateU2({ ...makeLive(), corpusSessions: trainOnly });
    expect(rTrain.verdict).toBe("INSUFFICIENT_DATA");
    expect(rTrain.reasons).toContain("corpus_holdout_below_min");
    expect(rTrain.layers.l4.holdoutSessions).toBe(0);
    // Agregat holdout kosong = 0, bukan angka train yang menyamar.
    expect(simulateSessionDedup(trainOnly).aggregateSavedPct).toBe(0);
    expect(simulateSessionDedup(trainOnly).medianSavedPct).toBe(0);

    // Kontrol negatif <5: INSUFFICIENT walau sesi/holdout cukup.
    const fewNc = [];
    let holdoutSeen = 0;
    for (let s = 0; fewNc.length < 60; s++) {
      const id = `nc-sedikit-${s}`;
      if (bucket(id) >= 70) holdoutSeen++;
      fewNc.push(mkSession(id, 1000 + s, fewNc.length >= 58));
    }
    expect(holdoutSeen).toBeGreaterThanOrEqual(10);
    const rNc = evaluateCompressionGateU2({ ...makeLive(), corpusSessions: fewNc });
    expect(rNc.verdict).toBe("INSUFFICIENT_DATA");
    expect(rNc.reasons).toContain("corpus_negative_control_below_min");
  });

  it("P2-4 L3 request di bawah minimum = INSUFFICIENT", () => {
    const live = makeLive({ mutate: (ev, usage, i) => {
      if (i >= 140) { ev.baselineTokensEst = 0; ev.netSavedTokensEst = 0; }
    } });
    const r = evaluateCompressionGateU2({ ...live, corpusSessions: corpusSessions() });
    expect(r.layers.l3.requests).toBe(140);
    expect(r.verdict).toBe("INSUFFICIENT_DATA");
    expect(r.reasons).toContain("l3_requests_below_min");
  });

  it("P3-5 cacheHeavyRatio tidak bisa diturunkan; bootstrap verdict resamples>=1000 seed tetap", () => {
    const live = makeLive({ mutate: (ev, usage, i) => {
      if (i < 60) usage.cachedTokens = usage.promptTokens * 0.3;
    } });
    const r = evaluateCompressionGateU2(
      { ...live, corpusSessions: corpusSessions() },
      { cacheHeavyRatio: 0.1, bootstrapResamples: 10, bootstrapSeed: 999 });
    expect(r.thresholds.cacheHeavyRatio).toBe(COMPRESSION_GATE_U2_DEFAULTS.cacheHeavyRatio);
    expect(r.layers.l2.cacheHeavyCount).toBe(0);
    expect(r.layers.l3.bootstrapCi95.resamples).toBeGreaterThanOrEqual(1000);
    const def = evaluateCompressionGateU2(
      { ...live, corpusSessions: corpusSessions() }, { bootstrapResamples: 1000 });
    expect(r.layers.l3.bootstrapCi95).toEqual(def.layers.l3.bootstrapCi95);
  });

  it("P3-6 ts raksasa di luar rentang Date disaring, evaluator tidak throw", () => {
    const live = makeLive({ mutate: (ev, usage, i) => {
      if (i === 0) ev.ts = 1e20;
      if (i === 1) ev.ts = Number.MAX_SAFE_INTEGER;
    } });
    let r;
    expect(() => { r = evaluateCompressionGateU2(
      { ...live, corpusSessions: corpusSessions() }); }).not.toThrow();
    expect(r.layers.l0.spanHours).toBeLessThan(100);
    expect(["GO", "CONDITIONAL_GO", "NO_GO", "INSUFFICIENT_DATA"]).toContain(r.verdict);
  });

  it("P3-7 sink charset/cap provider/model/format/requestId + enum scope/estimator", () => {
    const clean = sanitizeCompressionShadowEvent({
      v: 1, requestId: "req sah!", provider: "CANARY PROVIDER!",
      model: "m".repeat(129), format: "f".repeat(33),
      scope: "scope-jahat", estimator: "estimator-jahat",
      baselineTokensEst: 10, netSavedTokensEst: 1,
    });
    expect(clean.provider).toBeUndefined();
    expect(clean.model).toBeUndefined();
    expect(clean.format).toBeUndefined();
    expect(clean.requestId).toBeUndefined();
    expect(clean.scope).toBeUndefined();
    expect(clean.estimator).toBeUndefined();
    expect(JSON.stringify(clean)).not.toContain("CANARY");
    const ok = sanitizeCompressionShadowEvent({
      v: 1, requestId: "req-1", provider: "prov", model: "gpt-6-sol[1m]",
      format: "openai", scope: "post_translate_chatcore", estimator: "chars4-v1",
    });
    expect(ok.model).toBe("gpt-6-sol[1m]");
    expect(ok.scope).toBe("post_translate_chatcore");
    expect(ok.estimator).toBe("chars4-v1");
  });

  it("P3-7 sink chmod best-effort dir/file existing ke 0700/0600", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shadow-u2-chmod-"));
    fs.chmodSync(dir, 0o755);
    fs.writeFileSync(path.join(dir, "events.jsonl"), "{}\n", { mode: 0o644 });
    fs.chmodSync(path.join(dir, "events.jsonl"), 0o644);
    appendCompressionShadowEvent({ v: 1, requestId: "req-chmod", attemptSeq: 1,
      provider: "prov", model: "m", format: "openai",
      baselineTokensEst: 10, netSavedTokensEst: 1 }, { dir });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(dir, "events.jsonl")).mode & 0o777).toBe(0o600);
    expect(readCompressionShadowEvents({ dir }).some((r) => r.requestId === "req-chmod")).toBe(true);
  });

  it("P3-8 p10=0 n cukup = spread gagal; finalTokensEst tak konsisten vs baseline-net = NO_GO", () => {
    const spread = makeLive({ mutate: (ev, usage, i) => {
      if (i < 30) {
        ev.netSavedTokensEst = ev.baselineTokensEst;
        ev.finalTokensEst = 0; usage.promptTokens = 100;
      }
    } });
    const r = evaluateCompressionGateU2({ ...spread, corpusSessions: corpusSessions() });
    expect(r.layers.l2.p10).toBe(0);
    expect(r.verdict).toBe("NO_GO");
    expect(r.reasons).toContain("calibration_spread_above_3x");

    const inconsistent = makeLive({ mutate: (ev, usage, i) => {
      if (i < 30) { ev.finalTokensEst = 10; usage.promptTokens = 10; }
    } });
    const r2 = evaluateCompressionGateU2(
      { ...inconsistent, corpusSessions: corpusSessions() });
    expect(r2.verdict).toBe("NO_GO");
    expect(r2.reasons).toContain("final_tokens_inconsistent");
    expect(r2.layers.l2.finalInconsistentCount).toBe(30);
  });

  it("P2-1/P3-6 CLI wajib --synthetic/--live eksplisit, hash mencakup mode+jendela, ts raksasa verdict terstruktur", () => {
    const runCli = (args) => {
      try {
        const stdout = execFileSync("node",
          [path.join(process.cwd(), "..", "scripts/compression-gate-u2.mjs"), ...args],
          { encoding: "utf8" });
        return { code: 0, stdout };
      } catch (e) {
        return { code: e.status, stdout: e.stdout || "", stderr: e.stderr || "" };
      }
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-u2-revise-"));
    const eventsDir = path.join(dir, "events");
    const corpusDir = path.join(dir, "corpus");
    fs.mkdirSync(eventsDir); fs.mkdirSync(corpusDir);
    const live = makeLive();
    live.events[0].ts = 1e20;
    fs.writeFileSync(path.join(eventsDir, "events.jsonl"),
      live.events.map((e) => JSON.stringify(e)).join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "usage.json"), JSON.stringify(live.usageRows));
    fs.writeFileSync(path.join(corpusDir, "sessions.json"), JSON.stringify(corpusSessions()));
    const base = ["--events-dir", eventsDir, "--usage", path.join(dir, "usage.json"),
      "--corpus", corpusDir];

    expect(runCli([...base, "--out", path.join(dir, "a.json")]).code).toBe(1);
    expect(runCli(["--live", "--synthetic", ...base,
      "--out", path.join(dir, "b.json")]).code).toBe(1);

    const liveOut = path.join(dir, "live.json");
    const liveRun = runCli(["--live", ...base, "--out", liveOut]);
    expect(liveRun.code).toBe(0);
    const liveReport = JSON.parse(fs.readFileSync(liveOut, "utf8"));
    expect(liveReport.verdict).toBe("GO");
    expect(liveReport.synthetic).toBe(false);

    const synOut = path.join(dir, "syn.json");
    expect(runCli(["--synthetic", ...base, "--out", synOut]).code).toBe(0);
    const synReport = JSON.parse(fs.readFileSync(synOut, "utf8"));
    expect(synReport.synthetic).toBe(true);
    expect(synReport.verdict).toBe("CONDITIONAL_GO");
    expect(synReport.inputHash).not.toBe(liveReport.inputHash);

    const winOut = path.join(dir, "win.json");
    expect(runCli(["--live", ...base,
      "--since", "2025-12-18T00:00:00Z", "--until", "2025-12-20T00:00:00Z",
      "--out", winOut]).code).toBe(0);
    const winReport = JSON.parse(fs.readFileSync(winOut, "utf8"));
    expect(winReport.inputHash).not.toBe(liveReport.inputHash);
  });
});
