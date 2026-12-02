// Vultr Serverless Inference — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "vultr",
  alias: "vultr",
  display: {
    name: "Vultr Serverless Inference",
    icon: "hub",
    color: "#DB2777",
    textIcon: "VS",
    website: "https://www.vultr.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.vultrinference.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.vultrinference.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "deepseek-v4.1-flash-1017", name: "deepseek-v4.1-flash-1017" },
  ],
  origin: "public-docs",
};
