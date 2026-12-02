// Helicone AI Gateway — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Catatan: Gateway baru; bukan proxy lama oai.helicone.ai.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "helicone",
  alias: "helicone",
  display: {
    name: "Helicone AI Gateway",
    icon: "hub",
    color: "#DB2777",
    textIcon: "HA",
    website: "https://www.helicone.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://ai-gateway.helicone.ai/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "gpt-4o-mini", name: "gpt-4o-mini" },
    { id: "claude-sonnet-4", name: "claude-sonnet-4" },
    { id: "gemini-2.5-flash", name: "gemini-2.5-flash" },
  ],
  origin: "public-docs",
};
