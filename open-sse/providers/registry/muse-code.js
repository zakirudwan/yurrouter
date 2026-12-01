// Muse Code (Meta) — hand-ported for Fase B item 16.
// Source: OmniRoute cc595e50, open-sse/config/providers/registry/muse-code/index.ts.
// Meta's agentic coding CLI. Wire format: OpenAI Responses API (POST /responses).
// Auth: META_API_KEY / pasted Bearer <redacted> (device OAuth exists upstream but is
// not ported — API-key connections only for now).
// Extra headers mirror the Muse client (static User-Agent; the upstream client
// sends a per-platform build string, here reduced to the published client id).
// NOTE: OmniRoute caps tool names at 64 chars for this provider
// (toolNameMaxLength) — YurRouter has no such per-provider cap yet.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "muse-code",
  alias: "mc",
  display: {
    name: "Muse Code (Meta)",
    icon: "auto_awesome",
    color: "#0866FF",
    textIcon: "MC",
    website: "https://ai.developer.meta.com/docs/muse-code/auth",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.meta.ai/v1/responses",
    format: "openai-responses",
    headers: {
      "User-Agent": "muse-code/1.0.2",
      "X-Client-Id": "tbh:exec",
    },
  },
  modelsFetcher: { url: "https://api.meta.ai/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "muse-wonder-1.0", name: "Muse Wonder 1.0", contextLength: 1007997, maxOutputTokens: 128000 },
    { id: "muse-wonder-1.0-contributor", name: "Muse Wonder 1.0 Contributor", contextLength: 1007997, maxOutputTokens: 128000 },
    { id: "muse-spark-1.3", name: "Muse Spark 1.3", contextLength: 1007997, maxOutputTokens: 128000 },
    { id: "muse-spark-1.3-contributor", name: "Muse Spark 1.3 Contributor", contextLength: 1007997, maxOutputTokens: 128000 },
    { id: "muse-spark-1.2", name: "Muse Spark 1.2", contextLength: 1007997, maxOutputTokens: 128000 },
    { id: "muse-spark-1.2-contributor", name: "Muse Spark 1.2 Contributor", contextLength: 1007997, maxOutputTokens: 128000 },
    { id: "muse-spark-1.1", name: "Muse Spark 1.1", contextLength: 1048576, maxOutputTokens: 65536 },
  ],
  origin: "omniroute",
};
