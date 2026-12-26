import { getExecutor } from "open-sse/index.js";
import { refreshConnectionCredentials } from "@/sse/services/tokenRefresh.js";
import { getProviderCredentials } from "@/sse/services/auth.js";
import { resolveProviderId } from "@/shared/constants/providers.js";
import { getSettings } from "@/lib/localDb";
import { guardYurShieldNonChat } from "@/lib/yur/yurshield/integration.js";

// Batch C3: translator/send menegakkan allowlist/disabled yang sama
// dengan chat lewat getProviderCredentials(provider, null, model) —
// bukan lagi koneksi pertama DB (yang mengakali enabledModels,
// disabledModels, lock, dan rotasi). Beda dengan
// translator/translate dan combos/preview yang exempt terdokumentasi:
// keduanya hanya pratinjau transformasi/ekspansi, tidak mengirim
// request upstream berbayar.

export async function POST(request) {
  try {
    const { provider, model, body } = await request.json();

    if (!provider || !model || !body) {
      return Response.json({ success: false, error: "provider, model, and body required" }, { status: 400 });
    }

    // Alias diresolusi kanonik sekali untuk credentials + executor +
    // refresh, supaya "cx" dan "codex" berperilaku identik.
    const providerId = resolveProviderId(provider) || provider;
    const selected = await getProviderCredentials(providerId, null, model);
    if (!selected) {
      return Response.json({ success: false, error: `No active connection for provider: ${providerId}` }, { status: 400 });
    }
    if (selected.permanentDenied) {
      const denied = selected.permanentDenied;
      return Response.json(
        { success: false, code: denied.code, error: denied.message },
        { status: denied.status || 403 },
      );
    }
    if (selected.allRateLimited) {
      return Response.json(
        { success: false, error: selected.lastError || "All accounts unavailable" },
        { status: 503 },
      );
    }

    // Termasuk koneksi virtual noAuth (id "noauth") apa adanya,
    // konsisten dengan handler chat.
    const credentials = {
      apiKey: selected.apiKey,
      accessToken: selected.accessToken,
      refreshToken: selected.refreshToken,
      idToken: selected.idToken,
      lastRefreshAt: selected.lastRefreshAt,
      connectionId: selected.connectionId || selected.id,
      copilotToken: selected.copilotToken
        || selected.providerSpecificData?.copilotToken,
      copilotTokenExpiresAt:
        selected.providerSpecificData?.copilotTokenExpiresAt,
      projectId: selected.projectId,
      providerSpecificData: selected.providerSpecificData
    };

    // YurShield Batch 3: guard jalur translator/send (non-chat).
    let outboundBody = body;
    {
      const settings = await getSettings();
      const ysGuard = guardYurShieldNonChat({
        body,
        providerId,
        model: `${providerId}/${model}`,
        credentials,
        connectionId: credentials.connectionId || credentials.id,
        settings,
        request,
        source: "translator_send",
      });
      if (ysGuard.blocked) return ysGuard.response;
      if (ysGuard.active && ysGuard.body) outboundBody = ysGuard.body;
    }

    const executor = getExecutor(providerId);
    const stream = outboundBody?.stream !== false;

    let { response } = await executor.execute({ model, body: outboundBody, stream, credentials });

    // Auto-refresh token on 401/403 and retry — lewat pintu tunggal
    // refresh (single-flight + adopsi DB + persist CAS), sama chatCore.
    if (response.status === 401 || response.status === 403) {
      const refreshOut = await refreshConnectionCredentials(providerId, credentials, {
        force: true,
        maxRetries: 3,
        refreshFn: (creds) => executor.refreshCredentials(creds, console),
      });
      const newCredentials = refreshOut?.refreshed ? refreshOut.credentials : null;
      if (newCredentials?.accessToken || newCredentials?.copilotToken) {
        Object.assign(credentials, newCredentials);
        ({ response } = await executor.execute({ model, body: outboundBody, stream, credentials }));
      }
    }

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`[Translator] Provider error ${response.status}:`, errorText.slice(0, 500));
      return Response.json({ success: false, error: `Provider error: ${response.status}`, details: errorText }, { status: response.status });
    }

    return new Response(response.body, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive"
      }
    });
  } catch (error) {
    console.error("[Translator] Send error:", error);
    return Response.json({ success: false, error: error.message }, { status: 500 });
  }
}
