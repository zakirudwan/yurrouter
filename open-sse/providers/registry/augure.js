// Augure — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "augure",
  alias: "augure",
  display: {
    name: "Augure",
    icon: "hub",
    color: "#7C3AED",
    textIcon: "AU",
    website: "https://augureai.ca",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.augureai.ca/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.augureai.ca/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "ossington-5", name: "ossington-5" },
    { id: "rosedale-1", name: "rosedale-1" },
    { id: "tofino-3", name: "tofino-3" },
    { id: "ossington-4-1", name: "ossington-4-1" },
    { id: "open-glm-5-3", name: "open-glm-5-3" },
    { id: "open-qwen-3.8-flash-next", name: "open-qwen-3.8-flash-next" },
  ],
  origin: "public-docs",
};
