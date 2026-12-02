#!/usr/bin/env node
// YurRouter Fase 3 (item 20) — tray app desktop, versi tanpa dependensi.
//
// JUJUR: ini BUKAN ikon tray sungguhan. Ikon system-tray butuh library
// native (systray/Electron/Tauri) — dependensi berat yang sengaja tidak
// ditambah. Yang nyata di sini: state machine status server (port dari
// 9RouterX internal/tray/state.go, MIT: running/stopped/unknown/
// port-conflict), probe HTTP ke dashboard lokal, dan notifikasi desktop
// lewat perintah bawaan OS bila ada (notify-send / osascript / PowerShell
// balloon). Jalankan manual: YUR_FEATURE_TRAY=1 node scripts/tray.mjs
// Flag `tray` default OFF: tanpa env itu script langsung keluar.
// Opsi: --port 20129 --once (default: poll tiap 30 dtk, notif saat berubah)

import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";

export function trayEnabled(env = process.env) {
  const raw = env.NEXT_PUBLIC_YUR_FEATURE_TRAY ?? env.YUR_FEATURE_TRAY;
  return ["1", "true", "on", "yes"].includes(String(raw || "").trim().toLowerCase());
}

/**
 * State machine tray. facts: {daemonPid, portBusy, foreignPid, probeFailed}
 * - running: PID daemon terverifikasi, atau probe HTTP menjawab YurRouter.
 * - port-conflict: port dipakai proses lain yang bukan daemon kita.
 * - unknown: probe gagal dijawab (jangan klaim "stopped").
 * - stopped: tidak ada yang melayani dan tidak ada yang mengaku.
 */
export function resolveTrayState(facts = {}) {
  const { daemonPid = 0, portBusy = false, foreignPid = 0, probeFailed = false, probeOk = false } = facts;
  if (daemonPid > 0 || probeOk) return "running";
  if (portBusy && foreignPid > 0) return "port-conflict";
  if (probeFailed) return "unknown";
  if (portBusy) return "unknown";
  return "stopped";
}

export function trayTitle(state, port = 20129) {
  switch (state) {
    case "running": return `YurRouter running on :${port}`;
    case "stopped": return "YurRouter stopped";
    case "port-conflict": return `Port ${port} held by another process`;
    default: return "YurRouter status unknown";
  }
}

/** Perintah notifikasi bawaan OS, atau null bila platform tak dikenal. */
export function notificationCommand(platform, title, body) {
  if (platform === "linux") return { cmd: "notify-send", args: [title, body] };
  if (platform === "darwin") {
    const esc = (s) => String(s).replace(/["\\]/g, "\\$&");
    return { cmd: "osascript", args: ["-e", `display notification "${esc(body)}" with title "${esc(title)}"`] };
  }
  if (platform === "win32") {
    return {
      cmd: "powershell",
      args: ["-NoProfile", "-Command",
        `Add-Type -AssemblyName System.Windows.Forms; ` +
        `$n=New-Object System.Windows.Forms.NotifyIcon; $n.Icon=[System.Drawing.SystemIcons]::Information; ` +
        `$n.Visible=$true; $n.ShowBalloonTip(5000, ${JSON.stringify(title)}, ${JSON.stringify(body)}, 'Info')`],
    };
  }
  return null;
}

async function probe(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/version`, {
      signal: AbortSignal.timeout(3000),
    });
    return { probeOk: res.ok, portBusy: true, probeFailed: false };
  } catch (e) {
    // ECONNREFUSED = tidak ada yang melayani (stopped); selain itu unknown.
    const refused = e?.cause?.code === "ECONNREFUSED" || /ECONNREFUSED/.test(String(e?.message));
    return { probeOk: false, portBusy: false, probeFailed: !refused };
  }
}

async function main() {
  if (!trayEnabled()) {
    console.log("tray: flag `tray` OFF (set YUR_FEATURE_TRAY=1 to run). Nothing started.");
    return;
  }
  const args = process.argv.slice(2);
  const portIdx = args.indexOf("--port");
  const port = portIdx >= 0 ? Number(args[portIdx + 1]) || 20129 : 20129;
  const once = args.includes("--once");
  let lastState = null;
  const tick = async () => {
    const state = resolveTrayState(await probe(port));
    console.log(`tray: ${trayTitle(state, port)}`);
    if (state !== lastState && lastState !== null) {
      const n = notificationCommand(process.platform, "YurRouter", trayTitle(state, port));
      if (n) execFile(n.cmd, n.args, () => {});
    }
    lastState = state;
  };
  await tick();
  if (!once) setInterval(tick, 30000);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
