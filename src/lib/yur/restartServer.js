// YurRouter — restart server dari dashboard (tombol Restart di Profil).
//
// Mekanisme: proses server keluar dengan kode khusus RESTART_EXIT_CODE
// (75, EX_TEMPFAIL) — bukan 0. Supervisor yang sudah ada menafsirkan
// exit non-nol sebagai crash dan menghidupkan ulang:
//   - CLI launcher (cli/cli.js): server.on("close") code !== 0 ->
//     tryRestart() respawn (maks 2x, counter reset bila hidup > 30 dtk;
//     restart manual sesudah uptime normal selalu lolos reset itu).
//   - systemd Restart=on-failure / docker restart:on-failure: sama.
// Exit 0 justru TIDAK di-restart launcher (dianggap berhenti sengaja,
// seperti endpoint shutdown) — jadi kode non-nol di sini disengaja.
//
// Bila server dijalankan langsung tanpa supervisor (node custom-server.js
// / npm start), tidak ada yang menghidupkan ulang. Untuk itu endpoint
// men-spawn helper detached SEBELUM exit: helper menunggu masa tenggang
// sambil mem-probe port; bila ada yang listen (supervisor sudah respawn)
// helper keluar tanpa melakukan apa-apa; bila port tetap menolak koneksi
// sampai tenggang habis, helper men-spawn ulang argv server yang sama
// (execArgv + argv[1..], cwd & env sama) lalu keluar. Helper hanya
// spawn paling banyak satu kali, jadi tidak ada loop restart.
//
// CATATAN: jangan panggil killAppProcesses() di jalur restart — fungsi
// itu membunuh proses "yurrouter"/"cli.js" lain, termasuk CLI launcher
// yang justru supervisor yang harus menghidupkan server lagi. Jalur
// crash-restart launcher pun tidak membunuh child MITM/tunnel; restart
// manual mengikuti perilaku yang sama persis.
import { spawn } from "child_process";

export const RESTART_EXIT_CODE = 75;
export const RESTART_EXIT_DELAY_MS = 500;
export const RESTART_HELPER_GRACE_MS = 10000;
const DEFAULT_PORT = 20129;

let restartScheduled = false;

// Port server saat ini: env PORT (di-set CLI launcher & standalone),
// else --port/-p di argv (custom-server.js --port ... diteruskan ke
// next start), else default aplikasi.
export function resolveRestartPort(env = process.env, argv = process.argv) {
  const fromEnv = Number(env?.PORT);
  if (Number.isInteger(fromEnv) && fromEnv > 0 && fromEnv < 65536) return fromEnv;
  const args = Array.isArray(argv) ? argv.slice(2) : [];
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === "--port" || args[i] === "-p") && args[i + 1]) {
      const n = Number(args[i + 1]);
      if (Number.isInteger(n) && n > 0 && n < 65536) return n;
    }
    const eq = /^--port=(\d+)$/.exec(args[i] || "");
    if (eq) {
      const n = Number(eq[1]);
      if (n > 0 && n < 65536) return n;
    }
  }
  return DEFAULT_PORT;
}

// Script helper statis — konfigurasi lewat env (YUR_RESTART_*), tidak
// ada interpolasi string, jadi tidak ada permukaan injeksi dari argv/env.
export const RESTART_HELPER_SCRIPT = [
  "const net = require('net');",
  "const { spawn } = require('child_process');",
  "const port = Number(process.env.YUR_RESTART_PORT || 0);",
  "const grace = Number(process.env.YUR_RESTART_GRACE_MS || 10000);",
  "const deadline = Date.now() + grace;",
  "let argv = [];",
  "try { argv = JSON.parse(process.env.YUR_RESTART_ARGV || '[]'); } catch {}",
  "const cwd = process.env.YUR_RESTART_CWD || process.cwd();",
  "function respawn() {",
  "  if (!argv.length) process.exit(0);",
  "  const env = { ...process.env };",
  "  delete env.YUR_RESTART_PORT;",
  "  delete env.YUR_RESTART_GRACE_MS;",
  "  delete env.YUR_RESTART_ARGV;",
  "  delete env.YUR_RESTART_CWD;",
  "  const child = spawn(process.execPath, argv, { detached: true, stdio: 'ignore', windowsHide: true, cwd, env });",
  "  child.unref();",
  "  process.exit(0);",
  "}",
  "function probe() {",
  "  if (Date.now() >= deadline) return respawn();",
  "  const s = net.connect({ host: '127.0.0.1', port });",
  "  s.setTimeout(400);",
  "  s.on('connect', () => { s.destroy(); process.exit(0); });",
  "  s.on('timeout', () => { s.destroy(); setTimeout(probe, 400); });",
  "  s.on('error', () => { s.destroy(); setTimeout(probe, 400); });",
  "}",
  "if (!port || !argv.length) process.exit(0);",
  // Probe pertama ditunda: listener proses lama harus sudah mati,
  // kalau tidak helper mengira supervisor sudah respawn.
  "setTimeout(probe, 1500);",
].join("\n");

// Jadwalkan restart: spawn helper (best effort), lalu exit berkode 75
// setelah jeda singkat supaya respons HTTP sempat terkirim.
// Mengembalikan { ok:false, reason:"already-scheduled" } bila restart
// sudah dijadwalkan di proses ini (klik ganda / request paralel).
export function scheduleRestart(deps = {}) {
  if (restartScheduled) return { ok: false, reason: "already-scheduled" };
  restartScheduled = true;

  const env = deps.env ?? process.env;
  const argv = deps.argv ?? process.argv;
  const execArgv = deps.execArgv ?? process.execArgv;
  const cwd = deps.cwd ?? process.cwd();
  const spawnFn = deps.spawnFn ?? spawn;
  const exitFn = deps.exitFn ?? ((code) => process.exit(code));
  const setTimeoutFn = deps.setTimeoutFn ?? setTimeout;
  const graceMs = deps.graceMs ?? RESTART_HELPER_GRACE_MS;
  const exitDelayMs = deps.exitDelayMs ?? RESTART_EXIT_DELAY_MS;
  const port = resolveRestartPort(env, argv);

  let helperSpawned = false;
  // CLI launcher menandai dirinya supervisor lewat YUR_SUPERVISOR=cli dan
  // respawn sendiri saat exit 75. Helper TIDAK boleh ikut spawn di jalur
  // itu: di Termux boot server bisa > grace helper, helper lalu spawn
  // server kedua yang balapan bind port dengan respawn CLI — yang kalah
  // EADDRINUSE, CLI mengira crash dan respawn berulang, restart terasa
  // tidak pernah beres. Tanpa supervisor (node langsung) helper tetap jalan.
  const hasSupervisor = Boolean(env?.YUR_SUPERVISOR);
  // argv[1] = skrip server (standalone server.js / custom-server.js /
  // bin next). Tanpa itu (REPL dsb.) helper tidak tahu cara respawn;
  // andalkan supervisor saja.
  if (!hasSupervisor && Array.isArray(argv) && argv[1]) {
    try {
      const child = spawnFn(process.execPath, ["-e", RESTART_HELPER_SCRIPT], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        cwd,
        env: {
          ...env,
          YUR_RESTART_PORT: String(port),
          YUR_RESTART_GRACE_MS: String(graceMs),
          YUR_RESTART_ARGV: JSON.stringify([...execArgv, ...argv.slice(1)]),
          YUR_RESTART_CWD: cwd,
        },
      });
      child?.unref?.();
      helperSpawned = true;
    } catch {
      helperSpawned = false;
    }
  }

  setTimeoutFn(() => exitFn(RESTART_EXIT_CODE), exitDelayMs);
  return { ok: true, exitCode: RESTART_EXIT_CODE, exitDelayMs, graceMs, port, helperSpawned };
}

export const __test__ = {
  reset() {
    restartScheduled = false;
  },
};
