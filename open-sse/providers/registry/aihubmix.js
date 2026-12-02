// AIHubMix — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "aihubmix",
  alias: "aihubmix",
  display: {
    name: "AIHubMix",
    icon: "hub",
    color: "#EA580C",
    textIcon: "AI",
    website: "https://aihubmix.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://aihubmix.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://aihubmix.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "mimo-v2.6-pro", name: "mimo-v2.6-pro" },
    { id: "kimi-k3", name: "kimi-k3" },
  ],
  origin: "public-docs",
};
