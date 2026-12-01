// Free.ai — hand-ported for Fase B item 16.
// Source: OmniRoute cc595e50, open-sse/config/providers/registry/free-ai/index.ts.
// Executor "default" in OmniRoute posts to this baseUrl verbatim (no path
// appended), so YurRouter's DefaultExecutor does the same. No static models:
// live discovery via modelsUrl + passthroughModels.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "free-ai",
  alias: "free-ai",
  display: {
    name: "Free.ai",
    icon: "hub",
    color: "#16A34A",
    textIcon: "FA",
    website: "https://free.ai",
  },
  category: "apikey",
  hasFree: true,
  transport: {
    baseUrl: "https://api.free.ai/v1/chat/",
  },
  modelsFetcher: { url: "https://api.free.ai/v1/models", type: "openai" },
  passthroughModels: true,
  models: [],
  origin: "omniroute",
};
