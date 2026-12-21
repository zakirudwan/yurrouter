/**
 * U2 korpus sintetis kompresi (21 Des 2026): generator deterministik
 * seeded, 100% sintetis kosakata tertutup. Nol baca DATA_DIR/usage/
 * env/file user, nol Math.random/Date.now/randomUUID di helper.
 * Korpus dipakai membuktikan arah saver asli (compressMessages) dan
 * menurunkan skenario gate — BUKAN data nyata, tidak pernah jadi
 * dasar klaim GO penuh.
 */
import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  COMPRESSION_CORPUS_SEED,
  CORPUS_RTK_CATEGORIES,
  CORPUS_SPECIAL_CATEGORIES,
  generateCompressionCorpus,
  corpusManifest,
  canonicalCorpusSha256,
  deriveGateScenario,
  buildCorpusSessions,
  extractCaseText,
} from "../helpers/compressionCorpus.js";
import { compressMessages } from "../../open-sse/rtk/index.js";
import { buildCompressionShadowEvent } from "../../open-sse/rtk/compressionShadow.js";
import { computeCompressionShadowGate } from "../../src/lib/yur/compressionShadowGate.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe("korpus sintetis: determinisme + anggaran", () => {
  it("seed sama = korpus identik byte-per-byte, seed beda = beda", () => {
    const a = generateCompressionCorpus();
    const b = generateCompressionCorpus({ seed: COMPRESSION_CORPUS_SEED });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const c = generateCompressionCorpus({ seed: COMPRESSION_CORPUS_SEED + 1 });
    expect(canonicalCorpusSha256(c)).not.toBe(canonicalCorpusSha256(a));
  });

  it(">=220 kasus (target 240), semua kategori RTK 12 + khusus, 4 format, pita ukuran", () => {
    const cases = generateCompressionCorpus();
    expect(cases.length).toBeGreaterThanOrEqual(220);
    expect(cases.length).toBe(240);
    const cats = new Set(cases.map((c) => c.category));
    for (const cat of CORPUS_RTK_CATEGORIES) expect(cats.has(cat), cat).toBe(true);
    expect(CORPUS_RTK_CATEGORIES).toHaveLength(12);
    for (const cat of CORPUS_SPECIAL_CATEGORIES) expect(cats.has(cat), cat).toBe(true);
    const formats = new Set(cases.map((c) => c.format));
    expect([...formats].sort()).toEqual(["claude", "cursor", "kiro", "openai"]);
    const bands = new Set(cases.map((c) => c.sizeBand));
    expect(bands.size).toBeGreaterThanOrEqual(3);
    const ids = new Set(cases.map((c) => c.id));
    expect(ids.size).toBe(cases.length);
  });

  it("totalChars anggaran <=4jt dan cocok dengan manifest", () => {
    const cases = generateCompressionCorpus();
    const manifest = corpusManifest(cases);
    expect(manifest.totalChars).toBeLessThanOrEqual(4_000_000);
    expect(manifest.totalChars).toBeGreaterThan(0);
    expect(manifest.v).toBe(1);
    expect(manifest.seed).toBe(COMPRESSION_CORPUS_SEED);
    expect(manifest.counts.total).toBe(cases.length);
    expect(manifest.sha256).toBe(canonicalCorpusSha256(cases));
    expect(manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("manifest fixture di repo cocok dengan generator (tanpa body mentah)", () => {
    const fixture = JSON.parse(fs.readFileSync(
      path.join(__dirname, "../fixtures/compression-corpus/manifest.json"), "utf8"));
    expect(fixture).toEqual(corpusManifest(generateCompressionCorpus()));
    expect(JSON.stringify(fixture)).not.toContain("messages");
    expect(JSON.stringify(fixture)).not.toContain("tool_result");
  });

  it("helper nol Math.random/Date.now/randomUUID/env/DATA_DIR (scanner sumber)", () => {
    const src = fs.readFileSync(path.join(__dirname, "../helpers/compressionCorpus.js"), "utf8");
    for (const banned of ["Math.random", "Date.now", "randomUUID", "process.env", "DATA_DIR", "readFileSync"]) {
      expect(src.includes(banned), banned).toBe(false);
    }
  });

  it("scanner secret: korpus tidak mengandung pola kunci/token nyata", () => {
    const blob = JSON.stringify(generateCompressionCorpus());
    for (const re of [/sk-[A-Za-z0-9]{16,}/, /ghp_[A-Za-z0-9]{16,}/, /AKIA[0-9A-Z]{16}/,
      /-----BEGIN/, /Bearer\s+[A-Za-z0-9._-]{16,}/, /api[_-]?key\s*[:=]\s*\S+/i]) {
      expect(re.test(blob), String(re)).toBe(false);
    }
  });
});

describe("korpus lewat compressMessages asli: arah kategori", () => {
  it("kategori RTK menyusut, preserved/noop tidak berubah", () => {
    const cases = generateCompressionCorpus();
    let shrunk = 0;
    for (const c of cases) {
      const body = JSON.parse(JSON.stringify(c.body));
      const before = extractCaseText(body, c.format);
      compressMessages(body, true);
      const after = extractCaseText(body, c.format);
      if (c.expect.direction === "shrink") {
        expect(after.length, `${c.id} ${c.category} ${c.format}`).toBeLessThan(before.length);
        shrunk++;
      } else if (c.expect.direction === "preserve" || c.expect.direction === "noop") {
        expect(after, `${c.id} ${c.category}`).toBe(before);
      } else {
        expect(after.length).toBeLessThanOrEqual(before.length);
      }
    }
    expect(shrunk).toBeGreaterThan(100);
  });

  it("is_error preserved persis termasuk penanda uniknya", () => {
    const cases = generateCompressionCorpus().filter((c) => c.category === "is-error-preserved");
    expect(cases.length).toBeGreaterThan(0);
    for (const c of cases) {
      const body = JSON.parse(JSON.stringify(c.body));
      compressMessages(body, true);
      expect(extractCaseText(body, c.format)).toContain(c.expect.preservedMarker);
    }
  });

  it("cursor: shape tool_result tetap terkompresi compressMessages (blind spot shadow dicatat terpisah)", () => {
    const cases = generateCompressionCorpus().filter(
      (c) => c.format === "cursor" && c.expect.direction === "shrink");
    expect(cases.length).toBeGreaterThan(0);
    for (const c of cases.slice(0, 5)) {
      const body = JSON.parse(JSON.stringify(c.body));
      const before = extractCaseText(body, c.format).length;
      compressMessages(body, true);
      expect(extractCaseText(body, c.format).length).toBeLessThan(before);
    }
  });
});

describe("deriveGateScenario + sesi korpus", () => {
  it("clean: gate U1 valid, join 100%", () => {
    const { events, usageRows } = deriveGateScenario(generateCompressionCorpus(), "clean");
    const gate = computeCompressionShadowGate({ events, usageRows });
    expect(gate.valid).toBe(true);
    expect(gate.joinRate).toBe(1);
    expect(gate.eligible).toBeGreaterThanOrEqual(200);
  });

  it("mutasi skenario merusak gate dengan alasan yang benar", () => {
    const cases = generateCompressionCorpus();
    const orphan = deriveGateScenario(cases, "orphan_burst");
    const gOrphan = computeCompressionShadowGate(orphan);
    expect(gOrphan.valid).toBe(false);
    expect(gOrphan.orphan).toBeGreaterThan(0);
    expect(gOrphan.invalidReasons).toContain("join_rate_below_95");

    const missing = deriveGateScenario(cases, "missing_fallback");
    const gMissing = computeCompressionShadowGate(missing);
    expect(gMissing.missing).toBeGreaterThan(0);
    expect(gMissing.valid).toBe(false);

    const keyless = deriveGateScenario(cases, "keyless");
    expect(computeCompressionShadowGate(keyless).invalidReasons)
      .toContain("keyless_events_above_1pct");

    const legacy = deriveGateScenario(cases, "legacy_window");
    expect(computeCompressionShadowGate(legacy).invalidReasons)
      .toContain("legacy_usage_above_1pct");
    expect(computeCompressionShadowGate(legacy, { legacyWindowExplicit: true }).valid).toBe(true);

    const flood = deriveGateScenario(cases, "no_usage_flood");
    expect(computeCompressionShadowGate(flood).invalidReasons)
      .toContain("no_usage_above_40pct");

    const dup = deriveGateScenario(cases, "duplicate");
    const gDup = computeCompressionShadowGate(dup);
    expect(gDup.invalidReasons).toContain("duplicate_events_above_1pct");
  });

  it("skenario deterministik + shuffle input gate identik", () => {
    const cases = generateCompressionCorpus();
    const a = deriveGateScenario(cases, "clean");
    const b = deriveGateScenario(cases, "clean");
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const shuffled = {
      events: [...a.events].reverse(),
      usageRows: [...a.usageRows].reverse(),
    };
    const g1 = computeCompressionShadowGate(a);
    const g2 = computeCompressionShadowGate(shuffled);
    expect(g2.eligible).toBe(g1.eligible);
    expect(g2.joined).toBe(g1.joined);
    expect(g2.netSavedTokensEstJoined).toBe(g1.netSavedTokensEstJoined);
  });

  it("buildCorpusSessions: sesi multi-turn dengan duplikat tool result + kontrol negatif", () => {
    const sessions = buildCorpusSessions(generateCompressionCorpus());
    expect(sessions.length).toBeGreaterThanOrEqual(60);
    expect(sessions.some((s) => s.negativeControl === true)).toBe(true);
    expect(sessions.some((s) => s.negativeControl !== true)).toBe(true);
    for (const s of sessions) {
      expect(Array.isArray(s.turns)).toBe(true);
      expect(s.turns.length).toBeGreaterThanOrEqual(2);
    }
    const again = buildCorpusSessions(generateCompressionCorpus());
    expect(JSON.stringify(again)).toBe(JSON.stringify(sessions));
  });
});

describe("injeksi overhead + headroom mock boundary + pxpipe (event builder asli)", () => {
  it("injeksi yang membengkakkan body = overhead signed, net bisa negatif", () => {
    const ev = buildCompressionShadowEvent({
      requestId: "req-inj-1", attemptSeq: 1, provider: "synthetic", model: "m1", format: "openai",
      snapshots: { baselineChars: 4000, afterRtkChars: 4000, afterHeadroomChars: 4000,
        afterInjectionsChars: 8000, afterPxpipeChars: 8000 },
      applied: { rtk: false, headroom: false, injections: true, pxpipe: false },
    });
    expect(ev.stages.injections.overheadTokensEst).toBe(1000);
    expect(ev.netSavedTokensEst).toBe(-1000);
    expect(ev.netSavedPct).toBe(-100);
  });

  it("headroom hanya dimock di boundary eksternal (fetch proxy), builder tetap asli", async () => {
    // Boundary: compressWithHeadroom memanggil proxy eksternal; di tes
    // kita mock modul boundary itu saja, bukan builder/gate internal.
    const headroomBoundary = vi.fn(async (body) => ({
      body, stats: { applied: true, charsBefore: 4000, charsAfter: 3000 },
    }));
    const { stats } = await headroomBoundary({ messages: [] });
    const ev = buildCompressionShadowEvent({
      requestId: "req-hr-1", attemptSeq: 1, provider: "synthetic", model: "m1", format: "openai",
      snapshots: { baselineChars: stats.charsBefore, afterRtkChars: stats.charsBefore,
        afterHeadroomChars: stats.charsAfter, afterInjectionsChars: stats.charsAfter,
        afterPxpipeChars: stats.charsAfter },
      applied: { rtk: false, headroom: true, injections: false, pxpipe: false },
    });
    expect(ev.stages.headroom.grossSavedTokensEst).toBe(250);
    expect(headroomBoundary).toHaveBeenCalledTimes(1);
  });

  it("pxpipe summary_invalid delta 0, bukan hemat 100%", () => {
    const ev = buildCompressionShadowEvent({
      requestId: "req-px-1", attemptSeq: 1, provider: "synthetic", model: "m1", format: "claude",
      snapshots: { baselineChars: 4000, afterRtkChars: 4000, afterHeadroomChars: 4000,
        afterInjectionsChars: 4000, afterPxpipeChars: 9000 },
      applied: { rtk: false, headroom: false, injections: false, pxpipe: true },
      pxpipeSummary: { applied: true, tokensAfterEst: -5, originalChars: 4000, compressedBodyChars: 9000 },
    });
    expect(ev.stages.pxpipe.reason).toBe("summary_invalid");
    expect(ev.stages.pxpipe.deltaTokensEst).toBe(0);
    expect(ev.netSavedTokensEst).toBe(0);
  });
});
