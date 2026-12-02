// GPTProto — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "gptproto",
  alias: "gptproto",
  display: {
    name: "GPTProto",
    icon: "hub",
    color: "#EA580C",
    textIcon: "GP",
    website: "https://gptproto.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://gptproto.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://gptproto.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
