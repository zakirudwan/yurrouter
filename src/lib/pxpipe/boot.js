import { getInstallInfo, installPxpipe } from "./install.js";
import { getLoadedInfo, loadPxpipe } from "./loader.js";

// Boot / self-heal orchestration for PXPIPE.
//
// Before this existed, pxpipeAutoInstall was only honoured by an explicit
// POST /api/pxpipe/start — and the legacy Token Saver toggle that could
// trigger it was hidden behind `{false && …}`. With pxpipeEnabled also
// defaulting to false, a fresh install showed "Not installed / Disabled in
// pipeline" forever and the pipeline never ran. Now:
//   - pxpipeEnabled defaults to true (an explicitly stored false is kept),
//   - instrumentation.js calls startPxpipeOnBoot() fire-and-forget, and
//   - the chat path re-kicks ensurePxpipeReady() when a request finds the
//     transform missing (covers a failed boot install and toggling the
//     feature on without a restart).
// Everything here is fail-open: it never throws and never blocks a request.

const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;

let inFlight = null;
let lastFailureAt = 0;
let state = { phase: "idle", reason: null, error: null, startedAt: null, finishedAt: null };

export function getPxpipeBootState() {
  return { ...state, inFlight: inFlight !== null };
}

// Test hook: module state must not leak between cases.
export function resetPxpipeBootState() {
  inFlight = null;
  lastFailureAt = 0;
  state = { phase: "idle", reason: null, error: null, startedAt: null, finishedAt: null };
}

function skipped(reason, now = Date.now) {
  state = { phase: "skipped", reason, error: null, startedAt: state.startedAt, finishedAt: now() };
  return { ok: false, action: "skipped", reason };
}

// Make PXPIPE installed + loaded when the settings ask for it.
// settings: { pxpipeEnabled, pxpipeAutoInstall } (merged settings shape).
// deps are injectable for tests; production callers pass nothing.
// Returns { ok, action, reason?, error? } — never throws.
export function ensurePxpipeReady(settings, deps = {}) {
  const {
    getInfo = getInstallInfo,
    install = installPxpipe,
    load = loadPxpipe,
    getLoaded = getLoadedInfo,
    now = Date.now,
    force = false,
  } = deps;

  if (inFlight) return inFlight;
  if (!settings?.pxpipeEnabled) return Promise.resolve(skipped("disabled", now));
  if (getLoaded().loaded) {
    state = { phase: "ready", reason: null, error: null, startedAt: state.startedAt, finishedAt: now() };
    return Promise.resolve({ ok: true, action: "already_loaded" });
  }
  if (!force && lastFailureAt && now() - lastFailureAt < FAILURE_COOLDOWN_MS) {
    return Promise.resolve({ ok: false, action: "skipped", reason: "cooldown" });
  }

  const run = (async () => {
    state = { phase: "working", reason: null, error: null, startedAt: now(), finishedAt: null };
    try {
      let action = "loaded";
      if (!getInfo().installed) {
        if (!settings.pxpipeAutoInstall) return skipped("not_installed", now);
        state = { ...state, phase: "installing" };
        await install();
        action = "installed+loaded";
      }
      state = { ...state, phase: "loading" };
      await load();
      state = { phase: "ready", reason: null, error: null, startedAt: state.startedAt, finishedAt: now() };
      return { ok: true, action };
    } catch (e) {
      lastFailureAt = now();
      state = {
        phase: "error",
        reason: null,
        error: e?.message || String(e),
        startedAt: state.startedAt,
        finishedAt: now(),
      };
      return { ok: false, action: "error", error: state.error };
    }
  })();

  inFlight = run.finally(() => { inFlight = null; });
  return inFlight;
}

// Fire-and-forget boot entry point (instrumentation.js). Reads settings
// itself so the caller stays a one-liner; logs one line with the outcome.
export async function startPxpipeOnBoot() {
  try {
    const { getSettings } = await import("@/lib/localDb");
    const settings = await getSettings();
    const result = await ensurePxpipeReady(settings);
    if (result.ok) {
      console.log(`[pxpipe] boot: ${result.action} (pipeline enabled)`);
    } else if (result.reason === "disabled") {
      console.log("[pxpipe] boot: skipped — pipeline disabled in settings");
    } else if (result.reason === "not_installed") {
      console.log("[pxpipe] boot: skipped — not installed and pxpipeAutoInstall is off");
    } else {
      console.log(`[pxpipe] boot: not ready (${result.error || result.reason}) — requests fail open, will retry`);
    }
    return result;
  } catch (e) {
    console.log("[pxpipe] boot failed:", e?.message || e);
    return { ok: false, action: "error", error: e?.message || String(e) };
  }
}
