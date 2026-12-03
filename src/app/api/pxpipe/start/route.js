import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import { ensurePxpipeReady } from "@/lib/pxpipe/boot.js";
import { getPxpipeStatus } from "@/lib/pxpipe/service.js";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// "Start" in library mode = activate the pipeline + warm the in-process
// transform module, auto-installing first when the package is missing and
// pxpipeAutoInstall is on. Starting also flips pxpipeEnabled on — a running
// module with the pipeline disabled was the old confusing dead state.
export async function POST() {
  try {
    const settings = await updateSettings({ pxpipeEnabled: true });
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
