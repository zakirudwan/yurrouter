// Silvr — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "silvr",
  alias: "silvr",
  display: {
    name: "Silvr",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "SI",
    website: "https://silvrai.net",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.silvrai.net/v1/chat/completions",
  },
  passthroughModels: true,
  models: [],
  origin: "9routerx",
};
