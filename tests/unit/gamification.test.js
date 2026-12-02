// YurRouter Fase F (item 33) — Gamifikasi sederhana.
//
// Fungsi murni: tiap badge didapat tepat saat syarat terpenuhi (tidak
// sebelum), poin sesuai rumus, leaderboard terurut benar, data kosong
// menghasilkan respons valid tanpa crash. Tidak ada I/O di sini
// (getGamificationData yang membaca repo tidak dites di file ini).

import { describe, expect, it } from "vitest";
import {
  BADGE_DEFS,
  evaluateBadges,
  calculatePoints,
  buildComboLeaderboard,
  buildModelLeaderboard,
  buildGamificationData,
  countConnectedProviders,
  countFreeModelsUsed,
  summarizeLivenessScans,
  isSmartRoutingDecision,
} from "@/lib/yur/gamification.js";
import { NAV_ITEMS } from "@/shared/constants/navigation";

const EMPTY_STATS = {
  providerCount: 0,
  comboCount: 0,
  freeModelsUsed: 0,
  routedRequests: 0,
  smartRequests: 0,
  scannedProviders: 0,
  healthyProviders: 0,
};

function earnedMap(stats) {
  return Object.fromEntries(evaluateBadges(stats).map((b) => [b.id, b.didapat]));
}

describe("evaluateBadges", () => {
  it("data kosong: semua badge belum didapat", () => {
    const out = evaluateBadges(EMPTY_STATS);
    expect(out).toHaveLength(7);
    expect(out.every((b) => b.didapat === false)).toBe(true);
    // Def tiap badge lengkap.
    for (const b of out) {
      expect(b.id).toBeTruthy();
      expect(b.nama).toBeTruthy();
      expect(b.deskripsi).toBeTruthy();
      expect(b.syarat).toBeTruthy();
    }
    expect(new Set(out.map((b) => b.id)).size).toBe(out.length);
  });

  it("data kosong total (tanpa argumen / null) tidak crash", () => {
    expect(evaluateBadges().every((b) => !b.didapat)).toBe(true);
    expect(evaluateBadges(null).every((b) => !b.didapat)).toBe(true);
  });

  it("provider-pertama tepat di 1 provider, tiga-provider tepat di 3", () => {
    expect(earnedMap({ ...EMPTY_STATS, providerCount: 0 })["provider-pertama"]).toBe(false);
    expect(earnedMap({ ...EMPTY_STATS, providerCount: 1 })["provider-pertama"]).toBe(true);
    expect(earnedMap({ ...EMPTY_STATS, providerCount: 2 })["tiga-provider"]).toBe(false);
    expect(earnedMap({ ...EMPTY_STATS, providerCount: 3 })["tiga-provider"]).toBe(true);
  });

  it("combo-pertama tepat di 1 combo", () => {
    expect(earnedMap({ ...EMPTY_STATS, comboCount: 0 })["combo-pertama"]).toBe(false);
    expect(earnedMap({ ...EMPTY_STATS, comboCount: 1 })["combo-pertama"]).toBe(true);
  });

  it("penjelajah-gratis tepat di 3 model gratis berbeda", () => {
    expect(earnedMap({ ...EMPTY_STATS, freeModelsUsed: 2 })["penjelajah-gratis"]).toBe(false);
    expect(earnedMap({ ...EMPTY_STATS, freeModelsUsed: 3 })["penjelajah-gratis"]).toBe(true);
  });

  it("request-100 tepat di 100 request ter-routing", () => {
    expect(earnedMap({ ...EMPTY_STATS, routedRequests: 99 })["request-100"]).toBe(false);
    expect(earnedMap({ ...EMPTY_STATS, routedRequests: 100 })["request-100"]).toBe(true);
  });

  it("rute-cerdas tepat di 10 request smart-routing", () => {
    expect(earnedMap({ ...EMPTY_STATS, smartRequests: 9 })["rute-cerdas"]).toBe(false);
    expect(earnedMap({ ...EMPTY_STATS, smartRequests: 10 })["rute-cerdas"]).toBe(true);
  });

  it("semua-sehat: butuh minimal 1 scan, dan semua lolos", () => {
    expect(earnedMap(EMPTY_STATS)["semua-sehat"]).toBe(false);
    expect(earnedMap({ ...EMPTY_STATS, scannedProviders: 2, healthyProviders: 1 })["semua-sehat"]).toBe(false);
    expect(earnedMap({ ...EMPTY_STATS, scannedProviders: 2, healthyProviders: 2 })["semua-sehat"]).toBe(true);
    expect(earnedMap({ ...EMPTY_STATS, scannedProviders: 1, healthyProviders: 1 })["semua-sehat"]).toBe(true);
  });

  it("aktivitas penuh: semua badge didapat", () => {
    const full = {
      providerCount: 3, comboCount: 2, freeModelsUsed: 4,
      routedRequests: 150, smartRequests: 20,
      scannedProviders: 2, healthyProviders: 2,
    };
    expect(Object.values(earnedMap(full)).every(Boolean)).toBe(true);
    expect(BADGE_DEFS).toHaveLength(7);
  });
});

describe("calculatePoints", () => {
  it("data kosong = 0 poin", () => {
    expect(calculatePoints(EMPTY_STATS)).toBe(0);
    expect(calculatePoints()).toBe(0);
  });

  it("rumus: +1/request, +10/combo, +5/provider, +20 scan lolos penuh", () => {
    // 100 req + 2 combo + 3 provider + sehat = 100+20+15+20 = 155
    expect(calculatePoints({
      providerCount: 3, comboCount: 2, freeModelsUsed: 0,
      routedRequests: 100, smartRequests: 0,
      scannedProviders: 1, healthyProviders: 1,
    })).toBe(155);
    // Tanpa scan lolos penuh: bonus 20 hilang.
    expect(calculatePoints({
      providerCount: 3, comboCount: 2, freeModelsUsed: 0,
      routedRequests: 100, smartRequests: 0,
      scannedProviders: 1, healthyProviders: 0,
    })).toBe(135);
    // Tanpa scan sama sekali: bonus juga hilang.
    expect(calculatePoints({
      providerCount: 1, comboCount: 1, freeModelsUsed: 0,
      routedRequests: 5, smartRequests: 0,
      scannedProviders: 0, healthyProviders: 0,
    })).toBe(5 + 10 + 5);
  });
});

describe("buildComboLeaderboard", () => {
  const combos = [
    { name: "coding", models: ["antigravity/gemini-3-flash", "opencode/gpt-5"] },
    { name: "ringan", models: ["mmf/mimo-auto"] },
    { name: "kosong", models: ["x/y"] },
  ];
  const decisions = [
    { chosenModel: "antigravity/gemini-3-flash" },
    { chosenModel: "antigravity/gemini-3-flash" },
    { chosenModel: "opencode/gpt-5" },
    { chosenModel: "mmf/mimo-auto" },
    // Baris chaos memakai nama combo sebagai chosenModel.
    { chosenModel: "ringan" },
    { chosenModel: "model-lain/yang-tak-ada" },
    { chosenModel: null },
  ];

  it("menghitung request per combo dari chosenModel (nama combo + anggota)", () => {
    const out = buildComboLeaderboard(combos, decisions);
    expect(out).toEqual([
      { name: "coding", requests: 3 },
      { name: "ringan", requests: 2 },
    ]);
    // Combo tanpa request tidak masuk peringkat.
    expect(out.some((c) => c.name === "kosong")).toBe(false);
  });

  it("terurut menurun, top 5, data kosong aman", () => {
    expect(buildComboLeaderboard([], [])).toEqual([]);
    expect(buildComboLeaderboard(combos, [])).toEqual([]);
    expect(buildComboLeaderboard(null, null)).toEqual([]);
    const many = Array.from({ length: 8 }, (_, i) => ({ name: `c${i}`, models: [`p/m${i}`] }));
    const rows = [];
    many.forEach((c, i) => { for (let k = 0; k < i + 1; k++) rows.push({ chosenModel: `p/m${i}` }); });
    const top = buildComboLeaderboard(many, rows);
    expect(top).toHaveLength(5);
    expect(top[0]).toEqual({ name: "c7", requests: 8 });
    expect(top[4]).toEqual({ name: "c3", requests: 4 });
  });
});

describe("buildModelLeaderboard", () => {
  it("terurut menurun berdasarkan request, top 5", () => {
    const stats = [
      { model: "a", provider: "p1", requests: 5 },
      { model: "b", provider: "p1", requests: 20 },
      { model: "c", provider: "p2", requests: 20 },
      { model: "d", provider: "p2", requests: 0 },
      { model: "", provider: "p2", requests: 99 },
    ];
    const out = buildModelLeaderboard(stats);
    // Seri 20: urut nama model A–Z (b sebelum c).
    expect(out).toEqual([
      { model: "b", provider: "p1", requests: 20 },
      { model: "c", provider: "p2", requests: 20 },
      { model: "a", provider: "p1", requests: 5 },
    ]);
  });

  it("data kosong aman", () => {
    expect(buildModelLeaderboard([])).toEqual([]);
    expect(buildModelLeaderboard(null)).toEqual([]);
    expect(buildModelLeaderboard(undefined)).toEqual([]);
  });
});

describe("countConnectedProviders", () => {
  it("hitung provider unik yang aktif; nonaktif tidak dihitung", () => {
    expect(countConnectedProviders([])).toBe(0);
    expect(countConnectedProviders(null)).toBe(0);
    expect(countConnectedProviders([
      { provider: "antigravity", isActive: true },
      { provider: "antigravity", isActive: true },
      { provider: "opencode", isActive: true },
      { provider: "cursor", isActive: false },
      { provider: null, isActive: true },
    ])).toBe(2);
  });
});

describe("countFreeModelsUsed", () => {
  it("hitung model gratis berbeda yang dipakai; di luar katalog tidak dihitung", () => {
    const catalog = [
      { provider: "mmf", modelId: "mimo-auto" },
      { provider: "antigravity", modelId: "gemini-3-flash" },
      { provider: "opencode", modelId: "deepseek" },
    ];
    const modelStats = [
      { model: "mimo-auto", provider: "mmf", requests: 10 },
      { model: "gemini-3-flash", provider: "antigravity", requests: 3 },
      { model: "gpt-5", provider: "opencode", requests: 7 },
      { model: "deepseek", provider: "opencode", requests: 0 },
    ];
    expect(countFreeModelsUsed(catalog, modelStats)).toBe(2);
    expect(countFreeModelsUsed([], modelStats)).toBe(0);
    expect(countFreeModelsUsed(catalog, [])).toBe(0);
  });
});

describe("summarizeLivenessScans", () => {
  it("scan terbaru per provider yang menentukan (input urut id DESC)", () => {
    const rows = [
      { provider: "antigravity", kind: "liveness", verdict: "hidup" },
      { provider: "mmf", kind: "liveness", verdict: "dead" },
      { provider: "mmf", kind: "liveness", verdict: "hidup" },
      { provider: "opencode", kind: "masking-light", verdict: "asli" },
    ];
    expect(summarizeLivenessScans(rows)).toEqual({ scannedProviders: 2, healthyProviders: 1 });
  });

  it("tanpa scan liveness = 0/0", () => {
    expect(summarizeLivenessScans([])).toEqual({ scannedProviders: 0, healthyProviders: 0 });
    expect(summarizeLivenessScans([{ provider: "x", kind: "masking-full", verdict: "asli" }]))
      .toEqual({ scannedProviders: 0, healthyProviders: 0 });
  });
});

describe("isSmartRoutingDecision", () => {
  it("hanya mode live + strategy smart yang dihitung", () => {
    expect(isSmartRoutingDecision({ mode: "live", strategy: "smart-ladder" })).toBe(true);
    expect(isSmartRoutingDecision({ mode: "live", strategy: "smart-auto" })).toBe(true);
    expect(isSmartRoutingDecision({ mode: "live", strategy: "shadow" })).toBe(false);
    expect(isSmartRoutingDecision({ mode: "live", strategy: "chaos:slow" })).toBe(false);
    expect(isSmartRoutingDecision({ mode: "live", strategy: null })).toBe(false);
    expect(isSmartRoutingDecision({ mode: "shadow", strategy: "smart-ladder" })).toBe(false);
    expect(isSmartRoutingDecision({ mode: "chaos", strategy: "chaos:slow" })).toBe(false);
    expect(isSmartRoutingDecision(null)).toBe(false);
  });
});

describe("buildGamificationData", () => {
  it("data kosong: respons valid — badge kosong, poin 0, leaderboard kosong", () => {
    const out = buildGamificationData({});
    expect(out.badges).toHaveLength(7);
    expect(out.badges.every((b) => b.didapat === false)).toBe(true);
    expect(out.badges.every((b) => b.tanggalDidapat === null)).toBe(true);
    expect(out.poin).toBe(0);
    expect(out.leaderboard).toEqual({ combos: [], models: [] });
    expect(out.stats).toEqual({
      providerCount: 0, comboCount: 0, freeModelsUsed: 0,
      routedRequests: 0, smartRequests: 0,
      scannedProviders: 0, healthyProviders: 0,
    });
  });

  it("data terisi: badge + poin + leaderboard konsisten", () => {
    const out = buildGamificationData({
      stats: {
        providerCount: 2, comboCount: 1, freeModelsUsed: 3,
        routedRequests: 120, smartRequests: 12,
        scannedProviders: 1, healthyProviders: 1,
      },
      combos: [{ name: "coding", models: ["antigravity/gemini-3-flash"] }],
      routingDecisions: [
        { chosenModel: "antigravity/gemini-3-flash" },
        { chosenModel: "antigravity/gemini-3-flash" },
      ],
      modelStats: [{ model: "gemini-3-flash", provider: "antigravity", requests: 120 }],
      earnedAt: { "provider-pertama": "2026-12-02T00:00:00.000Z" },
    });
    const byId = Object.fromEntries(out.badges.map((b) => [b.id, b]));
    expect(byId["provider-pertama"].didapat).toBe(true);
    expect(byId["provider-pertama"].tanggalDidapat).toBe("2026-12-02T00:00:00.000Z");
    expect(byId["penjelajah-gratis"].didapat).toBe(true);
    expect(byId["penjelajah-gratis"].tanggalDidapat).toBe(null);
    expect(byId["tiga-provider"].didapat).toBe(false);
    expect(byId["semua-sehat"].didapat).toBe(true);
    expect(out.poin).toBe(120 + 10 + 10 + 20);
    expect(out.leaderboard.combos).toEqual([{ name: "coding", requests: 2 }]);
    expect(out.leaderboard.models).toEqual([{ model: "gemini-3-flash", provider: "antigravity", requests: 120 }]);
  });
});

describe("navigasi", () => {
  it("halaman gamifikasi terdaftar di NAV_ITEMS", () => {
    const item = NAV_ITEMS.find((i) => i.href === "/dashboard/gamifikasi");
    expect(item).toBeTruthy();
    expect(item.label).toBe("Gamifikasi");
  });
});
