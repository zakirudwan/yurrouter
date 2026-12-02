// Portkey AI Gateway — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Catatan: Konfigurasi provider/virtual key di sisi akun Portkey mungkin diperlukan.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "portkey",
  alias: "portkey",
  display: {
    name: "Portkey AI Gateway",
    icon: "hub",
    color: "#7C3AED",
    textIcon: "PA",
    website: "https://portkey.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.portkey.ai/v1/chat/completions",
    auth: { combined: true, header: "x-portkey-api-key", scheme: "raw" },
  },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
