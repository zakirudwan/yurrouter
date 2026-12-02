// PowerTokens — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "powertokens",
  alias: "pt",
  display: {
    name: "PowerTokens",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "PO",
    website: "https://api.powertokens.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.powertokens.ai/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "glm-4.7-flash", name: "glm-4.7-flash" },
  ],
  origin: "9routerx",
};
