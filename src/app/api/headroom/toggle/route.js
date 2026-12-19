import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import { getManagedPid, startHeadroomProxy, stopHeadroomProxy } from "@/lib/headroom/process";
import { isLoopbackHeadroomUrl, probeProxyRunning } from "@/lib/headroom/detect";
import { toggleHeadroom } from "@/lib/headroom/toggle";
import {
  headroomBreakerRecordFailure,
  headroomBreakerRecordSuccess,
  headroomBreakerStatus,
} from "open-sse/rtk/headroomBreaker.js";

export const dynamic = "force-dynamic";

// Saklar Headroom Token Saver: start/stop proxy nyata + simpan
// setting dengan rollback (lihat src/lib/headroom/toggle.js).
// Respons memuat status jujur enabled vs running + circuit
// breaker Headroom yang terpisah dari breaker provider.
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    if (typeof body?.enabled !== "boolean") {
      return NextResponse.json({ error: "enabled (boolean) wajib diisi" }, { status: 400 });
    }
    const result = await toggleHeadroom(
      { enabled: body.enabled, url: body.url },
      {
        getSettings,
        updateSettings,
        startProxy: startHeadroomProxy,
        stopProxy: stopHeadroomProxy,
        probeRunning: probeProxyRunning,
        isLoopbackUrl: isLoopbackHeadroomUrl,
        getManagedPid,
        onProxyReady: () => headroomBreakerRecordSuccess(),
        onProxyFailure: () => headroomBreakerRecordFailure(),
      },
    );
    return NextResponse.json({
      success: true,
      ...result,
      circuitBreaker: headroomBreakerStatus(),
    });
  } catch (error) {
    const status =
      error.code === "NOT_INSTALLED" || error.code === "EXTERNAL_PROXY_UNREACHABLE"
        ? 400
        : 500;
    return NextResponse.json(
      { error: error.message, code: error.code || null, circuitBreaker: headroomBreakerStatus() },
      { status },
    );
  }
}
