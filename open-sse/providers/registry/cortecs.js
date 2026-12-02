// Cortecs — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Catatan: Endpoint dari direktori publik; model lama Cortecs adalah dedicated instance per-model.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "cortecs",
  alias: "cortecs",
  display: {
    name: "Cortecs",
    icon: "hub",
    color: "#DB2777",
    textIcon: "CO",
    website: "https://cortecs.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.cortecs.ai/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.cortecs.ai/v1/models", type: "openai" },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
