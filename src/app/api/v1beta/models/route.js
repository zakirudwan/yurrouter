import { getSettings, validateApiKey } from "@/lib/localDb";
import { checkRequireApiKey } from "@/lib/yur/apiKeyAuth.js";
import { buildModelsList } from "../../v1/models/route.js";
import { getKeyAccessContext, filterModelsListForKey } from "@/sse/services/keyAccess.js";

/**
 * Handle CORS preflight
 */
export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "*"
    }
  });
}

/**
 * GET /v1beta/models - Gemini compatible models list
 * Returns models in Gemini API format
 *
 * Batch B: diturunkan dari buildModelsList(["llm"]) +
 * filterModelsListForKey persis GET /v1/models — hanya model yang
 * benar-benar routable (union allowlist/disabled per koneksi) yang
 * tampil, bukan seluruh katalog statis. Duplikat bare gemini
 * (models/<model> tanpa prefix provider) dipertahankan seperti asal.
 * Model TTS Gemini (kind "tts", id gemini/...) ikut digabung —
 * klien native memanggilnya lewat generateContent AUDIO di route
 * yang sama, jadi listing tanpa TTS menyembunyikan model yang sah.
 * TTS non-Gemini tidak bocor; filter key berlaku untuk keduanya.
 */
export async function GET(request) {
  try {
    // Auth lokal sama dengan GET /v1/models (cermin chat requireApiKey):
    // tanpa key / semua kandidat salah = 401 walau loopback; operator
    // mematikan requireApiKey -> lolos tanpa key.
    const authError = await checkRequireApiKey(request, { getSettings, validate: validateApiKey });
    if (authError) {
      return Response.json(
        { error: { message: authError.message } },
        { status: authError.status, headers: { "Access-Control-Allow-Origin": "*" } },
      );
    }
    const skipDynamicFetch =
      request?.headers?.get("x-9r-internal-models-fetch") === "1";
    const keyAccess = await getKeyAccessContext(request);
    const llmData = await filterModelsListForKey(
      keyAccess,
      await buildModelsList(["llm"], { skipDynamicFetch })
    );
    const ttsData = (await filterModelsListForKey(
      keyAccess,
      await buildModelsList(["tts"], { skipDynamicFetch })
    )).filter((entry) => entry?.id?.startsWith("gemini/"));
    const data = [...llmData, ...ttsData];

    const models = [];
    const seen = new Set();
    const addModel = ({ name, displayName, description, methods }) => {
      if (seen.has(name)) return;
      seen.add(name);
      models.push({
        name,
        displayName,
        description,
        supportedGenerationMethods: methods,
        inputTokenLimit: 128000,
        outputTokenLimit: 8192,
      });
    };

    for (const entry of data) {
      if (!entry?.id) continue;
      addModel({
        name: `models/${entry.id}`,
        displayName: entry.id,
        description: `${entry.owned_by || "model"} model: ${entry.id}`,
        methods: ["generateContent"],
      });
      // Bare gemini duplicate seperti asal: klien Gemini memanggil
      // models/<model> tanpa prefix provider.
      const slash = entry.id.indexOf("/");
      if (slash > 0 && entry.id.slice(0, slash) === "gemini") {
        const bare = entry.id.slice(slash + 1);
        addModel({
          name: `models/${bare}`,
          displayName: bare,
          description: `Gemini model: ${bare}`,
          methods: ["generateContent", "streamGenerateContent"],
        });
      }
    }

    return Response.json({ models });
  } catch (error) {
    console.log("Error fetching models:", error);
    return Response.json({ error: { message: error.message } }, { status: 500 });
  }
}
