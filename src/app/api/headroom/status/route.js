import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import { DEFAULT_HEADROOM_URL, getHeadroomStatus } from "@/lib/headroom/detect";
import { getManagedPid } from "@/lib/headroom/process";
import { headroomBreakerStatus } from "open-sse/rtk/headroomBreaker.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const settings = await getSettings();
    const url = settings.headroomUrl || DEFAULT_HEADROOM_URL;
    const status = await getHeadroomStatus(url);
    const managedPid = getManagedPid();
    // Status jujur: enabled (setting pipeline) dan running (proxy
    // benar-benar menjawab /health) adalah dua hal berbeda;
    // circuitBreaker Headroom terpisah dari breaker provider.
    return NextResponse.json({
      ...status,
      url,
      managedPid,
      managed: !!managedPid,
      enabled: settings.headroomEnabled === true,
      effective: settings.headroomEnabled === true && status.running === true,
      circuitBreaker: headroomBreakerStatus(),
    });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
