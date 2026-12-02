// Per-provider pricing summary for the Omni-style Available Models
// price filters (MIT License, Copyright (c) 2026 Cheaper Inference -
// Diego Souza; see LICENSE-OMNIROUTE).

import { NextResponse } from "next/server";
import { getPricingForModel } from "@/lib/db/repos/pricingRepo.js";
import { isFreeModel } from "open-sse/providers/pricing.js";

export const dynamic = "force-dynamic";

function isZeroPricing(pricing) {
  if (!pricing || typeof pricing !== "object") return false;
  const values = ["input", "output", "cached", "reasoning", "cache_creation"]
    .map((key) => Number(pricing[key] || 0));
  return values.every((value) => value === 0);
}

// POST /api/models/pricing-summary { providerId, providerAlias, models: [id] }
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const providerId = typeof body.providerId === "string" ? body.providerId : "";
    const providerAlias = typeof body.providerAlias === "string" ? body.providerAlias : providerId;
    const models = Array.isArray(body.models) ? body.models.slice(0, 1000) : [];
    const pricing = {};
    for (const rawId of models) {
      const id = String(rawId || "");
      if (!id) continue;
      const resolved =
        (await getPricingForModel(providerId, id).catch(() => null)) ||
        (providerAlias !== providerId
          ? await getPricingForModel(providerAlias, id).catch(() => null)
          : null);
      const free =
        isZeroPricing(resolved) ||
        isFreeModel(id) ||
        isFreeModel(`${providerAlias}/${id}`) ||
        id.endsWith(":free");
      pricing[id] = {
        pricing: resolved,
        isFree: free,
        isPaid: !!resolved && !free && !isZeroPricing(resolved),
      };
    }
    return NextResponse.json({ pricing });
  } catch (error) {
    console.log("Error fetching pricing summary:", error);
    return NextResponse.json({ error: "Failed to fetch pricing summary" }, { status: 500 });
  }
}
