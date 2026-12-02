// Martian Gateway — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Catatan: Model format provider/model, suffix :optimized didukung upstream.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "martian",
  alias: "martian",
  display: {
    name: "Martian Gateway",
    icon: "hub",
    color: "#2563EB",
    textIcon: "MG",
    website: "https://withmartian.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.withmartian.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.withmartian.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "openai/gpt-5", name: "openai/gpt-5" },
    { id: "google/gemini-2.5-flash", name: "google/gemini-2.5-flash" },
    { id: "meta-llama/llama-3.3-70b-instruct", name: "meta-llama/llama-3.3-70b-instruct" },
  ],
  origin: "public-docs",
};
