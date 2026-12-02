// PayPerQ — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "ppq",
  alias: "ppq",
  display: {
    name: "PayPerQ",
    icon: "hub",
    color: "#D97706",
    textIcon: "PA",
    website: "https://ppq.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.ppq.ai/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.ppq.ai/v1/models", type: "openai" },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
