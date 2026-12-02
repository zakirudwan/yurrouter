// Melious AI — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "melious",
  alias: "melious",
  display: {
    name: "Melious AI",
    icon: "hub",
    color: "#EA580C",
    textIcon: "MA",
    website: "https://melious.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.melious.ai/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.melious.ai/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "glm-5.2", name: "glm-5.2" },
  ],
  origin: "public-docs",
};
