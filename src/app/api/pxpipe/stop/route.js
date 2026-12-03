import { NextResponse } from "next/server";
import { updateSettings } from "@/lib/localDb";
import { unloadPxpipe } from "@/lib/pxpipe/loader.js";
import { getPxpipeStatus } from "@/lib/pxpipe/service.js";

export const dynamic = "force-dynamic";

// "Stop" in library mode = deactivate the pipeline + drop the in-process
// module. Disabling matters: with pxpipeEnabled left on, the next chat
// request would lazily reload the module and Stop would do nothing.
export async function POST() {
  try {
    await updateSettings({ pxpipeEnabled: false });
    const wasLoaded = unloadPxpipe();
    return NextResponse.json({ stopped: wasLoaded, ...getPxpipeStatus(), enabled: false });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
