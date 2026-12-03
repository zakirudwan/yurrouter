import { getInstallInfo, isInstalling, findNpm } from "./install.js";
import { getLoadedInfo, loadPxpipe, selfTest } from "./loader.js";
import { getPxpipeBootState } from "./boot.js";

// Aggregate status for the Token Saver card and /api/pxpipe/status.
// "running" in library mode = module loaded into this process; `loaded`
// is the same fact under its plain name and `ready` = installed + loaded
// (the pipeline can actually transform right now).
export function getPxpipeStatus() {
  const install = getInstallInfo();
  const loaded = getLoadedInfo();
  return {
    installed: install.installed,
    installing: isInstalling(),
    version: install.version,
    path: install.path,
    running: loaded.loaded,
    loaded: loaded.loaded,
    ready: install.installed && loaded.loaded,
    loadedAt: loaded.loadedAt || null,
    uptimeMs: loaded.loaded ? Date.now() - loaded.loadedAt : 0,
    npmAvailable: !!findNpm(),
    boot: getPxpipeBootState(),
    mode: "library", // in-process transform, not an external proxy
  };
}

// PRD health checklist, adapted to library mode: installed? → module loads
// (the "executable found / port listening" equivalent) → test request transforms.
// settings (optional) adds the pipeline-activation facts so a healthy-but-
// disabled module is distinguishable from a broken one.
export async function runHealthCheck(settings = null) {
  const checks = [];
  const facts = {
    installed: false,
    loaded: getLoadedInfo().loaded,
    enabled: settings ? !!settings.pxpipeEnabled : null,
    autoInstall: settings ? !!settings.pxpipeAutoInstall : null,
  };
  const fail = (error) => ({ healthy: false, checks, error, ...facts, loaded: getLoadedInfo().loaded });

  const install = getInstallInfo();
  facts.installed = install.installed;
  checks.push({ id: "installed", label: "PXPIPE installed", ok: install.installed, detail: install.version ? `v${install.version}` : null });
  if (!install.installed) return fail("pxpipe not installed");

  try {
    await loadPxpipe();
    checks.push({ id: "module", label: "Transform module loads", ok: true, detail: `v${install.version}` });
  } catch (e) {
    checks.push({ id: "module", label: "Transform module loads", ok: false, detail: e.message });
    return fail(`Cannot load module: ${e.message}`);
  }

  try {
    const test = await selfTest();
    checks.push({ id: "transform", label: "Test request transforms", ok: true, detail: `${test.durationMs}ms (${test.reason})` });
  } catch (e) {
    checks.push({ id: "transform", label: "Test request transforms", ok: false, detail: e.message });
    return fail(`Self-test failed: ${e.message}`);
  }

  return { healthy: true, checks, error: null, ...facts, loaded: getLoadedInfo().loaded };
}
