import { NextResponse } from "next/server";
import { getKeyUsage } from "@/lib/usageDb";
import { parseUsageQuery } from "../usageQuery";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { period, keyId, error } = parseUsageQuery(request);
    if (error) return NextResponse.json({ error }, { status: 400 });

    const result = await getKeyUsage(period, keyId);
    if (keyId !== null && !result.length) {
      return NextResponse.json({ error: "Unknown keyId" }, { status: 404 });
    }
    return NextResponse.json({ period, keys: result });
  } catch (error) {
    console.error("[API] Failed to get usage stats:", error);
    return NextResponse.json({ error: "Failed to fetch usage stats" }, { status: 500 });
  }
}
