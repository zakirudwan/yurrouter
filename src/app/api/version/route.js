import pkg from "../../../../package.json" with { type: "json" };

// YurRouter: self-update check DISABLED on purpose.
// The upstream version route queried the npm registry for the "9router"
// package and offered to upgrade to it. YurRouter is a fork distributed
// from its own git repo (github.com/zakirudwan/yurrouter) and is NOT
// published on npm, so there is no newer npm release to offer — and the
// check must never offer an upgrade back to 9Router. Updates are done
// manually: git pull + npm run build. Keep latestVersion null so the
// dashboard never shows an update prompt.
export async function GET() {
  const currentVersion = pkg.version;
  return Response.json({ currentVersion, latestVersion: null, hasUpdate: false });
}
