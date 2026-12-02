// Krutrim (Ola) — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "krutrim",
  alias: "krutrim",
  display: {
    name: "Krutrim (Ola)",
    icon: "hub",
    color: "#7C3AED",
    textIcon: "KO",
    website: "https://cloud.olakrutrim.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://cloud.olakrutrim.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://cloud.olakrutrim.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "krutrim-1", name: "krutrim-1" },
  ],
  origin: "public-docs",
};
