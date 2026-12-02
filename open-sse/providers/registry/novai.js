// Novai — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "novai",
  alias: "novai",
  display: {
    name: "Novai",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "NO",
    website: "https://aiapi-pro.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://aiapi-pro.com/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "glm-4.6v-flash", name: "glm-4.6v-flash" },
    { id: "glm-4.1v-thinking-flash", name: "glm-4.1v-thinking-flash" },
    { id: "glm-4.7-flash", name: "glm-4.7-flash" },
  ],
  origin: "9routerx",
};
