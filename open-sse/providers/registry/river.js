// River — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "river",
  alias: "river",
  display: {
    name: "River",
    icon: "water",
    color: "#0284C7",
    textIcon: "RI",
    website: "https://river.ai",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.river.ai/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.river.ai/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "deepseek-ai/DeepSeek-V4.1-Flash", name: "deepseek-ai/DeepSeek-V4.1-Flash" },
    { id: "zai-org/GLM-5.3-Flash", name: "zai-org/GLM-5.3-Flash" },
    { id: "deepseek-ai/DeepSeek-V4-Flash-0731", name: "deepseek-ai/DeepSeek-V4-Flash-0731" },
    { id: "nvidia/GLM-5.2-NVFP4", name: "nvidia/GLM-5.2-NVFP4" },
    { id: "nvidia/GLM-5.2-NVFP4-262K", name: "nvidia/GLM-5.2-NVFP4-262K" },
    { id: "nvidia/Kimi-K2.6-NVFP4", name: "nvidia/Kimi-K2.6-NVFP4" },
    { id: "nvidia/Kimi-K2.6-NVFP4-262K", name: "nvidia/Kimi-K2.6-NVFP4-262K" },
    { id: "nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4", name: "nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4" },
    { id: "Qwen/Qwen3.5-9B", name: "Qwen/Qwen3.5-9B" },
    { id: "Qwen/Qwen3.5-122B-A10B-FP8", name: "Qwen/Qwen3.5-122B-A10B-FP8" },
    { id: "Qwen/Qwen3.5-397B-A17B-FP8", name: "Qwen/Qwen3.5-397B-A17B-FP8" },
    { id: "Qwen/Qwen3.6-35B-A3B-FP8", name: "Qwen/Qwen3.6-35B-A3B-FP8" },
    { id: "Qwen/Qwen3.8-27B-FP8", name: "Qwen/Qwen3.8-27B-FP8" },
    { id: "XiaomiMiMo/MiMo-V2.6-Flash-RL", name: "XiaomiMiMo/MiMo-V2.6-Flash-RL" },
    { id: "XiaomiMiMo/MiMo-V2.6-Pro-RL", name: "XiaomiMiMo/MiMo-V2.6-Pro-RL" },
  ],
  origin: "9routerx",
};
