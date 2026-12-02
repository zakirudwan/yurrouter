// Zro — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "zro",
  alias: "zro",
  display: {
    name: "Zro",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "ZR",
    website: "https://moonmath.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://zro.moonmath.ai/v1/chat/completions",
  },
  passthroughModels: true,
  models: [],
  origin: "9routerx",
};
