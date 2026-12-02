// Clarifai — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Catatan: Auth PAT Clarifai: tempel credential persis sebagai 'Key <PAT>'.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "clarifai",
  alias: "clarifai",
  display: {
    name: "Clarifai",
    icon: "hub",
    color: "#0891B2",
    textIcon: "CL",
    website: "https://www.clarifai.com",
  },
  category: "apikey",
  authHint: "Tempel credential persis sebagai 'Key <PAT>' (header Authorization raw).",
  transport: {
    baseUrl: "https://api.clarifai.com/v2/ext/openai/v1/chat/completions",
    auth: { combined: true, header: "Authorization", scheme: "raw" },
  },
  passthroughModels: true,
  models: [
    { id: "openai/chat-completion/models/gpt-oss-120b", name: "openai/chat-completion/models/gpt-oss-120b" },
  ],
  origin: "public-docs",
};
