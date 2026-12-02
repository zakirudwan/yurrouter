// Crusoe Managed Inference — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Catatan: Host alternatif api.crusoe.ai juga dilaporkan; yang dipakai host support article.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "crusoe",
  alias: "crusoe",
  display: {
    name: "Crusoe Managed Inference",
    icon: "hub",
    color: "#65A30D",
    textIcon: "CM",
    website: "https://www.crusoecloud.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.inference.crusoecloud.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.inference.crusoecloud.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "moonshotai/Kimi-K2.6", name: "moonshotai/Kimi-K2.6" },
    { id: "nvidia/Nemotron-3-Nano-Omni-Reasoning-30B-A3B", name: "nvidia/Nemotron-3-Nano-Omni-Reasoning-30B-A3B" },
  ],
  origin: "public-docs",
};
