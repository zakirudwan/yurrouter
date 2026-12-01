import pkg from "../../../../package.json" with { type: "json" };

// YurRouter: self-update check DISABLED on purpose.
// YurRouter is distributed from its own git repo
// (github.com/zakirudwan/yurrouter) and is NOT published on npm, so there
// is no newer npm release to offer. Updates are done manually:
// git pull + npm run build. Keep latestVersion null so the dashboard
// never shows an update prompt.
export async function GET() {
  const currentVersion = pkg.version;
  return Response.json({ currentVersion, latestVersion: null, hasUpdate: false });
}
