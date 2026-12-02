// Crun — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "crun",
  alias: "crun",
  display: {
    name: "Crun",
    icon: "hub",
    color: "#DB2777",
    textIcon: "CR",
    website: "https://crun.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.crun.ai/api/v1/chat/completions",
  },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
