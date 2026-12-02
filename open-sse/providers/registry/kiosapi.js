// Kios API — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Juga platform FreeLLMAPI tersisa (snapshot 2026.11.30).
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "kiosapi",
  alias: "kiosapi",
  display: {
    name: "Kios API",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "KA",
    website: "https://kiosapi.id",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.kiosapi.id/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "meta/llama-3.1-8b", name: "meta/llama-3.1-8b" },
    { id: "qwen/qwen3-30b", name: "qwen/qwen3-30b" },
    { id: "zai/glm-4.7-flash", name: "zai/glm-4.7-flash" },
    { id: "google/gemma-4-26b", name: "google/gemma-4-26b" },
    { id: "aisingapore/sea-lion-27b", name: "aisingapore/sea-lion-27b" },
  ],
  origin: "9routerx",
};
