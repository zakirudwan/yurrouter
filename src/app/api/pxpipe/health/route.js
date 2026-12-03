import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import { runHealthCheck } from "@/lib/pxpipe/service.js";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const settings = await getSettings().catch(() => null);
    const result = await runHealthCheck(settings);
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ healthy: false, checks: [], error: error.message }, { status: 500 });
  }
}

// GET mirrors POST so the card can probe on page load without a mutation call.
export const GET = POST;
