import { AI_PROVIDERS } from "@/shared/constants/providers";
import { listTtsVoices, groupDeepgramVoices, groupInworldVoices } from "@/lib/ttsVoices.js";
import { getProviderConnections } from "@/lib/localDb";
import { fetchConfiguredGuarded, proxyOptionsFromCredentials } from "@/shared/utils/ssrfGuard.js";

const VOICE_PROVIDERS = new Set(["elevenlabs", "deepgram", "inworld", "edge-tts", "local-device"]);

export async function OPTIONS() {
  return new Response(null, {
    headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" },
  });
}

// GET /v1/audio/voices?provider={p}[&lang=xx]
// Returns OpenAI-style list with each voice's full model id ready for /v1/audio/speech
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const provider = searchParams.get("provider");
    const lang = searchParams.get("lang");

    if (!provider || !VOICE_PROVIDERS.has(provider)) {
      return Response.json(
        { error: { message: `provider must be one of: ${Object.keys(PROVIDER_API).join(", ")}`, type: "invalid_request_error" } },
        { status: 400, headers: { "Access-Control-Allow-Origin": "*" } },
      );
    }

    // Tanpa self-fetch origin: service/koneksi dibaca langsung,
    // upstream voices guarded cap 2MiB deadline 30s.
    let data;
    if (provider === "edge-tts" || provider === "local-device") {
      data = await listTtsVoices(provider, lang);
    } else {
      const connections = await getProviderConnections({ provider, isActive: true });
      const conn = connections[0];
      const apiKey = conn?.apiKey;
      if (!apiKey) {
        return Response.json(
          { error: { message: `No ${provider} connection found`, type: "server_error" } },
          { status: 400, headers: { "Access-Control-Allow-Origin": "*" } },
        );
      }
      if (provider === "elevenlabs") {
        data = await listTtsVoices(provider, lang, apiKey);
      } else {
        const upstream = provider === "deepgram"
          ? { url: "https://api.deepgram.com/v1/models", headers: { Authorization: `Token ${apiKey}` } }
          : { url: "https://api.inworld.ai/tts/v1/voices", headers: { Authorization: `Basic ${apiKey}` } };
        const res = await fetchConfiguredGuarded(upstream.url, { headers: upstream.headers },
          { proxyOptions: proxyOptionsFromCredentials(conn), maxBytes: 2 * 1024 * 1024, timeoutMs: 30000 });
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          return Response.json(
            { error: { message: `${provider} API ${res.status}: ${text || "Failed"}`, type: "server_error" } },
            { status: 502, headers: { "Access-Control-Allow-Origin": "*" } },
          );
        }
        const payload = await res.json();
        data = provider === "deepgram" ? groupDeepgramVoices(payload, lang) : groupInworldVoices(payload, lang);
      }
      if (data?.error) {
        return Response.json(
          { error: { message: data.error, type: "server_error" } },
          { status: 502, headers: { "Access-Control-Allow-Origin": "*" } },
        );
      }
    }

    // Internal API shape: { voices } when lang filter, else { byLang, languages }
    const rawVoices = lang
      ? (data.voices || [])
      : Object.values(data.byLang || {}).flatMap((l) => l.voices || []);

    // Use provider alias for /v1/audio/speech model param (matches skill convention e.g. el/, dg/, edge-tts/)
    const alias = AI_PROVIDERS[provider]?.alias || provider;
    const data_out = rawVoices.map((v) => ({
      id: v.id,
      name: v.name,
      lang: v.lang || "",
      gender: v.gender || "",
      model: `${alias}/${v.id}`,
    }));

    return Response.json({ object: "list", data: data_out }, {
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  } catch (err) {
    return Response.json(
      { error: { message: err.message || "Failed", type: "server_error" } },
      { status: 502, headers: { "Access-Control-Allow-Origin": "*" } },
    );
  }
}
