// Regresi fix batch: SSRF P0-1/P0-2, Scan tipis/kanonik/PALSU,
// RTK maxLines hard cap, persona stacking.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import { fetchConfiguredTransport, assertPublicHostResolved } from "../../src/shared/utils/ssrfGuard.js";
import { proxyAwareFetch, setRawFetchForTests } from "../../open-sse/utils/proxyFetch.js";
import { aggregateVerdict } from "../../src/lib/yur/scan.js";
import { buildFreeRankings } from "../../src/lib/yur/freeRankings.js";
import { compressToolOutput } from "../../src/lib/yur/rtk.js";
import { gitLog } from "../../open-sse/rtk/filters/gitLog.js";
import { gitDiff } from "../../open-sse/rtk/filters/gitDiff.js";
import { resolvePersonaStack } from "../../src/lib/yur/persona.js";
import { stealthFetch, resetStealthSessionsForTests } from "../../src/lib/yur/tlsStealth.js";

// DNS terkontrol: rebind.example.com publik di lookup pertama, privat
// berikutnya (rebinding antara validasi awal dan hop same-origin).
vi.mock("node:dns", () => {
  let rebindCalls = 0;
  return { default: { promises: { lookup: async (host) => {
    if (host.endsWith(".invalid")) throw new Error("ENOTFOUND");
    if (host === "rebind.example.com") {
      rebindCalls++;
      return [{ address: rebindCalls === 1 ? "93.184.216.34" : "127.0.0.1", family: 4 }];
    }
    return [{ address: "93.184.216.34", family: 4 }];
  } } } };
});

const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const redirectRes = (loc) => new Response(null, { status: 302, headers: { location: loc } });

describe("SSRF P0-1 fetchConfiguredTransport (relay/proxy test koneksi)", () => {
  it("redirect cross-origin lewat transport: kredensial dicabut, manual dipaksa", async () => {
    const seen = [];
    const transport = async (url, init) => {
      seen.push({ url, redirect: init.redirect, auth: new Headers(init.headers).get("authorization"), key: new Headers(init.headers).get("x-custom-token") });
      return seen.length === 1 ? redirectRes("https://93.184.216.34/next") : new Response("ok", { status: 200 });
    };
    const r = await fetchConfiguredTransport("https://api.example.com/models",
      { headers: { Authorization: "Bearer SECRET", "x-custom-token": "SECRET2" } }, { transport });
    expect(r.status).toBe(200);
    expect(seen[0].redirect).toBe("manual");
    expect(seen[1].auth).toBeNull();
    expect(seen[1].key).toBeNull();
  });
  it("redirect ke metadata/LAN diblokir sebelum transport dipanggil lagi", async () => {
    let calls = 0;
    const transport = async () => { calls++; return redirectRes("http://169.254.169.254/latest/meta-data"); };
    await expect(fetchConfiguredTransport("https://api.example.com/models",
      { headers: { Authorization: "Bearer SECRET" } }, { transport })).rejects.toThrow(/Blocked/);
    expect(calls).toBe(1);
  });
  it("same-origin redirect tetap boleh + kredensial dipertahankan (provider sah 30x)", async () => {
    const seen = [];
    const transport = async (url, init) => {
      seen.push(new Headers(init.headers).get("authorization"));
      return seen.length === 1 ? redirectRes("/v1/models") : new Response("ok", { status: 200 });
    };
    const r = await fetchConfiguredTransport("https://api.example.com/models",
      { headers: { Authorization: "Bearer SECRET" } }, { transport });
    expect(r.status).toBe(200);
    expect(seen[1]).toBe("Bearer SECRET");
  });
  it("requirePublicInitial menolak base privat; tanpa itu base privat terkonfigurasi boleh", async () => {
    const transport = async () => new Response("ok", { status: 200 });
    await expect(fetchConfiguredTransport("http://127.0.0.1:11434/api/tags", {},
      { transport, requirePublicInitial: true })).rejects.toThrow(/Blocked/);
    const r = await fetchConfiguredTransport("http://127.0.0.1:11434/api/tags", {}, { transport });
    expect(r.status).toBe(200);
  });
  it("threading localCaller + guard strict terpasang di route test/proxy", () => {
    expect(read("src/app/api/providers/[id]/test/route.js")).toContain("localCaller: isLocalRequest(request)");
    expect(read("src/app/api/providers/test-batch/route.js")).toContain("localCaller: isLocalRequest(request)");
    const tu = read("src/app/api/providers/[id]/test/testUtils.js");
    expect(tu).toContain("fetchConfiguredTransport");
    expect(tu).toContain("const requirePublicInitial = !localCaller;");
    expect(tu.match(/requirePublicInitial,/g)).toHaveLength(3);
    expect(tu).toContain("assertPublicUrlResolved(effectiveProxy.vercelRelayUrl, { strictDns: true })");
    expect(read("src/app/api/settings/proxy-test/route.js").match(/strictDns: true/g)).toHaveLength(2);
    const pool = read("src/app/api/proxy-pools/[id]/test/route.js");
    expect(pool).toContain("isLocalRequest(request)");
    expect(pool).toContain("strictDns: true");
    expect(pool).toContain('redirect: "error"');
  });
  it("assertPublicHostResolved strictDns fail-closed untuk host tak ter-resolve", async () => {
    await expect(assertPublicHostResolved("http://host-tidak-ada-xyz.invalid:8080", { strictDns: true }))
      .rejects.toThrow(/Blocked/);
  });
});

describe("SSRF P0-2 proxyAwareFetch default redirect error", () => {
  it("tanpa redirect eksplisit diteruskan error; manual eksplisit dipertahankan", async () => {
    const seen = [];
    setRawFetchForTests(async (url, init) => { seen.push(init.redirect); return new Response("ok", { status: 200 }); });
    try {
      await proxyAwareFetch("https://api.example.com/v1/models", { headers: { Authorization: "Bearer x" } });
      await proxyAwareFetch("https://api.example.com/v1/models", { redirect: "manual" });
      await proxyAwareFetch("https://api.example.com/v1/models", { redirect: "follow" });
    } finally { setRawFetchForTests(null); }
    expect(seen).toEqual(["error", "manual", "follow"]);
  });
  it("refresh/token fetch eksplisit redirect error (11/11)", () => {
    const s = read("open-sse/services/tokenRefresh/providers.js");
    expect(s.match(/await fetch\(/g)).toHaveLength(11);
    expect(s.match(/redirect: "error"/g)).toHaveLength(11);
  });
  it("TLS adapter (stealth) default error: 30x throw, manual mengembalikan 30x", async () => {
    const loadWreq = async () => ({
      createSession: async () => ({
        fetch: async (url, opts) => new Response(null, {
          status: 302, headers: { location: "https://93.184.216.34/next", "x-redirect-mode": opts.redirect },
        }),
        close: async () => {},
      }),
    });
    try {
      await expect(stealthFetch("https://api.example.com/v1", { method: "POST", body: "{}" },
        { enabled: true, loadWreq, fallbackFetch: async () => new Response("fallback", { status: 200 }) }))
        .rejects.toThrow(/redirect mode is set to error/);
      const r = await stealthFetch("https://api.example.com/v1", { method: "POST", body: "{}", redirect: "manual" },
        { enabled: true, loadWreq, fallbackFetch: async () => new Response("fallback", { status: 200 }) });
      expect(r.status).toBe(302);
    } finally { resetStealthSessionsForTests(); }
    for (const f of ["open-sse/services/opencodeTlsClient.js", "open-sse/services/grokTlsClient.js"]) {
      const s = read(f);
      expect(s).toContain('includes(redirectRaw) ? redirectRaw : "error"');
      expect(s).not.toContain('|| "follow"');
    }
  });
});

describe("Scan: tipis tidak upsert, repo tolak tipis, sampling kanonik, rankings PALSU menang", () => {
  const t = (name, result, score, weight, strong) => ({ name, result, score, weight, strong });
  it("full bukti lemah saja = thinEvidence + belum-terverifikasi", () => {
    const r = aggregateVerdict([
      t("tok", "inconclusive", null, 20, true), t("id", "inconclusive", null, 10, true),
      t("bench", "inconclusive", null, 30, true), t("refusal", "pass", 100, 10, false),
      t("BI", "pass", 100, 10, false),
    ]);
    expect(r.thinEvidence).toBe(true);
    expect(r.verdict).toBe("belum-terverifikasi");
  });
  it("runFullScanImpl + repo + sampling terpasang guard/kanonik", () => {
    const scan = read("src/lib/yur/scan.js");
    expect(scan.match(/!thinEvidence && verdict !== "belum-terverifikasi"/g)).toHaveLength(2);
    const repo = read("src/lib/db/repos/yurRepo.js");
    expect(repo).toContain('if (verdict === "belum-terverifikasi") return;');
    expect(repo).toContain('verdict === "curiga" && (ev === "asli" || ev === "palsu")');
    expect(repo).toContain('verdict === "lolos-ringan" && (ev === "asli" || ev === "palsu" || ev === "curiga")');
    const sampling = read("src/lib/yur/sampling.js");
    expect(sampling).toContain("canonicalProviderModel(provider, model)");
    expect(sampling).toContain("provider: canon.provider, model: canon.model");
    expect(sampling).not.toContain("upsertMaskingStatus({ provider, model,");
  });
  it("rankings: baris PALSU menang atas asli/lolos, urutan apa pun", () => {
    const base = {
      rows: [], quotaStates: [], reservedMap: new Map(),
      catalog: [{ provider: "ag", modelId: "gemini-x", status: "active" }],
      freeProviders: new Set(["antigravity"]), nowMs: Date.now(), range: "24h",
    };
    for (const maskingRows of [
      [{ provider: "antigravity", model: "gemini-x", verdict: "asli" },
       { provider: "ag", model: "gemini-x", verdict: "palsu" }],
      [{ provider: "ag", model: "gemini-x", verdict: "palsu" },
       { provider: "antigravity", model: "gemini-x", verdict: "lolos-ringan" }],
    ]) {
      const out = buildFreeRankings({ ...base, maskingRows });
      expect(out.rankings).toHaveLength(0);
      expect(out.excluded).toHaveLength(1);
      expect(out.excluded[0].authenticityVerdict).toBe("palsu");
    }
  });
});

describe("RTK maxLines hard cap termasuk marker + preserved", () => {
  it("preserved diagnostik diprioritaskan dalam budget, total <= maxLines", () => {
    const lines = [];
    for (let i = 0; i < 200; i++) lines.push(i % 4 === 0 ? `ERROR failure at step ${i}` : `ordinary output line ${i} padding padding`);
    const r = compressToolOutput(lines.join("\n"), { enabled: true, maxLines: 10 });
    const out = r.text.split("\n");
    expect(out.length).toBeLessThanOrEqual(10);
    expect(r.text).toContain("truncated by");
    expect(out.filter((l) => l.includes("ERROR")).length).toBeGreaterThanOrEqual(5);
  });
  it("maxLines kecil (1/2/3) tetap hard cap", () => {
    const input = Array.from({ length: 100 }, (_, i) => `ERROR boom ${i} ${"x".repeat(20)}`).join("\n");
    for (const maxLines of [1, 2, 3]) {
      const r = compressToolOutput(input, { enabled: true, maxLines });
      expect(r.text.split("\n").length).toBeLessThanOrEqual(maxLines);
    }
  });
  it("gitLog/gitDiff maxLines termasuk marker", () => {
    const log = Array.from({ length: 50 }, (_, i) => `commit ${String(i).padStart(7, "0")}\n    subject ${i}`).join("\n");
    expect(gitLog(log, 10).split("\n").length).toBeLessThanOrEqual(10);
    const diff = ["diff --git a/a b/a", "@@ -1 +1 @@",
      ...Array.from({ length: 100 }, (_, i) => `+line ${i}`)].join("\n");
    expect(gitDiff(diff, 10).split("\n").length).toBeLessThanOrEqual(10);
  });
});

describe("Persona stacking: disabled opt-out, legacy posisi combo, keyword", () => {
  const presets = [
    { id: "g", prompt: "GLOBAL" }, { id: "c", prompt: "COMBO" },
    { id: "p", prompt: "PROVIDER" }, { id: "m", prompt: "MODEL" },
    { id: "k", prompt: "KEYWORD", keywords: ["gemini"] },
  ];
  const req = { presets, comboName: "Hidrogen", providerId: "antigravity", modelId: "antigravity/gemini-x", stacking: true };
  const texts = (plan) => plan.prepend.map((x) => x.text);
  it("disabled binding cocok = opt-out semua lapis + legacy + keyword", () => {
    const plan = resolvePersonaStack({
      ...req,
      bindings: {
        global: { "*": { enabled: true, presetId: "g" } },
        combo: { Hidrogen: { enabled: true, presetId: "c" } },
        model: { "antigravity/gemini-x": { enabled: false, presetId: "m" } },
      },
      legacyPreset: { id: "legacy", prompt: "LEGACY" },
    });
    expect(texts(plan)).toEqual([]);
    expect(plan.scopes).toEqual([]);
  });
  it("legacy masuk posisi combo walau global/provider terisi", () => {
    const plan = resolvePersonaStack({
      ...req,
      bindings: {
        global: { "*": { enabled: true, presetId: "g" } },
        provider: { antigravity: { enabled: true, presetId: "p" } },
      },
      legacyPreset: { id: "legacy", prompt: "LEGACY" },
    });
    expect(texts(plan)).toEqual(["GLOBAL", "LEGACY", "PROVIDER", "KEYWORD"]);
    expect(plan.scopes).toEqual(["global", "combo", "provider", "keyword"]);
  });
  it("keyword ikut stacking lapis terakhir, tidak dobel bila sudah binding", () => {
    const plan = resolvePersonaStack({
      ...req,
      bindings: { combo: { Hidrogen: { enabled: true, presetId: "c" } } },
    });
    expect(texts(plan)).toEqual(["COMBO", "KEYWORD"]);
    const dup = resolvePersonaStack({
      ...req,
      bindings: { combo: { Hidrogen: { enabled: true, presetId: "k" } } },
    });
    expect(texts(dup)).toEqual(["KEYWORD"]);
  });
});

describe("REVISE e55f0426 B1/B2/B3 + stealthFetch normalisasi", () => {
  it("B1: CI mendaftarkan tes fix-batch + nous", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toContain("unit/fix-batch-ssrf-scan-rtk-persona.test.js");
    expect(ci).toContain("unit/nous-provider-routes.test.js");
  });
  it("B2: requirePublicInitial revalidasi DNS hop same-origin (rebind diblokir)", async () => {
    let calls = 0;
    const transport = async () => { calls++; return redirectRes("/next"); };
    await expect(fetchConfiguredTransport("https://rebind.example.com/a", {},
      { transport, requirePublicInitial: true })).rejects.toThrow(/Blocked/);
    expect(calls).toBe(1);
  });
  it("B3: caller redirect sah manual+guard eksplisit", () => {
    const grok = read("open-sse/executors/grok-web.js");
    expect(grok).toContain("grokAssetDownload");
    expect(grok).toContain("requirePublicInitial: true");
    expect(read("open-sse/handlers/imageProviders/_base.js")).toContain("fetchPublic(url)");
    const fal = read("open-sse/handlers/imageProviders/falAi.js");
    expect(fal).toContain("fetchPublic(status_url");
    expect(fal).toContain("fetchPublic(response_url");
    const uc = read("open-sse/executors/uc-web.js");
    expect(uc.match(/fetchPublic\(url/g)).toHaveLength(2);
  });
  it("stealthFetch normalisasi: fallback menerima redirect error, nilai tak sah -> error", async () => {
    const seen = [];
    const fallbackFetch = async (u, i) => { seen.push(i.redirect); return new Response("fb", { status: 200 }); };
    await stealthFetch("https://api.example.com/v1", { method: "POST", body: "{}" },
      { enabled: false, fallbackFetch });
    await stealthFetch("https://api.example.com/v1", { redirect: " FOLLOW " },
      { enabled: false, fallbackFetch });
    await stealthFetch("https://api.example.com/v1", { redirect: "bogus" },
      { enabled: false, fallbackFetch });
    expect(seen).toEqual(["error", "follow", "error"]);
  });
  it("stealthFetch normalisasi header: dedupe case-insensitive, terakhir menang", async () => {
    let captured;
    const loadWreq = async () => ({
      createSession: async () => ({
        fetch: async (url, opts) => { captured = opts; return new Response("ok", { status: 200 }); },
        close: async () => {},
      }),
    });
    try {
      await stealthFetch("https://api.example.com/v1",
        { headers: { "User-Agent": "pertama", "user-agent": "kedua", "X-Api-Key": "k" } },
        { enabled: true, loadWreq, fallbackFetch: async () => new Response("fb", { status: 200 }) });
    } finally { resetStealthSessionsForTests(); }
    expect(captured.headers["User-Agent"]).toBe("kedua");
    expect(captured.headers["user-agent"]).toBeUndefined();
    expect(captured.headers["X-Api-Key"]).toBe("k");
    expect(captured.redirect).toBe("manual");
  });
  it("proxyAwareFetch redirect tak sah dinormalisasi error", async () => {
    const seen = [];
    setRawFetchForTests(async (url, init) => { seen.push(init.redirect); return new Response("ok", { status: 200 }); });
    try {
      await proxyAwareFetch("https://api.example.com/v1", { redirect: "bogus" });
      await proxyAwareFetch("https://api.example.com/v1", { redirect: " Manual " });
    } finally { setRawFetchForTests(null); }
    expect(seen).toEqual(["error", "manual"]);
  });
});
