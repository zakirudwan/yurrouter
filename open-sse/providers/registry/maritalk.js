// Maritalk — hand-ported for Fase B item 16.
// Source: OmniRoute cc595e50, open-sse/config/providers/registry/maritalk/index.ts
// + shared model list CHAT_OPENAI_COMPAT_MODELS.maritalk.
// OmniRoute builds the chat URL as base + "/chat/completions"
// (buildMaritalkChatUrl) and authenticates with the `key` header, so the
// YurRouter entry carries the full chat URL + that auth header verbatim.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "maritalk",
  alias: "maritalk",
  display: {
    name: "Maritalk",
    icon: "translate",
    color: "#1D4ED8",
    textIcon: "MT",
    website: "https://www.maritaca.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://chat.maritaca.ai/api/chat/completions",
    auth: { combined: true, header: "key", scheme: "raw" },
  },
  models: [
    { id: "sabia-4", name: "Sabia 4" },
    { id: "sabia-4-thinking", name: "Sabia 4 Thinking" },
    { id: "sabiazinho-4", name: "Sabiazinho 4" },
  ],
  origin: "omniroute",
};
