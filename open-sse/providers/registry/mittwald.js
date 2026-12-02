// mittwald AI Hosting — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Catatan: Shared endpoint; dedicated instance memakai subdomain perusahaan (tidak didaftarkan).
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "mittwald",
  alias: "mittwald",
  display: {
    name: "mittwald AI Hosting",
    icon: "hub",
    color: "#059669",
    textIcon: "MA",
    website: "https://www.mittwald.de",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://llm.aihosting.mittwald.de/v1/chat/completions",
  },
  modelsFetcher: { url: "https://llm.aihosting.mittwald.de/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "Ministral-3-14B-Instruct-2512", name: "Ministral-3-14B-Instruct-2512" },
    { id: "DeepSeek-V4.1-Flash-1017", name: "DeepSeek-V4.1-Flash-1017" },
  ],
  origin: "public-docs",
};
