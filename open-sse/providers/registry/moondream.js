// Moondream — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Juga platform FreeLLMAPI tersisa (snapshot 2026.11.30).
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "moondream",
  alias: "moondream",
  display: {
    name: "Moondream",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "MO",
    website: "https://api.moondream.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.moondream.ai/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "moondream-2.5", name: "moondream-2.5" },
  ],
  origin: "9routerx",
};
