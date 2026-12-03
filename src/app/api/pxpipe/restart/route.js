import { NextResponse } from "next/server";
import { updateSettings } from "@/lib/localDb";
import { unloadPxpipe } from "@/lib/pxpipe/loader.js";
import { ensurePxpipeReady } from "@/lib/pxpipe/boot.js";
import { getPxpipeStatus } from "@/lib/pxpipe/service.js";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Reload the in-process module (picks up an upgraded install without a
// server restart) and make sure the pipeline is active, auto-installing
// first when needed and pxpipeAutoInstall is on.
export async function POST() {
  try {
    const settings = await updateSettings({ pxpipeEnabled: true });
    unloadPxpipe();
    const result = await ensurePxpipeReady(settings, { force: true });
    if (!result.ok) {
      const status = result.reason === "not_installed" ? 409 : 500;
      return NextResponse.json(
        { error: result.error || "PXPIPE is not installed", code: result.reason === "not_installed" ? "NOT_INSTALLED" : null },
        { status }
      );
    }
    return NextResponse.json({ ...getPxpipeStatus(), enabled: true, autoInstall: !!settings.pxpipeAutoInstall });
  } catch (error) {
    return NextResponse.json({ error: error.message, code: error.code || null }, { status: 500 });
  }
}
