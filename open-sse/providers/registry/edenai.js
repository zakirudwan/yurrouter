// Eden AI — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Catatan: Model format provider/model.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "edenai",
  alias: "edenai",
  display: {
    name: "Eden AI",
    icon: "hub",
    color: "#D97706",
    textIcon: "EA",
    website: "https://www.edenai.co",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.edenai.run/v3/chat/completions",
  },
  modelsFetcher: { url: "https://api.edenai.run/v3/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "openai/gpt-latest", name: "openai/gpt-latest" },
    { id: "anthropic/claude-sonnet-latest", name: "anthropic/claude-sonnet-latest" },
    { id: "vertex/gemini-flash-latest", name: "vertex/gemini-flash-latest" },
    { id: "mistral/mistral-large-latest", name: "mistral/mistral-large-latest" },
  ],
  origin: "public-docs",
};
