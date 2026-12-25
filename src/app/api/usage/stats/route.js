import { NextResponse } from "next/server";
import { getUsageStats } from "@/lib/usageDb";
import { parseUsageQuery } from "../usageQuery";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { period, keyId, error } = parseUsageQuery(request);
    if (error) return NextResponse.json({ error }, { status: 400 });

    const stats = await getUsageStats(period, keyId);
    if (stats === null) {
      return NextResponse.json({ error: "Unknown keyId" }, { status: 404 });
    }
    return NextResponse.json(stats);
  } catch (error) {
    console.error("[API] Failed to get usage stats:", error);
    return NextResponse.json({ error: "Failed to fetch usage stats" }, { status: 500 });
  }
}
