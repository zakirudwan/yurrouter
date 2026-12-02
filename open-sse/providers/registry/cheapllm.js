// CheapLLM — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "cheapllm",
  alias: "cheapllm",
  display: {
    name: "CheapLLM",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "CH",
    website: "https://cheapllm.shop",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://cheapllm.shop/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "deepseek-v4.1-flash-1017", name: "deepseek-v4.1-flash-1017" },
  ],
  origin: "9routerx",
};
