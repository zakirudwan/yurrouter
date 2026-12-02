// Gitee AI — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "gitee-ai",
  alias: "gitee-ai",
  display: {
    name: "Gitee AI",
    icon: "hub",
    color: "#EA580C",
    textIcon: "GA",
    website: "https://ai.gitee.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://ai.gitee.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://ai.gitee.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
