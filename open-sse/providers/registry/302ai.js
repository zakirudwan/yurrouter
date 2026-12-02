// 302.AI — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "302ai",
  alias: "302ai",
  display: {
    name: "302.AI",
    icon: "hub",
    color: "#65A30D",
    textIcon: "3A",
    website: "https://302.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.302.ai/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.302.ai/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "gpt-4o", name: "gpt-4o" },
  ],
  origin: "public-docs",
};
