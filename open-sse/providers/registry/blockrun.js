// BlockRun — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Juga platform FreeLLMAPI tersisa (snapshot 2026.11.30).
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "blockrun",
  alias: "blockrun",
  display: {
    name: "BlockRun",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "BL",
    website: "https://blockrun.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.blockrun.ai/v1/chat/completions",
  },
  passthroughModels: true,
  models: [],
  origin: "9routerx",
};
