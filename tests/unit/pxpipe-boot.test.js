import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ensurePxpipeReady,
  getPxpipeBootState,
  resetPxpipeBootState,
} from "../../src/lib/pxpipe/boot.js";
import { mergeWithDefaults } from "../../src/lib/db/repos/settingsRepo.js";

// PXPIPE used to be dead on arrival: pxpipeEnabled defaulted to false, the
// legacy toggle was hidden, and pxpipeAutoInstall was only honoured by an
// explicit POST /api/pxpipe/start nobody could reach. These tests pin the
// fixed contract: enabled + auto-install by default, boot installs + loads,
// an explicitly stored opt-out is respected, failures fail open with a
// cooldown instead of an npm-install retry per request.

function deps({ installed = false, loaded = false } = {}) {
  const calls = [];
  return {
    calls,
    getInfo: () => ({ installed, version: installed ? "0.0.0-test" : null, path: null }),
    getLoaded: () => ({ loaded }),
    install: vi.fn(async () => { calls.push("install"); installed = true; }),
    load: vi.fn(async () => { calls.push("load"); loaded = true; }),
  };
}

describe("pxpipe defaults", () => {
  it("enables the pipeline and auto-install for fresh/existing installs without the keys", () => {
    const merged = mergeWithDefaults({});
    expect(merged.pxpipeEnabled).toBe(true);
    expect(merged.pxpipeAutoInstall).toBe(true);
  });

  it("respects an explicitly stored opt-out", () => {
    const merged = mergeWithDefaults({ pxpipeEnabled: false, pxpipeAutoInstall: false });
    expect(merged.pxpipeEnabled).toBe(false);
    expect(merged.pxpipeAutoInstall).toBe(false);
  });
});

describe("ensurePxpipeReady", () => {
  beforeEach(() => resetPxpipeBootState());

  it("does nothing when the pipeline is disabled", async () => {
    const d = deps();
    const result = await ensurePxpipeReady({ pxpipeEnabled: false, pxpipeAutoInstall: true }, d);
    expect(result).toMatchObject({ ok: false, action: "skipped", reason: "disabled" });
    expect(d.install).not.toHaveBeenCalled();
    expect(d.load).not.toHaveBeenCalled();
  });

  it("installs then loads on boot when enabled + auto-install + missing", async () => {
    const d = deps({ installed: false });
    const result = await ensurePxpipeReady({ pxpipeEnabled: true, pxpipeAutoInstall: true }, d);
    expect(result).toMatchObject({ ok: true, action: "installed+loaded" });
    expect(d.calls).toEqual(["install", "load"]);
    expect(getPxpipeBootState().phase).toBe("ready");
  });

  it("only loads when already installed", async () => {
    const d = deps({ installed: true });
    const result = await ensurePxpipeReady({ pxpipeEnabled: true, pxpipeAutoInstall: true }, d);
    expect(result).toMatchObject({ ok: true, action: "loaded" });
    expect(d.install).not.toHaveBeenCalled();
    expect(d.load).toHaveBeenCalledTimes(1);
  });

  it("skips install when auto-install is off and package is missing", async () => {
    const d = deps({ installed: false });
    const result = await ensurePxpipeReady({ pxpipeEnabled: true, pxpipeAutoInstall: false }, d);
    expect(result).toMatchObject({ ok: false, action: "skipped", reason: "not_installed" });
    expect(d.install).not.toHaveBeenCalled();
    expect(d.load).not.toHaveBeenCalled();
  });

  it("is a no-op when the module is already loaded", async () => {
    const d = deps({ installed: true, loaded: true });
    const result = await ensurePxpipeReady({ pxpipeEnabled: true, pxpipeAutoInstall: true }, d);
    expect(result).toMatchObject({ ok: true, action: "already_loaded" });
    expect(d.load).not.toHaveBeenCalled();
  });

  it("fails open on install error and cools down before retrying", async () => {
    const d = deps({ installed: false });
    d.install = vi.fn(async () => { throw new Error("npm offline"); });
    let now = 1_000_000;
    const settings = { pxpipeEnabled: true, pxpipeAutoInstall: true };

    const first = await ensurePxpipeReady(settings, { ...d, now: () => now });
    expect(first).toMatchObject({ ok: false, action: "error", error: "npm offline" });
    expect(getPxpipeBootState()).toMatchObject({ phase: "error", error: "npm offline" });

    // Chat-path self-heal must not re-run npm install on every request.
    const second = await ensurePxpipeReady(settings, { ...d, now: () => now + 1000 });
    expect(second).toMatchObject({ ok: false, action: "skipped", reason: "cooldown" });
    expect(d.install).toHaveBeenCalledTimes(1);

    // An explicit user action (Start button) forces past the cooldown.
    const third = await ensurePxpipeReady(settings, { ...d, now: () => now + 2000, force: true });
    expect(third.action).toBe("error");
    expect(d.install).toHaveBeenCalledTimes(2);
  });

  it("shares one in-flight install across concurrent callers", async () => {
    const d = deps({ installed: false });
    let release;
    d.install = vi.fn(() => new Promise((resolve) => { release = resolve; }));
    const settings = { pxpipeEnabled: true, pxpipeAutoInstall: true };

    const a = ensurePxpipeReady(settings, d);
    const b = ensurePxpipeReady(settings, d);
    release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toMatchObject({ ok: true, action: "installed+loaded" });
    expect(rb).toMatchObject({ ok: true, action: "installed+loaded" });
    expect(d.install).toHaveBeenCalledTimes(1);
    expect(d.load).toHaveBeenCalledTimes(1);
  });
});
