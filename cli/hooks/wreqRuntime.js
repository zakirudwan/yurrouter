// Ensure the platform-native wreq-js binding is available at runtime.
//
// The published CLI bundle contains wreq-js' JavaScript entrypoint, but Next
// standalone tracing does not copy its optional per-platform native binding.
// That made OpenCode Free fail on Android/Termux with
// "Failed to load native module for android-arm64" even though the binding
// exists on npm. Install only the binding for this platform into the same
// user-writable runtime directory used for SQLite; cli.js exposes that
// directory through NODE_PATH to the server child process.
const fs = require("fs");
const path = require("path");
const { getRuntimeDir, getRuntimeNodeModules, runNpmInstall, summarizeNpmError } = require("./sqliteRuntime");

function isGlibcRuntime() {
  try { return Boolean(process.report?.getReport()?.header?.glibcVersionRuntime); } catch { return true; }
}

function wreqBindingPackage(platform = process.platform, arch = process.arch, glibc = isGlibcRuntime()) {
  const key = `${platform}-${arch}`;
  const packages = {
    "android-arm64": "@wreq-js/binding-android-arm64",
    "darwin-arm64": "@wreq-js/binding-darwin-arm64",
    "darwin-x64": "@wreq-js/binding-darwin-x64",
    "linux-arm64": glibc ? "@wreq-js/binding-linux-arm64-gnu" : "@wreq-js/binding-linux-arm64-musl",
    "linux-x64": glibc ? "@wreq-js/binding-linux-x64-gnu" : "@wreq-js/binding-linux-x64-musl",
    "win32-arm64": "@wreq-js/binding-win32-arm64-msvc",
    "win32-x64": "@wreq-js/binding-win32-x64-msvc",
  };
  return packages[key] || null;
}

function bundledWreqVersion() {
  const candidates = [
    path.join(__dirname, "..", "app", "node_modules", "wreq-js", "package.json"),
    path.join(__dirname, "..", "..", "node_modules", "wreq-js", "package.json"),
  ];
  for (const file of candidates) {
    try {
      const version = JSON.parse(fs.readFileSync(file, "utf8")).version;
      if (version) return version;
    } catch {}
  }
  return "3.3.0";
}

function bindingInstalled(packageName) {
  const root = path.join(getRuntimeNodeModules(), ...packageName.split("/"));
  if (!fs.existsSync(path.join(root, "package.json"))) return false;
  try {
    return fs.readdirSync(root).some((name) => name.endsWith(".node"));
  } catch {
    return false;
  }
}

function ensureWreqRuntime({ silent = false } = {}) {
  const packageName = wreqBindingPackage();
  if (!packageName) return { ok: false, skipped: true, reason: "unsupported-platform" };
  if (bindingInstalled(packageName)) return { ok: true, packageName, alreadyInstalled: true };

  const runtimeDir = getRuntimeDir();
  fs.mkdirSync(runtimeDir, { recursive: true });
  const runtimePkg = path.join(runtimeDir, "package.json");
  if (!fs.existsSync(runtimePkg)) {
    fs.writeFileSync(runtimePkg, JSON.stringify({ name: "yurrouter-runtime", version: "1.0.0", private: true }, null, 2));
  }

  const version = bundledWreqVersion();
  const spec = `${packageName}@${version}`;
  if (!silent) console.log(`⏳ Installing OpenCode Free native runtime (${spec})...`);
  const res = runNpmInstall({
    cwd: runtimeDir,
    pkgs: [spec],
    extraArgs: ["--no-save", "--ignore-scripts"],
    timeout: 180000,
  });
  const ok = res.ok && bindingInstalled(packageName);
  if (!ok && !silent) {
    console.warn("⚠️  OpenCode Free native runtime install failed");
    console.warn(`   Reason: ${summarizeNpmError(res.stderr)}`);
    console.warn(`   Retry:  cd "${runtimeDir}" && npm install --no-save ${spec}`);
  }
  return { ok, packageName, version };
}

module.exports = { ensureWreqRuntime, wreqBindingPackage, bundledWreqVersion, bindingInstalled };
