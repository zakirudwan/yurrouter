// Meldport — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "meldport",
  alias: "meldport",
  display: {
    name: "Meldport",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "ME",
    website: "https://meldport.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.meldport.com/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "gpt-6-luna:free", name: "gpt-6-luna:free" },
  ],
  origin: "9routerx",
};
