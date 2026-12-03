"use strict";
// `yurrouter update` — YurRouter is not on npm; releases live as tarballs in
// the GitHub repo. Check cli/package.json on master, and when newer, download
// yurrouter-<version>.tgz to a temp file and `npm install -g <local file>`
// (Termux npm blocks installing from a remote URL, hence the local file).
const https = require("https");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO_RAW = "https://raw.githubusercontent.com/zakirudwan/yurrouter/master";
const VERSION_URL = `${REPO_RAW}/cli/package.json`;
const tarballUrl = (version) => `${REPO_RAW}/yurrouter-${version}.tgz`;
const isValidVersion = (v) => typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v);

function compareVersions(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

function httpsGet(url, { timeoutMs = 15000, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs, headers: { "User-Agent": "yurrouter-update" } }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        resolve(httpsGet(res.headers.location, { timeoutMs, redirects: redirects - 1 }));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} dari ${url}`));
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks)));
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error(`Timeout: ${url}`)); });
  });
}

async function fetchLatestVersion() {
  const body = await httpsGet(VERSION_URL, { timeoutMs: 8000 });
  const version = JSON.parse(body.toString("utf8")).version;
  if (!isValidVersion(version)) throw new Error(`Versi tidak valid dari GitHub: ${version}`);
  return version;
}

// Prompt only on an interactive terminal: non-TTY/tray/--skip-update must
// never block or kill the router — update is always optional.
function shouldPromptForUpdate({ latestVersion, currentVersion, isTTY, trayMode = false, skipUpdate = false } = {}) {
  return Boolean(isTTY && !trayMode && !skipUpdate && isValidVersion(latestVersion)
    && compareVersions(latestVersion, currentVersion) > 0);
}

// Menu shaped like 9Router's: update first (Enter selects it), then an
// explicit skip so declining never stops the router.
function interfaceMenuItems(latestVersion, currentVersion) {
  const items = [];
  if (latestVersion) {
    items.push({ action: "update", label: `Update to v${latestVersion} (current: v${currentVersion})`, icon: "⬆" });
    items.push({ action: "skip", label: `Skip update — keep using v${currentVersion}`, icon: "⏭" });
  }
  items.push(
    { action: "web", label: "Web UI (Open in Browser)", icon: "🌐" },
    { action: "terminal", label: "Terminal UI (Interactive CLI)", icon: "💻" },
    { action: "hide", label: "Hide to Tray (Background)", icon: "🔔" },
    { action: "exit", label: "Exit", icon: "🚪" }
  );
  return items;
}

function resolveInterfaceChoice(items, selected) {
  if (selected < 0) return items.some((i) => i.action === "skip") ? "skip" : "web"; // Esc
  return items[selected]?.action || "exit";
}

function relaunchArgs(args = []) {
  return args.includes("--skip-update") ? [...args] : [...args, "--skip-update"];
}

// Download while the server is still running; caller stops it only after
// this succeeds, so a failed download leaves the router untouched.
async function prepareUpdate(latestVersion, deps = {}) {
  const get = deps.httpsGet || httpsGet;
  const write = deps.writeFileSync || fs.writeFileSync;
  const file = path.join(os.tmpdir(), `yurrouter-${latestVersion}.tgz`);
  const data = await get(tarballUrl(latestVersion), { timeoutMs: 120000 });
  if (!data || data.length < 1024) throw new Error("Tarball terlalu kecil, unduhan gagal.");
  write(file, data);
  return file;
}

function installTarball(file, deps = {}) {
  const spawn = deps.spawnSync || spawnSync;
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawn(npm, ["install", "-g", file], { stdio: "inherit" });
  try { fs.unlinkSync(file); } catch {}
  return result.status ?? 1;
}

async function run(currentVersion) {
  console.log(`Versi sekarang: v${currentVersion}`);
  let latest;
  try {
    latest = await fetchLatestVersion();
  } catch (err) {
    console.error(`❌ Gagal cek versi terbaru: ${err.message}`);
    return 1;
  }
  if (compareVersions(latest, currentVersion) <= 0) {
    console.log(`✅ Sudah versi terbaru (v${currentVersion}).`);
    return 0;
  }
  console.log(`⬆  Update v${currentVersion} → v${latest}`);
  let file;
  try {
    file = await prepareUpdate(latest);
  } catch (err) {
    console.error(`❌ Gagal unduh tarball: ${err.message}`);
    return 1;
  }
  console.log(`Menginstall ${file} ...`);
  const status = installTarball(file);
  if (status !== 0) {
    console.error("❌ Install gagal. Coba manual:");
    console.error(`   curl -LO ${tarballUrl(latest)}`);
    console.error(`   npm install -g yurrouter-${latest}.tgz`);
    return status || 1;
  }
  console.log(`✅ YurRouter v${latest} terinstall. Jalankan: yurrouter`);
  return 0;
}

module.exports = { run, fetchLatestVersion, compareVersions, tarballUrl, isValidVersion, VERSION_URL, shouldPromptForUpdate, interfaceMenuItems, resolveInterfaceChoice, relaunchArgs, prepareUpdate, installTarball };
