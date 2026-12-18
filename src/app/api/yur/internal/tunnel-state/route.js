// Kanal state Rust<-Node read-only untuk GET
// /api/tunnel/status (docs/rust-tunnel-status-spec.md).
// BUKAN API dashboard: hanya sidecar Rust, dengan token
// state per-proses dari launcher. Import probe sengaja
// dari modul tunnel yang sama persis seperti route
// status (@/lib/tunnel), supaya cache probe tailscale +
// state download instance-nya sama.
import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import {
  getDownloadStatus,
  isCloudflaredRunning,
  isTailscaleLoggedIn,
  isTailscaleRunning,
} from "@/lib/tunnel";
import {
  TUNNEL_STATE_TOKEN_HEADER,
  handleTunnelState,
} from "@/lib/yur/tunnelState.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request) {
  const { status, body } = await handleTunnelState(
    { token: request.headers.get(TUNNEL_STATE_TOKEN_HEADER) },
    {
      getSettings,
      isCloudflaredRunning,
      isTailscaleLoggedIn,
      isTailscaleRunning,
      getDownloadStatus,
    }
  );
  return NextResponse.json(body, { status });
}
