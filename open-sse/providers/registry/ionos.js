// IONOS AI Model Hub — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "ionos",
  alias: "ionos",
  display: {
    name: "IONOS AI Model Hub",
    icon: "hub",
    color: "#2563EB",
    textIcon: "IA",
    website: "https://cloud.ionos.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://openai.inference.de-txl.ionos.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://openai.inference.de-txl.ionos.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "meta-llama/Meta-Llama-3.1-8B-Instruct", name: "meta-llama/Meta-Llama-3.1-8B-Instruct" },
  ],
  origin: "public-docs",
};
