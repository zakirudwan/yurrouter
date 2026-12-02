// Experiential Labs — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "experiential",
  alias: "experiential",
  display: {
    name: "Experiential Labs",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "EL",
    website: "https://experientiallabs.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.experientiallabs.ai/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "claude-fable-5", name: "claude-fable-5" },
    { id: "claude-opus-5", name: "claude-opus-5" },
    { id: "claude-sonnet-5", name: "claude-sonnet-5" },
    { id: "claude-opus-4.6", name: "claude-opus-4.6" },
    { id: "claude-opus-4.7", name: "claude-opus-4.7" },
    { id: "claude-opus-4.8", name: "claude-opus-4.8" },
    { id: "claude-sonnet-4.6", name: "claude-sonnet-4.6" },
  ],
  origin: "9routerx",
};
