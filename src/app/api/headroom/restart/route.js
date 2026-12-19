import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import { restartHeadroomProxy } from "@/lib/headroom/process";
import { DEFAULT_HEADROOM_URL, isLoopbackHeadroomUrl, probeProxyRunning } from "@/lib/headroom/detect";
import {
  headroomBreakerRecordFailure,
  headroomBreakerRecordSuccess,
  headroomBreakerStatus,
} from "open-sse/rtk/headroomBreaker.js";

export const dynamic = "force-dynamic";

function parsePortFromUrl(url) {
  try {
    const u = new URL(url);
    const p = parseInt(u.port, 10);
    if (p > 0 && p < 65536) return p;
  } catch { /* ignore, fall through to default */ }
  return null;
}

export async function POST() {
  try {
    const settings = await getSettings();
    const url = settings.headroomUrl || DEFAULT_HEADROOM_URL;
    if (!isLoopbackHeadroomUrl(url)) {
      return NextResponse.json({ error: "External Headroom proxies must be started outside YurRouter", code: "EXTERNAL_PROXY" }, { status: 400 });
    }
    const port = parsePortFromUrl(url) || 8787;
    const result = await restartHeadroomProxy({
      port,
      codeAware: settings.headroomCodeAware === true,
      kompress: settings.headroomKompress !== false,
    });
    // Proses hidup / alreadyRunning bukan bukti URL tujuan
    // menjawab: breaker success hanya bila /health menjawab,
    // kalau tidak catch di bawah mencatat failure.
    if (!(await probeProxyRunning(url))) {
      const err = new Error(
        `Proxy Headroom tidak menjawab /health di ${url} sesudah ${"restart"} — cek proxy.log / port tujuan, lalu coba lagi.`,
      );
      err.code = "PROXY_HEALTH_UNREACHABLE";
      throw err;
    }
    headroomBreakerRecordSuccess();
    return NextResponse.json({ success: true, running: true, ...result, circuitBreaker: headroomBreakerStatus() });
  } catch (error) {
    headroomBreakerRecordFailure();
    const status = error.code === "NOT_INSTALLED" ? 400 : 500;
    return NextResponse.json({ error: error.message, code: error.code || null, circuitBreaker: headroomBreakerStatus() }, { status });
  }
}
