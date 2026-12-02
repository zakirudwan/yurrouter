// SimpleLLM — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Juga platform FreeLLMAPI tersisa (snapshot 2026.11.30).
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "simplellm",
  alias: "simplellm",
  display: {
    name: "SimpleLLM",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "SI",
    website: "https://simplellm.eu",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.simplellm.eu/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "gemma-4-E4B", name: "gemma-4-E4B" },
    { id: "Llama-3.1-8B-Instruct", name: "Llama-3.1-8B-Instruct" },
  ],
  origin: "9routerx",
};
