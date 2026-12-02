// GMI Cloud — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Catatan: Host lama api.gmicloud.ai juga muncul di materi lama.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "gmi-cloud",
  alias: "gmi-cloud",
  display: {
    name: "GMI Cloud",
    icon: "hub",
    color: "#059669",
    textIcon: "GC",
    website: "https://www.gmicloud.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.gmi-serving.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.gmi-serving.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "openai/gpt-5.5", name: "openai/gpt-5.5" },
    { id: "moonshotai/Kimi-K2.6", name: "moonshotai/Kimi-K2.6" },
  ],
  origin: "public-docs",
};
