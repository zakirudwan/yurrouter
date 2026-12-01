// 1min.AI — hand-ported for Fase B item 16.
// Source: OmniRoute cc595e50, open-sse/config/providers/registry/oneminai/index.ts.
// Executor "default" in OmniRoute posts to this baseUrl verbatim (no path
// appended), so YurRouter's DefaultExecutor does the same.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "oneminai",
  alias: "1min",
  display: {
    name: "1min.AI",
    icon: "hub",
    color: "#6366F1",
    textIcon: "1M",
    website: "https://1min.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.1min.ai/api/chat-with-ai",
  },
  passthroughModels: true,
  models: [
    { id: "gpt-4o-mini", name: "GPT-4o Mini" },
  ],
  origin: "omniroute",
};
