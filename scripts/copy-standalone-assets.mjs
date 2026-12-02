import { cpSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

export function copyStandaloneAssets({ projectRoot = process.cwd(), distDir = process.env.NEXT_DIST_DIR || ".next" } = {}) {
  if (process.env.NEXT_TRACING_ROOT_MODE === "workspace") {
    console.log("[standalone-assets] Skipping workspace-traced CLI build; CLI packaging handles assets");
    return;
  }

  const buildDir = resolve(projectRoot, distDir);
  const standaloneDir = resolve(buildDir, "standalone");

  if (!existsSync(standaloneDir)) {
    console.log(`[standalone-assets] No standalone build found at ${standaloneDir}`);
    return;
  }

  const staticSource = resolve(buildDir, "static");
  const staticDestination = resolve(standaloneDir, distDir, "static");
  if (existsSync(staticSource)) {
    cpSync(staticSource, staticDestination, { recursive: true, force: true });
    console.log(`[standalone-assets] Copied static assets to ${staticDestination}`);
  }

  const publicSource = resolve(projectRoot, "public");
  const publicDestination = resolve(standaloneDir, "public");
  if (existsSync(publicSource)) {
    cpSync(publicSource, publicDestination, { recursive: true, force: true });
    console.log(`[standalone-assets] Copied public assets to ${publicDestination}`);
  }

  // Without it beside server.js the standalone build serves requests unsanitized.
  const serverWrapperSource = resolve(projectRoot, "custom-server.js");
  const serverWrapperDestination = resolve(standaloneDir, "custom-server.js");
  if (existsSync(serverWrapperSource)) {
    cpSync(serverWrapperSource, serverWrapperDestination, { force: true });
    console.log(`[standalone-assets] Copied custom-server.js to ${serverWrapperDestination}`);
  }

  // Free-pool seed catalog (YurRouter Fase 4): the router applies it on
  // first boot when the catalog is empty. Without this copy the standalone
  // server has no seed file (scripts/ is not part of the Next trace).
  // Svelte dashboard v2 (Fase 4 S1): route handler src/app/v2 serves the
  // static build from <cwd>/v2 beside server.js in standalone.
  const v2Source = resolve(projectRoot, "svelte-dashboard", "build");
  const v2Destination = resolve(standaloneDir, "v2");
  if (existsSync(v2Source)) {
    cpSync(v2Source, v2Destination, { recursive: true, force: true });
    console.log(`[standalone-assets] Copied svelte v2 build to ${v2Destination}`);
  }

  const seedSource = resolve(projectRoot, "scripts", "freellmapi-seed.json");
  const seedDestination = resolve(standaloneDir, "scripts", "freellmapi-seed.json");
  if (existsSync(seedSource)) {
    cpSync(seedSource, seedDestination, { force: true });
    console.log(`[standalone-assets] Copied freellmapi-seed.json to ${seedDestination}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(dirname(fileURLToPath(import.meta.url)), "copy-standalone-assets.mjs")) {
  copyStandaloneAssets();
}
