// IteraCompute — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "iteracompute",
  alias: "iteracompute",
  display: {
    name: "IteraCompute",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "IT",
    website: "https://iteracompute.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.iteracompute.com/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "qwen/qwen3.8-27b", name: "qwen/qwen3.8-27b" },
  ],
  origin: "9routerx",
};
