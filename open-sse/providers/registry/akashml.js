// AkashML — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "akashml",
  alias: "akashml",
  display: {
    name: "AkashML",
    icon: "hub",
    color: "#2563EB",
    textIcon: "AK",
    website: "https://akashml.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.akashml.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.akashml.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "deepseek-ai/DeepSeek-V3.2", name: "deepseek-ai/DeepSeek-V3.2" },
  ],
  origin: "public-docs",
};
