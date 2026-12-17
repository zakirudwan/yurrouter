// Kanal invalidasi Rust→Node untuk PATCH settings allowlist
// (docs/rust-settings-patch-spec.md +
// docs/rust-settings-flags-combo-spec.md). BUKAN API
// dashboard: hanya sidecar Rust sesudah COMMIT, dengan token
// per-proses dari launcher. Import di bawah sengaja
// specifier yang sama persis seperti route settings +
// settingsRepo supaya instance modul (cache flag
// lapis-settings, ring audit, state rotasi combo) yang sama.
import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import { resetComboRotation } from "open-sse/services/combo.js";
import { recordAuditEvent } from "@/lib/yur/securityLog.js";
import {
  SETTINGS_INVALIDATE_MAX_BODY_BYTES,
  handleSettingsInvalidate,
} from "@/lib/yur/settingsInvalidate.js";
import { COMBO_INVALIDATE_TOKEN_HEADER } from "@/lib/yur/comboInvalidate.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > SETTINGS_INVALIDATE_MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }
  const bodyText = await request.text().catch(() => "");
  try {
    const { status, body } = await handleSettingsInvalidate(
      { token: request.headers.get(COMBO_INVALIDATE_TOKEN_HEADER), bodyText },
      {
        getSettings,
        recordAuditEvent,
        resetComboRotation,
        // Persis route settings: dynamic import fire-and-forget,
        // error hanya warn, tidak menggagalkan invalidasi.
        ensureAlertScanner: (settings) => {
          import("@/lib/yur/alertScannerRuntime.js")
            .then(({ ensureAlertScanner }) => ensureAlertScanner(settings))
            .catch((error) => console.warn("[AlertScanner] settings update failed:", error.message));
        },
      }
    );
    return NextResponse.json(body, { status });
  } catch (error) {
    // getSettings gagal (DB): Rust sudah commit + fail-open log;
    // di sini jujur 500, bukan pura-pura terapkan.
    console.warn("[SettingsInvalidate] gagal:", error.message);
    return NextResponse.json({ error: "settings invalidate gagal" }, { status: 500 });
  }
}
