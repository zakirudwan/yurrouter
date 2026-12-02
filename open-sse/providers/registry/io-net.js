// IO.NET Intelligence — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "io-net",
  alias: "io-net",
  display: {
    name: "IO.NET Intelligence",
    icon: "hub",
    color: "#059669",
    textIcon: "IN",
    website: "https://io.net",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.intelligence.io.solutions/api/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.intelligence.io.solutions/api/v1/models", type: "openai" },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
