// Kanal state Rust<-Node read-only untuk GET
// /api/usage/stats + /api/usage/history
// (docs/rust-usage-stats-history-spec.md). BUKAN API
// dashboard: hanya sidecar Rust, dengan token state
// per-proses dari launcher. Import
// getUsageStateSnapshot sengaja file yang sama persis
// seperti getUsageStats, supaya pendingRequests +
// lastErrorProvider instance-nya sama.
import { NextResponse } from "next/server";
import { getUsageStateSnapshot } from "@/lib/db/repos/usageRepo.js";
import {
  USAGE_STATE_TOKEN_HEADER,
  handleUsageState,
} from "@/lib/yur/usageState.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request) {
  const { status, body } = handleUsageState(
    { token: request.headers.get(USAGE_STATE_TOKEN_HEADER) },
    { getUsageStateSnapshot }
  );
  return NextResponse.json(body, { status });
}
