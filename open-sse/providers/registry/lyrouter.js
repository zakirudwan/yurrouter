// LYRouter — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "lyrouter",
  alias: "lyrouter",
  display: {
    name: "LYRouter",
    icon: "hub",
    color: "#65A30D",
    textIcon: "LY",
    website: "https://platform.lyrouter.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.lyrouter.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.lyrouter.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
