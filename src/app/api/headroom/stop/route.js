import { NextResponse } from "next/server";
import { stopHeadroomProxy } from "@/lib/headroom/process";
import {
  headroomBreakerRecordFailure,
  headroomBreakerStatus,
} from "open-sse/rtk/headroomBreaker.js";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const result = stopHeadroomProxy();
    const status = result.stopped ? 200 : 409;
    return NextResponse.json({ ...result, circuitBreaker: headroomBreakerStatus() }, { status });
  } catch (error) {
    headroomBreakerRecordFailure();
    return NextResponse.json({ error: error.message, code: error.code || null, circuitBreaker: headroomBreakerStatus() }, { status: 500 });
  }
}
