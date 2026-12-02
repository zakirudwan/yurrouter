// R0 (Fase 4): loader addon Rust src/lib/yur/native.js.
// Kontrak: hello() identik native maupun fallback; addon tidak pernah
// wajib ada — binary hilang/rusak/salah jawab = fallback, bukan throw.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const HELLO = "hello from yur-native";
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Binary lokal hasil build dev (gitignored). Di CI tanpa build Rust
// file ini tidak ada dan loader memang harus jatuh ke fallback —
// test tidak boleh menuntut native di mesin yang tidak membangunnya.
const triple =
  process.platform === "linux"
    ? `linux-${process.arch}-gnu`
    : `${process.platform}-${process.arch}`;
const localBinary = path.join(
  repoRoot,
  "rust/yur-native",
  `yur-native.${triple}.node`,
);

async function loadFresh() {
  vi.resetModules();
  return import("../../src/lib/yur/native.js");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("native loader (R0)", () => {
  it("hello() selalu string yang sama, native atau fallback", async () => {
    const mod = await loadFresh();
    expect(mod.hello()).toBe(HELLO);
    expect(typeof mod.isNative()).toBe("boolean");
    if (mod.isNative()) {
      expect(mod.nativeLoadError()).toBeNull();
    } else {
      expect(mod.nativeLoadError()).toBeTruthy();
    }
  });

  it("memakai addon lokal bila binary hasil build ada", async () => {
    const mod = await loadFresh();
    if (existsSync(localBinary)) {
      expect(mod.isNative()).toBe(true);
      expect(mod.hello()).toBe(HELLO);
    } else {
      // Tanpa binary: fallback adalah perilaku yang benar, bukan gagal.
      expect(mod.isNative()).toBe(false);
      expect(mod.hello()).toBe(HELLO);
    }
  });

  it("fallback saat binary disembunyikan (override ke path tidak ada)", async () => {
    vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
    const mod = await loadFresh();
    expect(mod.isNative()).toBe(false);
    expect(mod.hello()).toBe(HELLO);
    expect(mod.nativeLoadError()).toContain("/nonexistent/yur-native.node");
  });

  it("fallback saat kandidat bukan addon yang menjawab hello()", async () => {
    // package.json bisa di-require tapi tidak punya hello() — loader
    // harus menolaknya, bukan memakainya.
    vi.stubEnv("YUR_NATIVE_PATH", path.join(repoRoot, "package.json"));
    const mod = await loadFresh();
    expect(mod.isNative()).toBe(false);
    expect(mod.hello()).toBe(HELLO);
    expect(mod.nativeLoadError()).toContain("tidak menjawab hello()");
  });
});
