// Parasail — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "parasail",
  alias: "parasail",
  display: {
    name: "Parasail",
    icon: "hub",
    color: "#D97706",
    textIcon: "PA",
    website: "https://www.parasail.io",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.parasail.io/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.parasail.io/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "meta-llama/Meta-Llama-3.1-8B-Instruct", name: "meta-llama/Meta-Llama-3.1-8B-Instruct" },
    { id: "gpt-oss-120b", name: "gpt-oss-120b" },
  ],
  origin: "public-docs",
};
