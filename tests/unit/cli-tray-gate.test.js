// Tray runtime gate — systray2 is lazy-installed only where a native tray
// icon can actually appear. Everywhere else (Windows PowerShell tray,
// Android/Termux, headless Linux) the install must be skipped so
// `npm install -g yurrouter` and every CLI start stay cheap and offline-safe.
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { hasGraphicalSession, trayRuntimeWanted, traySupported } =
  require("../../cli/hooks/trayGate.js");

describe("hasGraphicalSession", () => {
  it("accepts X11 and Wayland sessions", () => {
    expect(hasGraphicalSession({ DISPLAY: ":0" })).toBe(true);
    expect(hasGraphicalSession({ WAYLAND_DISPLAY: "wayland-1" })).toBe(true);
  });

  it("rejects empty/blank/unset display vars", () => {
    expect(hasGraphicalSession({})).toBe(false);
    expect(hasGraphicalSession({ DISPLAY: "" })).toBe(false);
    expect(hasGraphicalSession({ DISPLAY: "  ", WAYLAND_DISPLAY: "" })).toBe(false);
  });
});

describe("trayRuntimeWanted (lazy systray2 install gate)", () => {
  it("wants systray2 on macOS and graphical Linux", () => {
    expect(trayRuntimeWanted({ platform: "darwin", env: {} })).toBe(true);
    expect(trayRuntimeWanted({ platform: "linux", env: { DISPLAY: ":0" } })).toBe(true);
    expect(trayRuntimeWanted({ platform: "linux", env: { WAYLAND_DISPLAY: "wayland-1" } })).toBe(true);
  });

  it("skips Windows (PowerShell NotifyIcon, zero binary)", () => {
    expect(trayRuntimeWanted({ platform: "win32", env: {} })).toBe(false);
  });

  it("skips Android/Termux — no system tray exists there", () => {
    expect(trayRuntimeWanted({ platform: "android", env: {} })).toBe(false);
    // Even if a stray DISPLAY leaks into the Termux env.
    expect(trayRuntimeWanted({ platform: "android", env: { DISPLAY: ":0" } })).toBe(false);
  });

  it("skips headless Linux and unknown platforms", () => {
    expect(trayRuntimeWanted({ platform: "linux", env: {} })).toBe(false);
    expect(trayRuntimeWanted({ platform: "freebsd", env: { DISPLAY: ":0" } })).toBe(false);
  });
});

describe("traySupported (native icon state)", () => {
  it("supports Windows, macOS, and graphical Linux", () => {
    expect(traySupported({ platform: "win32", env: {} })).toBe(true);
    expect(traySupported({ platform: "darwin", env: {} })).toBe(true);
    expect(traySupported({ platform: "linux", env: { DISPLAY: ":0" } })).toBe(true);
    expect(traySupported({ platform: "linux", env: { WAYLAND_DISPLAY: "wayland-1" } })).toBe(true);
  });

  it("reports unsupported (feature off, not an error) elsewhere", () => {
    expect(traySupported({ platform: "android", env: {} })).toBe(false);
    expect(traySupported({ platform: "linux", env: {} })).toBe(false);
  });
});
