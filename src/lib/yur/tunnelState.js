// Kanal state Rust<-Node read-only untuk GET
// /api/tunnel/status (docs/rust-tunnel-status-spec.md).
// Logika murni + injeksi dependensi di sini; route
// internal mengimpor probe dari modul tunnel yang sama
// persis seperti route status (@/lib/tunnel), supaya
// cache probe tailscale + state download instance-nya
// sama dengan yang dibaca getTunnelStatus/
// getTailscaleStatus/getDownloadStatus.
//
// Snapshot tri-state minimal: hanya hasil probe proses
// Node (boolean), atau null bila manager JS tidak akan
// memprobe karena gating settings (lazy short-circuit
// persis cloudflare/manager.js + tailscale/manager.js).
// Tanpa URL/shortId/pid/secret/settings blob: assembly
// settings DB + DATA_DIR/tunnel/state.json milik Rust.
//
// Token per-proses YUR_INTERNAL_STATE_TOKEN yang sama
// dengan kanal usage-state (terpisah dari token
// invalidasi): token invalidasi tidak bisa membaca
// state tunnel. Tanpa token sah endpoint menolak semua
// sebelum probe apa pun.

import { isValidUsageStateToken } from "./usageState.js";

export const TUNNEL_STATE_PATH = "/api/yur/internal/tunnel-state";
export const TUNNEL_STATE_TOKEN_HEADER = "x-yur-internal-token";

/** Token sah: env YUR_INTERNAL_STATE_TOKEN >=32, constant-time. */
export function isValidTunnelStateToken(provided) {
  return isValidUsageStateToken(provided);
}

/**
 * Pintu route: token -> snapshot state v1.
 * deps: {getSettings, isCloudflaredRunning,
 * isTailscaleLoggedIn, isTailscaleRunning,
 * getDownloadStatus} — probe yang sama dengan manager.
 * Gating persis manager JS:
 * - tunnelRunning hanya diprobe bila
 *   settings.tunnelEnabled === true, selain itu null;
 * - tailscaleLoggedIn hanya diprobe bila
 *   settings.tailscaleEnabled === true, selain itu null;
 * - tailscaleRunning hanya diprobe bila loggedIn,
 *   selain itu null.
 * Download dibaca terakhir (live, persis route status
 * yang membaca download sesudah probe tunnel/tailscale).
 * @returns {Promise<{status:number, body:object}>}
 */
export async function handleTunnelState({ token }, deps) {
  if (!isValidTunnelStateToken(token)) {
    return { status: 403, body: { error: "Forbidden" } };
  }
  const settings = await deps.getSettings();
  const tunnelRunning = settings.tunnelEnabled === true
    ? Boolean(deps.isCloudflaredRunning())
    : null;
  const tailscaleLoggedIn = settings.tailscaleEnabled === true
    ? Boolean(deps.isTailscaleLoggedIn())
    : null;
  const tailscaleRunning = tailscaleLoggedIn
    ? Boolean(deps.isTailscaleRunning())
    : null;
  const download = deps.getDownloadStatus();
  return {
    status: 200,
    body: {
      v: 1,
      tunnelRunning,
      tailscaleLoggedIn,
      tailscaleRunning,
      download: {
        downloading: Boolean(download.downloading),
        progress: download.progress,
      },
    },
  };
}
