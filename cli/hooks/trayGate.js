// Pure gate for the lazy systray2 runtime install (hooks/trayRuntime.js).
//
// Why this exists: ensureTrayRuntime() used to run unconditionally from
// postinstall and on every cli.js start. On platforms where a tray icon can
// never appear that is pure waste — and worse, a failed install is retried
// synchronously on the next start (npm install, up to its 120s timeout), so
// an offline Termux/headless box pays that on every launch:
//   - Android/Termux (process.platform === "android"): no system tray at
//     all; the dashboard in the phone browser is the UI.
//   - Headless Linux (no DISPLAY/WAYLAND_DISPLAY): tray.js refuses to init.
//   - Windows: tray is PowerShell NotifyIcon, systray2 is never used
//     (trayRuntime already skips it; the gate just makes that explicit).
// Skipping at postinstall is safe: cli.js self-heals on the first start
// that actually has a graphical session.
//
// Note: tray.js isTraySupported() currently checks DISPLAY only, so a
// Wayland-only session (no XWayland DISPLAY) installs systray2 here but
// still gets no icon until that check also accepts WAYLAND_DISPLAY.

function hasGraphicalSession(env = {}) {
  return Boolean(
    (typeof env.DISPLAY === "string" && env.DISPLAY.trim()) ||
    (typeof env.WAYLAND_DISPLAY === "string" && env.WAYLAND_DISPLAY.trim())
  );
}

/**
 * Should the systray2 runtime be installed/kept warm on this machine?
 * Only macOS and graphical Linux ever load it.
 */
function trayRuntimeWanted({ platform = process.platform, env = process.env } = {}) {
  if (platform === "darwin") return true;
  if (platform === "linux") return hasGraphicalSession(env);
  return false;
}

/**
 * Can a native tray icon appear at all here? (Windows via PowerShell,
 * macOS/Linux via systray2.) Android/Termux and headless sessions: no —
 * callers must treat that as "feature off", never as a server error.
 */
function traySupported({ platform = process.platform, env = process.env } = {}) {
  if (platform === "win32" || platform === "darwin") return true;
  if (platform === "linux") return hasGraphicalSession(env);
  return false;
}

module.exports = { hasGraphicalSession, trayRuntimeWanted, traySupported };
