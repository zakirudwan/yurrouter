// Launcher sidecar Rust YurRouter (rewrite tahap 3), di belakang flag.
// YUR_SIDECAR=1 saja yang menyalakan; default mati, Node tetap jalur utama.
// Binary dicari: YUR_SIDECAR_BIN, lalu target release repo, lalu
// samping root paket (hasil copy-standalone-assets / build-cli).
// FAIL-OPEN eksplisit: binary tidak ada / gagal start / port sidecar
// sudah dipegang orphan -> log + Node lanjut sendiri, tidak pernah
// menggagalkan boot Node (lihat rust/yur-sidecar/README.md).
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const crypto = require("crypto");

function resolveSidecarBin(env = process.env, root = path.join(__dirname, "..")) {
  if (env.YUR_SIDECAR_BIN) return env.YUR_SIDECAR_BIN;
  const names = process.platform === "win32" ? ["yur-sidecar.exe", "yur-sidecar"] : ["yur-sidecar"];
  const candidates = [];
  for (const name of names) {
    candidates.push(
      path.join(root, "rust/yur-sidecar/target/release", name),
      path.join(root, name),
      path.join(root, "bin", name),
      path.join(__dirname, name),
    );
  }
  // Marker platform dari packaging (yur-sidecar.target di samping
  // binary): tarball npm membawa binary linux-x64; di platform lain
  // binary itu dilewati bersih (fail-open), bukan spawn gagal format.
  // Tanpa marker (build lokal) tetap dipakai; YUR_SIDECAR_BIN eksplisit
  // operator selalu menang tanpa cek marker.
  const here = `${process.platform}-${process.arch}`;
  return (
    candidates.find((p) => {
      if (!fs.existsSync(p)) return false;
      try {
        const marker = fs
          .readFileSync(path.join(path.dirname(p), "yur-sidecar.target"), "utf8")
          .trim();
        return marker === here;
      } catch {
        return true;
      }
    }) || null
  );
}

let started = null;
// options.nodePort: port Node AKTUAL dari server.address() di
// custom-server.js. Upstream sidecar mengikutinya (custom --port
// tidak lagi nyasar ke 20129), kecuali YUR_NODE_UPSTREAM diset
// eksplisit oleh operator — itu yang menang.
function startSidecar(env = process.env, spawnFn = spawn, root, options = {}) {
  if (started) return started;
  if (env.YUR_SIDECAR !== "1") return null;
  const bin = resolveSidecarBin(env, root);
  if (!bin) {
    console.error("[yur-sidecar] YUR_SIDECAR=1 tapi binary tidak ditemukan, lanjut Node saja (fail-open)");
    return null;
  }
  const childEnv = {};
  for (const k of ["YUR_SIDECAR", "YUR_SIDECAR_PORT", "YUR_NODE_UPSTREAM", "YUR_SIDECAR_STALL_MS", "YUR_SIDECAR_HEADER_MS", "YUR_SIDECAR_MAX_BODY_BYTES", "PATH"]) if (env[k]) childEnv[k] = env[k];
  // Batch API routes Rust #1: hanya bila YUR_API_RUST=1 sidecar
  // menerima DATA_DIR/JWT_SECRET (baca DB read-only + verifikasi
  // sesi) dan versi paket untuk /api/version. Flag mati = env
  // anak persis seperti sebelumnya, secret tidak ikut.
  if (env.YUR_API_RUST === "1") {
    childEnv.YUR_API_RUST = "1";
    // Kanal state Rust<-Node read-only (usage stats/history
    // batch #23): token per-proses TERPISAH dari token
    // invalidasi, dibangkitkan saat flag API nyala (bukan
    // hanya flag tulis). Token operator sah (>=32)
    // dihormati; selain itu dibangkitkan di sini, disetel
    // ke env Node ini (route internal membacanya) dan
    // diteruskan ke anak. Tidak pernah dilog. Flag API
    // mati: tidak disentuh sama sekali.
    const operatorStateToken = env.YUR_INTERNAL_STATE_TOKEN;
    const stateToken = typeof operatorStateToken === "string" && operatorStateToken.length >= 32
      ? operatorStateToken
      : crypto.randomBytes(32).toString("hex");
    process.env.YUR_INTERNAL_STATE_TOKEN = stateToken;
    childEnv.YUR_INTERNAL_STATE_TOKEN = stateToken;
    // Batch mutasi API Rust #1 (combos POST/PUT/DELETE): flag
    // tulis terpisah, hanya diteruskan di atas YUR_API_RUST=1.
    if (env.YUR_API_RUST_WRITE === "1") {
      childEnv.YUR_API_RUST_WRITE = "1";
      // Kanal invalidasi Rust->Node (mutasi combos): token
      // per-proses. Token operator sah (>=32) dihormati; selain
      // itu dibangkitkan di sini, disetel ke env Node ini (route
      // internal membacanya) dan diteruskan ke anak. Tidak
      // pernah dilog. Flag tulis mati: tidak disentuh sama sekali.
      const operatorToken = env.YUR_INTERNAL_INVALIDATE_TOKEN;
      const token = typeof operatorToken === "string" && operatorToken.length >= 32
        ? operatorToken
        : crypto.randomBytes(32).toString("hex");
      process.env.YUR_INTERNAL_INVALIDATE_TOKEN = token;
      childEnv.YUR_INTERNAL_INVALIDATE_TOKEN = token;
      // Batch mutasi #5 (create apiKeys): machineId Rust
      // harus memakai salt yang sama dengan Node, kalau
      // tidak machineId baris key menyimpang. Hanya saat
      // flag tulis nyala; kosong = default di kedua sisi.
      if (env.MACHINE_ID_SALT) childEnv.MACHINE_ID_SALT = env.MACHINE_ID_SALT;
    }
    // Batch API #24 (cli-tools profiles): home Node
    // (os.homedir membaca HOME/USERPROFILE; APPDATA
    // untuk fallback DATA_DIR Windows) hanya saat
    // flag API nyala.
    for (const k of ["DATA_DIR", "JWT_SECRET", "YUR_DB_PATH", "HOME", "USERPROFILE", "APPDATA"]) if (env[k]) childEnv[k] = env[k];
    // Batch API #3 (providers + dekripsi connCrypto read-only):
    // master secret env hanya ke anak saat flag nyala, tidak dilog.
    if (env.YUR_MASTER_SECRET) childEnv.YUR_MASTER_SECRET = env.YUR_MASTER_SECRET;
    // Batch API #2 (settings/combos/nodes/pools berauth): guard mode
    // publik + env yang dibaca GET /api/settings (feature flags,
    // enable*, default headroomUrl). Hanya saat flag nyala.
    for (const k of ["YUR_PUBLIC_MODE", "ENABLE_REQUEST_LOGS", "ENABLE_TRANSLATOR", "HEADROOM_URL"]) if (env[k]) childEnv[k] = env[k];
    // Batch API #8 (usage logs): formatLogDate JS memakai TZ
    // proses Node; sidecar harus melihat TZ yang sama persis
    // (termasuk kosong = UTC) atau tanggal log menyimpang.
    if (env.TZ !== undefined) childEnv.TZ = env.TZ;
    for (const k of Object.keys(env)) {
      if (k.startsWith("YUR_FEATURE_") || k.startsWith("NEXT_PUBLIC_YUR_FEATURE_")) childEnv[k] = env[k];
    }
    try {
      const pkg = require(path.join(__dirname, "..", "package.json"));
      if (pkg.version) childEnv.YUR_VERSION = String(pkg.version);
    } catch {}
  }
  if (!childEnv.YUR_NODE_UPSTREAM && Number.isInteger(options.nodePort) && options.nodePort > 0) {
    childEnv.YUR_NODE_UPSTREAM = `http://127.0.0.1:${options.nodePort}`;
  }
  // stdin pipe = tali nyawa: Node mati (termasuk SIGKILL) -> stdin
  // EOF -> sidecar berhenti sendiri, tidak jadi orphan pemegang port.
  childEnv.YUR_SIDECAR_STDIN_WATCH = "1";
  const child = spawnFn(bin, [], { env: childEnv, stdio: ["pipe", "inherit", "inherit"] });
  if (child.stdin && typeof child.stdin.on === "function") child.stdin.on("error", () => {});
  child.on("error", (e) => {
    console.error("[yur-sidecar] gagal start, lanjut Node saja:", e.message);
    if (started === child) started = null;
  });
  child.on("exit", (code) => {
    console.error("[yur-sidecar] child exit", code, "Node tetap jalan");
    if (started === child) started = null;
  });
  const stop = () => { try { child.kill("SIGTERM"); } catch {} };
  process.once("exit", stop);
  started = child;
  return child;
}

function __resetStartedForTest() {
  started = null;
}

module.exports = { resolveSidecarBin, startSidecar, __resetStartedForTest };
