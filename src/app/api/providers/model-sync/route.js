// Provider model import/auto-sync controls adapted from OmniRoute's
// provider-detail Available Models section (MIT License,
// Copyright (c) 2026 Cheaper Inference - Diego Souza;
// see LICENSE-OMNIROUTE).

import { NextResponse } from "next/server";
import {
  getProviderModelSyncSettings,
  syncProviderModels,
  updateProviderModelSyncSettings,
} from "@/lib/yur/providerModelSync.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const providerId = new URL(request.url).searchParams.get("providerId") || "";
  if (!providerId) {
    return NextResponse.json({ error: "providerId is required" }, { status: 400 });
  }
  return NextResponse.json({
    providerId,
    settings: await getProviderModelSyncSettings(providerId),
  });
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const providerId = typeof body.providerId === "string" ? body.providerId.trim() : "";
    if (!providerId) {
      return NextResponse.json({ error: "providerId is required" }, { status: 400 });
    }

    if (body.action === "settings") {
      const patch = {};
      for (const key of ["autoFetch", "autoSync", "autoHideFailed"]) {
        if (body[key] !== undefined) patch[key] = body[key] === true;
      }
      const settings = await updateProviderModelSyncSettings(providerId, patch);
      return NextResponse.json({ success: true, providerId, settings });
    }

    if (body.action === "import" || body.action === "sync" || body.action === "preview") {
      const result = await syncProviderModels(providerId, {
        connectionId: body.connectionId || null,
        dryRun: body.action === "preview",
      });
      return NextResponse.json({ success: true, ...result });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return NextResponse.json(
      { error: error?.message || "Failed to sync provider models" },
      { status: 400 },
    );
  }
}
