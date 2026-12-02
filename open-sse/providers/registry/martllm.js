// MartLLM — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "martllm",
  alias: "martllm",
  display: {
    name: "MartLLM",
    icon: "hub",
    color: "#DC2626",
    textIcon: "MA",
    website: "https://martllm.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.martllm.com/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.martllm.com/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "anthropic/claude-sonnet-5.5", name: "anthropic/claude-sonnet-5.5" },
    { id: "anthropic/claude-haiku-5.5", name: "anthropic/claude-haiku-5.5" },
    { id: "anthropic/claude-opus-5.5", name: "anthropic/claude-opus-5.5" },
    { id: "google/gemini-3.8-flash", name: "google/gemini-3.8-flash" },
    { id: "google/gemini-3.1-flash-lite", name: "google/gemini-3.1-flash-lite" },
    { id: "deepseek/deepseek-v4-flash", name: "deepseek/deepseek-v4-flash" },
    { id: "deepseek/deepseek-v4-pro", name: "deepseek/deepseek-v4-pro" },
    { id: "z-ai/glm-5.3", name: "z-ai/glm-5.3" },
    { id: "moonshotai/kimi-k3", name: "moonshotai/kimi-k3" },
    { id: "qwen/qwen3.8-omni-flash", name: "qwen/qwen3.8-omni-flash" },
    { id: "minimax/minimax-m3-1-flash", name: "minimax/minimax-m3-1-flash" },
  ],
  origin: "9routerx",
};
