// Wiring unit CONFIG: configFallbackNative.js terhubung ke caller
// asli routingConfig.js (getRoutingConfig/saveRoutingConfig).
// Yang dibuktikan di sini:
//   1. Default fallback JS walau addon ada; native hanya opt-in
//      YUR_NATIVE_CONFIG=1 persis (nilai lain = fallback).
//   2. Addon yang fungsi cf*-nya melempar error / mengembalikan
//      JSON rusak / penanda unsupported / bentuk hasil garbage
//      → fallback yang menjawab, tanpa throw ke caller.
//      applyRoutingConfigPatch non-objek-polos tidak menyeberang.
//   3. get/save lewat routingConfig berperilaku sama di jalur
//      default, opt-in native, flag=0, dan addon rusak (merge
//      dangkal, stored bukan objek → default, DB gagal →
//      default, save persist).
// Paritas korpus Rust vs fallback ada di
// native-config-fallback.test.js.
//
// Jalankan: cd tests && npx vitest run \
//   unit/native-config-wiring.test.js --config vitest.config.js
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ stored: null, saved: null, failGet: false }));

vi.mock("@/lib/db/index.js", () => ({
  yurKv: {
    get: vi.fn(async () => {
      if (state.failGet) throw new Error("db mati");
      return state.stored;
    }),
    set: vi.fn(async (key, value) => {
      state.saved = { key, value };
      state.stored = value;
    }),
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  state.stored = null;
  state.saved = null;
  state.failGet = false;
});

// Muat ulang cf + routingConfig dengan env tertentu supaya loader
// addon membaca flag/path yang baru.
async function load(env = {}) {
  vi.resetModules();
  vi.unstubAllEnvs();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  const cf = await import("../../src/lib/yur/configFallbackNative.js");
  const routingConfig = await import("../../src/lib/yur/routingConfig.js");
  return { cf, routingConfig };
}

function throwingAddonPath() {
  const dir = mkdtempSync(join(tmpdir(), "yur-cf-throw-"));
  const file = join(dir, "fake-addon.cjs");
  writeFileSync(file, `
    module.exports = {
      hello: () => "hello from yur-native",
      cfMergeRoutingConfig: () => { throw new Error("addon meledak"); },
      cfApplyRoutingConfigPatch: () => "ini bukan json",
      cfDefaultRoutingConfig: () => JSON.stringify({ __cfUnsupported: true }),
    };
  `);
  return file;
}

// Addon stub pencatat panggilan: mode ok mengembalikan sentinel
// objek, mode garbage-* mengembalikan bentuk hasil yang salah.
function stubAddonPath() {
  const dir = mkdtempSync(join(tmpdir(), "yur-cf-stub-"));
  const file = join(dir, "stub-addon.cjs");
  writeFileSync(file, `
    const handle = (name) => () => {
      (globalThis.__cfStubCalls ??= []).push(name);
      const mode = process.env.YUR_CONFIG_STUB_MODE;
      if (mode === "garbage-string") return JSON.stringify("garbage");
      if (mode === "garbage-number") return "123";
      if (mode === "garbage-null") return "null";
      if (mode === "garbage-array") return "[1,2]";
      if (mode === "garbage-object") return JSON.stringify({ garbage: true });
      return JSON.stringify({ sentinel: name });
    };
    module.exports = {
      hello: () => "hello from yur-native",
      cfMergeRoutingConfig: handle("cfMergeRoutingConfig"),
      cfApplyRoutingConfigPatch: handle("cfApplyRoutingConfigPatch"),
      cfDefaultRoutingConfig: handle("cfDefaultRoutingConfig"),
      cfTierForScore: handle("cfTierForScore"),
      cfKeywordHits: handle("cfKeywordHits"),
      cfGetQuotaCooldown: handle("cfGetQuotaCooldown"),
      cfIsAccountUnavailable: handle("cfIsAccountUnavailable"),
    };
  `);
  return file;
}

describe("wiring CONFIG: opt-in YUR_NATIVE_CONFIG=1", () => {
  it("default fallback tanpa memanggil addon; hanya =1 yang native", async () => {
    globalThis.__cfStubCalls = [];
    const { cf } = await load({
      YUR_NATIVE_PATH: stubAddonPath(),
      YUR_CONFIG_STUB_MODE: "ok",
    });
    // Default (tanpa flag): fallback, addon tidak dipanggil.
    expect(cf.isNative()).toBe(false);
    expect(cf.nativeHas("mergeRoutingConfig")).toBe(false);
    expect(cf.nativeLoadError()).toMatch(/YUR_NATIVE_CONFIG=1/);
    expect(cf.mergeRoutingConfig({ lightMax: 10 }).lightMax).toBe(10);
    expect(cf.applyRoutingConfigPatch({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 });
    // Nilai selain "1" persis tetap fallback.
    for (const value of ["0", "", "true", "yes"]) {
      process.env.YUR_NATIVE_CONFIG = value;
      expect(cf.isNative(), value).toBe(false);
      expect(cf.mergeRoutingConfig({ lightMax: 10 }).lightMax).toBe(10);
    }
    expect(globalThis.__cfStubCalls).toHaveLength(0);
    // Opt-in "1" per panggilan, tanpa reload modul: native sentinel.
    process.env.YUR_NATIVE_CONFIG = "1";
    expect(cf.isNative()).toBe(true);
    expect(cf.nativeHas("mergeRoutingConfig")).toBe(true);
    expect(cf.nativeLoadError()).toBeNull();
    expect(cf.mergeRoutingConfig({ lightMax: 10 }))
      .toEqual({ sentinel: "cfMergeRoutingConfig" });
    expect(globalThis.__cfStubCalls).toEqual(["cfMergeRoutingConfig"]);
  });

  it("bentuk hasil garbage dari addon -> fallback per op", async () => {
    globalThis.__cfStubCalls = [];
    const { cf } = await load({
      YUR_NATIVE_CONFIG: "1",
      YUR_NATIVE_PATH: stubAddonPath(),
      YUR_CONFIG_STUB_MODE: "ok",
    });
    // Bentuk sah per op lewat (sentinel objek untuk op objek).
    expect(cf.defaultRoutingConfig()).toEqual({ sentinel: "cfDefaultRoutingConfig" });
    for (const mode of ["garbage-string", "garbage-number", "garbage-null", "garbage-array"]) {
      process.env.YUR_CONFIG_STUB_MODE = mode;
      expect(cf.mergeRoutingConfig({ lightMax: 10 }).lightMax, mode).toBe(10);
      expect(cf.applyRoutingConfigPatch({ a: 1 }, { b: 2 }), mode)
        .toEqual({ a: 1, b: 2 });
      expect(cf.defaultRoutingConfig().lightMax, mode).toBe(40);
    }
    // Op non-objek: objek garbage ditolak, fallback yang menjawab.
    process.env.YUR_CONFIG_STUB_MODE = "garbage-object";
    expect(cf.tierForScore(10, 40, 70)).toBe("light");
    expect(cf.keywordHits("refactor aplikasi", ["refactor"])).toEqual(["refactor"]);
    expect(cf.getQuotaCooldown(1)).toBe(2000);
    expect(cf.isAccountUnavailable(2000, 1000)).toBe(true);
    // Semua mode benar-benar mencoba addon (bukan diam fallback).
    expect(globalThis.__cfStubCalls.length).toBeGreaterThan(10);
  });

  it("applyRoutingConfigPatch non-objek-polos tidak menyeberang", async () => {
    globalThis.__cfStubCalls = [];
    const { cf } = await load({
      YUR_NATIVE_CONFIG: "1",
      YUR_NATIVE_PATH: stubAddonPath(),
      YUR_CONFIG_STUB_MODE: "ok",
    });
    // Patch/current array/string/null/angka: spread JS asli.
    expect(cf.applyRoutingConfigPatch({ a: 1 }, ["x", "y"]))
      .toEqual({ a: 1, 0: "x", 1: "y" });
    expect(cf.applyRoutingConfigPatch({ a: 1 }, "xy"))
      .toEqual({ a: 1, 0: "x", 1: "y" });
    expect(cf.applyRoutingConfigPatch({ a: 1 }, null)).toEqual({ a: 1 });
    expect(cf.applyRoutingConfigPatch({ a: 1 }, 42)).toEqual({ a: 1 });
    expect(cf.applyRoutingConfigPatch(["x"], { b: 2 }))
      .toEqual({ 0: "x", b: 2 });
    expect(cf.applyRoutingConfigPatch("xy", { b: 2 }))
      .toEqual({ 0: "x", 1: "y", b: 2 });
    expect(cf.applyRoutingConfigPatch(null, { b: 2 })).toEqual({ b: 2 });
    expect(cf.applyRoutingConfigPatch(null, null)).toEqual({});
    class Patch { constructor() { this.b = 2; } }
    expect(cf.applyRoutingConfigPatch({ a: 1 }, new Patch()))
      .toEqual({ a: 1, b: 2 });
    expect(globalThis.__cfStubCalls).toHaveLength(0);
    // Objek polos + objek polos tetap menyeberang ke native.
    expect(cf.applyRoutingConfigPatch({ a: 1 }, { b: 2 }))
      .toEqual({ sentinel: "cfApplyRoutingConfigPatch" });
    expect(globalThis.__cfStubCalls).toEqual(["cfApplyRoutingConfigPatch"]);
  });
});

describe("wiring CONFIG: flag YUR_NATIVE_CONFIG=0", () => {
  it("memaksa fallback walau addon tersedia", async () => {
    const { cf } = await load({ YUR_NATIVE_CONFIG: "0" });
    expect(cf.isNative()).toBe(false);
    expect(cf.nativeLoadError()).toMatch(/YUR_NATIVE_CONFIG=1/);
    expect(cf.mergeRoutingConfig({ lightMax: 10 }).lightMax).toBe(10);
    expect(cf.defaultRoutingConfig().heavyMin).toBe(70);
  });

  it("hasil flag=0 identik jalur default dan opt-in native", async () => {
    const flagged = await load({ YUR_NATIVE_CONFIG: "0" });
    const plain = await load();
    const native = await load({ YUR_NATIVE_CONFIG: "1" });
    const stored = { lightMax: 10, heavyKeywords: ["x"], baru: [1, 2] };
    expect(flagged.cf.mergeRoutingConfig(stored))
      .toEqual(plain.cf.mergeRoutingConfig(stored));
    expect(flagged.cf.defaultRoutingConfig())
      .toEqual(plain.cf.defaultRoutingConfig());
    expect(flagged.cf.applyRoutingConfigPatch({ a: 1 }, { b: 2 }))
      .toEqual(plain.cf.applyRoutingConfigPatch({ a: 1 }, { b: 2 }));
    expect(native.cf.mergeRoutingConfig(stored))
      .toEqual(plain.cf.mergeRoutingConfig(stored));
    expect(native.cf.defaultRoutingConfig())
      .toEqual(plain.cf.defaultRoutingConfig());
    expect(native.cf.applyRoutingConfigPatch({ a: 1 }, { b: 2 }))
      .toEqual(plain.cf.applyRoutingConfigPatch({ a: 1 }, { b: 2 }));
    // Salinan DEFAULT_CONFIG di cf tidak drift dari routingConfig.
    expect(plain.cf.defaultRoutingConfig())
      .toEqual(plain.routingConfig.DEFAULT_CONFIG);
    expect(flagged.cf.defaultRoutingConfig())
      .toEqual(flagged.routingConfig.DEFAULT_CONFIG);
  });
});

describe("wiring CONFIG: throw dari addon jatuh ke fallback", () => {
  it("cf* throw / JSON rusak / unsupported tidak sampai ke caller", async () => {
    const { cf } = await load({
      YUR_NATIVE_CONFIG: "1",
      YUR_NATIVE_PATH: throwingAddonPath(),
    });
    // Addon lolos hello() jadi dianggap native; yang rusak fungsi cf*.
    expect(cf.isNative()).toBe(true);
    expect(cf.mergeRoutingConfig({ lightMax: 10 }).lightMax).toBe(10);
    expect(cf.mergeRoutingConfig(null).lightMax).toBe(40);
    expect(cf.applyRoutingConfigPatch({ a: 1, b: 2 }, { b: 3 }))
      .toEqual({ a: 1, b: 3 });
    expect(cf.defaultRoutingConfig().lightMax).toBe(40);
  });
});

describe("wiring CONFIG: routingConfig get/save", () => {
  const modes = [
    ["default tanpa flag", () => ({})],
    ["opt-in YUR_NATIVE_CONFIG=1", () => ({ YUR_NATIVE_CONFIG: "1" })],
    ["YUR_NATIVE_CONFIG=0", () => ({ YUR_NATIVE_CONFIG: "0" })],
    ["addon throw", () => ({
      YUR_NATIVE_CONFIG: "1",
      YUR_NATIVE_PATH: throwingAddonPath(),
    })],
  ];

  for (const [name, env] of modes) {
    it(`perilaku sama: ${name}`, async () => {
      const { routingConfig } = await load(env());

      // Belum ada stored → default penuh.
      state.stored = null;
      const fresh = await routingConfig.getRoutingConfig();
      expect(fresh).toEqual(routingConfig.DEFAULT_CONFIG);

      // Stored sebagian → merge dangkal, kunci baru default muncul.
      state.stored = { lightMax: 10, kunciLama: true };
      const merged = await routingConfig.getRoutingConfig();
      expect(merged.lightMax).toBe(10);
      expect(merged.heavyMin).toBe(70);
      expect(merged.kunciLama).toBe(true);

      // Stored bukan objek → default.
      state.stored = "rusak";
      expect(await routingConfig.getRoutingConfig())
        .toEqual(routingConfig.DEFAULT_CONFIG);

      // DB gagal → default, bukan throw.
      state.failGet = true;
      expect(await routingConfig.getRoutingConfig())
        .toEqual(routingConfig.DEFAULT_CONFIG);
      state.failGet = false;

      // Save: patch menimpa per kunci, sisanya utuh, ter-persist.
      state.stored = { lightMax: 10 };
      const saved = await routingConfig.saveRoutingConfig({ heavyMin: 80 });
      expect(saved.lightMax).toBe(10);
      expect(saved.heavyMin).toBe(80);
      expect(state.saved.key).toBe(routingConfig.ROUTING_CONFIG_KEY);
      expect(state.saved.value).toEqual(saved);

      // Mutasi hasil get tidak mengotori default/get berikutnya
      // (stored tanpa recipes/keyword: keduanya dari default).
      state.stored = { lightMax: 10 };
      const got = await routingConfig.getRoutingConfig();
      got.recipes["remotion-tts"].label = "diutak-atik";
      got.heavyKeywords.push("diutak-atik");
      const again = await routingConfig.getRoutingConfig();
      expect(again.recipes["remotion-tts"].label).toBe("Remotion + TTS");
      expect(again.heavyKeywords).not.toContain("diutak-atik");
    });
  }
});
