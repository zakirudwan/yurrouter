// Berget AI — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "berget",
  alias: "berget",
  display: {
    name: "Berget AI",
    icon: "hub",
    color: "#0891B2",
    textIcon: "BA",
    website: "https://berget.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.berget.ai/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.berget.ai/v1/models", type: "openai" },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
