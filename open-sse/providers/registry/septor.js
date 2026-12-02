// Septor — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Juga platform FreeLLMAPI tersisa (snapshot 2026.11.30).
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "septor",
  alias: "septor",
  display: {
    name: "Septor",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "SE",
    website: "https://septorlabs.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.septorlabs.com/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "auto", name: "auto" },
  ],
  origin: "9routerx",
};
