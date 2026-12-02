// LowRouter — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Catatan: Model auto/<creator>/<model> atau <provider>/<creator>/<model>.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "lowrouter",
  alias: "lowrouter",
  display: {
    name: "LowRouter",
    icon: "hub",
    color: "#2563EB",
    textIcon: "LO",
    website: "https://www.lowrouter.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.lowrouter.ai/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.lowrouter.ai/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "auto/mistralai/mistral-large-3-675b-instruct-2512", name: "auto/mistralai/mistral-large-3-675b-instruct-2512" },
  ],
  origin: "public-docs",
};
