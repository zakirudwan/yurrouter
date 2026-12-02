// Sakana AI — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "sakana",
  alias: "sakana",
  display: {
    name: "Sakana AI",
    icon: "hub",
    color: "#D97706",
    textIcon: "SA",
    website: "https://sakana.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.sakana.ai/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.sakana.ai/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "fugu", name: "fugu" },
    { id: "fugu-ultra", name: "fugu-ultra" },
  ],
  origin: "public-docs",
};
