// AMD Radeon — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Juga platform FreeLLMAPI tersisa (snapshot 2026.11.30).
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "radeon",
  alias: "radeon",
  display: {
    name: "AMD Radeon",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "AR",
    website: "https://developer.amd.com.cn/radeon/api/v1",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://developer.amd.com.cn/radeon/api/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "Qwen3.8-Flash-Next", name: "Qwen3.8-Flash-Next" },
    { id: "DeepSeek-V4-Flash", name: "DeepSeek-V4-Flash" },
  ],
  origin: "9routerx",
};
