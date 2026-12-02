// KoRouter — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "korouter",
  alias: "korouter",
  display: {
    name: "KoRouter",
    icon: "hub",
    color: "#0891B2",
    textIcon: "KO",
    website: "https://korouter.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://korouter.ai/v1/chat/completions",
  },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
