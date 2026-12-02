// AtmoRouter — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "atmorouter",
  alias: "atmo",
  display: {
    name: "AtmoRouter",
    icon: "router",
    color: "#00C896",
    textIcon: "AT",
    website: "https://atmorouter.dev",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://atmorouter.dev/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "cc/claude-sonnet-4-6", name: "cc/claude-sonnet-4-6" },
    { id: "cc/claude-opus-4-7", name: "cc/claude-opus-4-7" },
    { id: "cx/gpt-5.6-sol", name: "cx/gpt-5.6-sol" },
    { id: "cb/gemini-3.1-pro", name: "cb/gemini-3.1-pro" },
    { id: "cbcn/glm-5.3", name: "cbcn/glm-5.3" },
    { id: "ali/kimi-k2.7-code", name: "ali/kimi-k2.7-code" },
    { id: "ali/qwen3.8-max", name: "ali/qwen3.8-max" },
    { id: "ali/deepseek-v4.1-flash", name: "ali/deepseek-v4.1-flash" },
  ],
  origin: "9routerx",
};
