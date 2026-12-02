// OpenPaths — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "openpaths",
  alias: "openpaths",
  display: {
    name: "OpenPaths",
    icon: "hub",
    color: "#2563EB",
    textIcon: "OP",
    website: "https://openpaths.io",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://openpaths.io/v1/chat/completions",
  },
  modelsFetcher: { url: "https://openpaths.io/v1/models", type: "openai" },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
