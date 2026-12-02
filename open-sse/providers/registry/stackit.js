// STACKIT AI Model Serving — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "stackit",
  alias: "stackit",
  display: {
    name: "STACKIT AI Model Serving",
    icon: "hub",
    color: "#059669",
    textIcon: "SA",
    website: "https://www.stackit.de",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.openai-compat.model-serving.eu01.onstackit.cloud/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.openai-compat.model-serving.eu01.onstackit.cloud/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "gpt-oss-120b", name: "gpt-oss-120b" },
    { id: "gpt-oss-20b", name: "gpt-oss-20b" },
  ],
  origin: "public-docs",
};
