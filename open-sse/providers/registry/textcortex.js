// TextCortex — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "textcortex",
  alias: "textcortex",
  display: {
    name: "TextCortex",
    icon: "hub",
    color: "#7C3AED",
    textIcon: "TE",
    website: "https://textcortex.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.textcortex.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.textcortex.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
