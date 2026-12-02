// Langdock — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Catatan: Region EU; varian US di /openai/us/v1 tidak didaftarkan terpisah.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "langdock",
  alias: "langdock",
  display: {
    name: "Langdock",
    icon: "hub",
    color: "#0891B2",
    textIcon: "LA",
    website: "https://www.langdock.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.langdock.com/openai/eu/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.langdock.com/openai/eu/v1/models", type: "openai" },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
